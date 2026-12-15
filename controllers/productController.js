import mongoose from 'mongoose'
import * as XLSX from 'xlsx'
import Product from '../models/Product.js'
import { logProductStockChanges } from '../services/stockService.js'
import BranchStock from '../models/BranchStock.js'
import { Category, Brand, HealthConcern } from '../models/Catalog.js'
import { normalizeVariants, parseDate } from '../utils/productVariants.js'
import { getPagination, buildPaginationMeta, escapeRegex } from '../utils/pagination.js'
import { computeStockInfo, parseLowStockAlert } from '../utils/stockStatus.js'

/**
 * Generate sequential unique productId like PRD-1001, PRD-1002...
 */
async function getNextProductNumber() {
  const latest = await Product.find({}, { productId: 1 }).lean()
  let maxNum = 1000
  for (const doc of latest) {
    const match = /^PRD-(\d+)$/i.exec(doc.productId || '')
    if (match) {
      const n = Number(match[1])
      if (n > maxNum) maxNum = n
    }
  }
  return maxNum + 1
}

/** ["hc-1001", "HC-1002"] or "HC-1001,HC-1002" → unique upper-case ids */
function normalizeHealthConcerns(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : []
  return [
    ...new Set(
      list
        .map((v) => (typeof v === 'object' && v ? v.healthConcernId : v))
        .map((v) => String(v || '').trim().toUpperCase())
        .filter(Boolean),
    ),
  ]
}

/** A product belongs to at most one Top Health Concern. */
const MAX_HEALTH_CONCERNS = 1

/** Read health concerns from a body, accepting common key spellings. */
const pickHealthConcerns = (body = {}) =>
  body.healthConcerns ?? body.healthConcernIds ?? body.healthConcern ?? undefined

/**
 * Resolve health concerns sent by any client into a clean list of ids (HC-1001 …).
 * Each item may be: "HC-1001" | Mongo _id | a name ("Diabetes Care") |
 *                   { healthConcernId } | { _id } | { name, image }
 * - Unknown ids → error (so typos are not silently dropped).
 * - Unknown names → the health concern is created automatically.
 * Returns { ids } or { error }.
 */
async function resolveHealthConcerns(raw) {
  let list = raw
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw)
    } catch {
      list = raw.split(',')
    }
  }
  if (!Array.isArray(list)) list = list ? [list] : []

  // A product can belong to only ONE health concern — check before creating anything
  const distinct = new Set(
    list
      .map((item) => (item && typeof item === 'object' ? item.healthConcernId || item._id || item.name : item))
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean),
  )
  if (distinct.size > MAX_HEALTH_CONCERNS) {
    return { error: `Only ${MAX_HEALTH_CONCERNS} health concern can be selected per product` }
  }

  const ids = []
  for (const item of list) {
    const obj = item && typeof item === 'object' ? item : null
    const value = String(obj ? obj.healthConcernId || obj._id || obj.name || '' : item || '').trim()
    if (!value) continue

    let doc = null
    if (/^HC-\d+$/i.test(value)) {
      doc = await HealthConcern.findOne({ healthConcernId: value.toUpperCase() })
      if (!doc) return { error: `Health concern not found: ${value.toUpperCase()}` }
    } else if (/^[a-f\d]{24}$/i.test(value)) {
      doc = await HealthConcern.findById(value)
      if (!doc) return { error: `Health concern not found: ${value}` }
    } else {
      doc = await HealthConcern.findOne({ name: new RegExp(`^${escapeRegex(value)}$`, 'i') })
      if (doc && obj?.image && !doc.image) {
        // existing concern without a picture → use the uploaded one
        doc.image = obj.image
        await doc.save()
      }
      if (!doc) {
        doc = await HealthConcern.create({
          name: value,
          slug: value.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^\w-]+/g, ''),
          image: obj?.image || '',
        })
      }
    }
    if (!ids.includes(doc.healthConcernId)) ids.push(doc.healthConcernId)
  }
  return { ids }
}

function normalizeFlags(raw) {
  if (!raw) return { newArrival: true }
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    const flags = {}
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((key) => {
        flags[key] = true
      })
    return flags
  }
  return {}
}

function normalizeProductPayload(row, generatedId) {
  const purchasePrice = Number(row.purchasePrice)
  const newPrice = Number(row.newPrice ?? row.sellingPrice)
  const oldPrice = row.oldPrice !== undefined && row.oldPrice !== '' ? Number(row.oldPrice) : 0
  const quantity = row.quantity !== undefined && row.quantity !== '' ? Number(row.quantity) : 0

  const errors = []
  if (!String(row.name || '').trim()) errors.push('Product Name is required')
  if (!String(row.category || '').trim()) errors.push('Category is required')
  if (!String(row.supplier || '').trim()) errors.push('Supplier is required')
  if (Number.isNaN(purchasePrice) || purchasePrice <= 0) errors.push('Purchase Price must be > 0')
  if (Number.isNaN(newPrice) || newPrice <= 0) errors.push('New Price must be > 0')
  if (Number.isNaN(quantity) || quantity < 0) errors.push('Quantity cannot be negative')

  if (errors.length > 0) {
    return { valid: false, reason: errors.join(', ') }
  }

  const imagesArr = Array.isArray(row.images)
    ? row.images.filter(Boolean)
    : typeof row.images === 'string' && row.images.trim()
      ? row.images.split(',').map((s) => s.trim()).filter(Boolean)
      : row.image
        ? [row.image]
        : ['/images/med-tablets.jpg']

  const safeOldPrice = Number.isNaN(oldPrice) ? 0 : oldPrice
  const discountAmount =
    safeOldPrice > 0 && newPrice > 0 && safeOldPrice > newPrice
      ? Number((safeOldPrice - newPrice).toFixed(2))
      : 0
  const discountPercent =
    discountAmount > 0 ? Number(((discountAmount / safeOldPrice) * 100).toFixed(2)) : 0

  return {
    valid: true,
    doc: {
      productId: generatedId,
      name: String(row.name).trim(),
      subTitle: String(row.subTitle || '').trim(),
      genericName: String(row.genericName || '').trim(),
      sku: String(row.sku || '').trim(),
      category: String(row.category).trim(),
      subCategory: String(row.subCategory || '').trim(),
      childCategory: String(row.childCategory || '').trim(),
      brand: String(row.brand || 'UMBC Pharma').trim(),
      supplier: String(row.supplier).trim(),
      unit: String(row.unit || 'pcs').trim(),
      purchasePrice,
      oldPrice: safeOldPrice,
      newPrice,
      discountPercent,
      discountAmount,
      sellingPrice: newPrice,
      quantity,
      lowStockAlert: parseLowStockAlert(row.lowStockAlert),
      productType: String(row.productType || 'Direct').trim(),
      preorder: row.preorder === 'Yes' ? 'Yes' : 'No',
      expiryDate: parseDate(row.expiryDate),
      status: row.status === 'Inactive' ? 'Inactive' : 'Active',
      image: imagesArr[0] || '/images/med-tablets.jpg',
      images: imagesArr,
      flags: normalizeFlags(row.flags),
      healthConcerns: normalizeHealthConcerns(row.healthConcerns),
      variants: normalizeVariants(row.variants, generatedId),
      description: String(row.description || '').trim(),
    },
  }
}

const PRODUCT_SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  price_asc: { newPrice: 1, _id: 1 },
  price_desc: { newPrice: -1, _id: -1 },
  name_asc: { name: 1, _id: 1 },
  name_desc: { name: -1, _id: -1 },
  stock_asc: { quantity: 1, _id: 1 },
  stock_desc: { quantity: -1, _id: -1 },
}

const EXACT_FILTERS = [
  'category',
  'subCategory',
  'childCategory',
  'brand',
  'supplier',
  'productType',
  'status',
]

/** Build a Mongo filter from query params (shared by list + stats). */
function buildProductFilter(query = {}) {
  const filter = {}

  EXACT_FILTERS.forEach((key) => {
    const value = String(query[key] ?? '').trim()
    if (value && value !== 'all') filter[key] = value
  })

  const search = String(query.search ?? query.q ?? '').trim()
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: 'i' }
    filter.$or = [
      { name: rx },
      { genericName: rx },
      { productId: rx },
      { brand: rx },
      { sku: rx },
      { 'variants.variantId': rx },
      { 'variants.sku': rx },
    ]
  }

  // ?flag=trending or ?flag=trending,offer  → products having ALL those display flags
  String(query.flag ?? query.flags ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter((f) => /^[a-zA-Z0-9_]+$/.test(f))
    .forEach((f) => {
      filter[`flags.${f}`] = true
    })

  const minPrice = Number(query.minPrice)
  const maxPrice = Number(query.maxPrice)
  if (query.minPrice !== undefined && Number.isFinite(minPrice)) {
    filter.newPrice = { ...(filter.newPrice || {}), $gte: minPrice }
  }
  if (query.maxPrice !== undefined && Number.isFinite(maxPrice)) {
    filter.newPrice = { ...(filter.newPrice || {}), $lte: maxPrice }
  }

  // ?healthConcern=HC-1001 (or several, comma separated → products in ANY of them)
  const concerns = normalizeHealthConcerns(String(query.healthConcern ?? ''))
  if (concerns.length > 0) filter.healthConcerns = { $in: concerns }

  if (query.inStock === 'true') filter.quantity = { $gt: 0 }
  if (query.inStock === 'false') filter.quantity = { $lte: 0 }

  return filter
}

/**
 * GET /api/products
 * Paginated product list — used by SuperAdmin, website and mobile app.
 *
 * Query params (all optional):
 *   page=1  limit=12 (max 100)
 *   search | q            name / generic / productId / brand / sku / variantId
 *   category subCategory childCategory brand supplier productType status
 *   flag=trending,offer   minPrice  maxPrice  inStock=true|false
 *   sort=newest|oldest|price_asc|price_desc|name_asc|name_desc|stock_asc|stock_desc
 *   includeStats=true     adds catalog totals (total / active / inactive / totalStock)
 */
/** One paginated page of products for a query (shared by list endpoints). */
/**
 * Adds `healthConcern` = { healthConcernId, name, image } (or null) to each product,
 * so the app / website get the Top Health Concern's name + image inside the product data.
 * `healthConcerns` (the id list) stays as it is.
 */
export async function withHealthConcern(products) {
  const list = (Array.isArray(products) ? products : [products]).map((p) =>
    p && typeof p.toObject === 'function' ? p.toObject() : p,
  )
  const ids = [...new Set(list.flatMap((p) => p?.healthConcerns || []))]
  const docs = ids.length
    ? await HealthConcern.find({ healthConcernId: { $in: ids } })
        .select('healthConcernId name image -_id')
        .lean()
    : []
  const byId = new Map(docs.map((d) => [d.healthConcernId, d]))
  const out = list.map((p) => {
    if (!p) return p
    const first = (p.healthConcerns || []).map((id) => byId.get(id)).find(Boolean)
    return {
      ...p,
      stockInfo: computeStockInfo(p),
      healthConcern: first
        ? { healthConcernId: first.healthConcernId, name: first.name, image: first.image || '' }
        : null,
    }
  })
  return Array.isArray(products) ? out : out[0]
}

async function findProductPage(query, extraFilter = {}, projection = null) {
  const { page, limit, skip } = getPagination(query)
  const sortKey = PRODUCT_SORTS[query.sort] ? query.sort : 'newest'
  // extraFilter (set by the route, e.g. the brand from the URL) always wins over query params
  const filter = { ...buildProductFilter(query), ...extraFilter }
  const [items, totalItems] = await Promise.all([
    Product.find(filter, projection).sort(PRODUCT_SORTS[sortKey]).skip(skip).limit(limit).lean(),
    Product.countDocuments(filter),
  ])
  return {
    items: await withHealthConcern(items),
    sortKey,
    pagination: buildPaginationMeta({ page, limit, totalItems }),
  }
}

export async function getProducts(req, res, next) {
  try {
    const [{ items, sortKey, pagination }, statsAgg] = await Promise.all([
      findProductPage(req.query),
      req.query.includeStats === 'true'
        ? Product.aggregate([
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                active: { $sum: { $cond: [{ $eq: ['$status', 'Active'] }, 1, 0] } },
                totalStock: { $sum: { $ifNull: ['$quantity', 0] } },
              },
            },
          ])
        : null,
    ])

    const response = {
      success: true,
      count: items.length,
      data: items,
      pagination,
      sort: sortKey,
    }

    if (statsAgg) {
      const st = statsAgg[0] || { total: 0, active: 0, totalStock: 0 }
      response.stats = {
        total: st.total,
        active: st.active,
        inactive: st.total - st.active,
        totalStock: st.totalStock,
      }
    }

    res.json(response)
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/products/category/:categoryId
 * All products of one category. :categoryId = CAT-1001 (or the category's Mongo _id).
 * Supports the same query params as GET /api/products (page, limit, search, sort, status, …).
 */
export async function getProductsByCategory(req, res, next) {
  try {
    const { categoryId } = req.params
    const lookup = mongoose.Types.ObjectId.isValid(categoryId)
      ? { _id: categoryId }
      : { categoryId: String(categoryId).trim().toUpperCase() }

    const category = await Category.findOne(lookup).lean()
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found' })
    }

    const { items, sortKey, pagination } = await findProductPage({
      ...req.query,
      category: category.name, // the URL decides the category, not the query string
    })

    res.json({
      success: true,
      data: items,
      pagination,
      sort: sortKey,
    })
  } catch (error) {
    next(error)
  }
}

/** Case-insensitive exact match, e.g. "Beximco Pharma" also matches "beximco pharma" */
const exactName = (name = '') => ({ $regex: `^${escapeRegex(name)}$`, $options: 'i' })

/**
 * GET /api/products/brand/:brandId
 * All products of one brand (paginated). :brandId = BRD-1001 (or the brand's Mongo _id).
 * Supports the same query params as GET /api/products:
 *   page, limit, search, sort, status, category, subCategory, flag, minPrice, maxPrice, inStock …
 */
export async function getProductsByBrand(req, res, next) {
  try {
    const brand = await Brand.findOne(Brand.idLookup(req.params.brandId)).lean()
    if (!brand) {
      return res.status(404).json({ success: false, message: 'Brand not found' })
    }

    const { items, sortKey, pagination } = await findProductPage(
      req.query,
      { brand: exactName(brand.name) }, // the URL decides the brand, not the query string
      { variants: 0 }, // brand listing returns products without their variants
    )

    res.json({ success: true, data: items, pagination, sort: sortKey })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/products/health-concern/:healthConcernId
 * All products of one Top Health Concern. :healthConcernId = HC-1001 (or Mongo _id).
 * Same query params as GET /api/products (page, limit, search, sort, status, …).
 */
export async function getProductsByHealthConcern(req, res, next) {
  try {
    const { healthConcernId } = req.params
    const lookup = mongoose.Types.ObjectId.isValid(healthConcernId)
      ? { _id: healthConcernId }
      : { healthConcernId: String(healthConcernId).trim().toUpperCase() }

    const concern = await HealthConcern.findOne(lookup).lean()
    if (!concern) {
      return res.status(404).json({ success: false, message: 'Health concern not found' })
    }

    const { items, sortKey, pagination } = await findProductPage({
      ...req.query,
      healthConcern: concern.healthConcernId, // the URL decides, not the query string
    })

    res.json({ success: true, data: items, pagination, sort: sortKey })
  } catch (error) {
    next(error)
  }
}

export async function getProductById(req, res, next) {
  try {
    const { id } = req.params
    const query = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { productId: id.toUpperCase() }] }
      : { productId: id.toUpperCase() }

    const product = await Product.findOne(query)
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' })
    }
    res.json({ success: true, data: await withHealthConcern(product) })
  } catch (error) {
    next(error)
  }
}

export async function createProduct(req, res, next) {
  try {
    const nextNum = await getNextProductNumber()
    const productId = `PRD-${nextNum}`
    const resolved = await resolveHealthConcerns(pickHealthConcerns(req.body))
    if (resolved.error) {
      return res.status(400).json({ success: false, message: resolved.error })
    }
    const checked = normalizeProductPayload({ ...req.body, healthConcerns: resolved.ids }, productId)
    if (!checked.valid) {
      return res.status(400).json({ success: false, message: checked.reason })
    }
    const product = await Product.create(checked.doc)
    await logProductStockChanges(null, product) // opening stock → Stock Ledger
    res.status(201).json({ success: true, data: await withHealthConcern(product) })
  } catch (error) {
    next(error)
  }
}

/**
 * Bulk import products from CSV/Excel file (req.file) OR JSON array (req.body.rows).
 * Returns per-row success/failure breakdown so the UI can show failed rows & retry individually.
 */
export async function bulkImportProducts(req, res, next) {
  try {
    let rows = []
    if (req.file?.buffer) {
      const workbook = XLSX.read(req.file.buffer, { type: 'buffer' })
      const firstSheet = workbook.SheetNames[0]
      if (firstSheet) {
        rows = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheet], { defval: '' })
      }
    } else if (Array.isArray(req.body?.rows)) {
      rows = req.body.rows
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No product rows found in uploaded file or payload',
      })
    }

    let nextNum = await getNextProductNumber()
    const imported = []
    const failed = []

    for (let i = 0; i < rows.length; i += 1) {
      const rawRow = rows[i]
      const rowNumber = rawRow.rowNumber || i + 1
      const candidateId = `PRD-${nextNum}`
      const resolved = await resolveHealthConcerns(pickHealthConcerns(rawRow))
      if (resolved.error) {
        failed.push({ rowNumber, data: rawRow, reason: resolved.error })
        continue
      }
      const checked = normalizeProductPayload({ ...rawRow, healthConcerns: resolved.ids }, candidateId)

      if (!checked.valid) {
        failed.push({ rowNumber, data: rawRow, reason: checked.reason })
        continue
      }

      try {
        const created = await Product.create(checked.doc)
        await logProductStockChanges(null, created)
        imported.push(created)
        nextNum += 1
      } catch (err) {
        failed.push({
          rowNumber,
          data: rawRow,
          reason: err.message || 'Database insert error',
        })
      }
    }

    res.status(200).json({
      success: true,
      total: rows.length,
      importedCount: imported.length,
      failedCount: failed.length,
      imported,
      failed,
    })
  } catch (error) {
    next(error)
  }
}

export async function updateProduct(req, res, next) {
  try {
    const existing = await Product.findById(req.params.id)
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Product not found' })
    }

    // productId / _id are immutable; never let the client overwrite them
    const { _id, productId, createdAt, updatedAt, __v, healthConcernIds, healthConcern, ...update } =
      req.body

    if (update.variants !== undefined) {
      update.variants = normalizeVariants(update.variants, existing.productId)
    }
    const rawConcerns = pickHealthConcerns(req.body)
    if (rawConcerns !== undefined) {
      const resolved = await resolveHealthConcerns(rawConcerns)
      if (resolved.error) {
        return res.status(400).json({ success: false, message: resolved.error })
      }
      update.healthConcerns = resolved.ids
    }
    if (update.newPrice !== undefined) {
      update.sellingPrice = Number(update.newPrice) || 0
    }
    if (update.expiryDate !== undefined) {
      update.expiryDate = parseDate(update.expiryDate)
    }
    if (update.lowStockAlert !== undefined) {
      update.lowStockAlert = parseLowStockAlert(update.lowStockAlert, existing.lowStockAlert)
    }
    delete update.stockInfo // computed, never stored

    const before = existing.toObject()
    existing.set(update)
    const product = await existing.save()
    await logProductStockChanges(before, product) // stock typed on the form → Stock Ledger
    res.json({ success: true, data: await withHealthConcern(product) })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/products/variants/:variantId
 * Find a single variant (and its parent product) by its unique variant id, e.g. PRD-1001-V02
 */
export async function getProductByVariantId(req, res, next) {
  try {
    const variantId = String(req.params.variantId || '').trim().toUpperCase()
    const product = await Product.findOne({ 'variants.variantId': variantId })
    if (!product) {
      return res.status(404).json({ success: false, message: 'Variant not found' })
    }
    const variant = product.variants.find((v) => v.variantId === variantId)
    res.json({ success: true, data: { product: await withHealthConcern(product), variant } })
  } catch (error) {
    next(error)
  }
}

export async function deleteProduct(req, res, next) {
  try {
    const product = await Product.findByIdAndDelete(req.params.id)
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' })
    }
    await BranchStock.deleteMany({ productId: product._id })
    res.json({ success: true, message: 'Product deleted' })
  } catch (error) {
    next(error)
  }
}

export async function getBranchStock(req, res, next) {
  try {
    const filter = req.branchScope ? { branchId: req.branchScope } : {}
    const stock = await BranchStock.find(filter)
      .populate('branchId', 'code name')
      .populate('productId')
    res.json({ success: true, count: stock.length, data: stock })
  } catch (error) {
    next(error)
  }
}

export async function adjustBranchStock(req, res, next) {
  try {
    const { branchId, productId, qty, minAlert } = req.body
    const targetBranch = req.branchScope || branchId
    if (!targetBranch || !productId || qty === undefined) {
      return res.status(400).json({
        success: false,
        message: 'branchId, productId, and qty are required',
      })
    }

    const record = await BranchStock.findOneAndUpdate(
      { branchId: targetBranch, productId },
      {
        $set: {
          qty: Math.max(0, Number(qty)),
          ...(minAlert !== undefined ? { minAlert: Number(minAlert) } : {}),
          lastRestockedAt: new Date(),
        },
      },
      { upsert: true, new: true },
    )
    res.json({ success: true, data: record })
  } catch (error) {
    next(error)
  }
}

export async function transferStock(req, res, next) {
  try {
    const { fromBranchId, toBranchId, productId, qty } = req.body
    const transferQty = Number(qty)
    if (!fromBranchId || !toBranchId || !productId || transferQty <= 0) {
      return res.status(400).json({
        success: false,
        message: 'fromBranchId, toBranchId, productId, and positive qty are required',
      })
    }

    const source = await BranchStock.findOne({ branchId: fromBranchId, productId })
    if (!source || source.qty < transferQty) {
      return res.status(400).json({
        success: false,
        message: 'Insufficient stock in source branch',
      })
    }

    source.qty -= transferQty
    await source.save()

    const dest = await BranchStock.findOneAndUpdate(
      { branchId: toBranchId, productId },
      { $inc: { qty: transferQty }, $set: { lastRestockedAt: new Date() } },
      { upsert: true, new: true },
    )

    res.json({ success: true, message: 'Stock transferred', data: { source, dest } })
  } catch (error) {
    next(error)
  }
}

/**
 * Startup task: give a variantId (PRD-1001-V01 …) to variants of products saved
 * before variant ids existed. Saving runs the model hook that assigns the ids.
 */
export async function syncProductVariantIds() {
  const products = await Product.find({
    variants: { $elemMatch: { $or: [{ variantId: { $exists: false } }, { variantId: null }, { variantId: '' }] } },
  })
  for (const product of products) {
    await product.save()
  }
  if (products.length > 0) {
    console.log(`Assigned variant ids on ${products.length} existing products`)
  }
}
