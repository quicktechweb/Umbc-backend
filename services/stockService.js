import Product from '../models/Product.js'
import StockMovement from '../models/StockMovement.js'

/**
 * One stock service — every stock change (orders, cancels, returns, purchases,
 * manual adjustments, barcode scans, product form) goes through here and leaves
 * a Stock Ledger line (StockMovement).
 *
 * Rules
 *  • A "stock item" is one pack size (variant) or, for a product without variants, the product.
 *  • Changes are atomic ($inc with a stock guard) — stock can never go below 0
 *    and two parallel sales can never both take the last unit.
 *  • A ledger line is written after the change; a failed log never undoes a stock change.
 */

const SNAPSHOT = {
  productId: 1,
  name: 1,
  genericName: 1,
  image: 1,
  category: 1,
  brand: 1,
  sku: 1,
  purchasePrice: 1,
  quantity: 1,
  variants: 1,
}

const variantOf = (doc, variantId) => (doc?.variants || []).find((v) => v.variantId === variantId)

/** Build the ledger snapshot of one stock item from a product document. */
export function itemSnapshot(doc, variantId = '') {
  const variant = variantId ? variantOf(doc, variantId) : null
  return {
    product: doc._id,
    productId: doc.productId || '',
    productName: doc.name || '',
    genericName: doc.genericName || '',
    image: doc.image || '',
    category: doc.category || '',
    brand: doc.brand || '',
    variantId: variant?.variantId || '',
    packSize: variant?.packSize || '',
    sku: variant?.sku || doc.sku || '',
    unitCost: Number(variant?.purchasePrice) > 0 ? Number(variant.purchasePrice) : Number(doc.purchasePrice) || 0,
  }
}

/**
 * Atomically change one stock item.
 *   delta > 0 → stock in, delta < 0 → stock out (refused when not enough stock)
 *   set       → extra $set fields (e.g. latest purchasePrice)
 * Returns the change ({ …snapshot, type, quantity, before, after }) or null when the
 * product / pack size does not exist or there is not enough stock.
 */
export async function changeStock({ product, variantId = '', delta, set }) {
  const qty = Math.floor(Math.abs(Number(delta) || 0))
  if (!qty) return null
  const out = delta < 0
  const filter = variantId
    ? {
        _id: product,
        variants: { $elemMatch: out ? { variantId, stock: { $gte: qty } } : { variantId } },
      }
    : { _id: product, ...(out ? { quantity: { $gte: qty } } : {}) }
  const inc = variantId ? { 'variants.$.stock': out ? -qty : qty } : { quantity: out ? -qty : qty }

  const old = await Product.findOneAndUpdate(filter, { $inc: inc, ...(set ? { $set: set } : {}) }, {
    new: false,
    projection: SNAPSHOT,
  }).lean()
  if (!old) return null

  const before = Math.max(0, Number(variantId ? variantOf(old, variantId)?.stock : old.quantity) || 0)
  return {
    ...itemSnapshot(old, variantId),
    ...(set?.purchasePrice !== undefined ? { unitCost: Number(set.purchasePrice) || 0 } : {}),
    ...(set?.['variants.$.purchasePrice'] !== undefined ? { unitCost: Number(set['variants.$.purchasePrice']) || 0 } : {}),
    type: out ? 'out' : 'in',
    quantity: qty,
    before,
    after: out ? before - qty : before + qty,
  }
}

/** Undo changes made by changeStock (rollback) — not logged. */
export async function revertChanges(changes) {
  await Promise.all(
    changes.map((c) =>
      changeStock({ product: c.product, variantId: c.variantId, delta: c.type === 'in' ? -c.quantity : c.quantity }),
    ),
  )
}

/**
 * Write ledger lines.
 *   meta: { source, reason, note, reference, refId, by } — a change may override reason / note.
 */
export async function recordMovements(changes, meta = {}) {
  const saved = []
  for (const c of changes) {
    if (!c || !c.quantity) continue
    try {
      saved.push(
        await StockMovement.create({
          product: c.product,
          productId: c.productId,
          productName: c.productName,
          genericName: c.genericName,
          image: c.image,
          category: c.category,
          brand: c.brand,
          variantId: c.variantId,
          packSize: c.packSize,
          sku: c.sku,
          type: c.type,
          quantity: c.quantity,
          before: c.before,
          after: c.after,
          source: meta.source,
          reason: c.reason ?? meta.reason ?? '',
          note: c.note ?? meta.note ?? '',
          reference: meta.reference || '',
          refId: meta.refId || null,
          unitCost: c.unitCost || 0,
          by: meta.by || 'Super Admin',
        }),
      )
    } catch (error) {
      console.error(`Stock ledger write failed (${c.productId} ${c.variantId}):`, error.message)
    }
  }
  return saved
}

/** Change one item and log it. Returns { ok, change, movement } or { ok:false, message }. */
export async function moveStock({ product, variantId = '', type, quantity, set, ...meta }) {
  const change = await changeStock({ product, variantId, delta: type === 'out' ? -quantity : quantity, set })
  if (!change) return { ok: false }
  const [movement] = await recordMovements([change], meta)
  return { ok: true, change, movement }
}

/* ───────────── product form: log stock typed directly on the product ───────────── */

/** Map of stock per item: '' → product quantity (no variants) or variantId → stock. */
export function stockItemsOf(doc) {
  const map = new Map()
  const variants = Array.isArray(doc?.variants) ? doc.variants : []
  if (variants.length === 0) map.set('', Math.max(0, Number(doc?.quantity) || 0))
  for (const v of variants) if (v.variantId) map.set(v.variantId, Math.max(0, Number(v.stock) || 0))
  return map
}

/**
 * Log what changed between the stock before and after a product create / edit.
 *   beforeDoc = null for a new product (→ "opening" lines)
 */
export async function logProductStockChanges(beforeDoc, afterDoc, { by } = {}) {
  if (!afterDoc) return
  const before = beforeDoc ? stockItemsOf(beforeDoc) : new Map()
  const after = stockItemsOf(afterDoc)
  const changes = []
  const source = beforeDoc ? 'product_edit' : 'opening'

  for (const [variantId, stock] of after) {
    const prev = before.get(variantId) ?? 0
    if (stock === prev) continue
    const isNewItem = beforeDoc && !before.has(variantId)
    changes.push({
      ...itemSnapshot(afterDoc, variantId),
      type: stock > prev ? 'in' : 'out',
      quantity: Math.abs(stock - prev),
      before: prev,
      after: stock,
      reason: !beforeDoc ? 'Opening stock' : isNewItem ? 'New pack size added' : 'Stock edited on product form',
    })
  }
  // pack sizes removed (or switched to variants) while they still had stock
  for (const [variantId, stock] of before) {
    if (after.has(variantId) || stock <= 0) continue
    const snap = beforeDoc ? itemSnapshot(beforeDoc, variantId) : null
    if (!snap) continue
    changes.push({
      ...snap,
      product: afterDoc._id,
      type: 'out',
      quantity: stock,
      before: stock,
      after: 0,
      reason: variantId ? 'Pack size removed from product' : 'Product switched to pack sizes',
    })
  }
  if (changes.length) await recordMovements(changes, { source, by })
}

/**
 * Startup: start the ledger of every stock item that has stock but no ledger line yet,
 * with an "opening" line — so every balance in the Stock Ledger is explained from day one.
 */
export async function seedOpeningMovements() {
  const products = await Product.find({}, SNAPSHOT).lean()
  const changes = []
  for (const p of products) {
    for (const [variantId, stock] of stockItemsOf(p)) {
      if (stock <= 0) continue
      const has = await StockMovement.exists(variantId ? { variantId } : { product: p._id, variantId: '' })
      if (has) continue
      changes.push({
        ...itemSnapshot(p, variantId),
        type: 'in',
        quantity: stock,
        before: 0,
        after: stock,
        reason: 'Opening balance (stock when the ledger started)',
      })
    }
  }
  if (changes.length) {
    await recordMovements(changes, { source: 'opening', by: 'System' })
    console.log(`Stock ledger: opening balance written for ${changes.length} item(s)`)
  }
}
