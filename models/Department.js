import mongoose from 'mongoose'
import autoIdPlugin from './plugins/autoId.js'

/** Staff department (Pharmacy Operations, Accounts, Delivery …). departmentId: DEP-1001 … */
const departmentSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },
    head: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null }, // department head
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)

departmentSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } })
departmentSchema.plugin(autoIdPlugin, { field: 'departmentId', prefix: 'DEP-', sequence: 'department' })

export default mongoose.model('Department', departmentSchema)
