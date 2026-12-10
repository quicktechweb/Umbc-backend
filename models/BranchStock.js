import mongoose from 'mongoose'

const branchStockSchema = new mongoose.Schema(
  {
    branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    qty: { type: Number, required: true, default: 0, min: 0 },
    minAlert: { type: Number, default: 20, min: 0 },
    lastRestockedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
)

branchStockSchema.index({ branchId: 1, productId: 1 }, { unique: true })

export default mongoose.model('BranchStock', branchStockSchema)
