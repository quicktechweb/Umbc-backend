import mongoose from 'mongoose'
import Expense from '../models/Expense.js'
import ExpenseCategory from '../models/ExpenseCategory.js'
import { buildPaginationMeta, escapeRegex, getPagination } from '../utils/pagination.js'
import { bdToday, dateRange } from './adminOrderController.js'
import { parseEntryDate } from './supplierController.js'
import { findAccount, removeRef, round2, syncExpenseLedger } from '../services/accountLedger.js'
import { MAX_AMOUNT } from '../config/accountOptions.js'

/**
 * Accounts › Add Expense / Expense List / Expense Categories (head-office expenses, scope 'umbc').
 * Every expense is paid from a payment account and posted to Cash Flow as money out.
 */

const text = (v, max = 200) => String(v ?? '').trim().slice(0, max)
const bad = (res, message, status = 400) => res.status(status).json({ success: false, message })
const SCOPE = { scope: 'umbc' }

const monthRange = (offset = 0) => {
  const [y, m] = bdToday().split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 + offset, 1))
  const last = new Date(Date.UTC(y, m + offset, 0))
  const ymd = (d) => d.toISOString().slice(0, 10)
  return dateRange(ymd(first), ymd(last))
}

async function findCategory(ref) {
  const value = text(ref, 80)
  if (!value) return null
  if (mongoose.isValidObjectId(value)) {
    const byId = await ExpenseCategory.findById(value)
    if (byId) return byId
  }
  if (/^ECAT-\d+$/i.test(value)) return ExpenseCategory.findOne({ categoryId: value.toUpperCase() })
  return ExpenseCategory.findOne({ name: value }).collation({ locale: 'en', strength: 2 })
}

/* ───────────────────────── categories ───────────────────────── */

const toCategoryResponse = (c, stats = {}) => {
  const month = round2(stats.monthTotal)
  return {
    _id: c._id,
    categoryId: c.categoryId,
    name: c.name,
    description: c.description || '',
    monthlyBudget: round2(c.monthlyBudget),
    status: c.status,
    expenseCount: stats.count || 0,
    totalSpent: round2(stats.total),
    thisMonth: month,
    budgetUsed: c.monthlyBudget > 0 ? Math.round((month / c.monthlyBudget) * 100) : null,
    lastExpenseAt: stats.last || null,
    createdAt: c.createdAt,
  }
}

/** GET /api/accounts/expense-categories?status&search — with spending stats. */
export async function getExpenseCategories(req, res, next) {
  try {
    const filter = {}
    if (['Active', 'Inactive'].includes(req.query.status)) filter.status = req.query.status
    const search = text(req.query.search, 80)
    if (search) filter.name = new RegExp(escapeRegex(search), 'i')
    const month = monthRange(0)
    const [categories, stats] = await Promise.all([
      ExpenseCategory.find(filter).sort({ name: 1 }).collation({ locale: 'en' }).lean(),
      Expense.aggregate([
        { $match: { ...SCOPE, categoryRef: { $ne: null } } },
        {
          $group: {
            _id: '$categoryRef',
            count: { $sum: 1 },
            total: { $sum: '$amount' },
            monthTotal: { $sum: { $cond: [{ $and: [{ $gte: ['$date', month.$gte] }, { $lte: ['$date', month.$lte] }] }, '$amount', 0] } },
            last: { $max: '$date' },
          },
        },
      ]),
    ])
    const byId = new Map(stats.map((s) => [String(s._id), s]))
    const data = categories.map((c) => toCategoryResponse(c, byId.get(String(c._id))))
    res.json({
      success: true,
      data,
      summary: {
        categories: data.length,
        active: data.filter((c) => c.status === 'Active').length,
        thisMonth: round2(data.reduce((s, c) => s + c.thisMonth, 0)),
        overBudget: data.filter((c) => c.budgetUsed !== null && c.budgetUsed > 100).length,
      },
    })
  } catch (error) {
    next(error)
  }
}

function readCategory(body, existing) {
  const name = text(body.name ?? existing?.name, 80).replace(/\s+/g, ' ')
  if (!name) return { error: 'Category name is required' }
  const budget = Number(body.monthlyBudget ?? existing?.monthlyBudget ?? 0)
  if (!Number.isFinite(budget) || budget < 0 || budget > MAX_AMOUNT) return { error: 'Monthly budget must be 0 or more' }
  const status = body.status ?? existing?.status ?? 'Active'
  if (!['Active', 'Inactive'].includes(status)) return { error: 'Status must be Active or Inactive' }
  return { doc: { name, description: text(body.description ?? existing?.description, 300), monthlyBudget: round2(budget), status } }
}

const categoryTaken = (name, exceptId) =>
  ExpenseCategory.findOne({ name, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).collation({ locale: 'en', strength: 2 })

/** POST /api/accounts/expense-categories */
export async function createExpenseCategory(req, res, next) {
  try {
    const { doc, error } = readCategory(req.body || {})
    if (error) return bad(res, error)
    if (await categoryTaken(doc.name)) return bad(res, `Category "${doc.name}" already exists`, 409)
    const category = await ExpenseCategory.create(doc)
    res.status(201).json({ success: true, message: `Category ${category.name} added`, data: toCategoryResponse(category.toObject()) })
  } catch (error) {
    next(error)
  }
}

/** PUT /api/accounts/expense-categories/:id — a rename is applied to its expenses too. */
export async function updateExpenseCategory(req, res, next) {
  try {
    const category = await findCategory(req.params.id)
    if (!category) return bad(res, 'Category not found', 404)
    const { doc, error } = readCategory(req.body || {}, category)
    if (error) return bad(res, error)
    if (await categoryTaken(doc.name, category._id)) return bad(res, `Category "${doc.name}" already exists`, 409)
    const renamed = doc.name !== category.name
    category.set(doc)
    await category.save()
    if (renamed) {
      const expenses = await Expense.find({ categoryRef: category._id })
      for (const e of expenses) {
        e.category = category.name
        await e.save()
        await syncExpenseLedger(e)
      }
    }
    res.json({ success: true, message: 'Category updated', data: toCategoryResponse(category.toObject()) })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/accounts/expense-categories/:id — only when no expense uses it. */
export async function deleteExpenseCategory(req, res, next) {
  try {
    const category = await findCategory(req.params.id)
    if (!category) return bad(res, 'Category not found', 404)
    const used = await Expense.countDocuments({ categoryRef: category._id })
    if (used > 0) return bad(res, `${used} expense(s) use "${category.name}". Set it Inactive instead.`, 409)
    await category.deleteOne()
    res.json({ success: true, message: `Category ${category.name} deleted` })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── expenses ───────────────────────── */

const toExpenseResponse = (e) => ({
  _id: e._id,
  expenseId: e.expenseId,
  date: e.date,
  title: e.title,
  category: e.category,
  categoryRef: e.categoryRef,
  amount: round2(e.amount),
  account: e.account,
  accountName: e.accountName,
  payee: e.payee || '',
  reference: e.reference || '',
  note: e.note || '',
  by: e.by,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
})

async function expenseFilter(q) {
  const filter = { ...SCOPE }
  const range = dateRange(q.from, q.to)
  if (range) filter.date = range
  if (q.category) {
    const c = await findCategory(q.category)
    filter.categoryRef = c ? c._id : null
  }
  if (q.account) {
    const a = await findAccount(q.account)
    filter.account = a ? a._id : null
  }
  const search = text(q.search, 100)
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i')
    filter.$or = [{ title: rx }, { expenseId: rx }, { payee: rx }, { reference: rx }, { note: rx }, { category: rx }]
  }
  const min = Number(q.minAmount)
  const max = Number(q.maxAmount)
  if (q.minAmount !== undefined && q.minAmount !== '' && Number.isFinite(min)) filter.amount = { ...filter.amount, $gte: min }
  if (q.maxAmount !== undefined && q.maxAmount !== '' && Number.isFinite(max)) filter.amount = { ...filter.amount, $lte: max }
  return filter
}

const EXPENSE_SORTS = {
  date_desc: { date: -1, createdAt: -1 },
  date_asc: { date: 1, createdAt: 1 },
  amount_desc: { amount: -1, date: -1 },
  amount_asc: { amount: 1, date: -1 },
}

/** GET /api/accounts/expenses?from&to&category&account&search&minAmount&maxAmount&sort&page&limit */
export async function getAccountExpenses(req, res, next) {
  try {
    const { page, limit, skip } = getPagination(req.query, { defaultLimit: 20 })
    const filter = await expenseFilter(req.query)
    const sort = EXPENSE_SORTS[req.query.sort] || EXPENSE_SORTS.date_desc
    const [rows, totalItems, totals, byCategory, byAccount] = await Promise.all([
      Expense.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      Expense.countDocuments(filter),
      Expense.aggregate([
        { $match: filter },
        { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 }, max: { $max: '$amount' }, first: { $min: '$date' }, last: { $max: '$date' } } },
      ]),
      Expense.aggregate([{ $match: filter }, { $group: { _id: '$category', total: { $sum: '$amount' }, count: { $sum: 1 } } }, { $sort: { total: -1 } }]),
      Expense.aggregate([{ $match: filter }, { $group: { _id: '$accountName', total: { $sum: '$amount' }, count: { $sum: 1 } } }, { $sort: { total: -1 } }]),
    ])
    const t = totals[0] || { total: 0, count: 0, max: 0 }
    // days in the period (for "per day"): chosen range, else first → last expense
    const from = req.query.from || (t.first ? t.first.toISOString().slice(0, 10) : null)
    const to = req.query.to || (t.last ? t.last.toISOString().slice(0, 10) : null)
    const days = from && to ? Math.max(1, Math.round((new Date(to) - new Date(from)) / 86400000) + 1) : 1
    res.json({
      success: true,
      data: rows.map(toExpenseResponse),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      summary: {
        total: round2(t.total),
        count: t.count,
        average: t.count ? round2(t.total / t.count) : 0,
        largest: round2(t.max),
        perDay: round2(t.total / days),
        byCategory: byCategory.map((c) => ({
          category: c._id,
          total: round2(c.total),
          count: c.count,
          share: t.total ? Math.round((c.total / t.total) * 1000) / 10 : 0,
        })),
        byAccount: byAccount.map((a) => ({ account: a._id || '—', total: round2(a.total), count: a.count })),
      },
    })
  } catch (error) {
    next(error)
  }
}

const findExpense = (id) => {
  const value = text(id, 40)
  return Expense.findOne({ ...SCOPE, ...(mongoose.isValidObjectId(value) ? { _id: value } : { expenseId: value.toUpperCase() }) })
}

/** GET /api/accounts/expenses/:id */
export async function getAccountExpense(req, res, next) {
  try {
    const expense = await findExpense(req.params.id)
    if (!expense) return bad(res, 'Expense not found', 404)
    res.json({ success: true, data: toExpenseResponse(expense.toObject()) })
  } catch (error) {
    next(error)
  }
}

async function readExpense(body, existing) {
  const title = text(body.title ?? existing?.title, 150)
  if (!title) return { error: 'Expense title is required' }
  const amount = round2(body.amount ?? existing?.amount)
  if (!(amount > 0) || amount > MAX_AMOUNT) return { error: 'Amount must be greater than 0' }

  const category = await findCategory(body.category ?? body.categoryId ?? existing?.categoryRef)
  if (!category) return { error: 'Choose an expense category' }
  if (category.status !== 'Active' && String(category._id) !== String(existing?.categoryRef)) {
    return { error: `Category "${category.name}" is inactive` }
  }
  const account = await findAccount(body.account ?? body.accountId ?? existing?.account)
  if (!account) return { error: 'Choose the account the money was paid from' }
  if (account.status !== 'Active' && String(account._id) !== String(existing?.account)) {
    return { error: `Account "${account.name}" is inactive` }
  }
  let date = existing?.date || new Date()
  if (body.date !== undefined) {
    const parsed = parseEntryDate(body.date)
    if (parsed.error) return { error: parsed.error }
    date = parsed.date
  }
  return {
    doc: {
      title,
      amount,
      category: category.name,
      categoryRef: category._id,
      account: account._id,
      accountName: account.name,
      date,
      payee: text(body.payee ?? existing?.payee, 100),
      reference: text(body.reference ?? existing?.reference, 80),
      note: text(body.note ?? existing?.note, 500),
    },
  }
}

/** POST /api/accounts/expenses  { title, category, amount, account, date?, payee?, reference?, note? } */
export async function createAccountExpense(req, res, next) {
  try {
    const { doc, error } = await readExpense(req.body || {})
    if (error) return bad(res, error)
    const expense = await Expense.create({ ...doc, scope: 'umbc', by: text(req.body.by, 60) || 'Super Admin' })
    await syncExpenseLedger(expense)
    res.status(201).json({
      success: true,
      message: `Expense ${expense.expenseId} saved — ৳${expense.amount.toLocaleString()} paid from ${expense.accountName}`,
      data: toExpenseResponse(expense.toObject()),
    })
  } catch (error) {
    next(error)
  }
}

/** PUT /api/accounts/expenses/:id — the Cash Flow row is updated too. */
export async function updateAccountExpense(req, res, next) {
  try {
    const expense = await findExpense(req.params.id)
    if (!expense) return bad(res, 'Expense not found', 404)
    if (expense.payroll) return bad(res, 'This is a salary payment — change it from Users & Employees › Salary Sheet (Undo payment).', 409)
    const { doc, error } = await readExpense(req.body || {}, expense)
    if (error) return bad(res, error)
    expense.set(doc)
    await expense.save()
    await syncExpenseLedger(expense)
    res.json({ success: true, message: `Expense ${expense.expenseId} updated`, data: toExpenseResponse(expense.toObject()) })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/accounts/expenses/:id — the money goes back to its account. */
export async function deleteAccountExpense(req, res, next) {
  try {
    const expense = await findExpense(req.params.id)
    if (!expense) return bad(res, 'Expense not found', 404)
    if (expense.payroll) return bad(res, 'This is a salary payment — undo it from Users & Employees › Salary Sheet.', 409)
    await removeRef('expense', expense._id)
    await expense.deleteOne()
    res.json({ success: true, message: `Expense ${expense.expenseId} deleted — ৳${expense.amount.toLocaleString()} returned to ${expense.accountName}` })
  } catch (error) {
    next(error)
  }
}
