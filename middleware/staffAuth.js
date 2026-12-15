import jwt from 'jsonwebtoken'
import Staff from '../models/Staff.js'

/**
 * Superadmin staff login (Bearer token from POST /api/admin/auth/login).
 *
 * Permission keys follow the superadmin sidebar:
 *   "users"      → every page of the Users & Employees section
 *   "usr:staff"  → just the Staff Accounts page
 *   owner        → everything
 */
export const STAFF_JWT_SECRET = () => process.env.JWT_SECRET || 'umbc_dev_secret'

/** section key of a page key: "usr:staff" → "users" */
const SECTION_OF_PREFIX = {
  ov: 'overview',
  ord: 'orders',
  inv: 'inventory',
  usr: 'users',
  prd: 'products',
  sup: 'suppliers',
  acc: 'accounts',
  mkt: 'marketing',
  rep: 'reports',
  set: 'settings',
  br: 'branch',
  invp: 'investors-profit',
}

export function hasPermission(staff, key) {
  if (!staff) return false
  if (staff.isOwner) return true
  const perms = new Set(staff.permissions || [])
  if (perms.has(key)) return true
  const section = SECTION_OF_PREFIX[String(key).split(':')[0]]
  return Boolean(section && perms.has(section))
}

/** Verify the staff token, load the staff member (must still be Active with login access). */
export async function protectStaff(req, res, next) {
  try {
    const header = req.headers.authorization || ''
    if (!header.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, code: 'TOKEN_MISSING', message: 'Please sign in' })
    }
    let decoded
    try {
      decoded = jwt.verify(header.slice(7), STAFF_JWT_SECRET())
    } catch {
      return res.status(401).json({ success: false, code: 'TOKEN_INVALID', message: 'Session expired, please sign in again' })
    }
    if (decoded.type !== 'staff') {
      return res.status(401).json({ success: false, code: 'TOKEN_INVALID', message: 'Please sign in with a staff account' })
    }
    const staff = await Staff.findById(decoded.id).populate('role', 'roleId name').populate('department', 'departmentId name')
    if (!staff || (decoded.v ?? 0) !== (staff.tokenVersion ?? 0)) {
      return res.status(401).json({ success: false, code: 'TOKEN_INVALID', message: 'Session expired, please sign in again' })
    }
    if (!staff.isOwner && (!staff.loginAccess || staff.status === 'Inactive')) {
      return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', message: 'Your account is disabled. Contact the Super Admin.' })
    }
    req.staff = staff
    next()
  } catch (error) {
    next(error)
  }
}

/** Allow when the staff member has ANY of these permission keys (owner always passes). */
export function requirePermission(...keys) {
  return (req, res, next) => {
    if (keys.some((k) => hasPermission(req.staff, k))) return next()
    return res.status(403).json({ success: false, code: 'FORBIDDEN', message: "You don't have permission for this" })
  }
}

/** Only the Super Admin (owner). */
export function requireOwner(req, res, next) {
  if (req.staff?.isOwner) return next()
  return res.status(403).json({ success: false, code: 'FORBIDDEN', message: 'Only the Super Admin can do this' })
}
