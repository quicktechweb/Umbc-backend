import mongoose from 'mongoose'

/**
 * Delivery charges & service fees (one document, key = 'charges').
 * Delivery zones are fully editable from the superadmin: the name, the charge
 * and the free-delivery minimum order of every zone, and zones can be added / removed.
 */

const deliveryZoneSchema = new mongoose.Schema(
  {
    zoneId: { type: String, required: true, trim: true }, // ZONE-1001 (server generated)
    name: { type: String, required: true, trim: true, maxlength: 80 }, // Inside Dhaka, Sub Dhaka …
    charge: { type: Number, default: 0, min: 0 }, // delivery charge (৳)
    freeDeliveryMinOrder: { type: Number, default: 0, min: 0 }, // 0 = no free delivery
    isActive: { type: Boolean, default: true },
  },
  { _id: false },
)

// Express delivery: only a name and a charge (no free delivery)
const expressZoneSchema = new mongoose.Schema(
  {
    zoneId: { type: String, required: true, trim: true }, // EXP-1001 (server generated)
    name: { type: String, required: true, trim: true, maxlength: 80 },
    charge: { type: Number, default: 0, min: 0 }, // express delivery charge (৳)
    isActive: { type: Boolean, default: true },
  },
  { _id: false },
)

// Order discount: an order of at least minOrder (items subtotal) gets percent % off.
// Several tiers → the highest tier the order reaches is used.
const orderDiscountSchema = new mongoose.Schema(
  {
    tierId: { type: String, required: true, trim: true }, // DISC-1001 (server generated)
    minOrder: { type: Number, required: true, min: 0 }, // ৳ items subtotal
    percent: { type: Number, required: true, min: 0, max: 100 }, // % off the items subtotal
    isActive: { type: Boolean, default: true },
  },
  { _id: false },
)

const chargeSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'charges', unique: true },
    deliveryZones: { type: [deliveryZoneSchema], default: [] }, // regular delivery (ZONE-1001 …)
    expressZones: { type: [expressZoneSchema], default: undefined }, // express delivery (EXP-1001 …)
    orderDiscounts: { type: [orderDiscountSchema], default: [] }, // min order → % discount
    vatEnabled: { type: Boolean, default: false }, // ON → VAT is added to orders, OFF → no VAT
    vatPercent: { type: Number, default: 0, min: 0, max: 100 },
    currency: { type: String, default: 'BDT' },
  },
  { timestamps: true },
)

export const DEFAULT_CHARGE_SETTINGS = {
  deliveryZones: [
    { zoneId: 'ZONE-1001', name: 'Inside Dhaka', charge: 60, freeDeliveryMinOrder: 2000, isActive: true },
    { zoneId: 'ZONE-1002', name: 'Outside Dhaka', charge: 120, freeDeliveryMinOrder: 0, isActive: true },
  ],
  expressZones: [
    { zoneId: 'EXP-1001', name: 'Inside Dhaka', charge: 150, isActive: true },
    { zoneId: 'EXP-1002', name: 'Outside Dhaka', charge: 250, isActive: true },
  ],
  vatEnabled: false,
  vatPercent: 0,
}

export default mongoose.model('ChargeSettings', chargeSettingsSchema)
