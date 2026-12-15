import mongoose from 'mongoose'
import CustomerOrder from '../models/CustomerOrder.js'
import Customer from '../models/Customer.js'
import { changeStock, recordMovements } from '../services/stockService.js'
import { accountForChannel, findAccount, orderChannel, removeRef, syncOrderLedger } from '../services/accountLedger.js'
import {
  LEGACY_STATUS_MAP,
  NON_SALE_STATUSES,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  STATUS_FLOW,
} from '../config/orderOptions.js'
import { buildPaginationMeta, escapeRegex, getPagination } from '../utils/pagination.js'
import { toOrderSummary } from '../utils/orderSummary.js'
import { notifyInBackground, orderPaymentNotification, orderStatusNotification } from '../services/notificationService.js'

/**
 * Superadmin › Order Reports (app / customer orders).
 * Every list, count and report takes the same date range (?from=YYYY-MM-DD&to=YYYY-MM-DD,
 * Bangladesh time) so the page, its tabs and the sidebar badges always agree.
 */

const TZ = '+06:00' // Bangladesh
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max)
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '')

/** YYYY-MM-DD of "now" in Bangladesh. */
export const bdToday = () => new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10)

/** { $gte, $lte } for createdAt from ?from&to (inclusive days, Bangladesh time) or null. */
export function dateRange(from, to) {
  const range = {}
  if (isDate(from)) range.$gte = new Date(`${from}T00:00:00.000${TZ}`)
  if (isDate(to)) range.$lte = new Date(`${to}T23:59:59.999${TZ}`)
  return Object.keys(range).length ? range : null
}

/** Sidebar key → status filter. */
export const VIEW_STATUS = {
  pending: 'Pending',
  accepted: 'Accepted',
  'in-process': 'In Process',
  'picked-up': 'Picked Up',
  rescheduled: 'Rescheduled',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned',
  'cancel-request': 'Cancel Request',
  'incomplete-orders': 'Incomplete',
  incomplete: 'Incomplete',
}

const findOrder = (id) => {
  const value = String(id || '').trim()
  return CustomerOrder.findOne(/^[a-f\d]{24}$/i.test(value) ? { _id: value } : { orderId: value.toUpperCase() })
}

/** Build the Mongo filter shared by list / summary. */
async function buildFilter(query, { withStatus = true } = {}) {
  const filter = {}
  const view = String(query.view || 'all')

  // Today view always means today; other views follow the selected range
  const range = view === 'today' ? dateRange(bdToday(), bdToday()) : dateRange(query.from, query.to)
  if (range) filter.createdAt = range

  if (withStatus) {
    const status = VIEW_STATUS[view] || (ORDER_STATUSES.includes(query.status) ? query.status : null)
    if (status) filter.status = status
  }
  if (['Unpaid', 'Paid', 'Refunded'].includes(query.paymentStatus)) filter.paymentStatus = query.paymentStatus
  if (PAYMENT_METHODS[query.paymentMethod]) filter['paymentMethod.key'] = query.paymentMethod
  if (['standard', 'express'].includes(query.delivery)) filter['deliveryOption.key'] = query.delivery

  if (query.customer) {
    const c = await Customer.findOne(Customer.idLookup(query.customer)).select('_id').lean()
    filter.customer = c ? c._id : new mongoose.Types.ObjectId()
  }
  if (query.brand) filter['items.brand'] = text(query.brand, 120)

  const search = text(query.search, 100)
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i')
    const customers = await Customer.find({
      $or: [{ fullName: rx }, { organizationName: rx }, { phone: rx }, { email: rx }, { userId: rx }],
    })
      .select('_id')
      .limit(200)
      .lean()
    filter.$or = [
      { orderId: rx },
      { userId: rx },
      { 'deliveryAddress.recipientName': rx },
      { 'deliveryAddress.organizationName': rx },
      { 'deliveryAddress.phone': rx },
      { 'items.name': rx },
      { 'items.productId': rx },
      { 'items.genericName': rx },
      { 'paymentMethod.transactionId': rx },
      ...(customers.length ? [{ customer: { $in: customers.map((c) => c._id) } }] : []),
    ]
  }
  return filter
}

const slimItem = (i) => ({
  product: i.product,
  productId: i.productId,
  name: i.name,
  genericName: i.genericName || '',
  brand: i.brand || '',
  category: i.category || '',
  image: i.image || '',
  variantId: i.variantId || '',
  packSize: i.selectedVariant?.packSize || '',
  medicineType: i.selectedVariant?.medicineType || '',
  quantity: i.quantity,
  quantityLabel: i.quantityLabel || '',
  unitPrice: round2(i.unitPrice),
  unitOldPrice: round2(i.unitOldPrice),
  lineTotal: round2(i.lineTotal),
})

const customerInfo = (c, o) => ({
  _id: c?._id || o.customer,
  userId: c?.userId || o.userId,
  fullName: c?.fullName || o.deliveryAddress?.recipientName || '',
  organizationName: c?.organizationName || o.deliveryAddress?.organizationName || '',
  phone: c?.phone || o.deliveryAddress?.phone || '',
  email: c?.email || '',
  profileImage: c?.profileImage || '',
})

function toAdminOrder(o) {
  const c = o.customer && typeof o.customer === 'object' && o.customer.userId ? o.customer : null
  const flow = [...(STATUS_FLOW[o.status] || [])]
  if (o.status === 'Cancel Request' && o.cancelRequest?.previousStatus) flow.push(o.cancelRequest.previousStatus)
  return {
    _id: o._id,
    orderId: o.orderId,
    status: o.status,
    allowedStatuses: flow,
    paymentStatus: o.paymentStatus,
    paidAt: o.paidAt || null,
    paymentMethod: o.paymentMethod,
    paymentAccount: o.paymentAccount?.name ? o.paymentAccount : null,
    refund: o.paymentStatus === 'Refunded' ? o.refund : null,
    deliveryOption: o.deliveryOption,
    deliveryAddress: o.deliveryAddress,
    customer: customerInfo(c, o),
    items: (o.items || []).map(slimItem),
    itemCount: o.items?.length || 0,
    totalUnits: o.totalUnits || 0,
    brands: [...new Set((o.items || []).map((i) => i.brand).filter(Boolean))],
    summary: toOrderSummary(o.pricing), // originalPrice → discountPercent → discountOrderPrice → grandTotal
    pricing: o.pricing,
    total: round2(o.pricing?.total),
    costBreakdown: o.costBreakdown || [],
    deliveryNotes: o.notes || '',
    adminNote: o.adminNote || '',
    cancelRequest: o.cancelRequest?.requestedAt ? o.cancelRequest : null,
    cancelReason: o.cancelReason || '',
    statusHistory: o.statusHistory || [],
    acceptedAt: o.acceptedAt || null,
    deliveredAt: o.deliveredAt || null,
    cancelledAt: o.cancelledAt || null,
    returnedAt: o.returnedAt || null,
    rescheduledTo: o.rescheduledTo || null,
    stockRestored: Boolean(o.stockRestored),
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  }
}

const CUSTOMER_FIELDS = 'userId fullName organizationName phone email profileImage'

/* ───────────────────────── stock ───────────────────────── */

/** Give the order's units back to stock (once). */
async function restoreStock(order, source = 'order_cancel', by = 'Super Admin') {
  if (order.stockRestored) return
  const changes = []
  for (const line of order.items || []) {
    const change = await changeStock({ product: line.product, variantId: line.variantId, delta: line.quantity })
    if (change) changes.push(change) // a deleted product / pack size cannot get stock back
  }
  await recordMovements(changes, {
    source,
    reason: source === 'order_return' ? `Order ${order.orderId} returned` : `Order ${order.orderId} cancelled`,
    reference: order.orderId,
    refId: order._id,
    by,
  })
  order.stockRestored = true
}

/* ───────────────────────── status change (shared) ───────────────────────── */

/**
 * Move an order to a new status: validates the flow, keeps dates, stock and payment in step,
 * writes history and pushes a notification to the customer.
 */
async function applyStatus(order, nextStatus, { note = '', restock = true, rescheduledTo = null, by = 'Super Admin', force = false } = {}) {
  const current = order.status
  if (current === nextStatus) return { error: `Order is already ${nextStatus}` }

  const allowed = [...(STATUS_FLOW[current] || [])]
  if (current === 'Cancel Request' && order.cancelRequest?.previousStatus) allowed.push(order.cancelRequest.previousStatus)
  if (!force && !allowed.includes(nextStatus)) {
    return {
      error: allowed.length
        ? `Cannot change ${current} → ${nextStatus}. Allowed: ${allowed.join(', ')}`
        : `${current} is a final status and cannot be changed`,
    }
  }

  const now = new Date()
  if (nextStatus === 'Accepted' && !order.acceptedAt) order.acceptedAt = now
  if (nextStatus === 'Rescheduled') {
    if (rescheduledTo) {
      const d = new Date(rescheduledTo)
      if (Number.isNaN(d.getTime())) return { error: 'Invalid reschedule date' }
      order.rescheduledTo = d
    }
  }
  if (nextStatus === 'Delivered') {
    order.deliveredAt = now
    if (order.paymentStatus === 'Unpaid' && order.paymentMethod?.key === 'cash_on_delivery') {
      order.paymentStatus = 'Paid' // cash collected on delivery
      order.paidAt = now
    }
  }
  if (nextStatus === 'Cancelled') {
    order.cancelledAt = now
    order.cancelReason = note || order.cancelRequest?.reason || order.cancelReason
    await restoreStock(order, 'order_cancel', by) // goods never left — always back to stock
  }
  if (nextStatus === 'Returned') {
    order.returnedAt = now
    if (restock) await restoreStock(order, 'order_return', by)
  }

  // Resolve a pending cancel request
  if (current === 'Cancel Request') {
    order.cancelRequest.resolution = nextStatus === 'Cancelled' ? 'approved' : 'rejected'
    order.cancelRequest.resolvedAt = now
    order.cancelRequest.adminNote = note
  }

  order.status = nextStatus
  order.statusHistory.push({ status: nextStatus, note, by, at: now })
  await order.save()
  await syncOrderLedger(order) // e.g. COD → Paid on delivery = money in (Cash Flow)

  const customer = await Customer.findById(order.customer)
  if (customer) notifyInBackground(customer, orderStatusNotification(order, note))
  return { order }
}

/* ───────────────────────── handlers ───────────────────────── */

/**
 * GET /api/admin/orders?view=all|today|pending|…&from&to&search&paymentStatus&paymentMethod&delivery&customer&brand&page&limit&sort
 * Paginated orders + summary of the same filter (and per-status counts for the tabs).
 */
export async function getAdminOrders(req, res, next) {
  try {
    const filter = await buildFilter(req.query)
    const tabFilter = await buildFilter(req.query, { withStatus: false })
    const { page, limit, skip } = getPagination(req.query)
    const sort = req.query.sort === 'oldest' ? { createdAt: 1 } : req.query.sort === 'amount' ? { 'pricing.total': -1 } : { createdAt: -1 }

    const [orders, totalItems, [stats = {}], byStatusRaw] = await Promise.all([
      CustomerOrder.find(filter).sort(sort).skip(skip).limit(limit).populate('customer', CUSTOMER_FIELDS).lean(),
      CustomerOrder.countDocuments(filter),
      CustomerOrder.aggregate([
        { $match: filter },
        {
          $group: {
            _id: null,
            orders: { $sum: 1 },
            amount: { $sum: '$pricing.total' },
            sales: { $sum: { $cond: [{ $in: ['$status', NON_SALE_STATUSES] }, 0, '$pricing.total'] } },
            paid: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$pricing.total', 0] } },
            orderDiscount: {
              $sum: { $cond: [{ $in: ['$status', NON_SALE_STATUSES] }, 0, { $ifNull: ['$pricing.orderDiscount', 0] }] },
            },
            discountedOrders: { $sum: { $cond: [{ $gt: [{ $ifNull: ['$pricing.orderDiscount', 0] }, 0] }, 1, 0] } },
            units: { $sum: '$totalUnits' },
            pending: { $sum: { $cond: [{ $eq: ['$status', 'Pending'] }, 1, 0] } },
            delivered: { $sum: { $cond: [{ $eq: ['$status', 'Delivered'] }, 1, 0] } },
          },
        },
      ]),
      CustomerOrder.aggregate([{ $match: tabFilter }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    ])

    const byStatus = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0]))
    byStatusRaw.forEach((g) => {
      if (byStatus[g._id] !== undefined) byStatus[g._id] = g.count
    })

    res.json({
      success: true,
      data: orders.map(toAdminOrder),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      summary: {
        totalOrders: stats.orders || 0,
        totalAmount: round2(stats.amount),
        salesAmount: round2(stats.sales),
        paidAmount: round2(stats.paid),
        unpaidAmount: round2((stats.sales || 0) - (stats.paid || 0)),
        orderDiscount: round2(stats.orderDiscount), // ৳ given as Order Discount (excl. cancelled)
        discountedOrders: stats.discountedOrders || 0,
        totalUnits: stats.units || 0,
        pending: stats.pending || 0,
        delivered: stats.delivered || 0,
        byStatus: { All: Object.values(byStatus).reduce((a, b) => a + b, 0), ...byStatus },
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/admin/orders/counts?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Sidebar badges — keys match the sidebar items. `today` is always today's orders.
 */
export async function getOrderCounts(req, res, next) {
  try {
    const range = dateRange(req.query.from, req.query.to)
    const [grouped, today] = await Promise.all([
      CustomerOrder.aggregate([
        ...(range ? [{ $match: { createdAt: range } }] : []),
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      CustomerOrder.countDocuments({ createdAt: dateRange(bdToday(), bdToday()) }),
    ])
    const byStatus = Object.fromEntries(grouped.map((g) => [g._id, g.count]))
    const counts = { all: grouped.reduce((s, g) => s + g.count, 0), today }
    Object.entries(VIEW_STATUS).forEach(([key, status]) => {
      counts[key] = byStatus[status] || 0
    })
    res.json({ success: true, data: counts, range: { from: req.query.from || null, to: req.query.to || null, today: bdToday() } })
  } catch (error) {
    next(error)
  }
}

/** GET /api/admin/orders/:id   (:id = ORD-100001 or Mongo _id) */
export async function getAdminOrderById(req, res, next) {
  try {
    const order = await findOrder(req.params.id).populate('customer', CUSTOMER_FIELDS).lean()
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' })
    res.json({ success: true, data: toAdminOrder(order) })
  } catch (error) {
    next(error)
  }
}

/** PATCH /api/admin/orders/:id/status  { status, note?, restock?, rescheduledTo? } */
export async function updateAdminOrderStatus(req, res, next) {
  try {
    const status = ORDER_STATUSES.find((s) => s.toLowerCase() === String(req.body.status || '').trim().toLowerCase())
    if (!status) return res.status(400).json({ success: false, message: `Status must be one of: ${ORDER_STATUSES.join(', ')}` })
    if (status === 'Cancel Request') {
      return res.status(400).json({ success: false, message: 'Cancel Request is created by the customer' })
    }
    const order = await findOrder(req.params.id)
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' })

    const result = await applyStatus(order, status, {
      note: text(req.body.note, 300),
      restock: req.body.restock !== false && req.body.restock !== 'false',
      rescheduledTo: req.body.rescheduledTo,
    })
    if (result.error) return res.status(400).json({ success: false, message: result.error })

    const fresh = await CustomerOrder.findById(order._id).populate('customer', CUSTOMER_FIELDS).lean()
    res.json({ success: true, message: `${order.orderId} → ${status}`, data: toAdminOrder(fresh) })
  } catch (error) {
    next(error)
  }
}

/** PATCH /api/admin/orders/bulk-status  { ids: [ORD-…], status, note? } — each order is checked on its own. */
export async function bulkUpdateOrderStatus(req, res, next) {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.slice(0, 100) : []
    const status = ORDER_STATUSES.find((s) => s === req.body.status)
    if (!ids.length || !status || status === 'Cancel Request') {
      return res.status(400).json({ success: false, message: 'Send ids (array) and a valid status' })
    }
    const updated = []
    const failed = []
    for (const id of ids) {
      const order = await findOrder(id)
      if (!order) {
        failed.push({ id, message: 'Not found' })
        continue
      }
      const result = await applyStatus(order, status, { note: text(req.body.note, 300) })
      if (result.error) failed.push({ id: order.orderId, message: result.error })
      else updated.push(order.orderId)
    }
    res.json({
      success: true,
      message: `${updated.length} order(s) → ${status}${failed.length ? `, ${failed.length} skipped` : ''}`,
      data: { updated, failed },
    })
  } catch (error) {
    next(error)
  }
}

/** PATCH /api/admin/orders/:id/payment  { paymentStatus: Paid|Unpaid|Refunded, transactionId? } */
export async function updateOrderPayment(req, res, next) {
  try {
    const paymentStatus = req.body.paymentStatus
    if (!['Paid', 'Unpaid', 'Refunded'].includes(paymentStatus)) {
      return res.status(400).json({ success: false, message: 'paymentStatus must be Paid, Unpaid or Refunded' })
    }
    const order = await findOrder(req.params.id)
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' })
    if (paymentStatus === 'Refunded' && order.paymentStatus !== 'Paid') {
      return res.status(400).json({ success: false, message: 'Only a paid order can be refunded' })
    }
    const total = round2(order.pricing?.total)

    // account the money came into (Paid) / went out of (Refunded) — empty = the method's default
    if (paymentStatus === 'Paid') {
      let account = null
      if (req.body.account) {
        account = await findAccount(req.body.account)
        if (!account || account.status !== 'Active') return res.status(400).json({ success: false, message: 'Choose an active payment account' })
      } else if (order.paymentStatus !== 'Paid') {
        account = await accountForChannel(orderChannel(order))
      }
      if (account) order.paymentAccount = { account: account._id, name: account.name }
      order.refund = undefined
    }
    if (paymentStatus === 'Refunded') {
      const amount = req.body.refundAmount === undefined || req.body.refundAmount === '' ? total : round2(req.body.refundAmount)
      if (!(amount > 0) || amount > total) {
        return res.status(400).json({ success: false, message: `Refund must be between ৳0.01 and the order total (৳${total})` })
      }
      let account = null
      if (req.body.refundAccount) {
        account = await findAccount(req.body.refundAccount)
        if (!account || account.status !== 'Active') return res.status(400).json({ success: false, message: 'Choose an active account to refund from' })
      }
      order.refund = {
        amount,
        account: account?._id || order.paymentAccount?.account || null,
        accountName: account?.name || order.paymentAccount?.name || '',
        at: new Date(),
        note: text(req.body.refundNote ?? req.body.note, 200),
      }
    }
    if (paymentStatus === 'Unpaid') {
      order.paymentAccount = { account: null, name: '' }
      order.refund = undefined
    }

    order.paymentStatus = paymentStatus
    order.paidAt = paymentStatus === 'Paid' ? order.paidAt || new Date() : paymentStatus === 'Unpaid' ? null : order.paidAt
    if (req.body.transactionId !== undefined) order.paymentMethod.transactionId = text(req.body.transactionId, 100)
    const where = paymentStatus === 'Paid' && order.paymentAccount?.name ? ` (${order.paymentAccount.name})` : ''
    order.statusHistory.push({ status: order.status, note: `Payment marked ${paymentStatus}${where}`, by: 'Super Admin' })
    await order.save()
    await syncOrderLedger(order) // money in / refund out in Cash Flow
    // tell the customer: "Payment received" / "Refund processed" (Unpaid = correction, no push)
    const payNote = orderPaymentNotification(order)
    if (payNote) {
      const customer = await Customer.findById(order.customer)
      if (customer) notifyInBackground(customer, payNote)
    }
    const fresh = await CustomerOrder.findById(order._id).populate('customer', CUSTOMER_FIELDS).lean()
    res.json({ success: true, message: `${order.orderId} payment → ${paymentStatus}`, data: toAdminOrder(fresh) })
  } catch (error) {
    next(error)
  }
}

/** PATCH /api/admin/orders/:id/note  { adminNote } — internal note (customer does not see it). */
export async function updateOrderNote(req, res, next) {
  try {
    const order = await findOrder(req.params.id)
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' })
    order.adminNote = text(req.body.adminNote, 1000)
    await order.save()
    res.json({ success: true, message: 'Note saved', data: { orderId: order.orderId, adminNote: order.adminNote } })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/admin/orders/:id — only Cancelled / Returned orders (stock already settled). */
export async function deleteAdminOrder(req, res, next) {
  try {
    const order = await findOrder(req.params.id)
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' })
    if (!NON_SALE_STATUSES.includes(order.status)) {
      return res.status(409).json({
        success: false,
        message: `${order.orderId} is ${order.status}. Only Cancelled or Returned orders can be deleted — cancel it first.`,
      })
    }
    if (order.paymentStatus === 'Paid') {
      return res.status(409).json({
        success: false,
        message: `${order.orderId} has a payment of ৳${round2(order.pricing?.total).toLocaleString()} in Cash Flow. Refund it (or mark it Unpaid) before deleting.`,
      })
    }
    await removeRef('order', order._id) // a refunded order: its payment + refund rows go together
    await order.deleteOne()
    res.json({ success: true, message: `${order.orderId} deleted`, data: { orderId: order.orderId } })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/admin/orders/reports/customer-wise?from&to&search&page&limit&sort=spent|orders|recent
 * One row per customer: orders, units, spent (without cancelled / returned), delivered, cancelled, last order.
 */
export async function getCustomerWiseReport(req, res, next) {
  try {
    const match = {}
    const range = dateRange(req.query.from, req.query.to)
    if (range) match.createdAt = range
    const search = text(req.query.search, 100)
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i')
      const customers = await Customer.find({
        $or: [{ fullName: rx }, { organizationName: rx }, { phone: rx }, { email: rx }, { userId: rx }],
      })
        .select('_id')
        .lean()
      match.customer = { $in: customers.map((c) => c._id) }
    }
    const { page, limit, skip } = getPagination(req.query)
    const sortKey = { orders: { orders: -1 }, recent: { lastOrderAt: -1 } }[req.query.sort] || { spent: -1 }

    const [result] = await CustomerOrder.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$customer',
          orders: { $sum: 1 },
          units: { $sum: '$totalUnits' },
          spent: { $sum: { $cond: [{ $in: ['$status', NON_SALE_STATUSES] }, 0, '$pricing.total'] } },
          paid: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$pricing.total', 0] } },
          delivered: { $sum: { $cond: [{ $eq: ['$status', 'Delivered'] }, 1, 0] } },
          cancelled: { $sum: { $cond: [{ $in: ['$status', NON_SALE_STATUSES] }, 1, 0] } },
          active: { $sum: { $cond: [{ $in: ['$status', [...NON_SALE_STATUSES, 'Delivered']] }, 0, 1] } },
          firstOrderAt: { $min: '$createdAt' },
          lastOrderAt: { $max: '$createdAt' },
          lastOrderId: { $last: '$orderId' },
        },
      },
      {
        $facet: {
          rows: [
            { $sort: { ...sortKey, _id: 1 } },
            { $skip: skip },
            { $limit: limit },
            { $lookup: { from: 'customers', localField: '_id', foreignField: '_id', as: 'c' } },
            { $unwind: { path: '$c', preserveNullAndEmptyArrays: true } },
          ],
          total: [{ $count: 'n' }],
          totals: [
            {
              $group: {
                _id: null,
                customers: { $sum: 1 },
                orders: { $sum: '$orders' },
                spent: { $sum: '$spent' },
                paid: { $sum: '$paid' },
              },
            },
          ],
        },
      },
    ])

    const totals = result.totals[0] || {}
    res.json({
      success: true,
      data: result.rows.map((r) => ({
        customer: {
          _id: r._id,
          userId: r.c?.userId || '',
          fullName: r.c?.fullName || 'Deleted customer',
          organizationName: r.c?.organizationName || '',
          phone: r.c?.phone || '',
          email: r.c?.email || '',
          address: [r.c?.address?.streetAddress, r.c?.address?.area, r.c?.address?.district].filter(Boolean).join(', '),
          profileImage: r.c?.profileImage || '',
        },
        orders: r.orders,
        units: r.units,
        spent: round2(r.spent),
        paid: round2(r.paid),
        due: round2(r.spent - r.paid),
        delivered: r.delivered,
        cancelled: r.cancelled,
        active: r.active,
        avgOrderValue: round2(r.orders - r.cancelled > 0 ? r.spent / (r.orders - r.cancelled) : 0),
        firstOrderAt: r.firstOrderAt,
        lastOrderAt: r.lastOrderAt,
      })),
      pagination: buildPaginationMeta({ page, limit, totalItems: result.total[0]?.n || 0 }),
      summary: {
        customers: totals.customers || 0,
        orders: totals.orders || 0,
        spent: round2(totals.spent),
        paid: round2(totals.paid),
      },
    })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── customer side ───────────────────────── */

/**
 * POST /api/customers/orders/:orderId/cancel  { reason }
 * Pending / Incomplete → cancelled at once (stock back). Accepted / In Process / Rescheduled →
 * "Cancel Request" for the admin to approve or reject. Later than that → not possible.
 */
export async function customerCancelOrder(req, res, next) {
  try {
    const id = String(req.params.orderId || '').trim()
    const order = await CustomerOrder.findOne({
      customer: req.customer._id,
      ...(/^[a-f\d]{24}$/i.test(id) ? { _id: id } : { orderId: id.toUpperCase() }),
    })
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' })
    const reason = text(req.body?.reason, 300)

    if (['Pending', 'Incomplete'].includes(order.status)) {
      const result = await applyStatus(order, 'Cancelled', { note: reason || 'Cancelled by customer', by: 'customer', force: true })
      if (result.error) return res.status(400).json({ success: false, message: result.error })
      return res.json({ success: true, message: `${order.orderId} cancelled`, data: { orderId: order.orderId, status: order.status } })
    }

    if (['Accepted', 'In Process', 'Rescheduled'].includes(order.status)) {
      order.cancelRequest = { reason, requestedAt: new Date(), previousStatus: order.status, resolution: '', resolvedAt: null, adminNote: '' }
      order.status = 'Cancel Request'
      order.statusHistory.push({ status: 'Cancel Request', note: reason || 'Customer asked to cancel', by: 'customer' })
      await order.save()
      notifyInBackground(req.customer, orderStatusNotification(order))
      return res.json({
        success: true,
        message: 'Cancel request sent. We will review it shortly.',
        data: { orderId: order.orderId, status: order.status },
      })
    }

    if (order.status === 'Cancel Request') {
      return res.status(409).json({ success: false, message: 'A cancel request is already waiting for review' })
    }
    res.status(400).json({ success: false, message: `An order that is ${order.status} cannot be cancelled` })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── startup ───────────────────────── */

/** One-time rename of old status names (Confirmed → Accepted …). */
export async function migrateLegacyOrderStatuses() {
  let changed = 0
  for (const [oldName, newName] of Object.entries(LEGACY_STATUS_MAP)) {
    const r = await CustomerOrder.updateMany({ status: oldName }, { $set: { status: newName } })
    await CustomerOrder.updateMany(
      { 'statusHistory.status': oldName },
      { $set: { 'statusHistory.$[h].status': newName } },
      { arrayFilters: [{ 'h.status': oldName }] },
    )
    changed += r.modifiedCount
  }
  return changed
}
