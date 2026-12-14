import { Supplier } from '../models/Catalog.js'
import Product from '../models/Product.js'
import { Purchase, SupplierPayment } from '../models/Purchase.js'
import { findAccount, removeRef, syncSupplierPaymentLedger } from '../services/accountLedger.js'
import { buildPaginationMeta, escapeRegex, getPagination } from '../utils/pagination.js'
import { buildStatement, findSupplier, recalcSupplier, round2 } from '../services/supplierLedger.js'

/* ───────────────────────── helpers ───────────────────────── */

const text = (value, max = 200) => String(value ?? '').trim().slice(0, max)

/** Phone in comparable form: last 11 digits (01XXXXXXXXX). */
const phoneKey = (phone) => String(phone || '').replace(/\D/g, '').slice(-11)

const SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  name: { name: 1, _id: 1 },
  due_desc: { dueBalance: -1, _id: -1 },
  due_asc: { dueBalance: 1, _id: 1 },
  purchased_desc: { totalPurchased: -1, _id: -1 },
}

/** ?from=YYYY-MM-DD&to=YYYY-MM-DD → Mongo date range, or null. */
export function dateRange(query = {}) {
  const range = {}
  if (/^\d{4}-\d{2}-\d{2}$/.test(query.from || '')) range.$gte = new Date(`${query.from}T00:00:00`)
  if (/^\d{4}-\d{2}-\d{2}$/.test(query.to || '')) range.$lte = new Date(`${query.to}T23:59:59.999`)
  return Object.keys(range).length ? range : null
}

/** Parse a payment / purchase date: defaults to now, never in the future. */
export function parseEntryDate(value) {
  if (value === undefined || value === null || value === '') return { date: new Date() }
  // "YYYY-MM-DD" (date picker) → that day in Bangladesh: now if it is today, else midday
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
    const today = new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10)
    if (value === today) return { date: new Date() }
    if (value > today) return { error: 'Date cannot be in the future' }
    return { date: new Date(`${value}T12:00:00.000+06:00`) }
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return { error: 'Invalid date' }
  if (date.getTime() > Date.now() + 24 * 60 * 60 * 1000) return { error: 'Date cannot be in the future' }
  return { date }
}

/** Validate supplier form fields. `partial` = only check what was sent (update). */
async function readSupplierFields(body = {}, { partial = false, excludeId = null } = {}) {
  const fields = {}
  const has = (key) => body[key] !== undefined

  if (!partial || has('name')) {
    fields.name = text(body.name, 120).replace(/\s+/g, ' ')
    if (!fields.name) return { error: 'Supplier name is required' }
    const sameName = await Supplier.findOne({
      name: new RegExp(`^${escapeRegex(fields.name)}$`, 'i'),
      ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    }).lean()
    if (sameName) return { error: `Supplier "${sameName.name}" already exists (${sameName.supplierId})`, status: 409 }
  }

  if (!partial || has('phone')) {
    fields.phone = text(body.phone, 20)
    if (fields.phone) {
      const key = phoneKey(fields.phone)
      if (key.length < 10) return { error: 'Enter a valid phone number' }
      const samePhone = await Supplier.findOne({
        phone: { $regex: `${key}$` },
        ...(excludeId ? { _id: { $ne: excludeId } } : {}),
      }).lean()
      if (samePhone) {
        return { error: `Phone ${fields.phone} already belongs to supplier "${samePhone.name}"`, status: 409 }
      }
    }
  }

  if (!partial || has('email')) {
    fields.email = text(body.email, 120).toLowerCase()
    if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) return { error: 'Enter a valid email' }
  }

  for (const key of ['tradeName', 'tradeLicenseNo', 'contactPerson', 'address', 'note']) {
    if (!partial || has(key)) fields[key] = text(body[key], key === 'address' || key === 'note' ? 500 : 120)
  }

  if (!partial || has('openingBalance')) {
    const opening = body.openingBalance === '' || body.openingBalance === undefined ? 0 : Number(body.openingBalance)
    if (!Number.isFinite(opening) || opening < 0) return { error: 'Opening balance must be 0 or more' }
    fields.openingBalance = round2(opening)
  }

  if (has('status')) {
    if (!['Active', 'Inactive'].includes(body.status)) return { error: 'Status must be Active or Inactive' }
    fields.status = body.status
  }

  return { fields }
}

const toSupplierResponse = (s) => ({
  _id: s._id,
  supplierId: s.supplierId,
  name: s.name,
  tradeName: s.tradeName || '',
  tradeLicenseNo: s.tradeLicenseNo || '',
  contactPerson: s.contactPerson || '',
  phone: s.phone || '',
  email: s.email || '',
  address: s.address || '',
  note: s.note || '',
  openingBalance: round2(s.openingBalance),
  totalPurchased: round2(s.totalPurchased),
  totalPaid: round2(s.totalPaid),
  dueBalance: round2(s.dueBalance),
  advanceBalance: round2(s.advanceBalance),
  purchaseCount: s.purchaseCount || 0,
  lastPurchaseAt: s.lastPurchaseAt || null,
  lastPaymentAt: s.lastPaymentAt || null,
  status: s.status,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
})

/* ───────────────────────── suppliers ───────────────────────── */

/**
 * GET /api/suppliers?page=1&limit=12&search=&status=Active&hasDue=true&sort=newest
 * GET /api/suppliers?all=true   → every supplier (lightweight, for dropdowns)
 */
export async function getSuppliers(req, res, next) {
  try {
    const filter = {}
    if (['Active', 'Inactive'].includes(req.query.status)) filter.status = req.query.status
    if (req.query.hasDue === 'true') filter.dueBalance = { $gt: 0 }
    if (req.query.hasDue === 'false') filter.dueBalance = { $lte: 0 }
    const search = text(req.query.search, 100)
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i')
      filter.$or = [{ name: rx }, { tradeName: rx }, { supplierId: rx }, { phone: rx }, { email: rx }, { contactPerson: rx }]
    }

    if (req.query.all === 'true') {
      const suppliers = await Supplier.find(filter).sort({ name: 1 }).lean()
      return res.json({ success: true, count: suppliers.length, data: suppliers.map(toSupplierResponse) })
    }

    const { page, limit, skip } = getPagination(req.query)
    const sort = SORTS[req.query.sort] || SORTS.newest
    const [suppliers, totalItems, [stats = {}]] = await Promise.all([
      Supplier.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      Supplier.countDocuments(filter),
      Supplier.aggregate([
        { $match: filter },
        {
          $group: {
            _id: null,
            totalSuppliers: { $sum: 1 },
            activeSuppliers: { $sum: { $cond: [{ $eq: ['$status', 'Active'] }, 1, 0] } },
            suppliersWithDue: { $sum: { $cond: [{ $gt: ['$dueBalance', 0] }, 1, 0] } },
            totalPurchased: { $sum: '$totalPurchased' },
            totalPaid: { $sum: '$totalPaid' },
            totalDue: { $sum: '$dueBalance' },
            totalAdvance: { $sum: '$advanceBalance' },
          },
        },
      ]),
    ])

    res.json({
      success: true,
      data: suppliers.map(toSupplierResponse),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      summary: {
        totalSuppliers: stats.totalSuppliers || 0,
        activeSuppliers: stats.activeSuppliers || 0,
        suppliersWithDue: stats.suppliersWithDue || 0,
        totalPurchased: round2(stats.totalPurchased),
        totalPaid: round2(stats.totalPaid),
        totalDue: round2(stats.totalDue),
        totalAdvance: round2(stats.totalAdvance),
      },
    })
  } catch (error) {
    next(error)
  }
}

/** GET /api/suppliers/:id   (:id = SUP-1001 or Mongo _id) */
export async function getSupplierById(req, res, next) {
  try {
    const supplier = await findSupplier(req.params.id)
    if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found' })
    const [recentPurchases, recentPayments] = await Promise.all([
      Purchase.find({ supplier: supplier._id })
        .select('invoiceNo purchaseDate totalAmount paidAmount dueAmount paymentStatus totalUnits')
        .sort({ purchaseDate: -1, createdAt: -1 })
        .limit(5)
        .lean(),
      SupplierPayment.find({ supplier: supplier._id })
        .select('paymentId paymentDate amount account source invoiceNo note')
        .sort({ paymentDate: -1, createdAt: -1 })
        .limit(5)
        .lean(),
    ])
    res.json({ success: true, data: { ...toSupplierResponse(supplier), recentPurchases, recentPayments } })
  } catch (error) {
    next(error)
  }
}

/** POST /api/suppliers */
export async function createSupplier(req, res, next) {
  try {
    const { fields, error, status } = await readSupplierFields(req.body)
    if (error) return res.status(status || 400).json({ success: false, message: error })
    const created = await Supplier.create(fields)
    const supplier = await recalcSupplier(created._id)
    res.status(201).json({ success: true, message: 'Supplier added', data: toSupplierResponse(supplier) })
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ success: false, message: 'Supplier already exists' })
    next(error)
  }
}

/** PUT /api/suppliers/:id — balances are recalculated, never typed in. */
export async function updateSupplier(req, res, next) {
  try {
    const supplier = await findSupplier(req.params.id)
    if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found' })

    const { fields, error, status } = await readSupplierFields(req.body, { partial: true, excludeId: supplier._id })
    if (error) return res.status(status || 400).json({ success: false, message: error })

    const oldName = supplier.name
    await Supplier.updateOne({ _id: supplier._id }, { $set: fields })

    // Renamed → keep names on purchases, payments and products in step
    if (fields.name && fields.name !== oldName) {
      await Promise.all([
        Purchase.updateMany({ supplier: supplier._id }, { $set: { supplierName: fields.name } }),
        SupplierPayment.updateMany({ supplier: supplier._id }, { $set: { supplierName: fields.name } }),
        Product.updateMany({ supplier: oldName }, { $set: { supplier: fields.name } }),
      ])
    }

    const fresh = await recalcSupplier(supplier._id)
    res.json({ success: true, message: 'Supplier updated', data: toSupplierResponse(fresh) })
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ success: false, message: 'Supplier name already exists' })
    next(error)
  }
}

/** DELETE /api/suppliers/:id — only when it has no purchases, payments or products. */
export async function deleteSupplier(req, res, next) {
  try {
    const supplier = await findSupplier(req.params.id)
    if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found' })

    const [purchases, payments, products] = await Promise.all([
      Purchase.countDocuments({ supplier: supplier._id }),
      SupplierPayment.countDocuments({ supplier: supplier._id }),
      Product.countDocuments({ supplier: supplier.name }),
    ])
    if (purchases || payments || products) {
      const used = [
        purchases && `${purchases} purchase(s)`,
        payments && `${payments} payment(s)`,
        products && `${products} product(s)`,
      ].filter(Boolean)
      return res.status(409).json({
        success: false,
        message: `${supplier.name} has ${used.join(', ')} — it cannot be deleted. Set it Inactive instead.`,
      })
    }

    await supplier.deleteOne()
    res.json({ success: true, message: 'Supplier deleted', data: { supplierId: supplier.supplierId } })
  } catch (error) {
    next(error)
  }
}

/** GET /api/suppliers/:id/statement?from=YYYY-MM-DD&to=YYYY-MM-DD */
export async function getSupplierStatement(req, res, next) {
  try {
    const supplier = await findSupplier(req.params.id)
    if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found' })
    const fresh = await recalcSupplier(supplier._id)
    const statement = await buildStatement(fresh, { from: req.query.from, to: req.query.to })
    res.json({ success: true, data: { supplier: toSupplierResponse(fresh), ...statement } })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── supplier payments ───────────────────────── */

const toPaymentResponse = (p) => ({
  _id: p._id,
  paymentId: p.paymentId,
  supplier: p.supplier,
  supplierId: p.supplierId,
  supplierName: p.supplierName,
  amount: round2(p.amount),
  account: p.account,
  reference: p.reference || '',
  note: p.note || '',
  paymentDate: p.paymentDate,
  source: p.source,
  invoiceNo: p.invoiceNo || '',
  dueBefore: round2(p.dueBefore),
  dueAfter: round2(p.dueAfter),
  createdAt: p.createdAt,
})

/** GET /api/supplier-payments?page&limit&search&supplier=SUP-1001&account&source&from&to */
export async function getSupplierPayments(req, res, next) {
  try {
    const filter = {}
    if (req.query.supplier) {
      const supplier = await findSupplier(req.query.supplier)
      if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found' })
      filter.supplier = supplier._id
    }
    if (req.query.account) filter.account = text(req.query.account, 60)
    if (['manual', 'purchase'].includes(req.query.source)) filter.source = req.query.source
    const range = dateRange(req.query)
    if (range) filter.paymentDate = range
    const search = text(req.query.search, 100)
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i')
      filter.$or = [{ supplierName: rx }, { supplierId: rx }, { paymentId: rx }, { account: rx }, { reference: rx }, { note: rx }, { invoiceNo: rx }]
    }

    const { page, limit, skip } = getPagination(req.query)
    const [payments, totalItems, [stats = {}]] = await Promise.all([
      SupplierPayment.find(filter).sort({ paymentDate: -1, createdAt: -1 }).skip(skip).limit(limit).lean(),
      SupplierPayment.countDocuments(filter),
      SupplierPayment.aggregate([
        { $match: filter },
        { $group: { _id: null, count: { $sum: 1 }, total: { $sum: '$amount' } } },
      ]),
    ])

    res.json({
      success: true,
      data: payments.map(toPaymentResponse),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      summary: { totalPayments: stats.count || 0, totalAmount: round2(stats.total) },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * POST /api/supplier-payments  { supplier, amount, account, reference?, note?, paymentDate? }
 * POST /api/suppliers/:id/payments  (same body, supplier from the url)
 */
export async function createSupplierPayment(req, res, next) {
  try {
    const supplierRef = req.params.id || req.body.supplier || req.body.supplierId
    if (!supplierRef) return res.status(400).json({ success: false, message: 'Select a supplier' })
    const supplier = await findSupplier(supplierRef)
    if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found' })

    const amount = round2(req.body.amount)
    if (!(amount > 0)) return res.status(400).json({ success: false, message: 'Amount must be greater than 0' })

    const account = await findAccount(req.body.account || req.body.accountId)
    if (!account || account.status !== 'Active') {
      return res.status(400).json({ success: false, message: 'Select the payment account the money was paid from' })
    }

    const { date, error } = parseEntryDate(req.body.paymentDate)
    if (error) return res.status(400).json({ success: false, message: error })

    const current = await recalcSupplier(supplier._id)
    if (amount > current.dueBalance) {
      return res.status(400).json({
        success: false,
        message:
          current.dueBalance > 0
            ? `Amount is more than the due balance (৳${current.dueBalance.toLocaleString()})`
            : `${supplier.name} has no due balance`,
        dueBalance: current.dueBalance,
      })
    }

    const payment = await SupplierPayment.create({
      supplier: supplier._id,
      supplierId: supplier.supplierId,
      supplierName: supplier.name,
      amount,
      account: account.name,
      accountRef: account._id,
      reference: text(req.body.reference, 100),
      note: text(req.body.note, 300),
      paymentDate: date,
      source: 'manual',
      dueBefore: current.dueBalance,
      dueAfter: round2(current.dueBalance - amount),
    })
    await syncSupplierPaymentLedger(payment) // money out of the account (Cash Flow)
    const fresh = await recalcSupplier(supplier._id)

    res.status(201).json({
      success: true,
      message: `Paid ৳${amount.toLocaleString()} to ${supplier.name}`,
      data: { payment: toPaymentResponse(payment.toObject()), supplier: toSupplierResponse(fresh) },
    })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/supplier-payments/:id — manual payments only (purchase payments go with their purchase). */
export async function deleteSupplierPayment(req, res, next) {
  try {
    const id = String(req.params.id || '').trim()
    const payment = await SupplierPayment.findOne(SupplierPayment.idLookup(id))
    if (!payment) return res.status(404).json({ success: false, message: 'Payment not found' })
    if (payment.source === 'purchase') {
      return res.status(409).json({
        success: false,
        message: `This payment was made with purchase ${payment.invoiceNo}. Delete that purchase to remove it.`,
      })
    }
    await removeRef('supplier_payment', payment._id)
    await payment.deleteOne()
    const fresh = await recalcSupplier(payment.supplier)
    res.json({
      success: true,
      message: 'Payment deleted',
      data: { paymentId: payment.paymentId, supplier: fresh ? toSupplierResponse(fresh) : null },
    })
  } catch (error) {
    next(error)
  }
}

export { toSupplierResponse }
