import mongoose from 'mongoose'
import autoIdPlugin from './plugins/autoId.js'

/** Expense category (Rent, Salary, Utilities …). categoryId: ECAT-1001 … */
const expenseCategorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },
    monthlyBudget: { type: Number, default: 0, min: 0 }, // 0 = no budget
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)

expenseCategorySchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } })
expenseCategorySchema.plugin(autoIdPlugin, { field: 'categoryId', prefix: 'ECAT-', sequence: 'expenseCategory' })

export default mongoose.model('ExpenseCategory', expenseCategorySchema)
