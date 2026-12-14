/**
 * Checkout options for app orders.
 * Delivery CHARGES come from superadmin Settings › Charges & Fees:
 *   standard → Delivery Zones, express → Express Delivery.
 */
export const DELIVERY_OPTIONS = {
  standard: {
    key: 'standard',
    label: 'Standard Freight Dispatch',
    description: 'Delivered within 24-48 Hours',
  },
  express: {
    key: 'express',
    label: 'Priority Express Dispatch',
    description: 'Same day or within 12 Hours',
  },
}

export const PAYMENT_METHODS = {
  cash_on_delivery: {
    key: 'cash_on_delivery',
    label: 'Cash / Pay on Delivery',
    description: 'Pay upon receiving pharmaceutical goods',
  },
  pharma_credit: {
    key: 'pharma_credit',
    label: 'Pharma Credit Account',
    description: 'Charge to monthly wholesale line of credit',
  },
  mobile_banking: {
    key: 'mobile_banking',
    label: 'Mobile Banking (bKash / Nagad)',
    description: 'Instant digital wallet payment',
    providers: ['bKash', 'Nagad'],
  },
  bank_transfer: {
    key: 'bank_transfer',
    label: 'Bank Wire / EFT',
    description: 'Direct corporate bank account transfer',
  },
}

/**
 * Order life cycle (same flow as the superadmin Order Reports sidebar).
 *   Pending → Accepted → In Process → Picked Up → Delivered
 *   Rescheduled = delivery moved to another day · Incomplete = on hold (missing info / prescription)
 *   Cancel Request = customer asked to cancel an order that is already being prepared
 */
export const ORDER_STATUSES = [
  'Pending',
  'Accepted',
  'In Process',
  'Picked Up',
  'Rescheduled',
  'Delivered',
  'Cancelled',
  'Returned',
  'Cancel Request',
  'Incomplete',
]

/** Which status an order may move to from its current status (admin). */
export const STATUS_FLOW = {
  Pending: ['Accepted', 'In Process', 'Rescheduled', 'Incomplete', 'Cancelled'],
  Incomplete: ['Pending', 'Accepted', 'Cancelled'],
  Accepted: ['In Process', 'Picked Up', 'Delivered', 'Rescheduled', 'Cancelled'],
  'In Process': ['Picked Up', 'Delivered', 'Rescheduled', 'Cancelled'],
  'Picked Up': ['Delivered', 'Rescheduled', 'Returned'],
  Rescheduled: ['Accepted', 'In Process', 'Picked Up', 'Delivered', 'Cancelled'],
  Delivered: ['Returned'],
  'Cancel Request': ['Cancelled'], // or reject → back to the status it had before the request
  Cancelled: [],
  Returned: [],
}

/** Customer can cancel by himself while Pending / Incomplete; later only by request. */
export const CUSTOMER_CANCEL_DIRECT = ['Pending', 'Incomplete']
export const CUSTOMER_CANCEL_REQUEST = ['Accepted', 'In Process', 'Rescheduled']

/** Old status names → new (one-time migration of existing orders). */
export const LEGACY_STATUS_MAP = { Confirmed: 'Accepted', Processing: 'In Process', Shipped: 'Picked Up' }

/** Orders that are not sales (excluded from revenue / spent totals). */
export const NON_SALE_STATUSES = ['Cancelled', 'Returned']

// What the app can send as paymentStatus when placing an order
export const PAYMENT_STATUSES = ['Unpaid', 'Paid']

export const MAX_ITEMS_PER_ORDER = 50
