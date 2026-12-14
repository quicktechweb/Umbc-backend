import Product from '../models/Product.js'
import StockMovement from '../models/StockMovement.js'
import { buildPaginationMeta, escapeRegex, getPagination } from '../utils/pagination.js'
import { DEFAULT_LOW_STOCK_ALERT, computeStockInfo } from '../utils/stockStatus.js'
import { productMatch, stockItemProject, stockItemStages, toStockItem } from '../utils/stockPipeline.js'
import { changeStock, recordMovements, revertChanges } from '../services/stockService.js'
import { dateRange } from './adminOrderController.js'
import {
  ADJUSTMENT_REASONS,
  MAX_ADJUST_ITEMS,
  MAX_ADJUST_QTY,
  SOURCE_LABELS,
  STOCK_SOURCES,
} from '../config/inventoryOptions.js'

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const text = (v, max = 300) => String(v ?? '').trim().slice(0, max)

/* ───────────────────────── item lookup ───────────────────────── */

const VARIANT_ID = /^PRD-\d+-V\d+$/i
const PRODUCT_ID = /^PRD-\d+$/i

/**
 * Find a stock item by any code a person or scanner may send:
 * variant id (PRD-1001-V01), product id (PRD-1001), Mongo _id, or SKU / batch code.
 * Returns { product, matches: [variantId | ''] } — several matches when a product has
 * more than one pack size and the code names only the product.
 */
async function findItems(rawCode) {
  const code = text(rawCode, 120)
  if (!code) return null
  let product = null
  let variantIds = null

  if (VARIANT_ID.test(code)) {
    const id = code.toUpperCase()
    product = await Product.findOne({ 'variants.variantId': id })
    if (product) variantIds = [id]
  }
  if (!product && /^[a-f\d]{24}$/i.test(code)) product = await Product.findById(code)
  if (!product && PRODUCT_ID.test(code)) product = await Product.findOne({ productId: code.toUpperCase() })
  if (!product) {
    const rx = new RegExp(`^${escapeRegex(code)}$`, 'i')
    product = await Product.findOne({ $or: [{ 'variants.sku': rx }, { sku: rx }] })
    if (product) {
      const bySku = product.variants.filter((v) => rx.test(v.sku || '')).map((v) => v.variantId)
      if (bySku.length) variantIds = bySku
    }
  }
  if (!product) return null
  if (!variantIds) variantIds = product.variants.length ? product.variants.map((v) => v.variantId) : ['']
  return { product, matches: variantIds }
}

/** One stock item, shaped like the /stock rows. */
function itemFromProduct(p, variantId = '') {
  const info = computeStockInfo(p)
  const v = variantId ? p.variants.find((x) => x.variantId === variantId) : null
  const vInfo = v ? info.variants.find((x) => x.variantId === variantId) : null
  const stock = v ? vInfo.stock : info.totalStock
  const price = v ? Number(v.price) || 0 : Number(p.newPrice) || 0
  const cost = Number(v?.purchasePrice) > 0 ? Number(v.purchasePrice) : Number(p.purchasePrice) || 0
  return {
    _id: p._id,
    itemId: variantId || p.productId,
    productId: p.productId,
    variantId,
    name: p.name,
    genericName: p.genericName || '',
    brand: p.brand || '',
    category: p.category || '',
    supplier: p.supplier || '',
    image: p.image || '',
    unit: p.unit || 'pcs',
    productStatus: p.status,
    packSize: v?.packSize || '',
    medicineType: v?.medicineType || '',
    sku: (v ? v.sku : p.sku) || '',
    price: round2(price),
    purchasePrice: round2(cost),
    expiryDate: (v ? v.expiryDate : p.expiryDate) || null,
    stock,
    lowStockAlert: v ? vInfo.lowStockAlert : info.lowStockAlert,
    status: v ? vInfo.status : info.status,
    costValue: round2(stock * cost),
    retailValue: round2(stock * price),
  }
}

/* ───────────────────────── options ───────────────────────── */

/** GET /api/inventory/options — reasons, sources, categories / brands / suppliers for filters. */
export async function getInventoryOptions(req, res, next) {
  try {
    const [categories, brands, suppliers] = await Promise.all([
      Product.distinct('category'),
      Product.distinct('brand'),
      Product.distinct('supplier'),
    ])
    const clean = (arr) => arr.filter(Boolean).sort((a, b) => a.localeCompare(b))
    res.json({
      success: true,
      data: {
        reasons: ADJUSTMENT_REASONS,
        sources: STOCK_SOURCES.map((key) => ({ key, label: SOURCE_LABELS[key] })),
        categories: clean(categories),
        brands: clean(brands),
        suppliers: clean(suppliers),
        defaultLowStockAlert: DEFAULT_LOW_STOCK_ALERT,
        maxItems: MAX_ADJUST_ITEMS,
      },
    })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── All Stock ───────────────────────── */

const STOCK_SORTS = {
  name: { name: 1, packSize: 1 },
  stock_asc: { stock: 1, name: 1 },
  stock_desc: { stock: -1, name: 1 },
  value_desc: { costValue: -1, name: 1 },
  urgency: { levelRank: 1, fillRatio: 1, name: 1 },
  updated: { updatedAt: -1, name: 1 },
}
const LEVELS = { in: 'in_stock', low: 'low_stock', out: 'out_of_stock' }

/**
 * GET /api/inventory/stock
 *   ?search&category&brand&supplier&productStatus&status=in|low|out&sort&page&limit
 * One row per stock item. summary counts ignore `status` (for the tabs).
 */
export async function getStock(req, res, next) {
  try {
    const { page, limit, skip } = getPagination(req.query)
    const level = LEVELS[req.query.status]
    const levelMatch = level ? { level } : {}
    const sort = STOCK_SORTS[req.query.sort] || STOCK_SORTS.name

    const [result] = await Product.aggregate([
      { $match: productMatch(req.query) },
      ...stockItemStages(),
      {
        $facet: {
          rows: [{ $match: levelMatch }, { $sort: sort }, { $skip: skip }, { $limit: limit }, { $project: stockItemProject }],
          total: [{ $match: levelMatch }, { $count: 'n' }],
          totals: [
            {
              $group: {
                _id: null,
                items: { $sum: 1 },
                products: { $addToSet: '$_id' },
                units: { $sum: '$stock' },
                costValue: { $sum: '$costValue' },
                retailValue: { $sum: '$retailValue' },
              },
            },
          ],
          levels: [{ $group: { _id: '$level', items: { $sum: 1 }, units: { $sum: '$stock' } } }],
        },
      },
    ]).collation({ locale: 'en', strength: 2 })

    const t = result.totals[0] || { items: 0, products: [], units: 0, costValue: 0, retailValue: 0 }
    const lv = Object.fromEntries(result.levels.map((l) => [l._id, l]))
    res.json({
      success: true,
      data: result.rows.map(toStockItem),
      pagination: buildPaginationMeta({ page, limit, totalItems: result.total[0]?.n || 0 }),
      summary: {
        items: t.items,
        products: t.products.length,
        totalUnits: t.units,
        costValue: round2(t.costValue),
        retailValue: round2(t.retailValue),
        potentialProfit: round2(t.retailValue - t.costValue),
        inStock: lv.in_stock?.items || 0,
        lowStock: lv.low_stock?.items || 0,
        outOfStock: lv.out_of_stock?.items || 0,
      },
    })
  } catch (error) {
    next(error)
  }
}

/** GET /api/inventory/lookup?code= — barcode / code scan. 404 when nothing matches. */
export async function lookupItem(req, res, next) {
  try {
    const found = await findItems(req.query.code)
    if (!found) return res.status(404).json({ success: false, message: `No product found for "${text(req.query.code, 60)}"` })
    res.json({
      success: true,
      data: found.matches.map((vid) => itemFromProduct(found.product, vid)),
      exact: found.matches.length === 1,
    })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── Stock Ledger ───────────────────────── */

const toMovement = (m) => ({
  _id: m._id,
  movementId: m.movementId,
  date: m.createdAt,
  product: m.product,
  productId: m.productId,
  productName: m.productName,
  genericName: m.genericName,
  image: m.image,
  category: m.category,
  brand: m.brand,
  variantId: m.variantId,
  itemId: m.variantId || m.productId,
  packSize: m.packSize,
  sku: m.sku,
  type: m.type,
  quantity: m.quantity,
  before: m.before,
  after: m.after,
  source: m.source,
  sourceLabel: SOURCE_LABELS[m.source] || m.source,
  reason: m.reason,
  note: m.note,
  reference: m.reference,
  unitCost: round2(m.unitCost),
  value: round2(m.quantity * (m.unitCost || 0)),
  by: m.by,
})

function movementFilter(q) {
  const filter = {}
  const range = dateRange(q.from, q.to)
  if (range) filter.createdAt = range
  if (['in', 'out'].includes(q.type)) filter.type = q.type
  const sources = String(q.source || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => STOCK_SOURCES.includes(s))
  if (sources.length) filter.source = sources.length === 1 ? sources[0] : { $in: sources }
  if (q.item) {
    const id = text(q.item, 40).toUpperCase()
    if (VARIANT_ID.test(id)) filter.variantId = id
    else if (PRODUCT_ID.test(id)) filter.productId = id
  }
  const search = text(q.search, 100)
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i')
    filter.$or = [
      { productName: rx },
      { productId: rx },
      { variantId: rx },
      { movementId: rx },
      { reference: rx },
      { reason: rx },
      { sku: rx },
    ]
  }
  return filter
}

/**
 * GET /api/inventory/movements
 *   ?from&to&type=in|out&source=purchase,order…&item=PRD-1001-V01&search&page&limit
 */
export async function getMovements(req, res, next) {
  try {
    const { page, limit, skip } = getPagination(req.query)
    const filter = movementFilter(req.query)
    const [rows, totalItems, totals, bySource] = await Promise.all([
      StockMovement.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
      StockMovement.countDocuments(filter),
      StockMovement.aggregate([
        { $match: filter },
        {
          $group: {
            _id: '$type',
            lines: { $sum: 1 },
            units: { $sum: '$quantity' },
            value: { $sum: { $multiply: ['$quantity', '$unitCost'] } },
          },
        },
      ]),
      StockMovement.aggregate([
        { $match: filter },
        { $group: { _id: { source: '$source', type: '$type' }, lines: { $sum: 1 }, units: { $sum: '$quantity' } } },
        { $sort: { units: -1 } },
      ]),
    ])
    const t = Object.fromEntries(totals.map((x) => [x._id, x]))
    const inn = t.in || { lines: 0, units: 0, value: 0 }
    const out = t.out || { lines: 0, units: 0, value: 0 }

    res.json({
      success: true,
      data: rows.map(toMovement),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      summary: {
        movements: inn.lines + out.lines,
        inUnits: inn.units,
        outUnits: out.units,
        netUnits: inn.units - out.units,
        inValue: round2(inn.value),
        outValue: round2(out.value),
        bySource: bySource.map((s) => ({
          source: s._id.source,
          label: SOURCE_LABELS[s._id.source] || s._id.source,
          type: s._id.type,
          lines: s.lines,
          units: s.units,
        })),
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/inventory/items/:code/ledger?from&to
 * Ledger of ONE stock item, oldest first, with the running balance.
 *  • opening balance = stock before the first line in the period
 *  • a gap the log cannot explain (stock changed before ledger tracking started, or outside
 *    the service) is shown honestly as an "Unrecorded change" line.
 */
export async function getItemLedger(req, res, next) {
  try {
    const found = await findItems(req.params.code)
    if (!found) return res.status(404).json({ success: false, message: 'Product not found' })
    const { product } = found
    let variantId = found.matches[0]
    if (found.matches.length > 1) {
      const pick = text(req.query.variant, 40).toUpperCase()
      if (!found.matches.includes(pick)) {
        return res.status(400).json({
          success: false,
          code: 'CHOOSE_PACK_SIZE',
          message: `${product.name} has ${found.matches.length} pack sizes — choose one`,
          data: found.matches.map((vid) => itemFromProduct(product, vid)),
        })
      }
      variantId = pick
    }

    const item = itemFromProduct(product, variantId)
    const base = variantId ? { variantId } : { product: product._id, variantId: '' }
    const range = dateRange(req.query.from, req.query.to)
    const inRange = range ? { ...base, createdAt: range } : base

    const [lines, lastBefore, firstAfterEnd] = await Promise.all([
      StockMovement.find(inRange).sort({ createdAt: 1, _id: 1 }).lean(),
      range?.$gte ? StockMovement.findOne({ ...base, createdAt: { $lt: range.$gte } }).sort({ createdAt: -1, _id: -1 }).lean() : null,
      range?.$lte ? StockMovement.findOne({ ...base, createdAt: { $gt: range.$lte } }).sort({ createdAt: 1, _id: 1 }).lean() : null,
    ])

    // opening = balance at the start of the period
    const opening = lines.length
      ? lines[0].before
      : lastBefore
        ? lastBefore.after
        : firstAfterEnd
          ? firstAfterEnd.before
          : item.stock
    const rows = [
      {
        id: 'opening',
        date: range?.$gte || lines[0]?.createdAt || product.createdAt,
        source: 'opening_balance',
        sourceLabel: range?.$gte ? 'Brought forward' : 'Opening balance',
        reason: lines.length || range ? 'Stock at the start of the period' : 'No movements recorded yet',
        inQty: 0,
        outQty: 0,
        balance: opening,
      },
    ]
    let balance = opening
    let unrecorded = 0
    const gap = (to, date) => {
      const diff = to - balance
      unrecorded += 1
      rows.push({
        id: `gap-${rows.length}`,
        date,
        source: 'unrecorded',
        sourceLabel: 'Unrecorded change',
        reason: 'Stock changed without a ledger line (before tracking started or outside the system)',
        inQty: diff > 0 ? diff : 0,
        outQty: diff < 0 ? -diff : 0,
        balance: to,
      })
      balance = to
    }
    for (const m of lines) {
      if (m.before !== balance) gap(m.before, m.createdAt)
      balance = m.after
      rows.push({
        ...toMovement(m),
        id: String(m._id),
        inQty: m.type === 'in' ? m.quantity : 0,
        outQty: m.type === 'out' ? m.quantity : 0,
        balance,
      })
    }
    // the period reaches today → the last balance must equal live stock
    if (!range?.$lte || range.$lte >= new Date()) {
      if (lines.length && balance !== item.stock) gap(item.stock, new Date())
    }

    const real = rows.filter((r) => r.movementId)
    const sum = (list, k) => list.reduce((s, r) => s + (r[k] || 0), 0)
    const bySource = (src, k) => sum(real.filter((r) => src.includes(r.source)), k)
    res.json({
      success: true,
      data: {
        item,
        variants: product.variants.map((v) => ({ variantId: v.variantId, packSize: v.packSize })),
        rows,
        summary: {
          opening,
          totalIn: sum(real, 'inQty'),
          totalOut: sum(real, 'outQty'),
          purchased: bySource(['purchase'], 'inQty') - bySource(['purchase_void'], 'outQty'),
          sold: bySource(['order'], 'outQty') - bySource(['order_cancel', 'order_return'], 'inQty'),
          adjustedIn: bySource(['adjustment', 'barcode', 'product_edit'], 'inQty'),
          adjustedOut: bySource(['adjustment', 'barcode', 'product_edit'], 'outQty'),
          closing: balance,
          currentStock: item.stock,
          movements: real.length,
          unrecorded,
        },
      },
    })
  } catch (error) {
    next(error)
  }
}

/* ───────────────────────── Adjust / Barcode ───────────────────────── */

/**
 * POST /api/inventory/adjust
 * {
 *   "type": "in" | "out",                 // default for every line
 *   "reason": "Damaged", "note": "", "reference": "",
 *   "source": "adjustment" | "barcode",   // default adjustment
 *   "items": [{ "itemId": "PRD-1001-V01", "quantity": 5, "type"?, "reason"?, "note"? }]
 * }
 * All or nothing: if one line fails (e.g. not enough stock) nothing is changed.
 */
export async function adjustStock(req, res, next) {
  const done = []
  try {
    const body = req.body || {}
    const source = body.source === 'barcode' ? 'barcode' : 'adjustment'
    const defType = body.type === 'out' ? 'out' : body.type === 'in' ? 'in' : ''
    const items = Array.isArray(body.items) ? body.items : body.itemId ? [body] : []
    if (items.length === 0) return res.status(400).json({ success: false, message: 'Add at least one item' })
    if (items.length > MAX_ADJUST_ITEMS) {
      return res.status(400).json({ success: false, message: `At most ${MAX_ADJUST_ITEMS} items per adjustment` })
    }

    // validate & resolve every line first
    const lines = []
    const seen = new Set()
    for (const [i, raw] of items.entries()) {
      const row = `Row ${i + 1}`
      const type = raw.type === 'out' ? 'out' : raw.type === 'in' ? 'in' : defType
      if (!type) return res.status(400).json({ success: false, message: `${row}: type must be "in" or "out"` })
      const quantity = Number(raw.quantity)
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ADJUST_QTY) {
        return res.status(400).json({ success: false, message: `${row}: quantity must be a whole number from 1 to ${MAX_ADJUST_QTY}` })
      }
      const reason = text(raw.reason ?? body.reason, 120)
      if (!reason) return res.status(400).json({ success: false, message: `${row}: choose a reason` })

      const found = await findItems(raw.itemId ?? raw.code)
      if (!found) return res.status(404).json({ success: false, message: `${row}: no product found for "${text(raw.itemId ?? raw.code, 60)}"` })
      if (found.matches.length > 1) {
        return res.status(400).json({
          success: false,
          code: 'CHOOSE_PACK_SIZE',
          message: `${row}: ${found.product.name} has ${found.matches.length} pack sizes — choose one`,
        })
      }
      const variantId = found.matches[0]
      const key = `${found.product._id}:${variantId}:${type}`
      if (seen.has(key)) return res.status(400).json({ success: false, message: `${row}: the same item is listed twice` })
      seen.add(key)
      lines.push({ product: found.product, variantId, type, quantity, reason, note: text(raw.note ?? body.note, 300) })
    }

    // apply (all or nothing)
    for (const line of lines) {
      const change = await changeStock({
        product: line.product._id,
        variantId: line.variantId,
        delta: line.type === 'out' ? -line.quantity : line.quantity,
      })
      if (!change) {
        await revertChanges(done)
        done.length = 0
        const fresh = await Product.findById(line.product._id)
        const available = fresh ? itemFromProduct(fresh, line.variantId).stock : 0
        const label = `${line.product.name}${line.variantId ? ` (${line.variantId})` : ''}`
        return res.status(409).json({
          success: false,
          message: fresh
            ? `${label}: only ${available} in stock, cannot take out ${line.quantity}. Nothing was changed.`
            : `${label} was deleted. Nothing was changed.`,
        })
      }
      done.push({ ...change, reason: line.reason, note: line.note })
    }

    const movements = await recordMovements(done, {
      source,
      reference: text(body.reference, 60),
      by: text(body.by, 60) || 'Super Admin',
    })
    const inUnits = done.filter((c) => c.type === 'in').reduce((s, c) => s + c.quantity, 0)
    const outUnits = done.filter((c) => c.type === 'out').reduce((s, c) => s + c.quantity, 0)
    res.status(201).json({
      success: true,
      message: `Stock updated for ${done.length} item(s)${inUnits ? ` · +${inUnits} in` : ''}${outUnits ? ` · −${outUnits} out` : ''}`,
      data: {
        movements: movements.map((m) => toMovement(m.toObject())),
        summary: { items: done.length, inUnits, outUnits },
      },
    })
  } catch (error) {
    if (done.length) await revertChanges(done).catch(() => {})
    next(error)
  }
}
