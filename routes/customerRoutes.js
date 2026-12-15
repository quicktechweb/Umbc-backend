import { Router } from 'express'
import multer from 'multer'
import {
  registerCustomer,
  loginCustomer,
  getCustomerProfile,
  updateCustomerProfile,
  getCustomerByUserId,
} from '../controllers/customerAuthController.js'
import { protectCustomer } from '../middleware/customerAuth.js'
import {
  getCheckoutOptions,
  previewOrder,
  placeOrder,
  getMyOrders,
  getMyOrderById,
  getOrdersByUserId,
} from '../controllers/customerOrderController.js'
import { customerCancelOrder } from '../controllers/adminOrderController.js'
import {
  registerFcmToken,
  deleteFcmToken,
  getMyNotifications,
  getMyNotification,
  getUnreadCount,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
  sendTestNotification,
} from '../controllers/notificationController.js'
import rateLimit from '../utils/rateLimit.js'

const router = Router()

// Accept multipart/form-data in addition to JSON and x-www-form-urlencoded.
// Image fields (max 5 MB each):
//   profileImage (1) · drugLicenseImages · tradeLicenseImages · tinCertificateImages (up to 10 each)
const MAX_IMAGE_MB = 5
const MAX_DOC_IMAGES = 10
const IMAGE_FIELDS = [
  { name: 'profileImage', maxCount: 1 },
  { name: 'drugLicenseImages', maxCount: MAX_DOC_IMAGES },
  { name: 'tradeLicenseImages', maxCount: MAX_DOC_IMAGES },
  { name: 'tinCertificateImages', maxCount: MAX_DOC_IMAGES },
]
const formData = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_MB * 1024 * 1024, files: 1 + MAX_DOC_IMAGES * 3 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpe?g|png|webp|gif)$/i.test(file.mimetype)) return cb(null, true)
    const err = new Error('Only JPG, PNG, WEBP or GIF images are allowed')
    err.code = 'INVALID_FILE_TYPE'
    cb(err)
  },
}).any()

const fieldHelp = `Use: ${IMAGE_FIELDS.map((f) => f.name).join(', ')} (max ${MAX_DOC_IMAGES} images per document)`
const badRequest = (res, field, message) =>
  res.status(400).json({ success: false, message, errors: { [field]: message } })

router.use((req, res, next) => {
  if (!req.is('multipart/form-data')) return next()
  formData(req, res, (err) => {
    if (err) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? `Image must be smaller than ${MAX_IMAGE_MB} MB`
          : err.code === 'INVALID_FILE_TYPE'
            ? err.message
            : 'Invalid form data'
      return badRequest(res, err.field || 'file', message)
    }

    // Tolerate accidental spaces in form-data keys ("drugLicenseImages " → "drugLicenseImages")
    req.body = Object.fromEntries(
      Object.entries(req.body || {}).map(([key, value]) => [key.trim(), value]),
    )

    // Group files by (trimmed) field name and enforce the allowed fields / counts
    const grouped = {}
    for (const file of req.files || []) {
      const name = file.fieldname.trim()
      const rule = IMAGE_FIELDS.find((f) => f.name === name)
      if (!rule) return badRequest(res, name, `Unexpected file field "${name}". ${fieldHelp}`)
      grouped[name] = [...(grouped[name] || []), file]
      if (grouped[name].length > rule.maxCount) {
        return badRequest(res, name, `Too many images in "${name}" (max ${rule.maxCount})`)
      }
    }
    req.files = grouped
    next()
  })
})

// Brute-force protection: per IP + identifier for login, per IP for sign-up
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyFn: (req) =>
    `${req.ip}:${String(req.body?.identifier ?? req.body?.email ?? req.body?.phone ?? '').toLowerCase()}`,
  message: 'Too many login attempts. Please try again in 15 minutes.',
})
const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 20 })

// App customer auth
router.post('/register', registerLimiter, registerCustomer)
router.post('/login', loginLimiter, loginCustomer)
// Logged-in customer's own profile (Authorization: Bearer <token>)
router.get('/profile', protectCustomer, getCustomerProfile)
router.put('/profile', protectCustomer, updateCustomerProfile)
router.get('/me', protectCustomer, getCustomerProfile) // alias
router.put('/me', protectCustomer, updateCustomerProfile) // alias

// Orders of the logged-in customer (Authorization: Bearer <token>)
const orderLimiter = rateLimit({ windowMs: 60 * 1000, max: 10, keyFn: (req) => String(req.customer?._id || req.ip), message: 'Too many orders in a short time. Please wait a minute.' })
router.get('/orders/options', protectCustomer, getCheckoutOptions)
router.post('/orders/preview', protectCustomer, previewOrder) // cost breakdown, nothing saved
router.post('/orders', protectCustomer, orderLimiter, placeOrder)
router.get('/orders', protectCustomer, getMyOrders)
router.get('/orders/:orderId', protectCustomer, getMyOrderById)
router.post('/orders/:orderId/cancel', protectCustomer, customerCancelOrder) // Pending → cancelled, later → cancel request

// Push notifications (Authorization: Bearer <token>)
const testPushLimiter = rateLimit({ windowMs: 60 * 1000, max: 5, keyFn: (req) => String(req.customer?._id || req.ip) })
router.post('/fcm-token', protectCustomer, registerFcmToken) // save this phone's FCM token
router.delete('/fcm-token', protectCustomer, deleteFcmToken) // on logout
router.get('/notifications', protectCustomer, getMyNotifications)
router.get('/notifications/unread-count', protectCustomer, getUnreadCount)
router.get('/notifications/:id', protectCustomer, getMyNotification) // open one → read
router.patch('/notifications/read-all', protectCustomer, markAllNotificationsRead)
router.post('/notifications/test', protectCustomer, testPushLimiter, sendTestNotification)
router.patch('/notifications/:id/read', protectCustomer, markNotificationRead)
router.delete('/notifications/:id', protectCustomer, deleteNotification)

// Orders of one user by userId (owner only)
router.get('/:userId/orders', protectCustomer, getOrdersByUserId)

// One user by id — keep this LAST so it does not catch /profile or /me
router.get('/:userId', protectCustomer, getCustomerByUserId)

export default router
