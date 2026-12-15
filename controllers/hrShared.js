import mongoose from 'mongoose'
import { hasPermission } from '../middleware/staffAuth.js'

/** Helpers shared by the Users & Employees controllers (staff, roles, departments, payroll). */

export const text = (v, max = 200) => String(v ?? '').trim().slice(0, max)
export const bad = (res, message, status = 400, errors) =>
  res.status(status).json({ success: false, message, ...(errors ? { errors } : {}) })
export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
export const isId = (v) => mongoose.isValidObjectId(String(v || ''))

/** Find by Mongo _id or the readable code (STF-1001 / ROLE-1001 / DEP-1001). */
export async function findByIdOrCode(Model, field, value, query) {
  const v = String(value ?? '').trim()
  if (!v) return null
  const q = isId(v) ? Model.findById(v) : Model.findOne({ [field]: v.toUpperCase() })
  return query ? query(q) : q
}

// "users", "usr:staff", "ov:/", "br:/branch/management" …
const PERMISSION_RE = /^[a-z][a-z-]*(:[\w/.-]+)?$/i

/** Clean permission list from the request (unique, valid keys only). */
export function readPermissions(value) {
  let list = value
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list)
    } catch {
      list = list.split(',')
    }
  }
  if (!Array.isArray(list)) return []
  return [...new Set(list.map((k) => String(k).trim()).filter((k) => k && k !== 'all' && PERMISSION_RE.test(k)))].slice(0, 300)
}

/** A staff member can only give out permissions they have themselves (the owner can give anything). */
export function permissionsNotAllowed(actor, permissions) {
  if (!actor || actor.isOwner) return []
  return permissions.filter((k) => !hasPermission(actor, k))
}

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
export const bdMonth = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 7)
export const daysInMonth = (month) => {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}
export const monthLabel = (month) => {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}
