import jwt from 'jsonwebtoken'
import Customer from '../models/Customer.js'

/**
 * Protect app routes: requires `Authorization: Bearer <token>` from /api/customers/login.
 * Attaches the customer document to req.customer.
 * Staff (superadmin / POS) tokens are rejected here, and customer tokens are
 * rejected by the staff middleware — the two account types never mix.
 */
export async function protectCustomer(req, res, next) {
  const header = req.headers.authorization || ''
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'Not authorized, token missing' })
  }

  let decoded
  try {
    decoded = jwt.verify(header.slice(7), process.env.JWT_SECRET || 'umbc_dev_secret')
  } catch (error) {
    const expired = error?.name === 'TokenExpiredError'
    return res.status(401).json({
      success: false,
      code: expired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID',
      message: expired ? 'Session expired, please log in again' : 'Invalid token',
    })
  }

  try {
    if (decoded.type !== 'customer') {
      return res.status(401).json({ success: false, code: 'TOKEN_INVALID', message: 'Invalid token' })
    }
    const customer = await Customer.findById(decoded.id)
    if (!customer) {
      return res.status(401).json({ success: false, message: 'Account not found' })
    }
    if (customer.status !== 'Active') {
      return res.status(403).json({ success: false, message: 'Your account is suspended' })
    }
    req.customer = customer
    next()
  } catch (error) {
    next(error)
  }
}

