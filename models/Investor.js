import mongoose from 'mongoose'

const withdrawalSchema = new mongoose.Schema(
  {
    amount: { type: Number, required: true, min: 1 },
    method: { type: String, default: 'Bank Transfer' },
    date: { type: Date, default: Date.now },
    status: { type: String, enum: ['Approved', 'Pending', 'Rejected'], default: 'Approved' },
  },
  { _id: true },
)

const investorSchema = new mongoose.Schema(
  {
    memberId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, default: '' },
    email: { type: String, default: '' },
    segmentKey: { type: String, required: true, trim: true },
    investedAmount: { type: Number, required: true, min: 0 },
    paymentMethod: { type: String, enum: ['Bank', 'Cash', 'bKash', 'Nagad'], default: 'Bank' },
    withdrawnAmount: { type: Number, default: 0, min: 0 },
    kycStatus: { type: String, enum: ['Verified', 'Pending'], default: 'Verified' },
    joinDate: { type: Date, default: Date.now },
    withdrawals: [withdrawalSchema],
  },
  { timestamps: true },
)

export default mongoose.model('Investor', investorSchema)
