import { DEFAULT_LOW_STOCK_ALERT } from './stockStatus.js'
import { escapeRegex } from './pagination.js'

/**
 * Aggregation stages that turn products into "stock items":
 * one row per pack size (variant), or the product itself when it has no variants.
 * Adds: isVariant, stock, alertLevel, productAlert, level, fillRatio, levelRank,
 *       price, costValue, retailValue.
 * Same rules as utils/stockStatus.js.
 */
export const stockItemStages = () => [
  { $unwind: { path: '$variants', preserveNullAndEmptyArrays: true } },
  {
    $addFields: {
      isVariant: { $ne: [{ $ifNull: ['$variants.variantId', ''] }, ''] },
      productAlert: { $ifNull: ['$lowStockAlert', DEFAULT_LOW_STOCK_ALERT] },
    },
  },
  {
    $addFields: {
      stock: { $max: [0, { $ifNull: [{ $cond: ['$isVariant', '$variants.stock', '$quantity'] }, 0] }] },
      price: { $ifNull: [{ $cond: ['$isVariant', '$variants.price', '$newPrice'] }, 0] },
      // cost of this pack: its own purchase price, else the product's
      unitCost: {
        $cond: [
          { $and: ['$isVariant', { $gt: ['$variants.purchasePrice', 0] }] },
          '$variants.purchasePrice',
          { $ifNull: ['$purchasePrice', 0] },
        ],
      },
      alertLevel: {
        $cond: [{ $and: ['$isVariant', { $gt: ['$variants.lowStockAlert', 0] }] }, '$variants.lowStockAlert', '$productAlert'],
      },
    },
  },
  {
    $addFields: {
      level: {
        $cond: [{ $lte: ['$stock', 0] }, 'out_of_stock', { $cond: [{ $lte: ['$stock', '$alertLevel'] }, 'low_stock', 'in_stock'] }],
      },
      fillRatio: { $cond: [{ $gt: ['$alertLevel', 0] }, { $divide: ['$stock', '$alertLevel'] }, 1] },
      costValue: { $multiply: ['$stock', '$unitCost'] },
      retailValue: { $multiply: ['$stock', '$price'] },
    },
  },
  { $addFields: { levelRank: { $cond: [{ $eq: ['$level', 'out_of_stock'] }, 0, { $cond: [{ $eq: ['$level', 'low_stock'] }, 1, 2] }] } } },
]

/** Product-level $match from common query params (search, category, brand, supplier, productStatus). */
export function productMatch(query = {}) {
  const match = {}
  if (['Active', 'Inactive'].includes(query.productStatus)) match.status = query.productStatus
  for (const key of ['category', 'brand', 'supplier']) {
    if (query[key]) match[key] = String(query[key]).trim()
  }
  const search = String(query.search || '').trim().slice(0, 100)
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i')
    match.$or = [
      { name: rx },
      { productId: rx },
      { genericName: rx },
      { brand: rx },
      { sku: rx },
      { 'variants.variantId': rx },
      { 'variants.sku': rx },
      { 'variants.packSize': rx },
    ]
  }
  return match
}

/** Common projection of one stock item row. */
export const stockItemProject = {
  _id: 1,
  productId: 1,
  name: 1,
  genericName: 1,
  brand: 1,
  category: 1,
  supplier: 1,
  image: 1,
  unit: 1,
  status: 1,
  purchasePrice: '$unitCost',
  isVariant: 1,
  variantId: { $ifNull: ['$variants.variantId', ''] },
  packSize: { $ifNull: ['$variants.packSize', ''] },
  medicineType: { $ifNull: ['$variants.medicineType', ''] },
  sku: { $cond: ['$isVariant', { $ifNull: ['$variants.sku', ''] }, { $ifNull: ['$sku', ''] }] },
  expiryDate: { $cond: ['$isVariant', '$variants.expiryDate', '$expiryDate'] },
  price: 1,
  stock: 1,
  alertLevel: 1,
  productAlert: 1,
  level: 1,
  costValue: 1,
  retailValue: 1,
  updatedAt: 1,
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

/** Shape a projected aggregation row for the API. */
export const toStockItem = (r) => ({
  _id: r._id,
  itemId: r.variantId || r.productId,
  productId: r.productId,
  variantId: r.variantId || '',
  name: r.name,
  genericName: r.genericName || '',
  brand: r.brand || '',
  category: r.category || '',
  supplier: r.supplier || '',
  image: r.image || '',
  unit: r.unit || 'pcs',
  productStatus: r.status,
  packSize: r.packSize || '',
  medicineType: r.medicineType || '',
  sku: r.sku || '',
  price: round2(r.price),
  purchasePrice: round2(r.purchasePrice),
  expiryDate: r.expiryDate || null,
  stock: r.stock,
  lowStockAlert: r.alertLevel,
  alertSource: r.isVariant && r.alertLevel !== r.productAlert ? 'variant' : 'product',
  status: r.level,
  costValue: round2(r.costValue),
  retailValue: round2(r.retailValue),
  updatedAt: r.updatedAt,
})
