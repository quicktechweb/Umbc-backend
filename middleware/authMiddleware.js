import jwt from 'jsonwebtoken'
import User from '../models/User.js'

/**
 * Attach req.user if a valid Bearer JWT is provided, otherwise continue cleanly.
 */
export async function optionalProtect(req, res, next) {
  try {
    const authHeader = req.headers.authorization || ''
    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1]
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'umbc_dev_secret')
      const user = await User.findById(decoded.id).select('-password')
      if (user && user.isActive) req.user = user
    }
  } catch {
    // proceed without req.user
  }
  next()
}

/**
 * Verify Bearer JWT and attach user document to req.user.
 */
export async function protect(req, res, next) {
  try {
    const authHeader = req.headers.authorization || ''
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Not authorized, token missing' })
    }

    const token = authHeader.split(' ')[1]
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'umbc_dev_secret')
    const user = await User.findById(decoded.id).select('-password')

    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'Account inactive or not found' })
    }

    req.user = user
    next()
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token' })
  }
}

/**
 * Restrict access to specific user roles.
 */
export function authorize(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: insufficient role permissions',
      })
    }
    next()
  }
}

/**
 * Resolve branchId scope:
 * - SuperAdmin can query any branchId (?branchId=...) or 'all'
 * - Branch users are strictly scoped to req.user.branchId
 */
export function resolveBranchScope(req, res, next) {
  const requested = req.query.branchId || req.body?.branchId
  if (req.user?.role === 'superadmin') {
    req.branchScope = requested && requested !== 'all' ? requested : null
    return next()
  }
  if (!req.user?.branchId) {
    return res.status(403).json({ success: false, message: 'No branch assigned to user' })
  }
  req.branchScope = req.user.branchId
  next()
}
