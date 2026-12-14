/**
 * Accounts option lists (shared by the ledger service, the API and the admin panel).
 */

export const ACCOUNT_TYPES = ['Cash', 'Mobile Banking', 'Bank']
export const MOBILE_PROVIDERS = ['bKash', 'Nagad', 'Rocket', 'Upay', 'Other']

/**
 * Ledger categories — what a money movement was for.
 *   in : sale, adjustment, transfer, other_income
 *   out: expense, supplier, refund, adjustment, transfer
 */
export const TXN_CATEGORIES = {
  sale: 'Order Payment',
  other_income: 'Other Income',
  expense: 'Expense',
  supplier: 'Supplier Payment',
  refund: 'Customer Refund',
  transfer: 'Fund Transfer',
  adjustment: 'Balance Adjustment',
}

/** Order payment method → account channel the money goes into. */
export const METHOD_CHANNEL = {
  cash_on_delivery: 'Cash',
  bank_transfer: 'Bank',
  pharma_credit: 'Bank',
}

/** Accounts created the first time Accounts is opened (all start at ৳0, rename / delete freely). */
export const DEFAULT_ACCOUNTS = [
  { name: 'Cash in Hand', type: 'Cash', provider: '', isDefault: true },
  { name: 'bKash Merchant', type: 'Mobile Banking', provider: 'bKash', isDefault: true },
  { name: 'Nagad Merchant', type: 'Mobile Banking', provider: 'Nagad', isDefault: true },
  { name: 'Bank Account', type: 'Bank', provider: '', isDefault: true },
]

export const EXPENSE_CATEGORY_DEFAULTS = [] // none — categories are created by the admin
export const MAX_AMOUNT = 100000000 // ৳10 crore per entry
