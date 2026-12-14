/**
 * Low-stock rules (one place, used by product responses and the low-stock API).
 *
 *   product.lowStockAlert  → alert level for the product (default 10)
 *   variant.lowStockAlert  → optional override for one pack size (0 = use the product's)
 *
 *   stock = 0               → out_of_stock
 *   0 < stock ≤ alert level → low_stock
 *   otherwise               → in_stock
 *
 * Products with variants are judged by their variants (that is the stock the app sells);
 * products without variants by `quantity`.
 */
export const DEFAULT_LOW_STOCK_ALERT = 10

/** Clean a threshold from a form / API: '' or invalid → fallback, never negative. */
export function parseLowStockAlert(value, fallback = DEFAULT_LOW_STOCK_ALERT) {
  if (value === undefined || value === null || value === '') return fallback
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export const levelOf = (stock, alert) => (stock <= 0 ? 'out_of_stock' : stock <= alert ? 'low_stock' : 'in_stock')

/** stockInfo for one product (plain object). */
export function computeStockInfo(product) {
  const alert = parseLowStockAlert(product?.lowStockAlert)
  const variants = Array.isArray(product?.variants) ? product.variants : []

  if (variants.length === 0) {
    const stock = Math.max(0, Number(product?.quantity) || 0)
    return { status: levelOf(stock, alert), totalStock: stock, lowStockAlert: alert, variants: [] }
  }

  const rows = variants.map((v) => {
    const vAlert = Number(v.lowStockAlert) > 0 ? Number(v.lowStockAlert) : alert
    const stock = Math.max(0, Number(v.stock) || 0)
    return { variantId: v.variantId, packSize: v.packSize || '', stock, lowStockAlert: vAlert, status: levelOf(stock, vAlert) }
  })
  const totalStock = rows.reduce((s, r) => s + r.stock, 0)
  const status = rows.every((r) => r.status === 'out_of_stock')
    ? 'out_of_stock'
    : rows.some((r) => r.status !== 'in_stock')
      ? 'low_stock'
      : 'in_stock'
  return {
    status,
    totalStock,
    lowStockAlert: alert,
    lowVariants: rows.filter((r) => r.status === 'low_stock').map((r) => r.variantId),
    outOfStockVariants: rows.filter((r) => r.status === 'out_of_stock').map((r) => r.variantId),
    variants: rows,
  }
}
