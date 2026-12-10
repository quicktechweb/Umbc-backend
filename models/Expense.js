import mongoose from 'mongoose'

const expenseSchema = new mongoose.Schema(
  {
    scope: { type: String, enum: ['branch', 'umbc'], required: true, default: 'branch' },
    branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null },
    category: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 0 },
    date: { type: Date, default: Date.now },
    note: { type: String, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
)

expenseSchema.index({ scope: 1, branchId: 1, date: -1 })

export default mongoose.model('Expense', expenseSchema)
