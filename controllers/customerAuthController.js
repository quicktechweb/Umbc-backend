import jwt from 'jsonwebtoken'
import Customer, { ACCOUNT_BLOCKED } from '../models/Customer.js'
import { uploadToImgBB } from '../utils/imgbb.js'
import {
  fcmTokenProblem,
  readDeviceId,
  saveDeviceToken,
  notifyInBackground,
  registrationReceivedNotification,
} from '../services/notificationService.js'
import { isPushEnabled } from '../utils/firebase.js'

/**
 * Optional device id sent with register / login: { fid, platform } (or old { fcmToken, platform }).
 * Never blocks login — the result is returned as "push" so the app knows if this phone will get notifications.
 */
async function rememberDevice(customer, body = {}) {
  const token = readDeviceId(body)
  if (!token) return { registered: false, message: 'No fid sent — this phone will not get push notifications' }
  const problem = fcmTokenProblem(token)
  if (problem) return { registered: false, message: problem }
  try {
    await saveDeviceToken(customer._id, token, body.platform)
    return {
      registered: true,
      enabled: isPushEnabled(),
      message: isPushEnabled() ? 'This phone will receive notifications' : 'Device saved, but push is OFF on the server (Firebase key missing)',
    }
  } catch (err) {
    console.warn('[notification] could not save device token:', err.message)
    return { registered: false, message: 'Could not save the device token' }
  }
}

const JWT_SECRET = () => process.env.JWT_SECRET || 'umbc_dev_secret'
const TOKEN_EXPIRES_IN = () => process.env.CUSTOMER_JWT_EXPIRES_IN || '30d'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const BD_PHONE_RE = /^01[3-9]\d{8}$/
const MIN_PASSWORD = 6

/** "+880 1712-345678" / "8801712345678" / "01712345678" → "01712345678" */
export function normalizePhone(value = '') {
  let digits = String(value).replace(/\D/g, '')
  if (digits.startsWith('880')) digits = digits.slice(2) // 8801… → 01…
  return digits
}

function signCustomerToken(customer) {
  return jwt.sign(
    { id: customer._id, userId: customer.userId, type: 'customer' },
    JWT_SECRET(),
    { expiresIn: TOKEN_EXPIRES_IN() },
  )
}

function authResponse(customer) {
  const token = signCustomerToken(customer)
  const { exp } = jwt.decode(token)
  return {
    success: true,
    token,
    tokenType: 'Bearer',
    expiresAt: new Date(exp * 1000).toISOString(),
    user: customer.toPublic(),
  }
}

/**
 * POST /api/customers/register
 * Body: { fullName, phone, email, organizationName, password, confirmPassword }
 */
export async function registerCustomer(req, res, next) {
  try {
    const fullName = String(req.body.fullName ?? req.body.name ?? '').trim()
    const phone = normalizePhone(req.body.phone ?? req.body.phoneNumber)
    const email = String(req.body.email ?? '').trim().toLowerCase()
    const organizationName = String(req.body.organizationName ?? '').trim()
    const password = String(req.body.password ?? '')
    const confirmPassword = String(req.body.confirmPassword ?? '')

    // Field-level validation so the app can show errors under each input
    const errors = {}
    if (!fullName) errors.fullName = 'Full name is required'
    if (!phone) errors.phone = 'Phone number is required'
    else if (!BD_PHONE_RE.test(phone)) errors.phone = 'Enter a valid phone number (e.g. 01712345678)'
    if (!email) errors.email = 'Email is required'
    else if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address'
    if (!organizationName) errors.organizationName = 'Organization name is required'
    if (!password) errors.password = 'Password is required'
    else if (password.length < MIN_PASSWORD) {
      errors.password = `Password must be at least ${MIN_PASSWORD} characters`
    }
    if (!confirmPassword) errors.confirmPassword = 'Please confirm your password'
    else if (password !== confirmPassword) errors.confirmPassword = 'Passwords do not match'

    if (Object.keys(errors).length > 0) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors })
    }

    const [emailTaken, phoneTaken] = await Promise.all([
      Customer.exists({ email }),
      Customer.exists({ phone }),
    ])
    if (emailTaken || phoneTaken) {
      return res.status(409).json({
        success: false,
        message: 'Account already exists',
        errors: {
          ...(emailTaken ? { email: 'This email is already registered' } : {}),
          ...(phoneTaken ? { phone: 'This phone number is already registered' } : {}),
        },
      })
    }

    // every new account waits for superadmin approval (Users › All Users) — no token until then
    const customer = await Customer.create({
      fullName,
      phone,
      email,
      organizationName,
      password,
      status: 'Pending',
      statusChangedAt: new Date(),
      statusHistory: [{ status: 'Pending', note: 'Registered from the app', by: 'Customer' }],
    })
    const push = await rememberDevice(customer, req.body) // so the "approved" push reaches this phone
    res.status(201).json({
      success: true,
      code: ACCOUNT_BLOCKED.Pending.code,
      status: 'Pending',
      message: 'Registration successful. Your account is being processed — you can log in after approval.',
      user: customer.toPublic(),
      push,
    })
    notifyInBackground(customer, registrationReceivedNotification(customer))
  } catch (error) {
    // unique index race (two sign-ups at the same moment)
    if (error?.code === 11000) {
      const field = Object.keys(error.keyPattern || {})[0] || 'account'
      return res.status(409).json({
        success: false,
        message: 'Account already exists',
        errors: { [field]: `This ${field} is already registered` },
      })
    }
    next(error)
  }
}

/**
 * POST /api/customers/login
 * Body: { identifier, password }   identifier = email OR phone number
 * (also accepts { email, password } or { phone, password })
 */
export async function loginCustomer(req, res, next) {
  try {
    const identifier = String(
      req.body.identifier ?? req.body.emailOrPhone ?? req.body.email ?? req.body.phone ?? '',
    ).trim()
    const password = String(req.body.password ?? '')

    if (!identifier || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email/phone and password are required',
      })
    }

    const query = identifier.includes('@')
      ? { email: identifier.toLowerCase() }
      : { phone: normalizePhone(identifier) }

    const customer = await Customer.findOne(query).select('+password')
    // same message for "no account" and "wrong password" (don't reveal which accounts exist)
    if (!customer || !(await customer.matchPassword(password))) {
      return res.status(401).json({ success: false, message: 'Invalid email/phone or password' })
    }
    // Pending / Inactive / Rejected cannot log in (checked after the password, so status is never leaked)
    if (customer.status !== 'Active') {
      const blocked = ACCOUNT_BLOCKED[customer.status] || ACCOUNT_BLOCKED.Inactive
      return res.status(403).json({
        success: false,
        code: blocked.code,
        status: customer.status,
        message: blocked.message,
        ...(customer.statusNote ? { reason: customer.statusNote } : {}),
      })
    }

    customer.lastLoginAt = new Date()
    await customer.save()
    const push = await rememberDevice(customer, req.body)

    res.json({ ...authResponse(customer), message: 'Login successful', push })
  } catch (error) {
    next(error)
  }
}

/** GET /api/customers/profile (alias /me) — all registered data of the logged-in customer */
export async function getCustomerProfile(req, res) {
  res.json({
    success: true,
    user: {
      ...req.customer.toPublic(),
      lastLoginAt: req.customer.lastLoginAt,
      updatedAt: req.customer.updatedAt,
    },
  })
}

const ADDRESS_FIELDS = ['district', 'area', 'streetAddress', 'zipCode']

/** Business documents; each accepts nested JSON or flat form-data keys. */
const DOCUMENTS = [
  {
    key: 'drugLicense',
    numberField: 'drugLicenseNumber',
    expiryField: 'drugLicenseExpiryDate',
    imagesField: 'drugLicenseImageUrls',
    filesField: 'drugLicenseImages',
  },
  {
    key: 'tradeLicense',
    numberField: 'tradeLicenseNumber',
    expiryField: 'tradeLicenseExpiryDate',
    imagesField: 'tradeLicenseImageUrls',
    filesField: 'tradeLicenseImages',
  },
  {
    key: 'tinCertificate',
    numberField: 'tinNumber',
    expiryField: null, // TIN has no expiry date
    imagesField: 'tinCertificateImageUrls',
    filesField: 'tinCertificateImages',
  },
]

/** Object from JSON body, form-data brackets (drugLicense[number]) or a JSON string. */
function readObject(value) {
  if (typeof value === 'string' && value.trim().startsWith('{')) {
    try {
      return JSON.parse(value)
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/** Array of image URLs from an array or a JSON string; undefined when not sent. */
function readArray(value) {
  if (value === undefined) return undefined
  let list = value
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value)
    } catch {
      list = value ? value.split(',') : []
    }
  }
  if (!Array.isArray(list)) return undefined
  return list.map((v) => String(v || '').trim()).filter(Boolean)
}

/** Date from "YYYY-MM-DD" / ISO; undefined when unparseable. */
function parseDate(value) {
  const d = new Date(String(value).trim())
  return Number.isNaN(d.getTime()) ? undefined : d
}

/**
 * PUT /api/customers/profile (alias /me) — edit own profile.
 * Send only the fields to change — anything not sent stays as it is:
 *   { fullName, phone, email, organizationName }
 *   address:        { district, area, streetAddress, zipCode }
 *   drugLicense:    { number, expiryDate, images: [urls] }
 *   tradeLicense:   { number, expiryDate, images: [urls] }
 *   tinCertificate: { number, images: [urls] }
 * Image files (form-data, many allowed; ADDED to existing images):
 *   drugLicenseImages, tradeLicenseImages, tinCertificateImages, profileImage (one)
 * To change the password also send:
 *   { currentPassword, newPassword, confirmNewPassword }
 * Profile image (any one):
 *   - form-data file field  profileImage=<image file>   → uploaded to ImgBB
 *   - JSON  { "profileImage": "https://..." }            → use an existing image URL
 *   - JSON  { "profileImage": "" }                       → remove the image
 * userId / status can never be changed by the customer.
 */
export async function updateCustomerProfile(req, res, next) {
  try {
    const customer = await Customer.findById(req.customer._id).select('+password')
    const body = req.body || {}
    const errors = {}
    const has = (key) => body[key] !== undefined

    if (has('fullName') || has('name')) {
      const fullName = String(body.fullName ?? body.name).trim()
      if (!fullName) errors.fullName = 'Full name is required'
      else customer.fullName = fullName
    }
    if (has('organizationName')) {
      const org = String(body.organizationName).trim()
      if (!org) errors.organizationName = 'Organization name is required'
      else customer.organizationName = org
    }
    if (has('email')) {
      const email = String(body.email).trim().toLowerCase()
      if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address'
      else if (email !== customer.email) {
        if (await Customer.exists({ email, _id: { $ne: customer._id } })) {
          errors.email = 'This email is already registered'
        } else customer.email = email
      }
    }
    if (has('phone') || has('phoneNumber')) {
      const phone = normalizePhone(body.phone ?? body.phoneNumber)
      if (!BD_PHONE_RE.test(phone)) errors.phone = 'Enter a valid phone number (e.g. 01712345678)'
      else if (phone !== customer.phone) {
        if (await Customer.exists({ phone, _id: { $ne: customer._id } })) {
          errors.phone = 'This phone number is already registered'
        } else customer.phone = phone
      }
    }

    // Optional password change
    if (has('newPassword') || has('currentPassword')) {
      const currentPassword = String(body.currentPassword ?? '')
      const newPassword = String(body.newPassword ?? '')
      const confirmNewPassword = String(body.confirmNewPassword ?? '')
      if (!currentPassword) errors.currentPassword = 'Current password is required'
      else if (!(await customer.matchPassword(currentPassword))) {
        errors.currentPassword = 'Current password is incorrect'
      }
      if (newPassword.length < MIN_PASSWORD) {
        errors.newPassword = `New password must be at least ${MIN_PASSWORD} characters`
      }
      if (newPassword !== confirmNewPassword) errors.confirmNewPassword = 'Passwords do not match'
      if (!errors.currentPassword && !errors.newPassword && !errors.confirmNewPassword) {
        customer.password = newPassword // hashed by the model on save
      }
    }

    const files = req.files || {}

    // Profile image: uploaded file, or a URL / "" in the body
    const imageUrlSent = typeof body.profileImage === 'string'
    if (!files.profileImage && imageUrlSent) {
      const url = body.profileImage.trim()
      if (url && !/^https?:\/\/\S+$/i.test(url)) {
        errors.profileImage = 'Profile image must be a valid image URL'
      } else {
        customer.profileImage = url
      }
    }

    // Address — only the sent fields change
    const address = readObject(body.address)
    if (!customer.address) customer.address = {}
    for (const field of ADDRESS_FIELDS) {
      const value = address[field] ?? body[field]
      if (value !== undefined) customer.address[field] = String(value ?? '').trim()
    }

    // Drug license / trade license / TIN certificate — only the sent fields change
    for (const doc of DOCUMENTS) {
      const input = readObject(body[doc.key])
      if (!customer[doc.key]) customer[doc.key] = {}
      const target = customer[doc.key]

      const number = input.number ?? body[doc.numberField]
      if (number !== undefined) target.number = String(number ?? '').trim()

      if (doc.expiryField) {
        const expiry = input.expiryDate ?? body[doc.expiryField]
        if (expiry !== undefined) {
          const date = expiry === '' || expiry === null ? null : parseDate(expiry)
          if (date === undefined) errors[doc.expiryField] = 'Enter a valid date (YYYY-MM-DD)'
          else target.expiryDate = date
        }
      }

      // JSON "images": [...] sets the exact list (send [] to remove all)
      const images = readArray(input.images ?? body[doc.imagesField])
      if (images) target.images = images
    }

    if (Object.keys(errors).length > 0) {
      const conflict = Object.values(errors).some((m) => m.includes('already registered'))
      return res
        .status(conflict ? 409 : 400)
        .json({ success: false, message: 'Validation failed', errors })
    }

    // Upload only after all other fields are valid (no orphan uploads on validation errors).
    // All files go to ImgBB in parallel; new document images are ADDED to the existing ones.
    try {
      const upload = (file) => uploadToImgBB(file.buffer, file.originalname, file.mimetype)
      const [profileUrl, ...docUrls] = await Promise.all([
        files.profileImage ? upload(files.profileImage[0]) : null,
        ...DOCUMENTS.map((doc) => Promise.all((files[doc.filesField] || []).map(upload))),
      ])
      if (profileUrl) customer.profileImage = profileUrl
      DOCUMENTS.forEach((doc, i) => {
        if (docUrls[i].length > 0) {
          customer[doc.key].images = [...(customer[doc.key].images || []), ...docUrls[i]]
        }
      })
    } catch (uploadError) {
      return res.status(uploadError.status || 502).json({
        success: false,
        message: uploadError.message,
      })
    }

    await customer.save()
    res.json({
      success: true,
      message: 'Profile updated successfully',
      user: { ...customer.toPublic(), lastLoginAt: customer.lastLoginAt, updatedAt: customer.updatedAt },
    })
  } catch (error) {
    if (error?.code === 11000) {
      const field = Object.keys(error.keyPattern || {})[0] || 'account'
      return res.status(409).json({
        success: false,
        message: 'Validation failed',
        errors: { [field]: `This ${field} is already registered` },
      })
    }
    next(error)
  }
}

/**
 * GET /api/customers/:userId   (userId = USR-1001, or the Mongo _id)
 * Requires Authorization: Bearer <token>.
 * A customer can only read their OWN account; any other id → 403.
 */
export async function getCustomerByUserId(req, res, next) {
  try {
    const customer = await Customer.findOne(Customer.idLookup(req.params.userId))
    if (!customer) {
      return res.status(404).json({ success: false, message: 'User not found' })
    }
    if (String(req.customer._id) !== String(customer._id)) {
      return res.status(403).json({
        success: false,
        message: 'You are not allowed to view this account',
      })
    }
    res.json({
      success: true,
      user: { ...customer.toPublic(), lastLoginAt: customer.lastLoginAt, updatedAt: customer.updatedAt },
    })
  } catch (error) {
    next(error)
  }
}
