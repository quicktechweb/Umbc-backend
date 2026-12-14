import mongoose from 'mongoose'
import PaymentAccount, { channelOf } from '../models/PaymentAccount.js'
import Transaction from '../models/Transaction.js'
import Expense from '../models/Expense.js'
import ExpenseCategory from '../models/ExpenseCategory.js'
import { SupplierPayment } from '../models/Purchase.js'
import { buildPaginationMeta, escapeRegex, getPagination } from '../utils/pagination.js'
import { dateRange } from './adminOrderController.js'
import { parseEntryDate } from './supplierController.js'
import {
  ensureDefaultAccounts,
  findAccount,
  recomputeBalances,
  removeRef,
  round2,
  syncRef,
} from '../services/accountLedger.js'
import { ACCOUNT_TYPES, MAX_AMOUNT, MOBILE_PROVIDERS, TXN_CATEGORIES } from '../config/accountOptions.js'
import { PAYMENT_METHODS } from '../config/orderOptions.js'

const text = (v, max = 200) => String(v ?? '').trim().slice(0, max)
const bad = (res, message, status = 400) => res.status(status).json({ success: false, message })

/* ───────────────────────── responses ───────────────────────── */

export const toAccountResponse = (a) => ({
  _id: a._id,
  accountId: a.accountId,
  name: a.name,
  type: a.type,
  provider: a.provider || '',
  channel: channelOf(a),
  accountNumber: a.accountNumber || '',
  accountHolder: a.accountHolder || '',
  bankName: a.bankName || '',
  branchName: a.branchName || '',
  openingBalance: round2(a.openingBalance),
  openingDate: a.openingDate,
  balance: round2(a.balance),
  totalIn: round2(a.totalIn),
  totalOut: round2(a.totalOut),
  transactionCount: a.transactionCount || 0,
  lastTransactionAt: a.lastTransactionAt,
  isDefault: Boolean(a.isDefault),
  status: a.status,
  note: a.note || '',
  createdAt: a.createdAt,
})

export const toTxnResponse = (t) => ({
  _id: t._id,
  txnId: t.txnId,
  date: t.date,
  account: t.account,
  accountName: t.accountName,
  direction: t.direction,
  amount: round2(t.amount),
  category: t.category,
  categoryLabel: TXN_CATEGORIES[t.category] || t.category,
  label: t.label,
  refType: t.refType,
  refId: t.refId,
  refNo: t.refNo,
  party: t.party,
  details: t.details,
  by: t.by,
  // only transfers, adjustments and other income are entered here — the rest are deleted at their source
  deletable: ['transfer', 'adjustment', 'income'].includes(t.refType),
  createdAt: t.createdAt,
})

/* ───────────────────────── options ───────────────────────── */

/** GET /api/accounts/options — dropdown data for every Accounts form. */
export async function getAccountOptions(req, res, next) {
  try {
    await ensureDefaultAccounts()
    const [accounts, categories] = await Promise.all([
      PaymentAccount.find({ status: 'Active' }).sort({ isDefault: -1, createdAt: 1 }).lean(),
      ExpenseCategory.find({ status: 'Active' }).sort({ name: 1 }).collation({ locale: 'en' }).lean(),
    ])
    res.json({
      success: true,
      data: {
        accounts: accounts.map(toAccountResponse),
        expenseCategories: categories.map((c) => ({ _id: c._id, categoryId: c.categoryId, name: c.name })),
        accountTypes: ACCOUNT_TYPES,
        mobileProviders: MOBILE_PROVIDERS,
        txnCategories: Object.entries(TXN_CATEGORIES).map(([key, label]) => ({ key, label })),
        paymentMethods: Object.values(PAYMENT_METHODS).map((m) => ({ key: m.key, label: m.label })),
      },
    })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── payment accounts ───────────────────────── */

/** GET /api/accounts/payment-accounts?status=Active|Inactive&type= */
export async function getPaymentAccounts(req, res, next) {
  try {
    await ensureDefaultAccounts()
    await recomputeBalances()
    const filter = {}
    if (['Active', 'Inactive'].includes(req.query.status)) filter.status = req.query.status
    if (ACCOUNT_TYPES.includes(req.query.type)) filter.type = req.query.type
    const rank = (a) => (a.status === 'Active' ? 0 : 10) + ACCOUNT_TYPES.indexOf(a.type)
    const accounts = (await PaymentAccount.find(filter).sort({ isDefault: -1, createdAt: 1 }).lean()).sort((x, y) => rank(x) - rank(y))
    const active = accounts.filter((a) => a.status === 'Active')
    const byType = Object.fromEntries(
      ACCOUNT_TYPES.map((t) => [t, round2(active.filter((a) => a.type === t).reduce((s, a) => s + a.balance, 0))]),
    )
    res.json({
      success: true,
      data: accounts.map(toAccountResponse),
      summary: {
        accounts: accounts.length,
        active: active.length,
        totalBalance: round2(active.reduce((s, a) => s + a.balance, 0)),
        byType,
        negative: active.filter((a) => a.balance < 0).length,
      },
    })
  } catch (error) {
    next(error)
  }
}

function readAccountBody(body, existing = null) {
  const name = text(body.name ?? existing?.name, 80)
  if (!name) return { error: 'Account name is required' }
  const type = body.type ?? existing?.type
  if (!ACCOUNT_TYPES.includes(type)) return { error: `Type must be one of: ${ACCOUNT_TYPES.join(', ')}` }
  const provider = type === 'Mobile Banking' ? text(body.provider ?? existing?.provider, 20) : ''
  if (type === 'Mobile Banking' && !MOBILE_PROVIDERS.includes(provider)) {
    return { error: `Choose the mobile banking provider (${MOBILE_PROVIDERS.join(', ')})` }
  }
  const opening = body.openingBalance ?? existing?.openingBalance ?? 0
  const openingBalance = round2(opening)
  if (!Number.isFinite(Number(opening)) || Math.abs(openingBalance) > MAX_AMOUNT) return { error: 'Opening balance is not valid' }
  const status = body.status ?? existing?.status ?? 'Active'
  if (!['Active', 'Inactive'].includes(status)) return { error: 'Status must be Active or Inactive' }
  let openingDate = existing?.openingDate || new Date()
  if (body.openingDate) {
    const { date, error } = parseEntryDate(body.openingDate)
    if (error) return { error }
    openingDate = date
  }
  return {
    doc: {
      name,
      type,
      provider,
      accountNumber: text(body.accountNumber ?? existing?.accountNumber, 40),
      accountHolder: text(body.accountHolder ?? existing?.accountHolder, 80),
      bankName: type === 'Bank' ? text(body.bankName ?? existing?.bankName, 80) : '',
      branchName: type === 'Bank' ? text(body.branchName ?? existing?.branchName, 80) : '',
      openingBalance,
      openingDate,
      status,
      isDefault: status === 'Active' && Boolean(body.isDefault ?? existing?.isDefault),
      note: text(body.note ?? existing?.note, 300),
    },
  }
}

const nameTaken = (name, exceptId) =>
  PaymentAccount.findOne({ name, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).collation({ locale: 'en', strength: 2 })

/** Only one default per channel (Cash / bKash / Nagad / Bank …). */
async function keepSingleDefault(account) {
  if (!account.isDefault) return
  const others = await PaymentAccount.find({ _id: { $ne: account._id }, isDefault: true })
  for (const o of others) {
    if (channelOf(o) === channelOf(account)) {
      o.isDefault = false
      await o.save()
    }
  }
}

/** POST /api/accounts/payment-accounts */
export async function createPaymentAccount(req, res, next) {
  try {
    const { doc, error } = readAccountBody(req.body || {})
    if (error) return bad(res, error)
    if (await nameTaken(doc.name)) return bad(res, `An account named "${doc.name}" already exists`, 409)
    const account = await PaymentAccount.create({ ...doc, balance: doc.openingBalance })
    await keepSingleDefault(account)
    await recomputeBalances([account._id])
    const fresh = await PaymentAccount.findById(account._id).lean()
    res.status(201).json({ success: true, message: `Account ${fresh.name} created`, data: toAccountResponse(fresh) })
  } catch (error) {
    next(error)
  }
}

/** PUT /api/accounts/payment-accounts/:id — balance is never typed in (use /adjust). */
export async function updatePaymentAccount(req, res, next) {
  try {
    const account = await findAccount(req.params.id)
    if (!account) return bad(res, 'Account not found', 404)
    const { doc, error } = readAccountBody(req.body || {}, account)
    if (error) return bad(res, error)
    if (await nameTaken(doc.name, account._id)) return bad(res, `An account named "${doc.name}" already exists`, 409)
    if (account.transactionCount > 0 && (doc.type !== account.type || doc.provider !== account.provider)) {
      return bad(res, 'This account already has transactions — its type cannot change. Create a new account instead.', 409)
    }
    const renamed = doc.name !== account.name
    account.set(doc)
    await account.save()
    await keepSingleDefault(account)
    if (renamed) {
      // keep the name shown on history in step
      await Promise.all([
        Transaction.updateMany({ account: account._id }, { $set: { accountName: account.name } }),
        Expense.updateMany({ account: account._id }, { $set: { accountName: account.name } }),
        SupplierPayment.updateMany({ accountRef: account._id }, { $set: { account: account.name } }),
      ])
    }
    await recomputeBalances([account._id])
    const fresh = await PaymentAccount.findById(account._id).lean()
    res.json({ success: true, message: 'Account updated', data: toAccountResponse(fresh) })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/accounts/payment-accounts/:id — only accounts with no history. */
export async function deletePaymentAccount(req, res, next) {
  try {
    const account = await findAccount(req.params.id)
    if (!account) return bad(res, 'Account not found', 404)
    const [txns, expenses, payments] = await Promise.all([
      Transaction.countDocuments({ account: account._id }),
      Expense.countDocuments({ account: account._id }),
      SupplierPayment.countDocuments({ accountRef: account._id }),
    ])
    const used = txns + expenses + payments
    if (used > 0) {
      return bad(res, `${account.name} has ${txns} transaction(s). Set it Inactive instead, so the cash flow history stays correct.`, 409)
    }
    await account.deleteOne()
    res.json({ success: true, message: `Account ${account.name} deleted` })
  } catch (error) {
    next(error)
  }
}

/** POST /api/accounts/transfer  { from, to, amount, date?, note?, reference? } */
export async function transferFunds(req, res, next) {
  try {
    const [from, to] = await Promise.all([findAccount(req.body.from), findAccount(req.body.to)])
    if (!from || !to) return bad(res, 'Choose both accounts', 404)
    if (String(from._id) === String(to._id)) return bad(res, 'Choose two different accounts')
    if (from.status !== 'Active' || to.status !== 'Active') return bad(res, 'Both accounts must be Active')
    const amount = round2(req.body.amount)
    if (!(amount > 0) || amount > MAX_AMOUNT) return bad(res, 'Amount must be greater than 0')
    const { date, error } = parseEntryDate(req.body.date)
    if (error) return bad(res, error)

    await recomputeBalances([from._id])
    const fresh = await PaymentAccount.findById(from._id).lean()
    if (fresh.balance < amount) {
      return bad(res, `Not enough money in ${from.name}. Available: ৳${round2(fresh.balance).toLocaleString()}`)
    }

    const refId = new mongoose.Types.ObjectId()
    const note = text(req.body.note, 200)
    const reference = text(req.body.reference, 60)
    const details = `${from.name} → ${to.name}${note ? ` · ${note}` : ''}`
    await syncRef('transfer', refId, [
      { key: 'out', account: from, direction: 'out', amount, category: 'transfer', label: 'Transfer out', refNo: reference, party: to.name, details, date },
      { key: 'in', account: to, direction: 'in', amount, category: 'transfer', label: 'Transfer in', refNo: reference, party: from.name, details, date },
    ])
    const [a, b] = await Promise.all([PaymentAccount.findById(from._id).lean(), PaymentAccount.findById(to._id).lean()])
    res.status(201).json({
      success: true,
      message: `Transferred ৳${amount.toLocaleString()} from ${from.name} to ${to.name}`,
      data: { from: toAccountResponse(a), to: toAccountResponse(b), refId },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * POST /api/accounts/payment-accounts/:id/adjust  { newBalance, note, date? }
 * Corrects the balance to what is really in the account — recorded as a ledger row
 * ("Balance Adjustment") so the history stays auditable.
 */
export async function adjustBalance(req, res, next) {
  try {
    const account = await findAccount(req.params.id)
    if (!account) return bad(res, 'Account not found', 404)
    const target = Number(req.body.newBalance)
    if (req.body.newBalance === '' || !Number.isFinite(target) || Math.abs(target) > MAX_AMOUNT) {
      return bad(res, 'Enter the real balance of the account')
    }
    const note = text(req.body.note, 200)
    if (!note) return bad(res, 'Write why the balance is being corrected')
    const { date, error } = parseEntryDate(req.body.date)
    if (error) return bad(res, error)

    await recomputeBalances([account._id])
    const current = (await PaymentAccount.findById(account._id).lean()).balance
    const diff = round2(target - current)
    if (diff === 0) return bad(res, `Balance is already ৳${round2(current).toLocaleString()}`)

    await syncRef('adjustment', new mongoose.Types.ObjectId(), [
      {
        account,
        direction: diff > 0 ? 'in' : 'out',
        amount: Math.abs(diff),
        category: 'adjustment',
        label: diff > 0 ? 'Balance adjustment (+)' : 'Balance adjustment (−)',
        details: `${note} · ৳${round2(current).toLocaleString()} → ৳${round2(target).toLocaleString()}`,
        date,
      },
    ])
    const fresh = await PaymentAccount.findById(account._id).lean()
    res.status(201).json({ success: true, message: `${account.name} balance corrected to ৳${round2(target).toLocaleString()}`, data: toAccountResponse(fresh) })
  } catch (error) {
    next(error)
  }
}

/**
 * POST /api/accounts/income  { account, amount, title, date?, party?, reference? }
 * Money received that is not an order payment (interest, scrap sale, owner investment …).
 */
export async function addOtherIncome(req, res, next) {
  try {
    const account = await findAccount(req.body.account)
    if (!account || account.status !== 'Active') return bad(res, 'Choose an active account')
    const amount = round2(req.body.amount)
    if (!(amount > 0) || amount > MAX_AMOUNT) return bad(res, 'Amount must be greater than 0')
    const title = text(req.body.title, 120)
    if (!title) return bad(res, 'Write what the money is for')
    const { date, error } = parseEntryDate(req.body.date)
    if (error) return bad(res, error)
    await syncRef('income', new mongoose.Types.ObjectId(), [
      {
        account,
        direction: 'in',
        amount,
        category: 'other_income',
        label: 'Other income',
        refNo: text(req.body.reference, 60),
        party: text(req.body.party, 80),
        details: title,
        date,
      },
    ])
    res.status(201).json({ success: true, message: `৳${amount.toLocaleString()} received into ${account.name}` })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── Cash Flow (ledger) ───────────────────────── */

function txnFilter(q, accountIds) {
  const filter = {}
  if (accountIds) filter.account = { $in: accountIds }
  if (['in', 'out'].includes(q.direction)) filter.direction = q.direction
  if (TXN_CATEGORIES[q.category]) filter.category = q.category
  const search = text(q.search, 100)
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i')
    filter.$or = [{ txnId: rx }, { refNo: rx }, { party: rx }, { details: rx }, { label: rx }, { accountName: rx }]
  }
  return filter
}

const netGroup = {
  $group: {
    _id: null,
    in: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, '$amount', 0] } },
    out: { $sum: { $cond: [{ $eq: ['$direction', 'out'] }, '$amount', 0] } },
    count: { $sum: 1 },
  },
}

/**
 * GET /api/accounts/transactions
 *   ?from&to&account=ACC-1001&direction=in|out&category&search&page&limit
 * Newest first. Summary: opening → in → out → closing of the chosen account(s) for the period.
 * `balance` (running balance after each row) is given when only account/date filters are used.
 */
export async function getTransactions(req, res, next) {
  try {
    const { page, limit, skip } = getPagination(req.query, { defaultLimit: 25 })
    let accounts
    if (req.query.account) {
      const acc = await findAccount(req.query.account)
      if (!acc) return bad(res, 'Account not found', 404)
      accounts = [acc.toObject()]
    } else {
      accounts = await PaymentAccount.find({}).lean()
    }
    const ids = accounts.map((a) => a._id)
    const range = dateRange(req.query.from, req.query.to)
    const base = txnFilter(req.query, ids)
    const filter = range ? { ...base, date: range } : base
    const sort = { date: -1, createdAt: -1, _id: -1 }

    const accountOnly = { account: { $in: ids } }
    const [rows, totalItems, period, before, byCategory, byAccount] = await Promise.all([
      Transaction.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      Transaction.countDocuments(filter),
      Transaction.aggregate([{ $match: range ? { ...accountOnly, date: range } : accountOnly }, netGroup]),
      range?.$gte ? Transaction.aggregate([{ $match: { ...accountOnly, date: { $lt: range.$gte } } }, netGroup]) : [],
      Transaction.aggregate([
        { $match: filter },
        { $group: { _id: { category: '$category', direction: '$direction' }, amount: { $sum: '$amount' }, count: { $sum: 1 } } },
        { $sort: { amount: -1 } },
      ]),
      Transaction.aggregate([
        { $match: filter },
        {
          $group: {
            _id: '$account',
            in: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, '$amount', 0] } },
            out: { $sum: { $cond: [{ $eq: ['$direction', 'out'] }, '$amount', 0] } },
          },
        },
      ]),
    ])

    const openingBalances = accounts.reduce((s, a) => s + (Number(a.openingBalance) || 0), 0)
    const b = before[0] || { in: 0, out: 0 }
    const p = period[0] || { in: 0, out: 0, count: 0 }
    const opening = round2(openingBalances + b.in - b.out)
    const closing = round2(opening + p.in - p.out)

    // running balance (only meaningful without direction / category / search filters)
    const plain = !req.query.direction && !req.query.category && !text(req.query.search)
    let data = rows.map(toTxnResponse)
    if (plain) {
      const newer = skip
        ? (await Transaction.aggregate([{ $match: filter }, { $sort: sort }, { $limit: skip }, netGroup]))[0] || { in: 0, out: 0 }
        : { in: 0, out: 0 }
      let running = round2(closing - (newer.in - newer.out))
      data = data.map((t) => {
        const row = { ...t, balance: running }
        running = round2(running - (t.direction === 'in' ? t.amount : -t.amount))
        return row
      })
    }

    const names = new Map(accounts.map((a) => [String(a._id), a.name]))
    res.json({
      success: true,
      data,
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      summary: {
        opening,
        totalIn: round2(p.in),
        totalOut: round2(p.out),
        net: round2(p.in - p.out),
        closing,
        transactions: p.count,
        runningBalance: plain,
        byCategory: byCategory.map((c) => ({
          category: c._id.category,
          label: TXN_CATEGORIES[c._id.category] || c._id.category,
          direction: c._id.direction,
          amount: round2(c.amount),
          count: c.count,
        })),
        byAccount: byAccount
          .map((a) => ({ account: a._id, name: names.get(String(a._id)) || '—', in: round2(a.in), out: round2(a.out), net: round2(a.in - a.out) }))
          .sort((x, y) => y.in + y.out - (x.in + x.out)),
      },
    })
  } catch (error) {
    next(error)
  }
}

/** GET /api/accounts/transactions/daily?from&to&account — in / out per day (chart). */
export async function getDailyCashFlow(req, res, next) {
  try {
    const match = {}
    if (req.query.account) {
      const acc = await findAccount(req.query.account)
      if (!acc) return bad(res, 'Account not found', 404)
      match.account = acc._id
    }
    const range = dateRange(req.query.from, req.query.to)
    if (range) match.date = range
    const days = await Transaction.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: '+06:00' } },
          in: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, '$amount', 0] } },
          out: { $sum: { $cond: [{ $eq: ['$direction', 'out'] }, '$amount', 0] } },
        },
      },
      { $sort: { _id: 1 } },
    ])
    res.json({
      success: true,
      data: days.map((d) => ({ date: d._id, in: round2(d.in), out: round2(d.out), net: round2(d.in - d.out) })),
    })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/accounts/transactions/:id — transfers, adjustments and other income only (whole entry). */
export async function deleteTransaction(req, res, next) {
  try {
    const id = String(req.params.id || '').trim()
    const txn = await Transaction.findOne(mongoose.isValidObjectId(id) ? { _id: id } : { txnId: id.toUpperCase() })
    if (!txn) return bad(res, 'Transaction not found', 404)
    if (!['transfer', 'adjustment', 'income'].includes(txn.refType)) {
      return bad(res, `This row comes from ${txn.refNo || txn.refType}. Change or delete it there (order, expense or supplier payment).`, 409)
    }
    await removeRef(txn.refType, txn.refId)
    res.json({ success: true, message: `${TXN_CATEGORIES[txn.category]} removed` })
  } catch (error) {
    next(error)
  }
}
