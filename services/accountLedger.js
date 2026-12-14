import mongoose from 'mongoose'
import PaymentAccount, { channelOf } from '../models/PaymentAccount.js'
import Transaction from '../models/Transaction.js'
import Expense from '../models/Expense.js'
import CustomerOrder from '../models/CustomerOrder.js'
import { SupplierPayment } from '../models/Purchase.js'
import { DEFAULT_ACCOUNTS, METHOD_CHANNEL, TXN_CATEGORIES } from '../config/accountOptions.js'

/**
 * Money ledger service — the single place where money is posted.
 *
 *   syncRef(refType, refId, entries) → makes the ledger rows owned by one source match
 *   `entries` exactly (rows are updated in place, so they keep their TXN id), then
 *   recomputes the balance of every account touched.
 *
 *   balance = openingBalance + Σ in − Σ out   (always recomputed, never drifts)
 *
 * Sources: customer order payments / refunds, expenses, supplier payments,
 * fund transfers and balance adjustments.
 */

export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const lc = (v) => String(v ?? '').trim().toLowerCase()

/* ───────────────────────── accounts ───────────────────────── */

/** Create the default accounts the first time (all ৳0). */
export async function ensureDefaultAccounts() {
  if (await PaymentAccount.exists({})) return
  for (const a of DEFAULT_ACCOUNTS) {
    await PaymentAccount.create({ ...a, openingBalance: 0, balance: 0 })
  }
  console.log(`Accounts: ${DEFAULT_ACCOUNTS.length} default payment accounts created`)
}

/** Find an account by Mongo _id, ACC-1001 or exact name (case-insensitive). */
export async function findAccount(ref) {
  const value = String(ref ?? '').trim()
  if (!value) return null
  if (mongoose.isValidObjectId(value)) {
    const byId = await PaymentAccount.findById(value)
    if (byId) return byId
  }
  if (/^ACC-\d+$/i.test(value)) return PaymentAccount.findOne({ accountId: value.toUpperCase() })
  return PaymentAccount.findOne({ name: value }).collation({ locale: 'en', strength: 2 })
}

/** The account money of a channel (Cash, bKash, Nagad, Bank …) goes to by default. */
export async function accountForChannel(channel) {
  const accounts = await PaymentAccount.find({ status: 'Active' }).sort({ createdAt: 1 }).lean()
  const want = lc(channel)
  const of = (a) => lc(channelOf(a))
  return (
    accounts.find((a) => a.isDefault && of(a) === want) ||
    accounts.find((a) => of(a) === want) ||
    accounts.find((a) => a.isDefault && a.type === 'Cash') ||
    accounts.find((a) => a.type === 'Cash') ||
    accounts[0] ||
    null
  )
}

/** Channel of an order's payment method: Cash / Bank / bKash / Nagad … */
export const orderChannel = (o) =>
  o?.paymentMethod?.key === 'mobile_banking' ? o.paymentMethod.provider || 'bKash' : METHOD_CHANNEL[o?.paymentMethod?.key] || 'Cash'

/** Recompute cached balance / totals of the given accounts (all when ids is null). */
export async function recomputeBalances(ids = null) {
  const filter = ids ? { _id: { $in: ids.filter(Boolean).map((x) => new mongoose.Types.ObjectId(String(x))) } } : {}
  const accounts = await PaymentAccount.find(filter, { openingBalance: 1 }).lean()
  if (!accounts.length) return
  const sums = await Transaction.aggregate([
    { $match: { account: { $in: accounts.map((a) => a._id) } } },
    {
      $group: {
        _id: '$account',
        inSum: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, '$amount', 0] } },
        outSum: { $sum: { $cond: [{ $eq: ['$direction', 'out'] }, '$amount', 0] } },
        count: { $sum: 1 },
        last: { $max: '$date' },
      },
    },
  ])
  const byId = new Map(sums.map((s) => [String(s._id), s]))
  await Promise.all(
    accounts.map((a) => {
      const s = byId.get(String(a._id)) || { inSum: 0, outSum: 0, count: 0, last: null }
      return PaymentAccount.updateOne(
        { _id: a._id },
        {
          $set: {
            balance: round2((Number(a.openingBalance) || 0) + s.inSum - s.outSum),
            totalIn: round2(s.inSum),
            totalOut: round2(s.outSum),
            transactionCount: s.count,
            lastTransactionAt: s.last,
          },
        },
      )
    }),
  )
}

/* ───────────────────────── core sync ───────────────────────── */

/**
 * Make the ledger rows of one source match `entries`.
 *   entry: { key, account (doc / id), direction, amount, category, label, refNo, party, details, date, by }
 */
export async function syncRef(refType, refId, entries = [], { recompute = true } = {}) {
  const id = String(refId)
  const existing = await Transaction.find({ refType, refId: id })
  const affected = new Set(existing.map((t) => String(t.account)))
  const keep = new Set()

  for (const e of entries) {
    const amount = round2(e.amount)
    if (!(amount > 0) || !e.account) continue
    // e.account is an account document, or just its id (ObjectId / string)
    const account = e.account.name !== undefined ? e.account : await PaymentAccount.findById(e.account).lean()
    if (!account) continue
    const key = e.key || 'main'
    keep.add(key)
    affected.add(String(account._id))
    const fields = {
      account: account._id,
      accountName: account.name,
      direction: e.direction,
      amount,
      category: e.category,
      label: e.label || TXN_CATEGORIES[e.category] || e.category,
      refNo: e.refNo || '',
      party: e.party || '',
      details: e.details || '',
      date: e.date || new Date(),
      by: e.by || 'Super Admin',
    }
    const row = existing.find((t) => t.key === key)
    if (row) {
      row.set(fields)
      if (row.isModified()) await row.save()
    } else {
      await Transaction.create({ ...fields, refType, refId: id, key })
    }
  }

  const stale = existing.filter((t) => !keep.has(t.key))
  if (stale.length) await Transaction.deleteMany({ _id: { $in: stale.map((t) => t._id) } })
  if (recompute && affected.size) await recomputeBalances([...affected])
}

export const removeRef = (refType, refId) => syncRef(refType, refId, [])

/* ───────────────────────── sources → entries ───────────────────────── */

/**
 * Customer order:
 *   paid (or refunded later) → money IN the day it was paid, into the order's account
 *   refunded                 → money OUT the day it was refunded
 * Unpaid orders post nothing — no money has been received yet.
 */
export async function orderEntries(o) {
  if (!['Paid', 'Refunded'].includes(o.paymentStatus)) return []
  const total = round2(o.pricing?.total)
  if (!(total > 0)) return []
  const account =
    (o.paymentAccount?.account && (await PaymentAccount.findById(o.paymentAccount.account).lean())) ||
    (await accountForChannel(orderChannel(o)))
  if (!account) return []
  const party = o.deliveryAddress?.recipientName || o.userId || ''
  const method = o.paymentMethod?.provider || o.paymentMethod?.label || o.paymentMethod?.key || ''
  const trx = o.paymentMethod?.transactionId ? ` · TrxID ${o.paymentMethod.transactionId}` : ''
  const entries = [
    {
      key: 'payment',
      account,
      direction: 'in',
      amount: total,
      category: 'sale',
      label: o.paymentMethod?.key === 'cash_on_delivery' ? 'Cash on Delivery' : `${method} payment`,
      refNo: o.orderId,
      party,
      details: `Order ${o.orderId}${trx}`,
      date: o.paidAt || o.deliveredAt || o.createdAt,
    },
  ]
  if (o.paymentStatus === 'Refunded') {
    const refundAccount =
      (o.refund?.account && (await PaymentAccount.findById(o.refund.account).lean())) || account
    entries.push({
      key: 'refund',
      account: refundAccount,
      direction: 'out',
      amount: round2(o.refund?.amount || total),
      category: 'refund',
      label: 'Customer refund',
      refNo: o.orderId,
      party,
      details: `Refund of order ${o.orderId}${o.refund?.note ? ` · ${o.refund.note}` : ''}`,
      date: o.refund?.at || o.updatedAt,
    })
  }
  return entries
}

export const expenseEntries = (e) =>
  e.account
    ? [
        {
          key: 'main',
          account: e.account,
          direction: 'out',
          amount: e.amount,
          category: 'expense',
          label: e.category || 'Expense',
          refNo: e.expenseId || '',
          party: e.payee || '',
          details: `${e.title}${e.reference ? ` · ${e.reference}` : ''}`,
          date: e.date,
          by: e.by,
        },
      ]
    : []

export const supplierPaymentEntries = (p) =>
  p.accountRef
    ? [
        {
          key: 'main',
          account: p.accountRef,
          direction: 'out',
          amount: p.amount,
          category: 'supplier',
          label: p.source === 'purchase' ? 'Paid with purchase' : 'Supplier payment',
          refNo: p.paymentId || '',
          party: p.supplierName,
          details: `${p.supplierName}${p.invoiceNo ? ` · ${p.invoiceNo}` : ''}${p.reference ? ` · Ref ${p.reference}` : ''}`,
          date: p.paymentDate,
          by: p.createdBy,
        },
      ]
    : []

/* ───────────────────────── sync helpers (never break the caller) ───────────────────────── */

const safe = (label, fn) => async (doc) => {
  if (!doc) return
  try {
    await fn(doc)
  } catch (error) {
    console.error(`Ledger sync (${label}) failed:`, error.message)
  }
}

export const syncOrderLedger = safe('order', async (o) => syncRef('order', o._id, await orderEntries(o)))
export const syncExpenseLedger = safe('expense', (e) => syncRef('expense', e._id, expenseEntries(e)))
export const syncSupplierPaymentLedger = safe('supplier', (p) => syncRef('supplier_payment', p._id, supplierPaymentEntries(p)))

/**
 * Startup: create default accounts, link supplier payments to accounts and rebuild every
 * ledger row from its source (idempotent — rows that are already right are not touched).
 */
export async function rebuildLedger() {
  await ensureDefaultAccounts()

  // supplier payments saved before accounts existed → link by name / channel
  const unlinked = await SupplierPayment.find({ accountRef: null })
  for (const p of unlinked) {
    const acc = (await findAccount(p.account)) || (await accountForChannel(p.account))
    if (acc) {
      p.accountRef = acc._id
      p.account = acc.name
      await p.save()
    }
  }

  const [orders, expenses, payments] = await Promise.all([
    CustomerOrder.find({ paymentStatus: { $in: ['Paid', 'Refunded'] } }).lean(),
    Expense.find({ account: { $ne: null } }).lean(),
    SupplierPayment.find({ accountRef: { $ne: null } }).lean(),
  ])
  const live = new Set()
  for (const o of orders) {
    await syncRef('order', o._id, await orderEntries(o), { recompute: false })
    live.add(`order:${o._id}`)
  }
  for (const e of expenses) {
    await syncRef('expense', e._id, expenseEntries(e), { recompute: false })
    live.add(`expense:${e._id}`)
  }
  for (const p of payments) {
    await syncRef('supplier_payment', p._id, supplierPaymentEntries(p), { recompute: false })
    live.add(`supplier_payment:${p._id}`)
  }
  // rows whose source is gone (deleted outside the API)
  const owned = await Transaction.find({ refType: { $in: ['order', 'expense', 'supplier_payment'] } }, { refType: 1, refId: 1 }).lean()
  const orphans = owned.filter((t) => !live.has(`${t.refType}:${t.refId}`)).map((t) => t._id)
  if (orphans.length) await Transaction.deleteMany({ _id: { $in: orphans } })
  await recomputeBalances()
}
