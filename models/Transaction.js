import mongoose from 'mongoose'
import autoIdPlugin from './plugins/autoId.js'
import { TXN_CATEGORIES } from '../config/accountOptions.js'

/**
 * Money ledger (Cash Flow) — one row per real money movement in one payment account.
 *
 * Rows are owned by a source (refType + refId + key) and re-synced whenever that source
 * changes, so an edited / deleted expense, order payment or supplier payment never leaves
 * stale money behind. The same row keeps its txnId when it is updated.
 *   refType: order | expense | supplier_payment | transfer | adjustment | income
 */
const transactionSchema = new mongoose.Schema(
  {
    account: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentAccount', required: true },
    accountName: { type: String, default: '' },
    direction: { type: String, enum: ['in', 'out'], required: true },
    amount: { type: Number, required: true, min: 0.01 },
    category: { type: String, enum: Object.keys(TXN_CATEGORIES), required: true },
    label: { type: String, default: '' },
    refType: { type: String, required: true },
    refId: { type: String, required: true },
    key: { type: String, default: 'main' }, // which row of the source (payment / refund / out / in)
    refNo: { type: String, default: '' }, // ORD-100001, EXP-1001, SPAY-1001 …
    party: { type: String, default: '' }, // customer / supplier / payee
    details: { type: String, default: '' },
    date: { type: Date, default: Date.now },
    by: { type: String, default: 'Super Admin' },
  },
  { timestamps: true },
)

transactionSchema.index({ refType: 1, refId: 1, key: 1 }, { unique: true })
transactionSchema.index({ account: 1, date: 1 })
transactionSchema.index({ date: -1, createdAt: -1 })
transactionSchema.index({ category: 1, date: -1 })

transactionSchema.plugin(autoIdPlugin, { field: 'txnId', prefix: 'TXN-', sequence: 'transaction', start: 100000 })

export default mongoose.model('Transaction', transactionSchema)
