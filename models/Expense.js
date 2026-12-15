import mongoose from 'mongoose'
import autoIdPlugin from './plugins/autoId.js'

/**
 * Expense — money paid out for running the business (rent, salary, utilities …).
 * An expense with a payment account is posted to the money ledger (Cash Flow) as "out".
 * expenseId: EXP-1001 …
 *
 * scope 'umbc' = head office (Accounts › Expenses) · 'branch' = a branch's own expense.
 */
const expenseSchema = new mongoose.Schema(
  {
    scope: { type: String, enum: ['branch', 'umbc'], required: true, default: 'umbc' },
    branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null },
    category: { type: String, required: true, trim: true }, // category name (kept for reports)
    categoryRef: { type: mongoose.Schema.Types.ObjectId, ref: 'ExpenseCategory', default: null },
    title: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 0.01 },
    date: { type: Date, default: Date.now },
    account: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentAccount', default: null },
    accountName: { type: String, default: '', trim: true },
    payee: { type: String, default: '', trim: true }, // paid to (landlord, DESCO …)
    reference: { type: String, default: '', trim: true }, // voucher / bill / trx no
    note: { type: String, default: '', trim: true },
    by: { type: String, default: 'Super Admin', trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    payroll: { type: mongoose.Schema.Types.ObjectId, ref: 'Payroll', default: null }, // salary paid from Salary Sheet
  },
  { timestamps: true },
)

expenseSchema.index({ scope: 1, branchId: 1, date: -1 })
expenseSchema.index({ date: -1, createdAt: -1 })
expenseSchema.index({ categoryRef: 1, date: -1 })
expenseSchema.index({ account: 1 })

expenseSchema.plugin(autoIdPlugin, { field: 'expenseId', prefix: 'EXP-', sequence: 'expense' })

export default mongoose.model('Expense', expenseSchema)
