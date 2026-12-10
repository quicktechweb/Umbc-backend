import mongoose from 'mongoose'

const variantSchema = new mongoose.Schema(
  {
    id: { type: String, default: '' },
    packSize: { type: String, default: '', trim: true },
    sku: { type: String, default: '', trim: true },
    oldPrice: { type: Number, default: 0, min: 0 },
    price: { type: Number, default: 0, min: 0 },
    stock: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
)

const productSchema = new mongoose.Schema(
  {
    productId: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    subTitle: { type: String, default: '', trim: true },
    genericName: { type: String, default: '', trim: true },
    sku: { type: String, default: '', trim: true },
    category: { type: String, required: true, trim: true },
    subCategory: { type: String, default: '', trim: true },
    childCategory: { type: String, default: '', trim: true },
    brand: { type: String, default: 'UMBC Pharma', trim: true },
    supplier: { type: String, default: '', trim: true },
    unit: { type: String, default: 'pcs' },
    purchasePrice: { type: Number, required: true, min: 0 },
    oldPrice: { type: Number, default: 0, min: 0 },
    newPrice: { type: Number, required: true, min: 0 },
    discountPercent: { type: Number, default: 0, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    sellingPrice: { type: Number, default: 0, min: 0 },
    quantity: { type: Number, default: 0, min: 0 },
    productType: { type: String, default: 'Direct', trim: true },
    preorder: { type: String, enum: ['Yes', 'No'], default: 'No' },
    image: { type: String, default: '/images/med-tablets.jpg' },
    images: [{ type: String }],
    flags: { type: mongoose.Schema.Types.Mixed, default: {} },
    variants: [variantSchema],
    description: { type: String, default: '' },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)

productSchema.pre('save', function syncSellingPrice(next) {
  if (this.newPrice !== undefined && (this.sellingPrice === undefined || this.sellingPrice === 0)) {
    this.sellingPrice = this.newPrice
  }
  if (this.oldPrice > 0 && this.newPrice > 0 && this.oldPrice > this.newPrice) {
    this.discountAmount = Number((this.oldPrice - this.newPrice).toFixed(2))
    this.discountPercent = Number(((this.discountAmount / this.oldPrice) * 100).toFixed(2))
  } else {
    this.discountAmount = 0
    this.discountPercent = 0
  }
  if (!this.images || this.images.length === 0) {
    this.images = [this.image || '/images/med-tablets.jpg']
  }
  if (!this.image) {
    this.image = this.images[0]
  }
  next()
})

export default mongoose.model('Product', productSchema)
