import mongoose from 'mongoose'
import { Supplier } from '../models/Catalog.js'
import { Purchase, SupplierPayment } from '../models/Purchase.js'

/**
 * Supplier balance — ONE formula used everywhere (list, payment form, statement, report):
 *
 *   net = openingBalance + all purchases − all payments
 *   due = max(0, net)   advance = max(0, −net)
 *
 * Money paid while entering a purchase is saved as a SupplierPayment (source 'purchase'),
 * so purchase.paidAmount is never counted twice.
 */

export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

/** Find a supplier by Mongo _id or SUP-1001. */
export function findSupplier(id) {
  if (!id) return null
  return Supplier.findOne(Supplier.idLookup(id))
}

/** Recalculate and store a supplier's totals. Returns the fresh supplier (lean). */
export async function recalcSupplier(supplierObjectId) {
  const _id = new mongoose.Types.ObjectId(String(supplierObjectId))
  const supplier = await Supplier.findById(_id).lean()
  if (!supplier) return null

  const [[purchased = {}], [paid = {}]] = await Promise.all([
    Purchase.aggregate([
      { $match: { supplier: _id } },
      {
        $group: {
          _id: null,
          total: { $sum: '$totalAmount' },
          count: { $sum: 1 },
          last: { $max: '$purchaseDate' },
        },
      },
    ]),
    SupplierPayment.aggregate([
      { $match: { supplier: _id } },
      { $group: { _id: null, total: { $sum: '$amount' }, last: { $max: '$paymentDate' } } },
    ]),
  ])

  const totalPurchased = round2(purchased.total)
  const totalPaid = round2(paid.total)
  const net = round2((supplier.openingBalance || 0) + totalPurchased - totalPaid)

  const totals = {
    totalPurchased,
    totalPaid,
    dueBalance: Math.max(0, net),
    advanceBalance: Math.max(0, -net),
    purchaseCount: purchased.count || 0,
    lastPurchaseAt: purchased.last || null,
    lastPaymentAt: paid.last || null,
  }
  await Supplier.updateOne({ _id }, { $set: totals })
  return { ...supplier, ...totals }
}

/**
 * Supplier statement (ledger): opening → purchases (debit) → payments (credit),
 * sorted by date with a running balance.
 */
export async function buildStatement(supplier, { from, to } = {}) {
  const [purchases, payments] = await Promise.all([
    Purchase.find({ supplier: supplier._id })
      .select('invoiceNo purchaseDate totalAmount paidAmount dueAmount items.productName totalUnits supplierInvoiceNo note createdAt')
      .lean(),
    SupplierPayment.find({ supplier: supplier._id })
      .select('paymentId paymentDate amount account reference note source invoiceNo createdAt')
      .lean(),
  ])

  const rows = []
  purchases.forEach((p) =>
    rows.push({
      type: 'purchase',
      date: p.purchaseDate || p.createdAt,
      createdAt: p.createdAt,
      reference: p.invoiceNo,
      description: `Purchase ${p.invoiceNo} · ${p.items.length} item(s), ${p.totalUnits} unit(s)`,
      note: p.note || '',
      debit: round2(p.totalAmount),
      credit: 0,
    }),
  )
  payments.forEach((pay) =>
    rows.push({
      type: 'payment',
      date: pay.paymentDate || pay.createdAt,
      createdAt: pay.createdAt,
      reference: pay.paymentId,
      description:
        pay.source === 'purchase'
          ? `Paid with purchase ${pay.invoiceNo} via ${pay.account}`
          : `Payment via ${pay.account}${pay.reference ? ` (Ref: ${pay.reference})` : ''}`,
      note: pay.note || '',
      account: pay.account,
      debit: 0,
      credit: round2(pay.amount),
    }),
  )

  // Same day: purchase before its payment
  rows.sort(
    (a, b) =>
      new Date(a.date) - new Date(b.date) ||
      (a.type === b.type ? 0 : a.type === 'purchase' ? -1 : 1) ||
      new Date(a.createdAt) - new Date(b.createdAt),
  )

  let balance = round2(supplier.openingBalance)
  const opening = {
    type: 'opening',
    date: supplier.createdAt,
    reference: '',
    description: 'Opening balance',
    note: '',
    debit: balance,
    credit: 0,
    balance,
  }

  const start = from ? new Date(`${from}T00:00:00`) : null
  const end = to ? new Date(`${to}T23:59:59.999`) : null
  const ledger = []
  let broughtForward = balance

  rows.forEach(({ createdAt, ...row }) => { // eslint-disable-line no-unused-vars
    balance = round2(balance + row.debit - row.credit)
    const d = new Date(row.date)
    if (start && d < start) {
      broughtForward = balance
      return
    }
    if (end && d > end) return
    ledger.push({ ...row, balance })
  })

  const first = start
    ? { ...opening, description: 'Balance brought forward', debit: broughtForward, balance: broughtForward }
    : opening

  return {
    rows: [first, ...ledger],
    totals: {
      openingBalance: round2(supplier.openingBalance),
      purchased: round2(ledger.reduce((s, r) => s + r.debit, 0)),
      paid: round2(ledger.reduce((s, r) => s + r.credit, 0)),
      closingBalance: ledger.length ? ledger[ledger.length - 1].balance : first.balance,
    },
  }
}

/** Startup: make sure every supplier's stored totals match its purchases and payments. */
export async function recalcAllSuppliers() {
  const ids = await Supplier.find().distinct('_id')
  for (const id of ids) await recalcSupplier(id)
  return ids.length
}
