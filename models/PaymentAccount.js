import mongoose from 'mongoose'
import autoIdPlugin from './plugins/autoId.js'
import { ACCOUNT_TYPES, MOBILE_PROVIDERS } from '../config/accountOptions.js'

/**
 * A place money is kept: cash drawer, bKash / Nagad merchant wallet, bank account.
 * balance = openingBalance + Σ ledger in − Σ ledger out (recomputed, never typed in).
 * accountId: ACC-1001 …
 */
const paymentAccountSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ACCOUNT_TYPES, required: true },
    provider: { type: String, enum: ['', ...MOBILE_PROVIDERS], default: '' }, // Mobile Banking only
    accountNumber: { type: String, default: '', trim: true },
    accountHolder: { type: String, default: '', trim: true },
    bankName: { type: String, default: '', trim: true },
    branchName: { type: String, default: '', trim: true },
    openingBalance: { type: Number, default: 0 },
    openingDate: { type: Date, default: Date.now },
    balance: { type: Number, default: 0 }, // cached: opening + in − out
    totalIn: { type: Number, default: 0 },
    totalOut: { type: Number, default: 0 },
    transactionCount: { type: Number, default: 0 },
    lastTransactionAt: { type: Date, default: null },
    // Default account of its channel (Cash / bKash / Nagad / … / Bank) — order money goes here
    isDefault: { type: Boolean, default: false },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
    note: { type: String, default: '', trim: true },
  },
  { timestamps: true },
)

/** Channel: "Cash", "Bank" or the mobile banking provider ("bKash", "Nagad" …). */
paymentAccountSchema.virtual('channel').get(function channel() {
  return this.type === 'Mobile Banking' ? this.provider || 'Other' : this.type
})

paymentAccountSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } })
paymentAccountSchema.index({ type: 1, provider: 1 })

paymentAccountSchema.plugin(autoIdPlugin, { field: 'accountId', prefix: 'ACC-', sequence: 'paymentAccount' })

export const channelOf = (a) => (a?.type === 'Mobile Banking' ? a.provider || 'Other' : a?.type || '')

export default mongoose.model('PaymentAccount', paymentAccountSchema)
