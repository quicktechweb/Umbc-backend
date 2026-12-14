import mongoose from 'mongoose'
import autoIdPlugin from './plugins/autoId.js'

/**
 * One medicine line of a purchase invoice.
 * Product details are a snapshot taken when the purchase was saved, so the invoice
 * stays correct even if the product is renamed or its price changes later.
 */
const purchaseItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    productId: { type: String, required: true }, // PRD-1001
    productName: { type: String, required: true },
    genericName: { type: String, default: '' },
    brand: { type: String, default: '' },
    image: { type: String, default: '' },
    variantId: { type: String, default: '' }, // PRD-1001-V01 ('' = product without variants)
    packSize: { type: String, default: '' },
    medicineType: { type: String, default: '' },
    batchNo: { type: String, default: '', trim: true },
    expiryDate: { type: Date, default: null },
    quantity: { type: Number, required: true, min: 1 },
    unitCost: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false },
)

const purchaseSchema = new mongoose.Schema(
  {
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
    supplierId: { type: String, required: true }, // SUP-1001
    supplierName: { type: String, required: true },
    purchaseDate: { type: Date, default: Date.now },
    supplierInvoiceNo: { type: String, default: '', trim: true }, // challan / bill no from the supplier
    items: {
      type: [purchaseItemSchema],
      validate: { validator: (arr) => arr.length > 0, message: 'Add at least one medicine' },
    },
    totalUnits: { type: Number, default: 0 },
    subTotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 }, // paid while entering the purchase
    dueAmount: { type: Number, default: 0, min: 0 },
    paymentStatus: { type: String, enum: ['Paid', 'Partial', 'Due'], default: 'Due' },
    paidFromRef: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentAccount', default: null },
    paidFrom: { type: String, default: '', trim: true },
    note: { type: String, default: '', trim: true },
    createdBy: { type: String, default: 'Super Admin' },
  },
  { timestamps: true },
)
purchaseSchema.index({ supplier: 1, purchaseDate: -1 })
purchaseSchema.index({ purchaseDate: -1, createdAt: -1 })

// invoiceNo: PUR-100001, PUR-100002 … (auto-generated)
purchaseSchema.plugin(autoIdPlugin, {
  field: 'invoiceNo',
  prefix: 'PUR-',
  sequence: 'purchase',
  start: 100000,
})

/**
 * Every taka paid to a supplier — either paid while entering a purchase
 * (source: 'purchase', linked to that invoice) or a later due payment (source: 'manual').
 */
const supplierPaymentSchema = new mongoose.Schema(
  {
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
    supplierId: { type: String, required: true },
    supplierName: { type: String, required: true },
    amount: { type: Number, required: true, min: 0.01 },
    account: { type: String, required: true, trim: true }, // payment account name
    accountRef: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentAccount', default: null },
    reference: { type: String, default: '', trim: true }, // bank / bKash transaction id
    note: { type: String, default: '', trim: true },
    paymentDate: { type: Date, default: Date.now },
    source: { type: String, enum: ['manual', 'purchase'], default: 'manual' },
    purchase: { type: mongoose.Schema.Types.ObjectId, ref: 'Purchase', default: null },
    invoiceNo: { type: String, default: '' },
    dueBefore: { type: Number, default: 0 },
    dueAfter: { type: Number, default: 0 },
    createdBy: { type: String, default: 'Super Admin' },
  },
  { timestamps: true },
)
supplierPaymentSchema.index({ supplier: 1, paymentDate: -1 })
supplierPaymentSchema.index({ paymentDate: -1, createdAt: -1 })
supplierPaymentSchema.index({ purchase: 1 })

// paymentId: SPAY-1001, SPAY-1002 … (auto-generated)
supplierPaymentSchema.plugin(autoIdPlugin, {
  field: 'paymentId',
  prefix: 'SPAY-',
  sequence: 'supplierPayment',
})

export const Purchase = mongoose.model('Purchase', purchaseSchema)
export const SupplierPayment = mongoose.model('SupplierPayment', supplierPaymentSchema)
