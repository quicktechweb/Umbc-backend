import Product from '../models/Product.js'
import { buildPaginationMeta, getPagination } from '../utils/pagination.js'
import { DEFAULT_LOW_STOCK_ALERT, parseLowStockAlert } from '../utils/stockStatus.js'
import { productMatch, stockItemProject, stockItemStages, toStockItem } from '../utils/stockPipeline.js'

/**
 * GET /api/products/low-stock
 *   ?status=alerts (default: low + out) | low | out
 *   &search=&category=&brand=&supplier=&productStatus=Active
 *   &sort=urgency (default) | stock_asc | stock_desc | name
 *   &page=1&limit=12
 *
 * One row per stock item: a variant (pack size) for products with variants,
 * otherwise the product itself. Alert level = variant.lowStockAlert (if > 0),
 * else product.lowStockAlert (default 10).
 * Suggested reorder = enough to reach 3 × the alert level.
 */

const REORDER_FACTOR = 3
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

const SORTS = {
  urgency: { levelRank: 1, fillRatio: 1, stock: 1, name: 1 },
  stock_asc: { stock: 1, name: 1 },
  stock_desc: { stock: -1, name: 1 },
  name: { name: 1, packSize: 1 },
}

export async function getLowStock(req, res, next) {
  try {
    const match = productMatch(req.query)
    const status = ['low', 'out'].includes(req.query.status) ? req.query.status : 'alerts'
    const levelFilter = status === 'low' ? ['low_stock'] : status === 'out' ? ['out_of_stock'] : ['low_stock', 'out_of_stock']
    const { page, limit, skip } = getPagination(req.query)
    const sort = SORTS[req.query.sort] || SORTS.urgency

    const [result] = await Product.aggregate([
      { $match: match },
      ...stockItemStages(),
      {
        $facet: {
          rows: [
            { $match: { level: { $in: levelFilter } } },
            { $sort: sort },
            { $skip: skip },
            { $limit: limit },
            { $project: stockItemProject },
          ],
          total: [{ $match: { level: { $in: levelFilter } } }, { $count: 'n' }],
          counts: [
            {
              $group: {
                _id: '$level',
                items: { $sum: 1 },
                units: { $sum: '$stock' },
                products: { $addToSet: '$_id' },
              },
            },
          ],
        },
      },
    ]).collation({ locale: 'en', strength: 2 })

    const counts = Object.fromEntries(result.counts.map((c) => [c._id, c]))
    const low = counts.low_stock || { items: 0, units: 0, products: [] }
    const out = counts.out_of_stock || { items: 0, units: 0, products: [] }
    const totalItems = result.total[0]?.n || 0

    res.json({
      success: true,
      data: result.rows.map((r) => {
        const item = toStockItem(r)
        const suggestedReorder = Math.max(0, item.lowStockAlert * REORDER_FACTOR - item.stock)
        return {
          ...item,
          shortBy: Math.max(0, item.lowStockAlert - item.stock),
          suggestedReorder,
          reorderCost: round2(suggestedReorder * item.purchasePrice),
        }
      }),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      summary: {
        lowStockItems: low.items,
        outOfStockItems: out.items,
        totalAlerts: low.items + out.items,
        lowStockUnits: low.units,
        productsAffected: new Set([...low.products, ...out.products].map(String)).size,
        defaultAlertLevel: DEFAULT_LOW_STOCK_ALERT,
        reorderFactor: REORDER_FACTOR,
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * PATCH /api/products/:id/low-stock-alert  { lowStockAlert, variants?: [{ variantId, lowStockAlert }] }
 * Change alert levels without sending the whole product.
 */
export async function updateLowStockAlert(req, res, next) {
  try {
    const id = String(req.params.id || '').trim()
    const product = await Product.findOne(/^[a-f\d]{24}$/i.test(id) ? { _id: id } : { productId: id.toUpperCase() })
    if (!product) return res.status(404).json({ success: false, message: 'Product not found' })

    if (req.body.lowStockAlert !== undefined) {
      const value = parseLowStockAlert(req.body.lowStockAlert, -1)
      if (value < 0) return res.status(400).json({ success: false, message: 'lowStockAlert must be 0 or more' })
      product.lowStockAlert = value
    }
    if (Array.isArray(req.body.variants)) {
      for (const v of req.body.variants) {
        const variant = product.variants.find((x) => x.variantId === String(v.variantId || '').toUpperCase())
        if (!variant) return res.status(400).json({ success: false, message: `Variant ${v.variantId} not found` })
        const value = parseLowStockAlert(v.lowStockAlert, -1)
        if (value < 0) return res.status(400).json({ success: false, message: 'lowStockAlert must be 0 or more' })
        variant.lowStockAlert = value
      }
    }
    await product.save()
    res.json({
      success: true,
      message: 'Low stock alert updated',
      data: {
        productId: product.productId,
        lowStockAlert: product.lowStockAlert,
        variants: product.variants.map((v) => ({ variantId: v.variantId, lowStockAlert: v.lowStockAlert })),
      },
    })
  } catch (error) {
    next(error)
  }
}
