import mongoose from 'mongoose'
import autoIdPlugin from './plugins/autoId.js'

/**
 * Staff role (Order Manager, Accountant …) = a named set of superadmin page permissions.
 * Permission keys come from the superadmin sidebar: "users" (whole section) or "usr:staff" (one page).
 * Staff on a role get its permissions; they can be customised per staff member.
 * roleId: ROLE-1001 …
 */
const staffRoleSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },
    permissions: { type: [String], default: [] },
    color: { type: String, default: 'brand', trim: true },
  },
  { timestamps: true },
)

staffRoleSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } })
staffRoleSchema.plugin(autoIdPlugin, { field: 'roleId', prefix: 'ROLE-', sequence: 'staffRole' })

export default mongoose.model('StaffRole', staffRoleSchema)
