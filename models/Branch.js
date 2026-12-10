import mongoose from 'mongoose'

const branchSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    branchType: { type: String, default: 'Community Pharmacy' },
    manager: { type: String, default: 'Branch Manager' },
    phone: { type: String, default: '' },
    location: { type: String, default: '' },
    registerCode: { type: String, default: 'REG-01', uppercase: true, trim: true },
    accountEmail: { type: String, required: true, lowercase: true, trim: true },
    accountRole: { type: String, default: 'Branch Admin' },
    staffCount: { type: Number, default: 6, min: 1 },
    maxInvestors: { type: Number, default: 10, min: 1 },
    carriedLoss: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
    ownerUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
)

export default mongoose.model('Branch', branchSchema)
