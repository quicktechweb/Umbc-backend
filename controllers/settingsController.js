import ChargeSettings, { DEFAULT_CHARGE_SETTINGS } from '../models/ChargeSettings.js'

const MAX_ZONES = 50

/**
 * The two zone lists. Both have exactly the same fields:
 * name, charge, freeDeliveryMinOrder (each zone can be renamed, added, removed).
 */
const ZONE_LISTS = {
  deliveryZones: { prefix: 'ZONE-', label: 'delivery zone' },
  expressZones: { prefix: 'EXP-', label: 'express delivery zone', freeDelivery: false },
}

/** The single settings document (created with defaults the first time). */
export async function loadChargeSettings() {
  let doc = await ChargeSettings.findOneAndUpdate(
    { key: 'charges' },
    { $setOnInsert: { key: 'charges', ...DEFAULT_CHARGE_SETTINGS } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean()

  // older settings saved before express delivery existed → add the defaults once
  if (!Array.isArray(doc.expressZones)) {
    doc = await ChargeSettings.findOneAndUpdate(
      { key: 'charges', expressZones: { $exists: false } },
      { $set: { expressZones: DEFAULT_CHARGE_SETTINGS.expressZones } },
      { new: true },
    ).lean() || (await ChargeSettings.findOne({ key: 'charges' }).lean())
  }
  return doc
}

const zoneResponse = (list, { freeDelivery = true } = {}) =>
  (list || []).map((z) => ({
    zoneId: z.zoneId,
    name: z.name,
    charge: z.charge,
    ...(freeDelivery ? { freeDeliveryMinOrder: z.freeDeliveryMinOrder ?? 0 } : {}),
    isActive: z.isActive !== false,
  }))

function toResponse(doc) {
  return {
    deliveryZones: zoneResponse(doc.deliveryZones),
    expressZones: zoneResponse(doc.expressZones, { freeDelivery: false }),
    vatEnabled: doc.vatEnabled === true,
    vatPercent: doc.vatPercent ?? 0,
    currency: doc.currency || 'BDT',
    updatedAt: doc.updatedAt,
  }
}

/** Number field: '' / undefined → keep `fallback`; otherwise must be >= 0. */
function readAmount(value, fallback, { max } = {}) {
  if (value === undefined || value === null || value === '') return { value: fallback }
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return { error: 'Must be 0 or more' }
  if (max !== undefined && n > max) return { error: `Must be ${max} or less` }
  return { value: Math.round(n * 100) / 100 }
}

/**
 * Validate one complete zone list.
 * Returns { zones } or { error } (string, or [{ index, field: message }]).
 */
function parseZoneList(input, currentList, { prefix, label, freeDelivery = true }) {
  const list = Array.isArray(input) ? input : null
  if (!list || list.length === 0) return { error: `Add at least one ${label}` }
  if (list.length > MAX_ZONES) return { error: `At most ${MAX_ZONES} ${label}s` }

  const existing = new Map((currentList || []).map((z) => [z.zoneId, z]))
  let nextSeq = Math.max(
    1000,
    ...(currentList || []).map((z) => Number(String(z.zoneId).replace(/\D/g, '')) || 0),
  )
  const seenNames = new Set()
  const seenIds = new Set()
  const zoneErrors = []
  const zones = []

  list.forEach((raw, index) => {
    const old = existing.get(String(raw?.zoneId ?? '').trim())
    const name = String(raw?.name ?? old?.name ?? '').trim()
    const charge = readAmount(raw?.charge, old?.charge ?? 0)
    const freeMin = freeDelivery
      ? readAmount(raw?.freeDeliveryMinOrder, old?.freeDeliveryMinOrder ?? 0)
      : { value: undefined }
    const fieldErrors = {}

    if (!name) fieldErrors.name = 'Zone name is required'
    else if (name.length > 80) fieldErrors.name = 'Zone name can be at most 80 characters'
    else if (seenNames.has(name.toLowerCase())) fieldErrors.name = `"${name}" is used twice`
    if (charge.error) fieldErrors.charge = charge.error
    if (freeMin.error) fieldErrors.freeDeliveryMinOrder = freeMin.error

    if (Object.keys(fieldErrors).length > 0) {
      zoneErrors.push({ index, ...fieldErrors })
      return
    }
    seenNames.add(name.toLowerCase())

    // keep the id of an existing zone, generate one for a new zone
    let zoneId = old && !seenIds.has(old.zoneId) ? old.zoneId : ''
    if (!zoneId) zoneId = `${prefix}${++nextSeq}`
    seenIds.add(zoneId)

    zones.push({
      zoneId,
      name,
      charge: charge.value,
      ...(freeDelivery ? { freeDeliveryMinOrder: freeMin.value } : {}),
      isActive: raw?.isActive === undefined ? old?.isActive !== false : Boolean(raw.isActive),
    })
  })

  return zoneErrors.length > 0 ? { error: zoneErrors } : { zones }
}

/**
 * GET /api/settings/charges
 * Delivery zones + express delivery zones + VAT (superadmin, website and app).
 */
export async function getChargeSettings(req, res, next) {
  try {
    const doc = await loadChargeSettings()
    res.json({ success: true, data: toResponse(doc) })
  } catch (error) {
    next(error)
  }
}

/**
 * PUT /api/settings/charges
 * Body:
 * {
 *   "deliveryZones": [
 *     { "zoneId": "ZONE-1001", "name": "Inside Dhaka", "charge": 60, "freeDeliveryMinOrder": 2000 },
 *     { "name": "Sub Dhaka", "charge": 90, "freeDeliveryMinOrder": 3000 }        // new zone → id generated
 *   ],
 *   "expressZones": [
 *     { "zoneId": "EXP-1001", "name": "Inside Dhaka", "charge": 150 }           // no free delivery for express
 *   ],
 *   "vatEnabled": true,                // VAT on / off
 *   "vatPercent": 5
 * }
 * A zone list (when sent) is the complete list: zones left out are removed.
 * Anything not sent keeps its current value.
 */
export async function updateChargeSettings(req, res, next) {
  try {
    const current = await loadChargeSettings()
    const body = req.body || {}
    const errors = {}
    const update = {}

    for (const [field, options] of Object.entries(ZONE_LISTS)) {
      if (body[field] === undefined) continue
      const { zones, error } = parseZoneList(body[field], current[field], options)
      if (error) errors[field] = error
      else update[field] = zones
    }

    const vat = readAmount(body.vatPercent, current.vatPercent ?? 0, { max: 100 })
    if (vat.error) errors.vatPercent = vat.error
    else update.vatPercent = vat.value

    if (body.vatEnabled !== undefined) {
      const v = String(body.vatEnabled).trim().toLowerCase()
      if (['true', '1', 'on'].includes(v)) update.vatEnabled = true
      else if (['false', '0', 'off'].includes(v)) update.vatEnabled = false
      else errors.vatEnabled = 'Must be true or false'
    }

    if (Object.keys(errors).length > 0) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors })
    }

    const doc = await ChargeSettings.findOneAndUpdate(
      { key: 'charges' },
      { $set: update, $unset: { packagingFee: 1 } }, // packaging fee was removed
      { new: true, runValidators: true },
    ).lean()

    res.json({ success: true, message: 'Charges & fees updated', data: toResponse(doc) })
  } catch (error) {
    next(error)
  }
}
