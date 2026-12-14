/**
 * Inventory option lists (one place, shared by the stock service, the API and the admin panel).
 */

/** What caused a stock movement. */
export const STOCK_SOURCES = [
  'opening', // stock entered when the product was created
  'product_edit', // stock changed on the product form
  'purchase', // supplier purchase (stock in)
  'purchase_void', // purchase deleted (stock out)
  'order', // app order placed (stock out)
  'order_cancel', // order cancelled (stock back)
  'order_return', // order returned & restocked
  'adjustment', // manual Stock Adjustment
  'barcode', // Barcode In / Out scanner
]

export const SOURCE_LABELS = {
  opening: 'Opening Stock',
  product_edit: 'Product Edit',
  purchase: 'Supplier Purchase',
  purchase_void: 'Purchase Deleted',
  order: 'Order Sale',
  order_cancel: 'Order Cancelled',
  order_return: 'Order Returned',
  adjustment: 'Stock Adjustment',
  barcode: 'Barcode Scan',
}

/** Reasons offered for manual adjustments / scans. */
export const ADJUSTMENT_REASONS = {
  in: ['New stock received', 'Customer return', 'Found in stock count', 'Transfer in', 'Correction', 'Other'],
  out: ['Damaged', 'Expired', 'Lost / Theft', 'Internal use', 'Free sample', 'Transfer out', 'Correction', 'Other'],
}

export const MAX_ADJUST_ITEMS = 100
export const MAX_ADJUST_QTY = 100000
