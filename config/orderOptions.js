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

export const ORDER_STATUSES = [
  'Pending',
  'Confirmed',
  'Processing',
  'Shipped',
  'Delivered',
  'Cancelled',
]

// What the app can send as paymentStatus when placing an order
export const PAYMENT_STATUSES = ['Unpaid', 'Paid']

export const MAX_ITEMS_PER_ORDER = 50
