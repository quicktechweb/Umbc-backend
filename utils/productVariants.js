/**
 * Helpers for product variants: unique variant ids, date parsing, payload normalization.
 *
 * Variant id format: <productId>-V<NN>  e.g. PRD-1001-V01, PRD-1001-V02
 * Because productId is unique, every variant id is unique across the whole catalog.
 * Ids are never reused within a product: new variants always get max + 1.
 */

const pad = (n) => String(n).padStart(2, '0')

/** Parse a date from ISO string, Date, or Excel serial number. Returns Date or null. */
export function parseDate(value) {
  if (value === undefined || value === null || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value).trim())) {
    // Excel serial date (days since 1899-12-30)
    const serial = Number(value)
    if (serial > 20000 && serial < 80000) {
      return new Date(Math.round((serial - 25569) * 86400 * 1000))
    }
    return null
  }
  const d = new Date(String(value).trim())
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * Give every variant a unique `variantId` (and mirror it into `id`).
 * Keeps ids that already belong to this product; replaces missing, temporary,
 * foreign or duplicate ids with the next free number.
 */
export function assignVariantIds(productId, variants = []) {
  const prefix = `${String(productId || 'PRD').toUpperCase()}-V`
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')
  const ownId = new RegExp(`^${escaped}(\\d+)$`)

  let max = 0
  variants.forEach((v) => {
    const m = ownId.exec(String(v?.variantId || '').toUpperCase())
    if (m) max = Math.max(max, Number(m[1]))
  })

  const seen = new Set()
  return variants.map((v) => {
    let vid = String(v?.variantId || '').toUpperCase()
    if (!ownId.test(vid) || seen.has(vid)) {
      max += 1
      vid = `${prefix}${pad(max)}`
    }
    seen.add(vid)
    v.variantId = vid
    v.id = vid
    return v
  })
}

function cleanVariant(v = {}) {
  const minOrder = Number(v.minOrderQty ?? v.minOrder)
  return {
    variantId: String(v.variantId || '').trim(),
    packSize: String(v.packSize || '').trim(),
    medicineType: String(v.medicineType || '').trim(),
    sku: String(v.sku || '').trim(),
    oldPrice: Math.max(0, Number(v.oldPrice) || 0),
    price: Math.max(0, Number(v.price) || 0),
    stock: Math.max(0, Number(v.stock) || 0),
    minOrderQty: Number.isFinite(minOrder) && minOrder >= 1 ? Math.floor(minOrder) : 1,
    lowStockAlert: Math.max(0, Math.floor(Number(v.lowStockAlert) || 0)),
    purchasePrice: Math.max(0, Math.round((Number(v.purchasePrice) || 0) * 100) / 100),
    expiryDate: parseDate(v.expiryDate),
  }
}

/**
 * Accepts an array, a JSON string, or the spreadsheet pipe format:
 *   "packSize|sku|oldPrice|price|stock|medicineType|minOrderQty|expiryDate; …"
 * Returns clean variants with unique ids for the given product.
 */
export function normalizeVariants(raw, productId) {
  let list = []
  if (Array.isArray(raw)) {
    list = raw
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) list = parsed
    } catch {
      list = raw
        .split(';')
        .map((part) => {
          const [packSize, sku, oldPrice, price, stock, medicineType, minOrderQty, expiryDate] =
            part.split('|').map((s) => s?.trim())
          return packSize
            ? { packSize, sku, oldPrice, price, stock, medicineType, minOrderQty, expiryDate }
            : null
        })
        .filter(Boolean)
    }
  }

  const cleaned = list
    .map(cleanVariant)
    .filter((v) => v.packSize || v.sku || v.price > 0 || v.medicineType)
  return assignVariantIds(productId, cleaned)
}
