import jwt from 'jsonwebtoken'
import Staff from '../models/Staff.js'
import { STAFF_JWT_SECRET } from '../middleware/staffAuth.js'

/**
 * Superadmin sign-in for staff accounts (Users & Employees › Staff Accounts).
 *
 *   POST /api/admin/auth/login            { email, password } → { token, user }
 *   GET  /api/admin/auth/me               fresh role & permissions of the signed-in staff
 *   POST /api/admin/auth/change-password  { currentPassword, newPassword }
 */

const signStaffToken = (staff) =>
  jwt.sign({ id: staff._id, type: 'staff', v: staff.tokenVersion || 0 }, STAFF_JWT_SECRET(), {
    expiresIn: process.env.STAFF_JWT_EXPIRES_IN || process.env.JWT_EXPIRES_IN || '7d',
  })

/** What the superadmin keeps in its session. */
export function toSession(staff) {
  const role = staff.role && typeof staff.role === 'object' ? staff.role : null
  const department = staff.department && typeof staff.department === 'object' ? staff.department : null
  return {
    id: staff._id,
    staffId: staff.staffId,
    name: staff.name,
    email: staff.email,
    phone: staff.phone,
    photo: staff.photo,
    designation: staff.designation,
    isOwner: Boolean(staff.isOwner),
    role: staff.isOwner ? 'Super Admin' : role?.name || 'Staff',
    roleId: role?.roleId || null,
    department: department?.name || '',
    permissions: staff.isOwner ? ['all'] : staff.permissions || [],
  }
}

/** POST /api/admin/auth/login */
export async function staffLogin(req, res, next) {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase()
    const password = String(req.body?.password || '')
    if (!email || !password) return res.status(400).json({ success: false, message: 'Email and password are required' })

    const staff = await Staff.findOne({ email })
      .select('+password')
      .populate('role', 'roleId name')
      .populate('department', 'departmentId name')
    // same message for "no account" and "wrong password"
    if (!staff || !(await staff.matchPassword(password))) {
      return res.status(401).json({ success: false, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' })
    }
    if (!staff.isOwner && !staff.loginAccess) {
      return res.status(403).json({ success: false, code: 'NO_LOGIN_ACCESS', message: "This staff member doesn't have login access" })
    }
    if (!staff.isOwner && staff.status === 'Inactive') {
      return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', message: 'Your account is disabled. Contact the Super Admin.' })
    }

    staff.lastLoginAt = new Date()
    await staff.save()
    res.json({ success: true, message: `Welcome, ${staff.name}`, token: signStaffToken(staff), user: toSession(staff) })
  } catch (error) {
    next(error)
  }
}

/** GET /api/admin/auth/me */
export async function staffMe(req, res) {
  res.json({ success: true, user: toSession(req.staff) })
}

/** POST /api/admin/auth/change-password — signs out every other session. */
export async function changeMyPassword(req, res, next) {
  try {
    const current = String(req.body?.currentPassword || '')
    const next_ = String(req.body?.newPassword || '')
    if (next_.length < 6) return res.status(400).json({ success: false, errors: { newPassword: 'At least 6 characters' }, message: 'New password must be at least 6 characters' })

    const staff = await Staff.findById(req.staff._id).select('+password')
    if (!(await staff.matchPassword(current))) {
      return res.status(400).json({ success: false, errors: { currentPassword: 'Wrong password' }, message: 'Current password is wrong' })
    }
    staff.password = next_
    staff.tokenVersion = (staff.tokenVersion || 0) + 1
    await staff.save()
    res.json({ success: true, message: 'Password changed', token: signStaffToken(staff) })
  } catch (error) {
    next(error)
  }
}

/**
 * Startup: make sure a Super Admin (owner) exists.
 * First run creates it from SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD (.env),
 * falling back to the console's existing sign-in (admin@umbc.com / admin123) — change it after signing in.
 */
export async function ensureOwnerAccount() {
  if (await Staff.exists({ isOwner: true })) return
  const email = String(process.env.SUPERADMIN_EMAIL || 'admin@umbc.com').trim().toLowerCase()
  const existing = await Staff.findOne({ email })
  if (existing) {
    existing.isOwner = true
    existing.loginAccess = true
    existing.status = 'Active'
    await existing.save()
    console.log(`Super Admin: ${email} marked as owner`)
    return
  }
  await Staff.create({
    name: 'Super Admin',
    email,
    password: process.env.SUPERADMIN_PASSWORD || 'admin123',
    designation: 'Owner',
    isOwner: true,
    loginAccess: true,
    status: 'Active',
    joinDate: new Date(),
  })
  if (!process.env.SUPERADMIN_PASSWORD) {
    console.warn(`Super Admin created: ${email} with the default password — change it from the console (Profile › Change Password).`)
  } else {
    console.log(`Super Admin created: ${email}`)
  }
}
