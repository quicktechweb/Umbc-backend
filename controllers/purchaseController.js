import mongoose from 'mongoose'
import Product from '../models/Product.js'
import { changeStock, recordMovements, revertChanges } from '../services/stockService.js'
import { Purchase, SupplierPayment } from '../models/Purchase.js'
import { MAX_PURCHASE_ITEMS, PURCHASE_PAYMENT_STATUSES } from '../config/purchaseOptions.js'
import PaymentAccount from '../models/PaymentAccount.js'
import { ensureDefaultAccounts, findAccount, removeRef, syncSupplierPaymentLedger } from '../services/accountLedger.js'

/** Names of the active payment accounts (Accounts › Payment Accounts) for the pay-from dropdowns. */
async function activeAccountNames() {
  await ensureDefaultAccounts()
  const list = await PaymentAccount.find({ status: 'Active' }).sort({ isDefault: -1, createdAt: 1 }).lean()
  return list.map((a) => a.name)
}
import { buildPaginationMeta, escapeRegex, getPagination } from '../utils/pagination.js'
import { parseDate } from '../utils/productVariants.js'
import { findSupplier, recalcSupplier, round2 } from '../services/supplierLedger.js'
import { dateRange, parseEntryDate, toSupplierResponse } from './supplierController.js'

const text = (value, max = 200) => String(value ?? '').trim().slice(0, max)

const lineLabel = (line) => `${line.productName}${line.packSize ? ` (${line.packSize})` : ''}`

/* ───────────────────────── options & product picker ───────────────────────── */

/** GET /api/purchases/options — payment accounts and statuses for the forms. */
export async function getPurchaseOptions(req, res, next) {
  try {
    res.json({
      success: true,
      data: { accounts: await activeAccountNames(), paymentStatuses: PURCHASE_PAYMENT_STATUSES, maxItems: MAX_PURCHASE_ITEMS },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/purchases/products?search=napa&supplier=Name&limit=20
 * Product picker for Purchase Entry: product + its variants with current stock and last cost.
 */
export async function searchPurchaseProducts(req, res, next) {
  try {
    const filter = {}
    const search = text(req.query.search, 100)
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i')
      filter.$or = [{ name: rx }, { productId: rx }, { genericName: rx }, { sku: rx }, { 'variants.variantId': rx }]
    }
    if (req.query.supplier) filter.supplier = text(req.query.supplier, 120)
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 50)

    const products = await Product.find(filter)
      .select('productId name genericName brand supplier image purchasePrice newPrice quantity unit status variants')
      .sort({ name: 1 })
      .limit(limit)
      .lean()

    res.json({
      success: true,
      count: products.length,
      data: products.map((p) => ({
        _id: p._id,
        productId: p.productId,
        name: p.name,
        genericName: p.genericName || '',
        brand: p.brand || '',
        supplier: p.supplier || '',
        image: p.image || '',
        unit: p.unit || 'pcs',
        status: p.status,
        purchasePrice: round2(p.purchasePrice),
        price: round2(p.newPrice),
        stock: p.quantity || 0,
        variants: (p.variants || []).map((v) => ({
          variantId: v.variantId,
          packSize: v.packSize || '',
          medicineType: v.medicineType || '',
          price: round2(v.price),
          // last cost of this pack (else the product's)
          purchasePrice: round2(Number(v.purchasePrice) > 0 ? v.purchasePrice : p.purchasePrice),
          stock: v.stock || 0,
          expiryDate: v.expiryDate || null,
        })),
      })),
    })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── validation ───────────────────────── */

/** Validate the item rows and turn them into invoice lines with a product snapshot. */
async function buildPurchaseLines(rawItems) {
  let items = rawItems
  if (typeof items === 'string') {
    try {
      items = JSON.parse(items)
    } catch {
      return { error: 'items must be a JSON array' }
    }
  }
  if (!Array.isArray(items) || items.length === 0) return { error: 'Add at least one medicine' }
  if (items.length > MAX_PURCHASE_ITEMS) return { error: `Maximum ${MAX_PURCHASE_ITEMS} medicines per purchase` }

  const lines = []
  const seen = new Set()

  for (const [index, item] of items.entries()) {
    const row = `Row ${index + 1}`
    const ref = text(item?.product || item?.productId || item?._id, 60)
    if (!ref) return { error: `${row}: select a medicine` }

    const product = await Product.findOne(
      mongoose.isValidObjectId(ref) ? { _id: ref } : { productId: ref.toUpperCase() },
    ).lean()
    if (!product) return { error: `${row}: medicine ${ref} not found` }

    const variants = product.variants || []
    let variant = null
    const variantRef = text(item.variantId, 40).toUpperCase()
    if (variants.length > 0) {
      if (variantRef) {
        variant = variants.find((v) => v.variantId === variantRef)
        if (!variant) return { error: `${row}: ${product.name} has no variant ${variantRef}` }
      } else if (variants.length === 1) {
        variant = variants[0]
      } else {
        return {
          error: `${row}: ${product.name} has ${variants.length} pack sizes — select one (${variants
            .map((v) => `${v.variantId} ${v.packSize}`.trim())
            .join(', ')})`,
        }
      }
    }

    const key = `${product._id}:${variant?.variantId || ''}`
    if (seen.has(key)) return { error: `${row}: ${product.name}${variant ? ` (${variant.packSize})` : ''} is added twice` }
    seen.add(key)

    const quantity = Number(item.quantity ?? item.qty)
    if (!Number.isInteger(quantity) || quantity < 1) return { error: `${row}: quantity must be a whole number (1 or more)` }

    const rawCost = item.unitCost ?? item.costPerUnit
    if (rawCost === undefined || rawCost === null || rawCost === '' || !(Number(rawCost) >= 0)) {
      return { error: `${row}: enter the unit cost (0 or more)` }
    }
    const unitCost = round2(rawCost)

    let expiryDate = null
    if (item.expiryDate) {
      expiryDate = parseDate(item.expiryDate)
      if (!expiryDate) return { error: `${row}: invalid expiry date` }
    }

    lines.push({
      product: product._id,
      productId: product.productId,
      productName: product.name,
      genericName: product.genericName || '',
      brand: product.brand || '',
      image: product.image || '',
      variantId: variant?.variantId || '',
      packSize: variant?.packSize || '',
      medicineType: variant?.medicineType || '',
      batchNo: text(item.batchNo, 60),
      expiryDate,
      quantity,
      unitCost,
      lineTotal: round2(quantity * unitCost),
    })
  }
  return { lines }
}

/* ───────────────────────── stock ───────────────────────── */

/** Add purchased units to stock, remember the latest cost and write Stock Ledger lines. */
async function addStock(lines, purchase) {
  const done = []
  try {
    for (const line of lines) {
      const change = await changeStock({
        product: line.product,
        variantId: line.variantId,
        delta: line.quantity,
        // latest cost: on the pack size it was bought for, or on the product (no pack sizes)
        set: line.variantId ? { 'variants.$.purchasePrice': line.unitCost } : { purchasePrice: line.unitCost },
      })
      if (!change) throw new Error(`${lineLabel(line)} no longer exists`)
      done.push({ ...change, note: line.batchNo ? `Batch ${line.batchNo}` : '' })
    }
  } catch (error) {
    await revertChanges(done)
    throw error
  }
  await recordMovements(done, {
    source: 'purchase',
    reason: `Purchase from ${purchase.supplierName}`,
    reference: purchase.invoiceNo,
    refId: purchase._id,
  })
}

/** Take purchased units back out of stock (delete). Fails if they are already sold. */
async function removeStock(purchase) {
  const done = []
  for (const line of purchase.items) {
    const change = await changeStock({ product: line.product, variantId: line.variantId, delta: -line.quantity })
    if (!change) {
      await revertChanges(done)
      const product = await Product.findById(line.product).lean()
      const available = !product
        ? 0
        : line.variantId
          ? product.variants?.find((v) => v.variantId === line.variantId)?.stock || 0
          : product.quantity || 0
      return {
        error: product
          ? `${lineLabel(line)}: only ${available} of ${line.quantity} purchased units are left in stock (the rest are sold). This purchase cannot be deleted.`
          : `${lineLabel(line)} was deleted from products. This purchase cannot be deleted.`,
      }
    }
    done.push({ ...change, unitCost: line.unitCost })
  }
  await recordMovements(done, {
    source: 'purchase_void',
    reason: `Purchase ${purchase.invoiceNo} deleted`,
    reference: purchase.invoiceNo,
    refId: purchase._id,
  })
  return {}
}

/* ───────────────────────── responses ───────────────────────── */

const toPurchaseResponse = (p) => ({
  _id: p._id,
  invoiceNo: p.invoiceNo,
  supplier: p.supplier,
  supplierId: p.supplierId,
  supplierName: p.supplierName,
  purchaseDate: p.purchaseDate,
  supplierInvoiceNo: p.supplierInvoiceNo || '',
  items: p.items,
  itemCount: p.items?.length || 0,
  totalUnits: p.totalUnits || 0,
  subTotal: round2(p.subTotal),
  discount: round2(p.discount),
  totalAmount: round2(p.totalAmount),
  paidAmount: round2(p.paidAmount),
  dueAmount: round2(p.dueAmount),
  paymentStatus: p.paymentStatus,
  paidFrom: p.paidFrom || '',
  note: p.note || '',
  createdBy: p.createdBy,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
})

const purchaseLookup = (id = '') => {
  const value = String(id).trim()
  return /^[a-f\d]{24}$/i.test(value) ? { _id: value } : { invoiceNo: value.toUpperCase() }
}

/* ───────────────────────── handlers ───────────────────────── */

/** GET /api/purchases?page&limit&search&supplier=SUP-1001&paymentStatus=Due&from&to */
export async function getPurchases(req, res, next) {
  try {
    const filter = {}
    if (req.query.supplier) {
      const supplier = await findSupplier(req.query.supplier)
      if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found' })
      filter.supplier = supplier._id
    }
    if (PURCHASE_PAYMENT_STATUSES.includes(req.query.paymentStatus)) filter.paymentStatus = req.query.paymentStatus
    const range = dateRange(req.query)
    if (range) filter.purchaseDate = range
    const search = text(req.query.search, 100)
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i')
      filter.$or = [
        { invoiceNo: rx },
        { supplierInvoiceNo: rx },
        { supplierName: rx },
        { supplierId: rx },
        { 'items.productName': rx },
        { 'items.productId': rx },
        { 'items.variantId': rx },
        { 'items.packSize': rx },
        { 'items.batchNo': rx },
      ]
    }

    const { page, limit, skip } = getPagination(req.query)
    const [purchases, totalItems, [stats = {}]] = await Promise.all([
      Purchase.find(filter).sort({ purchaseDate: -1, createdAt: -1 }).skip(skip).limit(limit).lean(),
      Purchase.countDocuments(filter),
      Purchase.aggregate([
        { $match: filter },
        {
          $group: {
            _id: null,
            totalInvoices: { $sum: 1 },
            totalUnits: { $sum: '$totalUnits' },
            totalAmount: { $sum: '$totalAmount' },
            totalPaid: { $sum: '$paidAmount' },
            totalDue: { $sum: '$dueAmount' },
          },
        },
      ]),
    ])

    res.json({
      success: true,
      data: purchases.map(toPurchaseResponse),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      summary: {
        totalInvoices: stats.totalInvoices || 0,
        totalUnits: stats.totalUnits || 0,
        totalAmount: round2(stats.totalAmount),
        paidAtPurchase: round2(stats.totalPaid),
        dueAtPurchase: round2(stats.totalDue),
      },
    })
  } catch (error) {
    next(error)
  }
}

/** GET /api/purchases/:id   (:id = PUR-100001 or Mongo _id) */
export async function getPurchaseById(req, res, next) {
  try {
    const purchase = await Purchase.findOne(purchaseLookup(req.params.id)).lean()
    if (!purchase) return res.status(404).json({ success: false, message: 'Purchase not found' })
    const payments = await SupplierPayment.find({ purchase: purchase._id }).lean()
    res.json({ success: true, data: { ...toPurchaseResponse(purchase), payments } })
  } catch (error) {
    next(error)
  }
}

/**
 * POST /api/purchases
 * {
 *   supplier: "SUP-1001", purchaseDate?: "2026-12-14", supplierInvoiceNo?: "CH-55",
 *   items: [{ productId: "PRD-1001", variantId?: "PRD-1001-V01", quantity: 100, unitCost: 4.5, batchNo?, expiryDate? }],
 *   discount?: 0, paidAmount?: 0, paidFrom?: "Cash", note?: ""
 * }
 * Stock goes up, product purchasePrice = latest cost, money paid now becomes a supplier payment.
 */
export async function createPurchase(req, res, next) {
  try {
    const supplierRef = req.body.supplier || req.body.supplierId
    if (!supplierRef) return res.status(400).json({ success: false, message: 'Select a supplier' })
    const supplier = await findSupplier(supplierRef)
    if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found' })
    if (supplier.status !== 'Active') {
      return res.status(400).json({ success: false, message: `${supplier.name} is Inactive — activate it first` })
    }

    const { lines, error } = await buildPurchaseLines(req.body.items)
    if (error) return res.status(400).json({ success: false, message: error })

    const { date, error: dateError } = parseEntryDate(req.body.purchaseDate)
    if (dateError) return res.status(400).json({ success: false, message: dateError })

    const subTotal = round2(lines.reduce((s, l) => s + l.lineTotal, 0))
    const discount = round2(req.body.discount || 0)
    if (!(discount >= 0) || discount > subTotal) {
      return res.status(400).json({ success: false, message: 'Discount must be between 0 and the subtotal' })
    }
    const totalAmount = round2(subTotal - discount)

    const paidAmount = round2(req.body.paidAmount ?? req.body.paidNow ?? 0)
    if (!(paidAmount >= 0)) return res.status(400).json({ success: false, message: 'Paid amount must be 0 or more' })
    if (paidAmount > totalAmount) {
      return res.status(400).json({ success: false, message: `Paid amount cannot be more than the total (৳${totalAmount})` })
    }
    let paidAccount = null
    if (paidAmount > 0) {
      paidAccount = await findAccount(req.body.paidFrom || req.body.account)
      if (!paidAccount || paidAccount.status !== 'Active') {
        return res.status(400).json({ success: false, message: 'Select the payment account you paid from' })
      }
    }
    const paidFrom = paidAccount?.name || ''

    const dueAmount = round2(totalAmount - paidAmount)
    const purchase = new Purchase({
      supplier: supplier._id,
      supplierId: supplier.supplierId,
      supplierName: supplier.name,
      purchaseDate: date,
      supplierInvoiceNo: text(req.body.supplierInvoiceNo, 60),
      items: lines,
      totalUnits: lines.reduce((s, l) => s + l.quantity, 0),
      subTotal,
      discount,
      totalAmount,
      paidAmount,
      dueAmount,
      paymentStatus: dueAmount <= 0 ? 'Paid' : paidAmount > 0 ? 'Partial' : 'Due',
      paidFrom,
      paidFromRef: paidAccount?._id || null,
      note: text(req.body.note, 500),
    })
    await purchase.save() // assigns PUR-100001 …
    try {
      await addStock(lines, purchase)
    } catch (stockError) {
      await purchase.deleteOne()
      return res.status(409).json({ success: false, message: stockError.message })
    }

    if (paidAmount > 0) {
      const before = await recalcSupplier(supplier._id) // includes this purchase
      const payment = await SupplierPayment.create({
        supplier: supplier._id,
        supplierId: supplier.supplierId,
        supplierName: supplier.name,
        amount: paidAmount,
        account: paidFrom,
        accountRef: paidAccount._id,
        note: `Paid with purchase ${purchase.invoiceNo}`,
        paymentDate: date,
        source: 'purchase',
        purchase: purchase._id,
        invoiceNo: purchase.invoiceNo,
        dueBefore: before.dueBalance,
        dueAfter: round2(before.dueBalance - paidAmount),
      })
      await syncSupplierPaymentLedger(payment) // money out of the account (Cash Flow)
    }
    const fresh = await recalcSupplier(supplier._id)

    res.status(201).json({
      success: true,
      message: `Purchase ${purchase.invoiceNo} saved — ${purchase.totalUnits} unit(s) added to stock`,
      data: { ...toPurchaseResponse(purchase.toObject()), supplierBalance: toSupplierResponse(fresh) },
    })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/purchases/:id — stock goes back down, its payment is removed, supplier recalculated. */
export async function deletePurchase(req, res, next) {
  try {
    const purchase = await Purchase.findOne(purchaseLookup(req.params.id))
    if (!purchase) return res.status(404).json({ success: false, message: 'Purchase not found' })

    const { error } = await removeStock(purchase)
    if (error) return res.status(409).json({ success: false, message: error })

    const payments = await SupplierPayment.find({ purchase: purchase._id }, { _id: 1 }).lean()
    for (const pay of payments) await removeRef('supplier_payment', pay._id) // money back to the account
    await SupplierPayment.deleteMany({ purchase: purchase._id })
    await purchase.deleteOne()
    const fresh = await recalcSupplier(purchase.supplier)

    res.json({
      success: true,
      message: `Purchase ${purchase.invoiceNo} deleted — stock and supplier balance rolled back`,
      data: { invoiceNo: purchase.invoiceNo, supplierBalance: fresh ? toSupplierResponse(fresh) : null },
    })
  } catch (error) {
    next(error)
  }
}
