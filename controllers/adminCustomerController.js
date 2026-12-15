import mongoose from 'mongoose'
import Customer, { CUSTOMER_STATUSES } from '../models/Customer.js'
import CustomerOrder from '../models/CustomerOrder.js'
import { NON_SALE_STATUSES } from '../config/orderOptions.js'
import { buildPaginationMeta, escapeRegex, getPagination } from '../utils/pagination.js'
import { accountActivatedNotification, notifyInBackground } from '../services/notificationService.js'

/**
 * Superadmin › Users › All Users — app customers.
 *   Pending (new sign-up) → Approve → Active ⇄ Inactive        Pending → Reject → Rejected
 * Only Active customers can log in (see customerAuthController / customerAuth middleware).
 */

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const LIST_SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  name: { fullName: 1, _id: 1 },
}

/** Which status changes the superadmin can make (and how the button is named). */
const TRANSITIONS = {
  Pending: ['Active', 'Rejected'], // Approve / Reject
  Active: ['Inactive'], // Deactivate
  Inactive: ['Active'], // Activate
  Rejected: ['Active', 'Pending'], // Approve after all / back to review
}

const findCustomer = (id) => {
  const value = String(id || '').trim()
  return Customer.findOne(mongoose.isValidObjectId(value) ? { _id: value } : { userId: value.toUpperCase() })
}

/** Orders, total spent (cancelled / returned not counted), last order — per customer id. */
async function orderStats(ids) {
  if (!ids.length) return new Map()
  const rows = await CustomerOrder.aggregate([
    { $match: { customer: { $in: ids } } },
    {
      $group: {
        _id: '$customer',
        orders: { $sum: 1 },
        totalSpent: { $sum: { $cond: [{ $in: ['$status', NON_SALE_STATUSES] }, 0, '$pricing.total'] } },
        lastOrderAt: { $max: '$createdAt' },
      },
    },
  ])
  return new Map(rows.map((r) => [String(r._id), r]))
}

function toAdminCustomer(c, stats = {}) {
  return {
    _id: c._id,
    userId: c.userId,
    fullName: c.fullName,
    organizationName: c.organizationName,
    phone: c.phone,
    email: c.email,
    profileImage: c.profileImage || '',
    address: {
      district: c.address?.district || '',
      area: c.address?.area || '',
      streetAddress: c.address?.streetAddress || '',
      zipCode: c.address?.zipCode || '',
    },
    status: c.status,
    statusNote: c.statusNote || '',
    statusChangedAt: c.statusChangedAt || null,
    approvedAt: c.approvedAt || null,
    allowedStatuses: TRANSITIONS[c.status] || [],
    lastLoginAt: c.lastLoginAt || null,
    createdAt: c.createdAt,
    orders: stats.orders || 0,
    totalSpent: round2(stats.totalSpent),
    lastOrderAt: stats.lastOrderAt || null,
    documents: {
      drugLicense: !!(c.drugLicense?.number || c.drugLicense?.images?.length),
      tradeLicense: !!(c.tradeLicense?.number || c.tradeLicense?.images?.length),
      tinCertificate: !!(c.tinCertificate?.number || c.tinCertificate?.images?.length),
    },
  }
}

/**
 * GET /api/admin/customers?status=Pending|Active|Inactive|Rejected&search&sort=newest|oldest|name&page&limit
 * counts = how many in each status (for the tabs).
 */
export async function getAdminCustomers(req, res, next) {
  try {
    const { page, limit, skip } = getPagination(req.query, { defaultLimit: 20 })
    const filter = {}
    const search = String(req.query.search ?? '').trim().slice(0, 80)
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i')
      filter.$or = [{ fullName: rx }, { organizationName: rx }, { phone: rx }, { email: rx }, { userId: rx }]
    }
    const listFilter = CUSTOMER_STATUSES.includes(req.query.status) ? { ...filter, status: req.query.status } : filter
    const sort = LIST_SORTS[req.query.sort] || LIST_SORTS.newest

    const [rows, totalItems, grouped] = await Promise.all([
      Customer.find(listFilter).sort(sort).skip(skip).limit(limit).lean(),
      Customer.countDocuments(listFilter),
      Customer.aggregate([{ $match: filter }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    ])
    const stats = await orderStats(rows.map((c) => c._id))
    const counts = Object.fromEntries(CUSTOMER_STATUSES.map((s) => [s, 0]))
    grouped.forEach((g) => {
      if (counts[g._id] !== undefined) counts[g._id] = g.n
    })

    res.json({
      success: true,
      data: rows.map((c) => toAdminCustomer(c, stats.get(String(c._id)))),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      counts: { All: Object.values(counts).reduce((a, b) => a + b, 0), ...counts },
    })
  } catch (error) {
    next(error)
  }
}

/** GET /api/admin/customers/:id   (:id = USR-1001 or Mongo _id) — profile, documents, history, recent orders */
export async function getAdminCustomer(req, res, next) {
  try {
    const customer = await findCustomer(req.params.id).lean()
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found' })
    const [stats, recentOrders] = await Promise.all([
      orderStats([customer._id]),
      CustomerOrder.find({ customer: customer._id })
        .sort({ createdAt: -1 })
        .limit(20)
        .select('orderId status paymentStatus paymentMethod.label pricing.total totalUnits createdAt')
        .lean(),
    ])
    res.json({
      success: true,
      data: {
        ...toAdminCustomer(customer, stats.get(String(customer._id))),
        drugLicense: customer.drugLicense || {},
        tradeLicense: customer.tradeLicense || {},
        tinCertificate: customer.tinCertificate || {},
        statusHistory: [...(customer.statusHistory || [])].reverse(),
        recentOrders: recentOrders.map((o) => ({
          orderId: o.orderId,
          status: o.status,
          paymentStatus: o.paymentStatus,
          paymentMethod: o.paymentMethod?.label || '',
          total: round2(o.pricing?.total),
          totalUnits: o.totalUnits || 0,
          createdAt: o.createdAt,
        })),
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * PATCH /api/admin/customers/:id/status   { "status": "Active" | "Inactive" | "Rejected" | "Pending", "note": "…" }
 * Active = approve / re-activate (customer gets a push), Inactive = deactivate (logged-in app is locked out at once).
 */
export async function updateCustomerStatus(req, res, next) {
  try {
    const customer = await findCustomer(req.params.id)
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found' })

    const status = CUSTOMER_STATUSES.find((s) => s.toLowerCase() === String(req.body?.status ?? '').trim().toLowerCase())
    if (!status) return res.status(400).json({ success: false, message: `status must be one of: ${CUSTOMER_STATUSES.join(', ')}` })
    if (status === customer.status) return res.status(400).json({ success: false, message: `Account is already ${status}` })
    const allowed = TRANSITIONS[customer.status] || []
    if (!allowed.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `A ${customer.status} account cannot be changed to ${status}`,
        allowedStatuses: allowed,
      })
    }
    const note = String(req.body?.note ?? '').trim().slice(0, 300)
    if (['Inactive', 'Rejected'].includes(status) && !note) {
      return res.status(400).json({ success: false, message: 'Please write a reason (it is shown to the customer)' })
    }

    const firstApproval = status === 'Active' && !customer.approvedAt
    const by = String(req.body?.by ?? '').trim().slice(0, 60) || 'Super Admin'
    customer.status = status
    customer.statusNote = status === 'Active' ? '' : note
    customer.statusChangedAt = new Date()
    if (firstApproval) customer.approvedAt = new Date()
    customer.statusHistory = [...(customer.statusHistory || []), { status, note, by, at: new Date() }].slice(-50)
    await customer.save()

    if (status === 'Active') notifyInBackground(customer, accountActivatedNotification(customer, { firstApproval }))

    const stats = await orderStats([customer._id])
    const verb = { Active: firstApproval ? 'approved' : 'activated', Inactive: 'deactivated', Rejected: 'rejected', Pending: 'moved back to review' }
    res.json({
      success: true,
      message: `${customer.fullName} (${customer.userId}) ${verb[status]}`,
      data: toAdminCustomer(customer.toObject(), stats.get(String(customer._id))),
    })
  } catch (error) {
    next(error)
  }
}

/** Startup: the old "Suspended" status is now "Inactive"; accounts made before approval existed count as approved. */
export async function migrateCustomerStatuses() {
  await Customer.collection.updateMany({ status: 'Suspended' }, { $set: { status: 'Inactive' } })
  await Customer.collection.updateMany(
    { status: 'Active', approvedAt: null },
    [{ $set: { approvedAt: '$createdAt' } }],
  )
}
