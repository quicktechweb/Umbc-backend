import mongoose from 'mongoose'

const purchaseItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
    productId: { type: mongoose.Schema.Types.Mixed, default: null },
    productName: { type: String, required: true, trim: true },
    packSize: { type: String, default: '' },
    quantity: { type: Number, required: true, min: 1 },
    unitCost: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false },
)

const purchaseSchema = new mongoose.Schema(
  {
    invoiceNo: { type: String, required: true, unique: true, trim: true },
    purchaseDate: { type: Date, default: Date.now },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null },
    supplierId: { type: String, default: '', trim: true },
    supplierName: { type: String, required: true, trim: true },
    branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null },
    items: [purchaseItemSchema],
    totalUnits: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    dueAmount: { type: Number, default: 0, min: 0 },
    paymentStatus: {
      type: String,
      enum: ['Paid', 'Partial', 'Due'],
      default: 'Paid',
    },
    note: { type: String, default: '' },
  },
  { timestamps: true },
)

purchaseSchema.index({ purchaseDate: -1, supplierId: 1 })

const supplierPaymentSchema = new mongoose.Schema(
  {
    paymentId: { type: String, default: '', trim: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null },
    supplierId: { type: String, default: '', trim: true },
    supplierName: { type: String, default: '', trim: true },
    purchase: { type: mongoose.Schema.Types.ObjectId, ref: 'Purchase', default: null },
    invoiceNo: { type: String, default: '', trim: true },
    amount: { type: Number, required: true, min: 0 },
    method: { type: String, default: 'Cash', trim: true },
    account: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentAccount', default: null },
    accountName: { type: String, default: '', trim: true },
    reference: { type: String, default: '', trim: true },
    paymentDate: { type: Date, default: Date.now },
    source: { type: String, enum: ['manual', 'purchase'], default: 'manual' },
    note: { type: String, default: '' },
  },
  { timestamps: true },
)

supplierPaymentSchema.index({ supplier: 1, paymentDate: -1 })

export const Purchase = mongoose.models.Purchase || mongoose.model('Purchase', purchaseSchema)
export const SupplierPayment =
  mongoose.models.SupplierPayment || mongoose.model('SupplierPayment', supplierPaymentSchema)

export default Purchase
