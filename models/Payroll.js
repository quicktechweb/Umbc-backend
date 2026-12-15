import mongoose from 'mongoose'
import autoIdPlugin from './plugins/autoId.js'

/**
 * One Salary Sheet row = one staff member × one month ("YYYY-MM").
 *
 *   per-day pay      = base salary ÷ working days
 *   absent deduction = per-day × absent (unpaid) days
 *   late deduction   = per-day × floor(late days ÷ latesPerDay)   (every 3 lates = 1 day by default)
 *   net pay          = base − absent − late + bonus + allowance − advance − other deduction
 *
 * Paying posts a "Salary" expense from the chosen payment account → Cash Flow (out).
 * payrollId: PAY-1001 …
 */
const payrollSchema = new mongoose.Schema(
  {
    staff: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', required: true },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },

    baseSalary: { type: Number, default: 0, min: 0 },
    workingDays: { type: Number, default: 30, min: 1 },
    absentDays: { type: Number, default: 0, min: 0 },
    lateDays: { type: Number, default: 0, min: 0 },
    latesPerDay: { type: Number, default: 3, min: 1 },
    bonus: { type: Number, default: 0, min: 0 }, // overtime / incentive / festival bonus
    allowance: { type: Number, default: 0, min: 0 }, // transport, food …
    advance: { type: Number, default: 0, min: 0 }, // salary advance taken this month
    otherDeduction: { type: Number, default: 0, min: 0 },
    note: { type: String, default: '', trim: true },

    // results (recomputed on every save)
    perDay: { type: Number, default: 0 },
    absentDeduction: { type: Number, default: 0 },
    lateDeduction: { type: Number, default: 0 },
    netPay: { type: Number, default: 0 },

    status: { type: String, enum: ['Pending', 'Paid'], default: 'Pending' },
    paidAt: { type: Date, default: null },
    account: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentAccount', default: null },
    accountName: { type: String, default: '' },
    expense: { type: mongoose.Schema.Types.ObjectId, ref: 'Expense', default: null }, // the Salary expense in Cash Flow
    paidBy: { type: String, default: '' },
  },
  { timestamps: true },
)

payrollSchema.index({ staff: 1, month: 1 }, { unique: true })
payrollSchema.index({ month: 1, status: 1 })
payrollSchema.plugin(autoIdPlugin, { field: 'payrollId', prefix: 'PAY-', sequence: 'payroll' })

const n = (v) => Math.max(0, Number(v) || 0)

/** All the numbers of a row (works on a saved doc or a draft). */
export function calcPayroll(p) {
  const base = n(p.baseSalary)
  const days = Math.max(1, Number(p.workingDays) || 30)
  const perDay = base / days
  const absent = Math.min(days, n(p.absentDays))
  const latesPerDay = Math.max(1, Number(p.latesPerDay) || 3)
  const lateAsDays = Math.floor(n(p.lateDays) / latesPerDay)
  const absentDeduction = Math.round(perDay * absent)
  const lateDeduction = Math.round(perDay * lateAsDays)
  const additions = n(p.bonus) + n(p.allowance)
  const deductions = absentDeduction + lateDeduction + n(p.advance) + n(p.otherDeduction)
  return {
    perDay: Math.round(perDay),
    lateAsDays,
    absentDeduction,
    lateDeduction,
    additions,
    deductions,
    netPay: Math.max(0, Math.round(base + additions - deductions)),
  }
}

payrollSchema.pre('save', function compute(next) {
  const r = calcPayroll(this)
  this.perDay = r.perDay
  this.absentDeduction = r.absentDeduction
  this.lateDeduction = r.lateDeduction
  this.netPay = r.netPay
  next()
})

export default mongoose.model('Payroll', payrollSchema)
