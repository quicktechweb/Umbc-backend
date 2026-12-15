import CustomerOrder from '../models/CustomerOrder.js'
import Expense from '../models/Expense.js'
import Product from '../models/Product.js'
import PaymentAccount from '../models/PaymentAccount.js'
import { buildPaginationMeta, escapeRegex, getPagination } from '../utils/pagination.js'
import { bdToday, dateRange } from './adminOrderController.js'
import { accountForChannel, round2 } from '../services/accountLedger.js'

const text = (v, max = 100) => String(v ?? '').trim().slice(0, max)
const dayOf = (d) => new Date(new Date(d).getTime() + 6 * 3600 * 1000).toISOString().slice(0, 10) // BD calendar day
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))

/* ───────────────────────── Revenue (day-by-day P&L) ───────────────────────── */

/**
 * GET /api/accounts/revenue?from&to
 *
 * Accrual P&L by Bangladesh calendar day:
 *   Sales          = delivered order totals without VAT (product sales + delivery charge), on the delivery day
 *   Sales returns  = returned orders (that were delivered), on the return day
 *   Net sales      = Sales − Sales returns
 *   Product cost   = units × cost price when sold (order snapshot, else the current cost);
 *                    returned goods put back in stock reduce it again
 *   Gross profit   = Net sales − Product cost
 *   Expenses       = Accounts › Expenses on their date
 *   Net profit     = Gross profit − Expenses
 * VAT collected is shown separately — it is owed to the government, not income.
 */
export async function getRevenue(req, res, next) {
  try {
    res.json({ success: true, data: await computeRevenue(req.query.from, req.query.to) })
  } catch (error) {
    next(error)
  }
}

/**
 * The P&L numbers for a BD date range (YYYY-MM-DD, either may be empty = open-ended).
 * Used by Accounts › Revenue and Reports › Profit & Loss so both always agree.
 */
export async function computeRevenue(from, to) {
  {
    const range = dateRange(from, to)
    const inRange = (d) => d && (!range || ((!range.$gte || d >= range.$gte) && (!range.$lte || d <= range.$lte)))

    const deliveredMatch = { deliveredAt: { $ne: null }, status: { $in: ['Delivered', 'Returned'] } }
    const orderFilter = range
      ? { ...deliveredMatch, $or: [{ deliveredAt: range }, { status: 'Returned', returnedAt: range }] }
      : deliveredMatch

    const [orders, expenses] = await Promise.all([
      CustomerOrder.find(orderFilter)
        .select('orderId status deliveredAt returnedAt stockRestored pricing items.product items.variantId items.quantity items.unitCost items.lineTotal')
        .lean(),
      Expense.find({ scope: 'umbc', ...(range ? { date: range } : {}) }).select('date amount category').lean(),
    ])

    // current cost price — only for order lines saved before the cost snapshot existed
    const productIds = [...new Set(orders.flatMap((o) => o.items.filter((i) => i.unitCost === undefined || i.unitCost === null).map((i) => String(i.product))))]
    const products = productIds.length
      ? await Product.find({ _id: { $in: productIds } }).select('purchasePrice variants.variantId variants.purchasePrice').lean()
      : []
    const costMap = new Map()
    for (const p of products) {
      costMap.set(String(p._id), Number(p.purchasePrice) || 0)
      for (const v of p.variants || []) {
        costMap.set(`${p._id}:${v.variantId}`, Number(v.purchasePrice) > 0 ? Number(v.purchasePrice) : Number(p.purchasePrice) || 0)
      }
    }
    const warnings = { costFromCurrentPrice: 0, linesWithoutCost: 0, costAbovePrice: 0 }
    const orderCost = (o) =>
      o.items.reduce((s, i) => {
        let unit = i.unitCost
        if (unit === undefined || unit === null) {
          unit = costMap.get(i.variantId ? `${i.product}:${i.variantId}` : String(i.product)) ?? 0
          warnings.costFromCurrentPrice += 1
        }
        if (!(unit > 0)) warnings.linesWithoutCost += 1
        else if (unit * i.quantity > (i.lineTotal || 0)) warnings.costAbovePrice += 1
        return s + unit * i.quantity
      }, 0)

    const days = new Map()
    const row = (date) => {
      if (!days.has(date)) {
        days.set(date, {
          date,
          deliveries: 0,
          units: 0,
          returns: 0,
          productSales: 0, // items at original price
          orderDiscount: 0, // Order Discount given (Settings › Charges & Fees)
          deliveryIncome: 0,
          sales: 0,
          salesReturns: 0,
          netSales: 0,
          vat: 0,
          cogs: 0,
          grossProfit: 0,
          expenses: 0,
          netProfit: 0,
        })
      }
      return days.get(date)
    }

    for (const o of orders) {
      const p = o.pricing || {}
      const vat = Number(p.vatAmount) || 0
      const exVat = (Number(p.total) || 0) - vat
      const cost = orderCost(o)
      if (inRange(o.deliveredAt)) {
        const r = row(dayOf(o.deliveredAt))
        r.deliveries += 1
        r.units += o.items.reduce((n, i) => n + (Number(i.quantity) || 0), 0)
        r.productSales += Number(p.subtotal) || 0
        r.orderDiscount += Number(p.orderDiscount) || 0
        r.deliveryIncome += Number(p.deliveryCharge) || 0
        r.sales += exVat
        r.vat += vat
        r.cogs += cost
      }
      if (o.status === 'Returned' && o.returnedAt && inRange(o.returnedAt)) {
        const r = row(dayOf(o.returnedAt))
        r.returns += 1
        r.salesReturns += exVat
        r.vat -= vat
        if (o.stockRestored) r.cogs -= cost // goods came back to stock
      }
    }
    for (const e of expenses) row(dayOf(e.date)).expenses += e.amount

    // with a date range, show every day (up to ~3 months) so the table has no gaps
    if (isYmd(from) && isYmd(to)) {
      const start = new Date(`${from}T00:00:00Z`)
      const end = new Date(`${to}T00:00:00Z`)
      const span = Math.round((end - start) / 86400000)
      if (span >= 0 && span <= 92) {
        for (let d = 0; d <= span; d += 1) row(new Date(start.getTime() + d * 86400000).toISOString().slice(0, 10))
      }
    }

    const list = [...days.values()]
      .map((r) => {
        const netSales = r.sales - r.salesReturns
        const grossProfit = netSales - r.cogs
        return Object.fromEntries(
          Object.entries({ ...r, netSales, grossProfit, netProfit: grossProfit - r.expenses }).map(([k, v]) => [k, typeof v === 'number' ? round2(v) : v]),
        )
      })
      .sort((a, b) => (a.date < b.date ? 1 : -1))

    const sum = (k) => round2(list.reduce((s, r) => s + r[k], 0))
    const totals = Object.fromEntries(
      ['deliveries', 'units', 'returns', 'productSales', 'orderDiscount', 'deliveryIncome', 'sales', 'salesReturns', 'netSales', 'vat', 'cogs', 'grossProfit', 'expenses', 'netProfit'].map((k) => [k, sum(k)]),
    )
    const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0)

    const byCategory = new Map()
    for (const e of expenses) byCategory.set(e.category, (byCategory.get(e.category) || 0) + e.amount)

    return {
        days: list,
        totals: {
          ...totals,
          grossMargin: pct(totals.grossProfit, totals.netSales),
          netMargin: pct(totals.netProfit, totals.netSales),
          averageOrder: totals.deliveries ? round2(totals.sales / totals.deliveries) : 0,
          activeDays: list.filter((r) => r.deliveries || r.returns || r.expenses).length,
        },
        expenseBreakdown: [...byCategory.entries()]
          .map(([category, amount]) => ({ category, amount: round2(amount) }))
          .sort((a, b) => b.amount - a.amount),
        warnings,
    }
  }
}

/* ───────────────────────── bKash Logs ───────────────────────── */

/**
 * Status of a mobile-banking payment:
 *   pending   — customer sent a TrxID, admin has not verified it yet (order Unpaid)
 *   verified  — money checked & received (order Paid)
 *   refunded  — paid back to the customer
 *   cancelled — order cancelled / returned before the payment was verified
 */
const PAY_STATUS = {
  $switch: {
    branches: [
      { case: { $eq: ['$paymentStatus', 'Refunded'] }, then: 'refunded' },
      { case: { $eq: ['$paymentStatus', 'Paid'] }, then: 'verified' },
      { case: { $in: ['$status', ['Cancelled', 'Returned']] }, then: 'cancelled' },
    ],
    default: 'pending',
  },
}

/**
 * GET /api/accounts/bkash-logs?provider=bKash&from&to&status=pending|verified|refunded|cancelled&flag=duplicate|missing&search&page&limit
 * Every order paid by mobile banking (bKash by default) with its TrxID, verification state
 * and fraud checks (same TrxID on more than one order, missing TrxID).
 */
export async function getBkashLogs(req, res, next) {
  try {
    const { page, limit, skip } = getPagination(req.query, { defaultLimit: 20 })
    const provider = ['bKash', 'Nagad'].includes(req.query.provider) ? req.query.provider : 'bKash'
    const base = { 'paymentMethod.key': 'mobile_banking', 'paymentMethod.provider': new RegExp(`^${provider}$`, 'i') }
    const range = dateRange(req.query.from, req.query.to)
    const periodMatch = range ? { ...base, createdAt: range } : base

    // TrxIDs used on more than one order (all time — a reused TrxID is always suspicious)
    const dupes = await CustomerOrder.aggregate([
      { $match: { ...base, 'paymentMethod.transactionId': { $nin: ['', null] } } },
      { $group: { _id: { $toUpper: '$paymentMethod.transactionId' }, orders: { $push: '$orderId' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ])
    const dupMap = new Map(dupes.map((d) => [d._id, d.orders]))

    const filter = { ...periodMatch }
    const search = text(req.query.search)
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i')
      filter.$or = [
        { orderId: rx },
        { userId: rx },
        { 'paymentMethod.transactionId': rx },
        { 'deliveryAddress.phone': rx },
        { 'deliveryAddress.recipientName': rx },
      ]
    }
    if (req.query.flag === 'duplicate') filter['paymentMethod.transactionId'] = { $in: dupes.map((d) => new RegExp('^' + escapeRegex(d._id) + '$', 'i')) }
    if (req.query.flag === 'missing') filter['paymentMethod.transactionId'] = { $in: ['', null] }

    const statusFilter = ['pending', 'verified', 'refunded', 'cancelled'].includes(req.query.status) ? req.query.status : null
    const pipeline = [{ $match: filter }, { $addFields: { payState: PAY_STATUS } }, ...(statusFilter ? [{ $match: { payState: statusFilter } }] : [])]

    const today = dateRange(bdToday(), bdToday())
    const [rows, count, kpiAgg, todayAgg, defaultAccount, accounts] = await Promise.all([
      CustomerOrder.aggregate([...pipeline, { $sort: { createdAt: -1 } }, { $skip: skip }, { $limit: limit }]),
      CustomerOrder.aggregate([...pipeline, { $count: 'n' }]),
      CustomerOrder.aggregate([
        { $match: periodMatch },
        { $addFields: { payState: PAY_STATUS } },
        {
          $group: {
            _id: '$payState',
            count: { $sum: 1 },
            amount: { $sum: '$pricing.total' },
            refunded: { $sum: { $cond: [{ $gt: ['$refund.amount', 0] }, '$refund.amount', '$pricing.total'] } },
          },
        },
      ]),
      CustomerOrder.aggregate([
        { $match: { ...base, paymentStatus: { $in: ['Paid', 'Refunded'] }, paidAt: today } },
        { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$pricing.total' } } },
      ]),
      accountForChannel(provider),
      PaymentAccount.find({ type: 'Mobile Banking', provider }).lean(),
    ])

    const k = Object.fromEntries(kpiAgg.map((x) => [x._id, x]))
    const val = (s, f) => round2(k[s]?.[f] || 0)
    const missing = await CustomerOrder.countDocuments({ ...periodMatch, 'paymentMethod.transactionId': { $in: ['', null] } })

    res.json({
      success: true,
      provider,
      data: rows.map((o) => {
        const trx = o.paymentMethod?.transactionId || ''
        const others = trx ? (dupMap.get(trx.toUpperCase()) || []).filter((id) => id !== o.orderId) : []
        return {
          _id: o._id,
          orderId: o.orderId,
          date: o.createdAt,
          customer: o.deliveryAddress?.recipientName || '',
          phone: o.deliveryAddress?.phone || '',
          userId: o.userId,
          transactionId: trx,
          amount: round2(o.pricing?.total),
          status: o.payState,
          orderStatus: o.status,
          paidAt: o.paidAt,
          account: o.paymentAccount?.name || (o.paymentStatus !== 'Unpaid' ? defaultAccount?.name || '' : ''),
          accountId: o.paymentAccount?.account || (o.paymentStatus !== 'Unpaid' ? defaultAccount?._id || null : null),
          provider: o.paymentMethod?.provider || provider,
          refund: o.paymentStatus === 'Refunded' ? { amount: round2(o.refund?.amount || o.pricing?.total), at: o.refund?.at, note: o.refund?.note || '' } : null,
          flags: { missingTrx: !trx, duplicateTrx: others.length > 0, duplicateOf: others },
        }
      }),
      pagination: buildPaginationMeta({ page, limit, totalItems: count[0]?.n || 0 }),
      summary: {
        payments: kpiAgg.reduce((s, x) => s + x.count, 0),
        received: round2(val('verified', 'amount') + val('refunded', 'amount')),
        verifiedCount: k.verified?.count || 0,
        pendingCount: k.pending?.count || 0,
        pendingAmount: val('pending', 'amount'),
        refundedCount: k.refunded?.count || 0,
        refundedAmount: val('refunded', 'refunded'),
        cancelledCount: k.cancelled?.count || 0,
        todayReceived: round2(todayAgg[0]?.amount || 0),
        todayCount: todayAgg[0]?.count || 0,
        duplicateTrx: dupes.length,
        missingTrx: missing,
        accounts: accounts.map((a) => ({ _id: a._id, name: a.name, balance: round2(a.balance), isDefault: a.isDefault, status: a.status })),
      },
    })
  } catch (error) {
    next(error)
  }
}
