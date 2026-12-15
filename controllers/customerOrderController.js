import { toOrderSummary } from '../utils/orderSummary.js'
import mongoose from 'mongoose'
import Product from '../models/Product.js'
import { changeStock, recordMovements, revertChanges } from '../services/stockService.js'
import CustomerOrder from '../models/CustomerOrder.js'
import Customer from '../models/Customer.js'
import { HealthConcern } from '../models/Catalog.js'
import { loadChargeSettings } from './settingsController.js'
import { notifyInBackground, orderPlacedNotification } from '../services/notificationService.js'
import {
  DELIVERY_OPTIONS,
  PAYMENT_METHODS,
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  MAX_ITEMS_PER_ORDER,
} from '../config/orderOptions.js'
import { getPagination, buildPaginationMeta } from '../utils/pagination.js'

/**
 * App checkout / orders.
 *
 *   GET  /api/customers/orders/options   delivery options (with zone charges), payment methods, VAT
 *   POST /api/customers/orders/preview   cost breakdown for the checkout screen (nothing is saved)
 *   POST /api/customers/orders           place the order
 *   GET  /api/customers/orders           my orders (paginated)
 *   GET  /api/customers/orders/:orderId  one of my orders
 *
 * Every price, delivery charge, VAT and total is calculated by the server:
 *   delivery charge → superadmin Settings › Charges & Fees (Delivery Zones / Express Delivery)
 *   VAT             → same page (ON / OFF + %)
 */

const round2 = (n) => Math.round(n * 100) / 100
const taka = (n) =>
  `৳${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const ADDRESS_FIELDS = ['organizationName', 'recipientName', 'phone', 'district', 'area', 'streetAddress', 'zipCode']
const REQUIRED_ADDRESS = ['recipientName', 'phone', 'district', 'area', 'streetAddress']

// ───────────────────────── input helpers (JSON + form-data) ─────────────────────────

/** Value that may arrive as an object or as a JSON string (form-data). */
function readJson(value, fallback) {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value)
    } catch {
      return fallback
    }
  }
  return value ?? fallback
}

/**
 * Short payment names the app may send → { key, provider }.
 * "COD" → cash_on_delivery · "bKash" / "Nagad" → mobile_banking + provider · "Bank" → bank_transfer
 */
const PAYMENT_ALIASES = {
  cod: { key: 'cash_on_delivery' },
  cash: { key: 'cash_on_delivery' },
  'cash on delivery': { key: 'cash_on_delivery' },
  bkash: { key: 'mobile_banking', provider: 'bKash' },
  nagad: { key: 'mobile_banking', provider: 'Nagad' },
  bank: { key: 'bank_transfer' },
  'bank transfer': { key: 'bank_transfer' },
  credit: { key: 'pharma_credit' },
  'pharma credit': { key: 'pharma_credit' },
}

/** Option sent as "express", { "key": "express" } or a JSON string of either. */
function readKey(value, fallback) {
  const v = readJson(value, value)
  const key = v && typeof v === 'object' ? v.key : v
  return String(key ?? fallback).trim().toLowerCase() || fallback
}

/** items as an array, a JSON string, or form-data keys items[0][productId] … */
function readItems(raw) {
  const list = readJson(raw, [])
  if (Array.isArray(list)) return list
  if (list && typeof list === 'object') return Object.values(list) // { "0": {...}, "1": {...} }
  return []
}

/** Merge duplicate lines (same product + variant) and clean quantities. */
function normalizeItems(raw) {
  const merged = new Map()
  for (const item of readItems(raw)) {
    // productId: "PRD-1002" (or a Mongo _id) — sent as productId, id (checkout format), product or _id
    const productId = String(item?.productId ?? item?.id ?? (typeof item?.product === 'string' ? item.product : '') ?? item?._id ?? '').trim()
    // selected variant: variantId, selectedVariant, or a cart card that carries only the chosen variant
    const variantId = String(
      (item?.variantId || undefined) ??
        item?.selectedVariant?.variantId ??
        (Array.isArray(item?.variants) && item.variants.length === 1 ? item.variants[0]?.variantId : '') ??
        '',
    )
      .trim()
      .toUpperCase()
    // cartQuantity / orderQuantity win over quantity (a product object's "quantity" is its stock)
    const quantity = Math.floor(Number(item?.cartQuantity ?? item?.orderQuantity ?? item?.quantity ?? item?.qty))
    if (!productId) continue
    const key = `${productId.toUpperCase()}|${variantId}`
    const prev = merged.get(key)
    merged.set(key, {
      productId,
      variantId,
      quantity: (prev?.quantity || 0) + (Number.isFinite(quantity) ? quantity : 0),
    })
  }
  return [...merged.values()]
}

/**
 * Delivery address: the profile address by default ("primary delivery location");
 * any field sent — inside deliveryAddress or as a flat key — overrides it ("Change").
 */
function buildDeliveryAddress(customer, body) {
  const raw = readJson(body.deliveryAddress ?? body.shippingAddress, {}) || {}
  // checkout format: shippingAddress { fullName, phone, district, area, streetAddress, zipCode }
  const input = {
    ...raw,
    recipientName: raw.recipientName ?? raw.fullName ?? raw.name,
    streetAddress: raw.streetAddress ?? raw.address,
  }
  for (const k of Object.keys(input)) if (input[k] === undefined) delete input[k]
  const profile = {
    organizationName: customer.organizationName,
    recipientName: customer.fullName,
    phone: customer.phone,
    district: customer.address?.district,
    area: customer.address?.area,
    streetAddress: customer.address?.streetAddress,
    zipCode: customer.address?.zipCode,
  }
  const address = {}
  for (const field of ADDRESS_FIELDS) {
    const sent = input[field] !== undefined ? input[field] : body[field]
    address[field] = String((sent !== undefined ? sent : profile[field]) ?? '').trim()
  }
  return address
}

// ───────────────────────── delivery zones / VAT (from Settings) ─────────────────────────

/** Charges & Fees settings as the order code needs them. */
async function getCheckoutSettings() {
  const s = await loadChargeSettings()
  const active = (list) => (list || []).filter((z) => z.isActive !== false)
  const vatPercent = Number(s.vatPercent) || 0
  return {
    zones: { standard: active(s.deliveryZones), express: active(s.expressZones) },
    vat: { enabled: s.vatEnabled === true && vatPercent > 0, percent: vatPercent },
    // active Order Discount tiers, lowest minimum first
    discounts: (s.orderDiscounts || [])
      .filter((t) => t.isActive !== false && t.minOrder > 0 && t.percent > 0)
      .sort((a, b) => a.minOrder - b.minOrder),
  }
}

const norm = (v) => String(v ?? '').trim().toLowerCase()

/**
 * Zone for this order:
 *   1. deliveryZone sent by the app (zone id like ZONE-1001 / EXP-1001, or the zone name)
 *   2. a zone whose name is the district / area ("Sub Dhaka", "Chattogram" …)
 *   3. district Dhaka → "Inside Dhaka", any other district → "Outside Dhaka"
 *   4. the first zone
 */
function resolveZone(zones, { requested, district, area }) {
  if (!zones.length) return null
  const byName = (name) => zones.find((z) => norm(z.name) === norm(name))

  if (requested) {
    const r = norm(requested)
    const hit = zones.find((z) => norm(z.zoneId) === r) || byName(requested)
    if (hit) return { zone: hit, matchedBy: 'selected' }
  }

  const direct = byName(area) || byName(district)
  if (direct) return { zone: direct, matchedBy: 'address' }

  if (district) {
    const isDhaka = norm(district) === 'dhaka'
    const pattern = isDhaka ? /inside\s*dhaka/i : /outside\s*dhaka/i
    const hit = zones.find((z) => pattern.test(z.name))
    if (hit) return { zone: hit, matchedBy: 'district' }
  }
  return { zone: zones[0], matchedBy: 'default' }
}

/** A zone id from one list → the zone of the same name in the other list. */
function zoneNameFromAnyList(allZones, requested) {
  const r = norm(requested)
  const hit = [...allZones.standard, ...allZones.express].find((z) => norm(z.zoneId) === r)
  return hit ? hit.name : requested
}

/** Delivery charge for one option (standard / express) + zone + subtotal. */
function quoteDelivery(optionKey, settings, { requestedZone, district, area, subtotal }) {
  const option = DELIVERY_OPTIONS[optionKey]
  const zones = settings.zones[optionKey] || []
  const requested = requestedZone ? zoneNameFromAnyList(settings.zones, requestedZone) : ''
  const match = resolveZone(zones, { requested, district, area })
  if (!match) return null

  const { zone } = match
  const freeMin = optionKey === 'standard' ? Number(zone.freeDeliveryMinOrder) || 0 : 0
  const freeApplied = freeMin > 0 && subtotal >= freeMin
  const charge = freeApplied ? 0 : Number(zone.charge) || 0

  return {
    key: option.key,
    label: option.label,
    description: option.description,
    zoneId: zone.zoneId,
    zoneName: zone.name,
    zoneMatchedBy: match.matchedBy,
    baseCharge: Number(zone.charge) || 0,
    charge,
    freeDeliveryMinOrder: freeMin,
    freeDeliveryApplied: freeApplied,
    // how much more to buy for free delivery (standard only)
    amountToFreeDelivery: freeMin > 0 && !freeApplied ? round2(freeMin - subtotal) : 0,
    display: charge === 0 ? 'FREE' : taka(charge),
  }
}

// ───────────────────────── items / pricing ─────────────────────────

/** "5 Cartons", "3 Boxes", "1 Strip" */
function quantityLabel(qty, unit) {
  const u = String(unit || '').trim()
  if (!u) return `${qty} ${qty === 1 ? 'Unit' : 'Units'}`
  if (qty === 1 || /s$/i.test(u)) return `${qty} ${u}`
  return `${qty} ${/(x|ch|sh)$/i.test(u) ? `${u}es` : `${u}s`}`
}

/** Product fields copied into every order item (same names as the product API). */
const PRODUCT_FIELDS = [
  'productId', 'name', 'subTitle', 'genericName', 'sku', 'category', 'subCategory', 'childCategory',
  'brand', 'supplier', 'unit', 'oldPrice', 'newPrice', 'discountPercent', 'discountAmount', 'sellingPrice',
  'productType', 'preorder', 'expiryDate', 'image', 'images', 'flags', 'healthConcerns', 'description', 'status',
]
// Left out on purpose: purchasePrice (cost price is internal), quantity (live stock),
// the product's other variants, createdAt / updatedAt / __v.

/** The chosen variant exactly as it was (same fields as product.variants[], without live stock). */
function buildVariantSnapshot(variant) {
  if (!variant) return null
  return {
    variantId: variant.variantId,
    id: variant.variantId,
    packSize: variant.packSize || '',
    medicineType: variant.medicineType || '',
    sku: variant.sku || '',
    oldPrice: Number(variant.oldPrice) || 0,
    price: Number(variant.price) || 0,
    minOrderQty: variant.minOrderQty || 1,
    expiryDate: variant.expiryDate || null,
  }
}

/**
 * One cart card → one order item, shaped like the product object:
 *   { ...product fields, variants: [selected variant], selectedVariant,
 *     quantity (ordered), quantityLabel, unitPrice, unitOldPrice, lineTotal, priceSource }
 */
function buildOrderItem(product, variant, quantity, healthConcernMap) {
  const item = { product: product._id }
  for (const field of PRODUCT_FIELDS) {
    if (product[field] !== undefined) item[field] = product[field]
  }
  item.healthConcerns = (product.healthConcerns || []).map(
    (id) => healthConcernMap.get(id) || { healthConcernId: id, name: '', image: '' },
  )

  const selected = buildVariantSnapshot(variant)
  const unitPrice = variant ? Number(variant.price) || 0 : Number(product.newPrice) || 0
  const unitOldPrice = Number(variant ? variant.oldPrice : product.oldPrice) || 0

  item.variants = selected ? [selected] : []
  item.variantId = selected?.variantId || ''
  item.selectedVariant = selected

  // the order part of the card
  item.quantity = quantity
  item.quantityLabel = quantityLabel(quantity, variant?.medicineType || '')
  item.unitPrice = unitPrice
  item.unitOldPrice = unitOldPrice
  item.lineTotal = round2(unitPrice * quantity)
  item.priceSource = variant ? 'variant' : 'product'
  // cost of one pack when sold (for profit reports) — internal, never sent to the app
  item.unitCost = round2(Number(variant?.purchasePrice) > 0 ? Number(variant.purchasePrice) : Number(product.purchasePrice) || 0)
  return item
}

/** Variants the customer can choose from (sent back when the selection is missing / wrong). */
const variantChoices = (variants) =>
  variants.map((v) => ({
    variantId: v.variantId,
    packSize: v.packSize || '',
    medicineType: v.medicineType || '',
    price: Number(v.price) || 0,
    stock: Number(v.stock) || 0,
    minOrderQty: v.minOrderQty || 1,
  }))

/** Load products and build order lines with SERVER prices. */
async function buildLines(items) {
  const lookups = items.map((i) =>
    /^[a-f\d]{24}$/i.test(i.productId) ? { _id: i.productId } : { productId: i.productId.toUpperCase() },
  )
  const products = await Product.find({ $or: lookups }).lean()
  const findProduct = (pid) =>
    products.find((p) => String(p._id) === pid || p.productId === pid.toUpperCase())

  const hcIds = [...new Set(products.flatMap((p) => p.healthConcerns || []))]
  const healthConcernMap = new Map(
    (hcIds.length
      ? await HealthConcern.find({ healthConcernId: { $in: hcIds } })
          .select('healthConcernId name image -_id')
          .lean()
      : []
    ).map((hc) => [hc.healthConcernId, hc]),
  )

  const lines = []
  const errors = []
  for (const item of items) {
    const product = findProduct(item.productId)
    if (!product) {
      errors.push({ productId: item.productId, message: 'Product not found' })
      continue
    }
    if (product.status !== 'Active') {
      errors.push({ productId: product.productId, message: 'Product is not available' })
      continue
    }

    // A product with variants is always ordered by variant (the pack the customer selected).
    // Only one variant → it is selected automatically.
    const productVariants = (product.variants || []).filter((v) => v.variantId)
    let variant = null
    if (item.variantId) {
      variant = productVariants.find((v) => v.variantId === item.variantId || String(v._id).toUpperCase() === item.variantId)
      if (!variant) {
        errors.push({
          productId: product.productId,
          variantId: item.variantId,
          message: 'Variant not found for this product',
          variants: variantChoices(productVariants),
        })
        continue
      }
    } else if (productVariants.length === 1) {
      variant = productVariants[0]
    } else if (productVariants.length > 1) {
      errors.push({
        productId: product.productId,
        message: 'Select a variant (pack) for this product',
        variants: variantChoices(productVariants),
      })
      continue
    }

    if (variant) {
      const minQty = variant.minOrderQty || 1
      if (item.quantity < minQty) {
        errors.push({
          productId: product.productId,
          variantId: variant.variantId,
          message: `Minimum order for this pack is ${minQty}`,
          minOrderQty: minQty,
        })
        continue
      }
    }

    const unitPrice = variant ? Number(variant.price) || 0 : Number(product.newPrice) || 0
    if (unitPrice <= 0) {
      errors.push({ productId: product.productId, message: 'Product has no valid price' })
      continue
    }

    const line = buildOrderItem(product, variant, item.quantity, healthConcernMap)
    // not saved — used for the stock check
    line._available = variant ? Number(variant.stock) || 0 : Number(product.quantity) || 0
    lines.push(line)
  }
  return { lines, errors }
}

/** The best Order Discount tier this subtotal reaches (or null) + the next tier to unlock. */
function pickDiscount(tiers, subtotal) {
  const reached = (tiers || []).filter((t) => subtotal >= t.minOrder)
  const tier = reached.length ? reached[reached.length - 1] : null
  const next = (tiers || []).find((t) => t.minOrder > subtotal) || null
  return {
    tier,
    next: next ? { minOrder: next.minOrder, percent: next.percent, amountToUnlock: round2(next.minOrder - subtotal) } : null,
  }
}

/** Totals + rows for the app's "Order Cost Breakdown" card. */
function buildCostBreakdown(lines, delivery, vat, discounts = []) {
  const totalUnits = lines.reduce((sum, l) => sum + l.quantity, 0)
  const subtotal = round2(lines.reduce((sum, l) => sum + l.lineTotal, 0))
  const mrpTotal = round2(
    lines.reduce((sum, l) => sum + Math.max(l.unitOldPrice || 0, l.unitPrice) * l.quantity, 0),
  )
  const discount = round2(mrpTotal - subtotal)
  const deliveryCharge = delivery.charge
  // Order Discount (Settings › Charges & Fees): % off the items subtotal
  const { tier, next } = pickDiscount(discounts, subtotal)
  const orderDiscount = tier ? round2((subtotal * tier.percent) / 100) : 0
  const taxable = round2(subtotal - orderDiscount)
  const vatAmount = vat.enabled ? round2((taxable * vat.percent) / 100) : 0
  const total = round2(taxable + deliveryCharge + vatAmount)

  const pricing = {
    itemCount: lines.length,
    totalUnits,
    mrpTotal,
    discount,
    subtotal,
    orderDiscountPercent: tier ? tier.percent : 0,
    orderDiscountMinOrder: tier ? tier.minOrder : 0,
    orderDiscount,
    discountedSubtotal: taxable, // price after the order discount
    deliveryCharge,
    vatEnabled: vat.enabled,
    vatPercent: vat.enabled ? vat.percent : 0,
    vatAmount,
    total,
    currency: 'BDT',
  }

  const costBreakdown = [
    { key: 'subtotal', label: 'Items Subtotal', amount: subtotal, display: taka(subtotal) },
    ...(discount > 0
      ? [{ key: 'discount', label: 'Discount', amount: -discount, display: `-${taka(discount)}` }]
      : []),
    ...(orderDiscount > 0
      ? [{
          key: 'orderDiscount',
          label: `Order Discount (${tier.percent}% on ৳${tier.minOrder.toLocaleString('en-US')}+)`,
          amount: -orderDiscount,
          display: `-${taka(orderDiscount)}`,
        },
        { key: 'discountedSubtotal', label: 'Price After Discount', amount: taxable, display: taka(taxable) }]
      : []),
    {
      key: 'delivery',
      label: 'Delivery Freight',
      amount: deliveryCharge,
      display: delivery.display,
    },
    {
      key: 'vat',
      label: vat.enabled ? `Estimated VAT & Taxes (${vat.percent}%)` : 'Estimated VAT & Taxes',
      amount: vatAmount,
      display: vat.enabled ? taka(vatAmount) : 'Not applied',
    },
    { key: 'total', label: 'Total Payable', amount: total, display: taka(total) },
  ]

  return { pricing, costBreakdown, nextDiscount: next }
}

// ───────────────────────── shared checkout validation ─────────────────────────

/**
 * Reads + validates the checkout body and calculates everything.
 * Returns { error: { status, body } } or { draft }.
 */
async function prepareCheckout(customer, body = {}) {
  const errors = {}

  // items
  const items = normalizeItems(body.items)
  if (items.length === 0) errors.items = 'Add at least one product to the order'
  else if (items.length > MAX_ITEMS_PER_ORDER) {
    errors.items = `An order can contain at most ${MAX_ITEMS_PER_ORDER} different products`
  } else if (items.some((i) => i.quantity < 1)) {
    errors.items = 'Quantity must be at least 1 for every item'
  }

  // delivery option
  const deliveryKey = readKey(body.deliveryOption, 'standard')
  if (!DELIVERY_OPTIONS[deliveryKey]) {
    errors.deliveryOption = `Choose one of: ${Object.keys(DELIVERY_OPTIONS).join(', ')}`
  }

  // payment method + provider + transaction id + paid / unpaid
  const paymentInput = readJson(body.paymentMethod, null)
  const paymentObj = paymentInput && typeof paymentInput === 'object' ? paymentInput : {}
  const paymentRaw = readKey(body.paymentMethod, 'cash_on_delivery')
  const alias = PAYMENT_ALIASES[paymentRaw.replace(/_/g, ' ')]
  const paymentKey = PAYMENT_METHODS[paymentRaw] ? paymentRaw : alias?.key || paymentRaw
  const payment = PAYMENT_METHODS[paymentKey]
  if (!payment) errors.paymentMethod = `Choose one of: ${Object.keys(PAYMENT_METHODS).join(', ')}`

  const providerRaw = String(paymentObj.provider ?? body.paymentProvider ?? alias?.provider ?? '').trim()
  let provider = ''
  if (providerRaw && payment) {
    provider = (payment.providers || []).find((p) => norm(p) === norm(providerRaw)) || ''
    if (!provider) {
      errors.paymentProvider = payment.providers?.length
        ? `Choose one of: ${payment.providers.join(', ')}`
        : `${payment.label} has no provider option`
    }
  }
  const transactionId = String(paymentObj.transactionId ?? paymentObj.trxId ?? body.transactionId ?? body.trxId ?? '').trim().slice(0, 100)

  const statusRaw = String(body.paymentStatus ?? 'Unpaid').trim()
  const paymentStatus = PAYMENT_STATUSES.find((s) => norm(s) === norm(statusRaw))
  if (!paymentStatus) errors.paymentStatus = `Choose one of: ${PAYMENT_STATUSES.join(', ')}`

  // delivery notes
  const notes = String(body.deliveryNotes ?? body.orderNotes ?? body.notes ?? '').trim()
  if (notes.length > 500) errors.deliveryNotes = 'Delivery notes can be at most 500 characters'

  // delivery address (profile address by default)
  const deliveryAddress = buildDeliveryAddress(customer, body)
  const missing = REQUIRED_ADDRESS.filter((f) => !deliveryAddress[f])
  if (missing.length > 0) {
    errors.deliveryAddress = `Delivery address is incomplete: ${missing.join(', ')} required (send them or complete your profile address)`
  }

  if (Object.keys(errors).length > 0) {
    return { error: { status: 400, body: { success: false, message: 'Validation failed', errors } } }
  }

  // products → lines with server prices
  const { lines, errors: itemErrors } = await buildLines(items)
  if (itemErrors.length > 0) {
    return {
      error: {
        status: 400,
        body: { success: false, message: 'Some items cannot be ordered', errors: { items: itemErrors } },
      },
    }
  }

  // stock check (final, atomic check happens while placing the order)
  const short = lines
    .filter((l) => l._available < l.quantity)
    .map((l) => ({
      productId: l.productId,
      variantId: l.variantId || undefined,
      message: `Only ${l._available} available`,
      available: l._available,
    }))
  if (short.length > 0) {
    return {
      error: { status: 409, body: { success: false, message: 'Not enough stock', errors: { items: short } } },
    }
  }

  // delivery charge (zone) + VAT from Settings
  const settings = await getCheckoutSettings()
  const subtotal = round2(lines.reduce((sum, l) => sum + l.lineTotal, 0))
  const delivery = quoteDelivery(deliveryKey, settings, {
    requestedZone: String(body.deliveryZone ?? body.deliveryZoneId ?? '').trim(),
    district: deliveryAddress.district,
    area: deliveryAddress.area,
    subtotal,
  })
  if (!delivery) {
    return {
      error: {
        status: 400,
        body: {
          success: false,
          message: 'Validation failed',
          errors: { deliveryOption: `${DELIVERY_OPTIONS[deliveryKey].label} is not available right now` },
        },
      },
    }
  }

  const { pricing, costBreakdown, nextDiscount } = buildCostBreakdown(lines, delivery, settings.vat, settings.discounts)

  return {
    draft: {
      lines,
      deliveryAddress,
      delivery,
      payment: {
        key: payment.key,
        label: payment.label,
        description: payment.description || '',
        provider,
        transactionId,
      },
      paymentStatus,
      notes,
      pricing,
      costBreakdown,
      nextDiscount, // "add ৳X more for Y% off" (null when none)
    },
  }
}

/** Lines without internal helper fields. */
const cleanLines = (lines) => lines.map(({ _available, ...line }) => line) // eslint-disable-line no-unused-vars

// ───────────────────────── stock ─────────────────────────

/** Give back stock reserved for an order that failed to save (never logged — it never left). */
async function releaseStock(changes) {
  await revertChanges(changes)
}

/**
 * Order item in product-object order: _id, productId, name, …product fields,
 * variants [selected], then the order part (quantity, unitPrice, lineTotal …).
 */
function toItemResponse(item) {
  const {
    product,
    productId,
    name,
    variantId,
    selectedVariant,
    variants,
    quantity,
    quantityLabel: qtyLabel,
    unitPrice,
    unitOldPrice,
    lineTotal,
    priceSource,
    unitCost, // eslint-disable-line no-unused-vars -- internal cost, not for the app
    ...productFields
  } = item
  return {
    _id: product,
    productId,
    name,
    ...productFields,
    variants: variants || [],
    variantId,
    selectedVariant,
    quantity,
    quantityLabel: qtyLabel,
    unitPrice,
    unitOldPrice,
    lineTotal,
    priceSource,
  }
}

/** Shape returned to the app. */
function toOrderResponse(order) {
  const o = typeof order.toObject === 'function' ? order.toObject() : order
  return {
    id: o._id,
    orderId: o.orderId,
    userId: o.userId,
    status: o.status,
    paymentStatus: o.paymentStatus,
    paidAt: o.paidAt ?? null,
    items: (o.items || []).map(toItemResponse),
    totalUnits: o.totalUnits,
    deliveryAddress: o.deliveryAddress,
    deliveryOption: o.deliveryOption,
    paymentMethod: o.paymentMethod,
    deliveryNotes: o.notes,
    summary: toOrderSummary(o.pricing),
    pricing: o.pricing,
    costBreakdown: o.costBreakdown || [],
    statusHistory: o.statusHistory,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  }
}

// ───────────────────────── handlers ─────────────────────────

/**
 * GET /api/customers/orders/options?district=Dhaka&area=Gulshan&subtotal=1389.70
 * Everything the checkout screen needs. district/area default to the profile address,
 * so "standard" / "express" come back with the right charge (FREE / ৳150 …) for this customer.
 */
export async function getCheckoutOptions(req, res, next) {
  try {
    const settings = await getCheckoutSettings()
    const district = String(req.query.district ?? req.customer.address?.district ?? '').trim()
    const area = String(req.query.area ?? req.customer.address?.area ?? '').trim()
    const subtotal = Math.max(0, Number(req.query.subtotal) || 0)
    const requestedZone = String(req.query.deliveryZone ?? '').trim()

    const deliveryOptions = Object.keys(DELIVERY_OPTIONS)
      .map((key) => {
        const quote = quoteDelivery(key, settings, { requestedZone, district, area, subtotal })
        if (!quote) return null
        return {
          ...quote,
          zones: settings.zones[key].map((z) => ({
            zoneId: z.zoneId,
            name: z.name,
            charge: z.charge,
            ...(key === 'standard' ? { freeDeliveryMinOrder: z.freeDeliveryMinOrder || 0 } : {}),
          })),
        }
      })
      .filter(Boolean)

    res.json({
      success: true,
      data: {
        deliveryOptions,
        paymentMethods: Object.values(PAYMENT_METHODS),
        paymentStatuses: PAYMENT_STATUSES,
        vat: { enabled: settings.vat.enabled, percent: settings.vat.enabled ? settings.vat.percent : 0 },
        orderDiscounts: settings.discounts.map((t) => ({ minOrder: t.minOrder, percent: t.percent })),
        currency: 'BDT',
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * POST /api/customers/orders/preview
 * Same body as placing an order. Returns items + delivery + cost breakdown
 * without saving anything or touching stock — call it whenever the customer
 * changes quantity, address, delivery option …
 */
export async function previewOrder(req, res, next) {
  try {
    const { error, draft } = await prepareCheckout(req.customer, req.body || {})
    if (error) return res.status(error.status).json(error.body)
    res.json({
      success: true,
      data: {
        items: cleanLines(draft.lines).map(toItemResponse),
        totalUnits: draft.pricing.totalUnits,
        deliveryAddress: draft.deliveryAddress,
        deliveryOption: draft.delivery,
        paymentMethod: draft.payment,
        paymentStatus: draft.paymentStatus,
        deliveryNotes: draft.notes,
        pricing: draft.pricing,
        summary: toOrderSummary(draft.pricing),
        costBreakdown: draft.costBreakdown,
        nextDiscount: draft.nextDiscount, // "add ৳X more for Y% off" (null when none)
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * POST /api/customers/orders   (JSON or form-data)
 * {
 *   "items": [ { "productId": "PRD-1001", "variantId": "PRD-1001-V01", "quantity": 5 } ],
 *   "deliveryOption": "standard" | "express",
 *   "deliveryZone": "ZONE-1001" | "Inside Dhaka",          // optional — picked from the address otherwise
 *   "paymentMethod": "cash_on_delivery" | "pharma_credit" | "mobile_banking" | "bank_transfer",
 *   "paymentProvider": "bKash" | "Nagad",                   // optional (mobile banking)
 *   "transactionId": "TRX123",                              // optional
 *   "paymentStatus": "Unpaid" | "Paid",                     // optional, default Unpaid
 *   "deliveryAddress": { recipientName, phone, district, area, streetAddress, zipCode, organizationName }, // optional
 *   "deliveryNotes": "Deliver between 10 AM - 4 PM",        // optional
 *   "expectedTotal": 1389.70                                // optional — 409 if prices changed
 * }
 */
export async function placeOrder(req, res, next) {
  const reserved = [] // stock already taken (rolled back on any failure)
  try {
    const customer = req.customer
    const body = req.body || {}
    const { error, draft } = await prepareCheckout(customer, body)
    if (error) return res.status(error.status).json(error.body)

    const { pricing, costBreakdown } = draft

    // the total the app showed must still be right
    const sent = readJson(body.costBreakdown ?? body.pricing, null)
    const summary = readJson(body.summary, null)
    const expectedRaw = body.expectedTotal ?? body.totalPayable ?? summary?.grandTotal ?? sent?.total
    const server = toOrderSummary(pricing)
    const differs = (sentValue, serverValue) =>
      sentValue !== undefined && sentValue !== null && sentValue !== '' &&
      Number.isFinite(Number(sentValue)) && round2(Number(sentValue)) !== serverValue
    if (
      differs(expectedRaw, pricing.total) ||
      differs(summary?.discountPercent, server.discountPercent) ||
      // no discount: the app may send 0 or the original price — both fine
      (server.discountPercent > 0
        ? differs(summary?.discountOrderPrice, server.discountOrderPrice)
        : differs(summary?.discountOrderPrice, 0) && differs(summary?.discountOrderPrice, server.originalPrice))
    ) {
      return res.status(409).json({
        success: false,
        code: 'PRICE_CHANGED',
        message: `Prices have changed. New total is ${taka(pricing.total)}, please review your order`,
        data: { summary: server, pricing, costBreakdown },
      })
    }

    // reserve stock atomically (never sells more than available)
    for (const line of draft.lines) {
      const change = await changeStock({ product: line.product, variantId: line.variantId, delta: -line.quantity })

      if (!change) {
        await releaseStock(reserved)
        const fresh = await Product.findById(line.product).lean()
        const available = line.variantId
          ? fresh?.variants?.find((v) => v.variantId === line.variantId)?.stock ?? 0
          : fresh?.quantity ?? 0
        return res.status(409).json({
          success: false,
          message: 'Not enough stock',
          errors: {
            items: [
              {
                productId: line.productId,
                variantId: line.variantId || undefined,
                message: `Only ${available} available`,
                available,
              },
            ],
          },
        })
      }
      reserved.push(change)
    }

    const order = await CustomerOrder.create({
      customer: customer._id,
      userId: customer.userId,
      items: cleanLines(draft.lines),
      totalUnits: pricing.totalUnits,
      deliveryAddress: draft.deliveryAddress,
      deliveryOption: draft.delivery,
      paymentMethod: draft.payment,
      // A payment is "Paid" only after the admin checks it (Order page / Accounts › bKash Logs);
      // the app's own paymentStatus is never trusted, so unverified money never enters Cash Flow.
      paymentStatus: 'Unpaid',
      paidAt: null,
      notes: draft.notes,
      pricing,
      costBreakdown,
      status: 'Pending',
      statusHistory: [{ status: 'Pending', note: 'Order placed' }],
    })

    // Stock Ledger: one "Order Sale" line per item, with the real order number
    await recordMovements(reserved, {
      source: 'order',
      reason: `Sold — order ${order.orderId}`,
      reference: order.orderId,
      refId: order._id,
      by: `Customer ${customer.userId || ''}`.trim(),
    })

    res.status(201).json({ success: true, message: 'Order placed successfully', data: toOrderResponse(order) })
    // "Order placed" notification to the customer's phone — does not delay the response
    notifyInBackground(customer, orderPlacedNotification(order))
  } catch (error) {
    if (reserved.length > 0) await releaseStock(reserved).catch(() => {})
    next(error)
  }
}

/**
 * GET /api/customers/orders?page=1&limit=12&status=Pending
 * The logged-in customer's orders, newest first.
 */
export async function getMyOrders(req, res, next) {
  try {
    await sendOrderList(req, res, req.customer)
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/customers/:userId/orders?page=1&limit=12&status=Pending
 * Orders of one user by userId (USR-1001 or Mongo _id), with a status summary.
 * Bearer token required — a user can only see their own orders (403 otherwise).
 */
export async function getOrdersByUserId(req, res, next) {
  try {
    const customer = await Customer.findOne(Customer.idLookup(req.params.userId))
      .select('userId fullName phone email organizationName profileImage')
      .lean()
    if (!customer) return res.status(404).json({ success: false, message: 'User not found' })
    if (String(customer._id) !== String(req.customer._id)) {
      return res.status(403).json({ success: false, message: 'You are not allowed to view these orders' })
    }
    await sendOrderList(req, res, customer, { withUser: true })
  } catch (error) {
    next(error)
  }
}

/** Paginated orders of one customer, newest first, + summary per status. */
async function sendOrderList(req, res, customer, { withUser = false } = {}) {
  const { page, limit, skip } = getPagination(req.query)
  const base = { customer: customer._id }
  const filter = { ...base }
  const status = String(req.query.status ?? '').trim()
  if (status && norm(status) !== 'all') {
    const match = ORDER_STATUSES.find((s) => norm(s) === norm(status))
    if (!match) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Use one of: ${ORDER_STATUSES.join(', ')}, all`,
      })
    }
    filter.status = match
  }

  const [orders, totalItems, grouped] = await Promise.all([
    CustomerOrder.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    CustomerOrder.countDocuments(filter),
    CustomerOrder.aggregate([
      { $match: base },
      { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$pricing.total' } } },
    ]),
  ])

  const byStatus = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0]))
  let totalOrders = 0
  let totalSpent = 0
  for (const g of grouped) {
    byStatus[g._id] = g.count
    totalOrders += g.count
    if (g._id !== 'Cancelled') totalSpent += g.amount
  }

  res.json({
    success: true,
    ...(withUser
      ? {
          user: {
            userId: customer.userId,
            fullName: customer.fullName,
            phone: customer.phone,
            email: customer.email,
            organizationName: customer.organizationName,
            profileImage: customer.profileImage || '',
          },
        }
      : {}),
    summary: { totalOrders, totalSpent: round2(totalSpent), currency: 'BDT', byStatus },
    data: orders.map(toOrderResponse),
    pagination: buildPaginationMeta({ page, limit, totalItems }),
  })
}

/**
 * GET /api/customers/orders/:orderId   (ORD-100001 or Mongo _id)
 * One order of the logged-in customer (other customers' orders → 404).
 */
export async function getMyOrderById(req, res, next) {
  try {
    const id = String(req.params.orderId || '').trim()
    const byId = mongoose.Types.ObjectId.isValid(id) && /^[a-f\d]{24}$/i.test(id)
    const order = await CustomerOrder.findOne({
      customer: req.customer._id,
      ...(byId ? { _id: id } : { orderId: id.toUpperCase() }),
    }).lean()
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' })
    res.json({ success: true, data: toOrderResponse(order) })
  } catch (error) {
    next(error)
  }
}
