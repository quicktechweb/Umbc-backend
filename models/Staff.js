import mongoose from 'mongoose'
import bcrypt from 'bcryptjs'
import autoIdPlugin from './plugins/autoId.js'

export const STAFF_STATUSES = ['Active', 'On Leave', 'Inactive']
export const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'Contract', 'Intern']

/**
 * Head-office staff member = employee record (department, salary → Salary Sheet)
 * + optional superadmin login (role → permissions).
 *
 *   isOwner      the Super Admin: full access, can't be deleted / deactivated / demoted
 *   loginAccess  false → employee only (salary sheet), can't sign in
 *   permissions  effective page permissions (copied from the role, or customised when customPermissions)
 * staffId: STF-1001 …
 */
const staffSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, default: '', trim: true },
    photo: { type: String, default: '', trim: true },
    designation: { type: String, default: '', trim: true }, // job title (Pharmacist, Delivery Rider …)
    department: { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
    employmentType: { type: String, enum: EMPLOYMENT_TYPES, default: 'Full-time' },
    joinDate: { type: Date, default: null },
    salary: { type: Number, default: 0, min: 0 }, // monthly base salary (BDT)
    address: { type: String, default: '', trim: true },
    nid: { type: String, default: '', trim: true },
    emergencyContact: { type: String, default: '', trim: true },
    note: { type: String, default: '', trim: true },
    status: { type: String, enum: STAFF_STATUSES, default: 'Active' },

    // superadmin access
    isOwner: { type: Boolean, default: false },
    loginAccess: { type: Boolean, default: true },
    password: { type: String, select: false },
    role: { type: mongoose.Schema.Types.ObjectId, ref: 'StaffRole', default: null },
    permissions: { type: [String], default: [] },
    customPermissions: { type: Boolean, default: false }, // true → no longer follows the role
    tokenVersion: { type: Number, default: 0 }, // bump → every old login token stops working
    lastLoginAt: { type: Date, default: null },
  },
  { timestamps: true },
)

staffSchema.index({ email: 1 }, { unique: true })
staffSchema.index({ department: 1, status: 1 })
staffSchema.index({ role: 1 })
staffSchema.plugin(autoIdPlugin, { field: 'staffId', prefix: 'STF-', sequence: 'staff' })

staffSchema.pre('save', async function hashPassword(next) {
  if (!this.isModified('password') || !this.password) return next()
  this.password = await bcrypt.hash(this.password, 10)
  next()
})

staffSchema.methods.matchPassword = function matchPassword(plain) {
  return this.password ? bcrypt.compare(String(plain || ''), this.password) : false
}

export default mongoose.model('Staff', staffSchema, 'staff')
