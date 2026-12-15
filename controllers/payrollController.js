import Payroll, { calcPayroll } from '../models/Payroll.js'
import Staff from '../models/Staff.js'
import Department from '../models/Department.js'
import Expense from '../models/Expense.js'
import ExpenseCategory from '../models/ExpenseCategory.js'
import { findAccount, removeRef, syncExpenseLedger } from '../services/accountLedger.js'
import { parseEntryDate } from './supplierController.js'
import { MONTH_RE, bad, bdMonth, daysInMonth, findByIdOrCode, isId, monthLabel, round2, text } from './hrShared.js'

/**
 * Users & Employees › Salary Sheet
 *
 *   GET    /api/admin/payroll?month=2026-12&department&status=Paid|Pending&search
 *   PUT    /api/admin/payroll/:staffId/:month          save attendance & adjustments
 *   POST   /api/admin/payroll/:staffId/:month/pay      { account, date?, note? } → Salary expense → Cash Flow
 *   POST   /api/admin/payroll/pay-all                  { month, account, date?, staffIds? } pay every pending row
 *   POST   /api/admin/payroll/:staffId/:month/undo     cancel a payment (its expense & Cash Flow row are removed)
 *   DELETE /api/admin/payroll/:staffId/:month          reset an unpaid row to the staff member's current salary
 *   GET    /api/admin/payroll/staff/:staffId           salary history of one staff member
 */

const NUM_FIELDS = ['baseSalary', 'workingDays', 'absentDays', 'lateDays', 'latesPerDay', 'bonus', 'allowance', 'advance', 'otherDeduction']

const staffInfo = (s) => ({
  _id: s._id,
  staffId: s.staffId,
  name: s.name,
  photo: s.photo,
  designation: s.designation,
  department: s.department && typeof s.department === 'object' ? s.department.name : '',
  status: s.status,
  salary: s.salary,
})

/** A sheet row: the saved payroll, or a draft from the staff member's current salary. */
function toRow(staff, saved, month) {
  const base = saved
    ? (typeof saved.toObject === 'function' ? saved.toObject() : saved)
    : {
        baseSalary: Number(staff.salary) || 0,
        workingDays: daysInMonth(month),
        absentDays: 0,
        lateDays: 0,
        latesPerDay: 3,
        bonus: 0,
        allowance: 0,
        advance: 0,
        otherDeduction: 0,
        note: '',
        status: 'Pending',
      }
  return {
    _id: saved?._id || null,
    payrollId: saved?.payrollId || null,
    saved: Boolean(saved),
    month,
    ...Object.fromEntries(NUM_FIELDS.map((k) => [k, Number(base[k]) || 0])),
    note: base.note || '',
    ...calcPayroll(base),
    status: base.status || 'Pending',
    paidAt: base.paidAt || null,
    accountName: base.accountName || '',
    paidBy: base.paidBy || '',
    expenseId: null,
    staff: staffInfo(staff),
  }
}

const readMonth = (v) => (MONTH_RE.test(String(v || '')) ? String(v) : bdMonth())

async function findStaff(id) {
  const v = String(id || '')
  return isId(v) ? Staff.findById(v).populate('department', 'name') : Staff.findOne({ staffId: v.toUpperCase() }).populate('department', 'name')
}

/** The "Salary" expense category (created the first time a salary is paid). */
async function salaryCategory() {
  const found = await ExpenseCategory.findOne({ name: 'Salary' }).collation({ locale: 'en', strength: 2 })
  if (found) return found
  return ExpenseCategory.create({ name: 'Salary', description: 'Staff salaries (Users & Employees › Salary Sheet)' })
}

/** Pay one row: post the Salary expense (Cash Flow out) and mark it Paid. */
async function payRow({ staff, month, account, date, note, by }) {
  let p = await Payroll.findOne({ staff: staff._id, month })
  if (p?.status === 'Paid') return { error: `${staff.name}'s salary for ${monthLabel(month)} is already paid`, status: 409 }
  if (!p) {
    const draft = toRow(staff, null, month)
    p = new Payroll({ staff: staff._id, month, ...Object.fromEntries(NUM_FIELDS.map((k) => [k, draft[k]])) })
    await p.save()
  }
  if (!(p.netPay > 0)) return { error: `${staff.name}: net pay is ৳0 — nothing to pay`, status: 400 }

  const category = await salaryCategory()
  const expense = await Expense.create({
    scope: 'umbc',
    category: category.name,
    categoryRef: category._id,
    title: `Salary · ${staff.name} (${staff.staffId}) · ${monthLabel(month)}`,
    amount: p.netPay,
    date,
    account: account._id,
    accountName: account.name,
    payee: staff.name,
    reference: p.payrollId,
    note: text(note, 300),
    by,
    payroll: p._id,
  })
  await syncExpenseLedger(expense)

  p.status = 'Paid'
  p.paidAt = date
  p.account = account._id
  p.accountName = account.name
  p.expense = expense._id
  p.paidBy = by
  await p.save()
  return { payroll: p, expense }
}

/** GET /api/admin/payroll */
export async function getSalarySheet(req, res, next) {
  try {
    const month = readMonth(req.query.month)
    const staffFilter = {}
    if (req.query.department) {
      const d = await findByIdOrCode(Department, 'departmentId', req.query.department)
      staffFilter.department = d ? d._id : null
    }
    const search = text(req.query.search, 60).toLowerCase()

    const [staffList, payrolls] = await Promise.all([
      Staff.find(staffFilter).populate('department', 'name').sort({ name: 1 }),
      Payroll.find({ month }).populate('expense', 'expenseId'),
    ])
    const byStaff = new Map(payrolls.map((p) => [String(p.staff), p]))

    // inactive staff / staff without a salary only show when they already have a row this month
    let rows = staffList
      .filter((s) => byStaff.has(String(s._id)) || (s.status !== 'Inactive' && s.salary > 0))
      .map((s) => {
        const saved = byStaff.get(String(s._id))
        const row = toRow(s, saved, month)
        row.expenseId = saved?.expense?.expenseId || null
        return row
      })

    const all = rows
    if (['Paid', 'Pending'].includes(req.query.status)) rows = rows.filter((r) => r.status === req.query.status)
    if (search) rows = rows.filter((r) => [r.staff.name, r.staff.staffId, r.staff.designation, r.staff.department].some((v) => String(v || '').toLowerCase().includes(search)))

    const sum = (k, list = all) => round2(list.reduce((t, r) => t + (Number(r[k]) || 0), 0))
    const paid = all.filter((r) => r.status === 'Paid')
    const byDept = new Map()
    for (const r of all) {
      const key = r.staff.department || 'No department'
      const d = byDept.get(key) || { department: key, staff: 0, net: 0, paid: 0 }
      d.staff += 1
      d.net += r.netPay
      if (r.status === 'Paid') d.paid += r.netPay
      byDept.set(key, d)
    }

    res.json({
      success: true,
      month,
      label: monthLabel(month),
      data: rows,
      summary: {
        staff: all.length,
        base: sum('baseSalary'),
        additions: sum('additions'),
        deductions: sum('deductions'),
        net: sum('netPay'),
        paid: sum('netPay', paid),
        paidCount: paid.length,
        pending: round2(sum('netPay') - sum('netPay', paid)),
        pendingCount: all.length - paid.length,
        byDepartment: [...byDept.values()].sort((a, b) => b.net - a.net),
      },
    })
  } catch (error) {
    next(error)
  }
}

/** PUT /api/admin/payroll/:staffId/:month */
export async function savePayrollRow(req, res, next) {
  try {
    const { month } = req.params
    if (!MONTH_RE.test(month)) return bad(res, 'Invalid month (use YYYY-MM)')
    const staff = await findStaff(req.params.staffId)
    if (!staff) return bad(res, 'Staff member not found', 404)

    let p = await Payroll.findOne({ staff: staff._id, month })
    if (p?.status === 'Paid') return bad(res, 'This salary is already paid. Undo the payment to edit it.', 409)
    if (!p) p = new Payroll({ staff: staff._id, month, baseSalary: staff.salary, workingDays: daysInMonth(month) })

    const body = req.body || {}
    const errors = {}
    for (const k of NUM_FIELDS) {
      if (body[k] === undefined) continue
      const v = Number(body[k])
      if (!Number.isFinite(v) || v < 0 || v > 10_000_000) errors[k] = 'Enter a valid number'
      else p[k] = round2(v)
    }
    if (p.workingDays < 1 || p.workingDays > 31) errors.workingDays = 'Working days must be 1–31'
    if (p.absentDays > p.workingDays) errors.absentDays = "Absent days can't be more than working days"
    if (p.latesPerDay < 1) errors.latesPerDay = 'At least 1'
    if (Object.keys(errors).length) return bad(res, Object.values(errors)[0], 400, errors)
    if (body.note !== undefined) p.note = text(body.note, 300)
    await p.save()

    // optionally make a new base salary the staff member's salary from now on
    if ((body.updateStaffSalary === true || body.updateStaffSalary === 'true') && p.baseSalary !== staff.salary) {
      staff.salary = p.baseSalary
      await staff.save()
    }
    res.json({ success: true, message: `${staff.name} · ${monthLabel(month)} saved`, data: toRow(staff, p, month) })
  } catch (error) {
    next(error)
  }
}

async function readPayment(body) {
  const account = await findAccount(body.account ?? body.accountId)
  if (!account) return { error: 'Choose the account the salary is paid from' }
  if (account.status && account.status !== 'Active') return { error: `Account "${account.name}" is inactive` }
  const parsed = parseEntryDate(body.date)
  if (parsed.error) return { error: parsed.error }
  return { account, date: parsed.date }
}

/** POST /api/admin/payroll/:staffId/:month/pay */
export async function paySalary(req, res, next) {
  try {
    const { month } = req.params
    if (!MONTH_RE.test(month)) return bad(res, 'Invalid month (use YYYY-MM)')
    const staff = await findStaff(req.params.staffId)
    if (!staff) return bad(res, 'Staff member not found', 404)
    const pay = await readPayment(req.body || {})
    if (pay.error) return bad(res, pay.error)

    const r = await payRow({ staff, month, ...pay, note: req.body?.note, by: req.staff?.name || 'Super Admin' })
    if (r.error) return bad(res, r.error, r.status)
    res.json({
      success: true,
      message: `Salary paid: ৳${r.payroll.netPay.toLocaleString()} to ${staff.name} from ${pay.account.name} (${r.expense.expenseId})`,
      data: { ...toRow(staff, r.payroll, month), expenseId: r.expense.expenseId },
    })
  } catch (error) {
    next(error)
  }
}

/** POST /api/admin/payroll/pay-all */
export async function payAllSalaries(req, res, next) {
  try {
    const month = String(req.body?.month || '')
    if (!MONTH_RE.test(month)) return bad(res, 'Invalid month (use YYYY-MM)')
    const pay = await readPayment(req.body || {})
    if (pay.error) return bad(res, pay.error)

    const ids = Array.isArray(req.body?.staffIds) ? req.body.staffIds.filter(isId) : null
    const paidIds = new Set((await Payroll.find({ month, status: 'Paid' }).select('staff').lean()).map((p) => String(p.staff)))
    const staffList = await Staff.find({ status: { $ne: 'Inactive' }, salary: { $gt: 0 }, ...(ids ? { _id: { $in: ids } } : {}) }).populate('department', 'name')
    const todo = staffList.filter((s) => !paidIds.has(String(s._id)))
    if (!todo.length) return bad(res, `Every salary for ${monthLabel(month)} is already paid`, 409)

    let total = 0
    const paid = []
    const skipped = []
    for (const staff of todo) {
      const r = await payRow({ staff, month, ...pay, by: req.staff?.name || 'Super Admin' })
      if (r.error) skipped.push({ staffId: staff.staffId, name: staff.name, reason: r.error })
      else {
        total += r.payroll.netPay
        paid.push({ staffId: staff.staffId, name: staff.name, netPay: r.payroll.netPay, expenseId: r.expense.expenseId })
      }
    }
    res.json({
      success: true,
      message: `${paid.length} salar${paid.length === 1 ? 'y' : 'ies'} paid — ৳${round2(total).toLocaleString()} from ${pay.account.name}${skipped.length ? ` · ${skipped.length} skipped` : ''}`,
      data: { paid, skipped, total: round2(total) },
    })
  } catch (error) {
    next(error)
  }
}

/** POST /api/admin/payroll/:staffId/:month/undo */
export async function undoSalaryPayment(req, res, next) {
  try {
    const staff = await findStaff(req.params.staffId)
    if (!staff) return bad(res, 'Staff member not found', 404)
    const p = await Payroll.findOne({ staff: staff._id, month: req.params.month })
    if (!p || p.status !== 'Paid') return bad(res, 'This salary is not paid')

    if (p.expense) {
      await removeRef('expense', p.expense)
      await Expense.deleteOne({ _id: p.expense })
    }
    const amount = p.netPay
    const from = p.accountName
    p.status = 'Pending'
    p.paidAt = null
    p.account = null
    p.accountName = ''
    p.expense = null
    p.paidBy = ''
    await p.save()
    res.json({
      success: true,
      message: `Payment undone — ৳${amount.toLocaleString()} returned to ${from || 'the account'}`,
      data: toRow(staff, p, p.month),
    })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/admin/payroll/:staffId/:month */
export async function resetPayrollRow(req, res, next) {
  try {
    const staff = await findStaff(req.params.staffId)
    if (!staff) return bad(res, 'Staff member not found', 404)
    const p = await Payroll.findOne({ staff: staff._id, month: req.params.month })
    if (p?.status === 'Paid') return bad(res, "A paid salary can't be reset. Undo the payment first.", 409)
    if (p) await p.deleteOne()
    res.json({ success: true, message: `${staff.name} reset to the current salary`, data: toRow(staff, null, readMonth(req.params.month)) })
  } catch (error) {
    next(error)
  }
}

/** GET /api/admin/payroll/staff/:staffId */
export async function getStaffSalaryHistory(req, res, next) {
  try {
    const staff = await findStaff(req.params.staffId)
    if (!staff) return bad(res, 'Staff member not found', 404)
    const rows = await Payroll.find({ staff: staff._id }).sort({ month: -1 }).populate('expense', 'expenseId').lean()
    const data = rows.map((p) => ({ ...toRow(staff, p, p.month), expenseId: p.expense?.expenseId || null }))
    const paid = data.filter((r) => r.status === 'Paid')
    res.json({
      success: true,
      staff: staffInfo(staff),
      data,
      summary: { months: data.length, paidMonths: paid.length, totalPaid: round2(paid.reduce((s, r) => s + r.netPay, 0)) },
    })
  } catch (error) {
    next(error)
  }
}
