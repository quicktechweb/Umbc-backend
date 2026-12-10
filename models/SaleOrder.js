import mongoose from 'mongoose'

const orderItemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    productCode: { type: String, default: '' },
    name: { type: String, required: true },
    genericName: { type: String, default: '' },
    qty: { type: Number, required: true, min: 1 },
    purchasePrice: { type: Number, required: true, min: 0 },
    sellingPrice: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false },
)

const saleOrderSchema = new mongoose.Schema(
  {
    invoiceNo: { type: String, required: true, unique: true, trim: true },
    branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    orderType: { type: String, enum: ['pos', 'online'], default: 'pos' },
    customerName: { type: String, default: 'Walk-in Customer' },
    customerPhone: { type: String, default: '' },
    items: [orderItemSchema],
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    chargeFee: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    dueAmount: { type: Number, default: 0, min: 0 },
    paymentMethod: {
      type: String,
      enum: ['Cash', 'Card', 'bKash', 'Nagad', 'Bank', 'Mixed'],
      default: 'Cash',
    },
    status: {
      type: String,
      enum: ['Pending', 'Accepted', 'In Process', 'Picked Up', 'Delivered', 'Cancelled', 'Returned'],
      default: 'Delivered',
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
)

saleOrderSchema.index({ branchId: 1, createdAt: -1 })

export default mongoose.model('SaleOrder', saleOrderSchema)
