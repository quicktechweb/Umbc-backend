import mongoose from 'mongoose'
import autoIdPlugin from './plugins/autoId.js'

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    slug: { type: String, default: '', trim: true },
    image: { type: String, default: '' },
    showOnHome: { type: Boolean, default: true },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)

// categoryId: CAT-1001, CAT-1002 … (auto-generated)
categorySchema.plugin(autoIdPlugin, { field: 'categoryId', prefix: 'CAT-', sequence: 'category' })

const subCategorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    categoryName: { type: String, required: true, trim: true },
    image: { type: String, default: '' },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)
subCategorySchema.index({ categoryName: 1, name: 1 }, { unique: true })
// subCategoryId: SUB-1001, SUB-1002 … (auto-generated)
subCategorySchema.plugin(autoIdPlugin, { field: 'subCategoryId', prefix: 'SUB-', sequence: 'subCategory' })

const childCategorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    categoryName: { type: String, required: true, trim: true },
    subCategoryName: { type: String, required: true, trim: true },
    image: { type: String, default: '' },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)
childCategorySchema.index(
  { categoryName: 1, subCategoryName: 1, name: 1 },
  { unique: true },
)
// childCategoryId: CHD-1001, CHD-1002 … (auto-generated)
childCategorySchema.plugin(autoIdPlugin, {
  field: 'childCategoryId',
  prefix: 'CHD-',
  sequence: 'childCategory',
})

const brandSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    slug: { type: String, default: '', trim: true },
    tagline: { type: String, default: '', trim: true },
    country: { type: String, default: 'Bangladesh', trim: true },
    image: { type: String, default: '' },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)

// brandId: BRD-1001, BRD-1002 … (auto-generated)
brandSchema.plugin(autoIdPlugin, { field: 'brandId', prefix: 'BRD-', sequence: 'brand' })

/**
 * Supplier (medicine distributor / company).
 * Balance fields are CALCULATED by the server (services/supplierLedger.js), never typed in:
 *   dueBalance = openingBalance + totalPurchased − totalPaid
 */
const supplierSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    tradeName: { type: String, default: '', trim: true },
    tradeLicenseNo: { type: String, default: '', trim: true },
    contactPerson: { type: String, default: '', trim: true },
    phone: { type: String, default: '', trim: true },
    email: { type: String, default: '', trim: true },
    address: { type: String, default: '', trim: true },
    note: { type: String, default: '', trim: true },
    openingBalance: { type: Number, default: 0, min: 0 }, // due carried over from before
    totalPurchased: { type: Number, default: 0 },
    totalPaid: { type: Number, default: 0 },
    dueBalance: { type: Number, default: 0 },
    advanceBalance: { type: Number, default: 0 },
    purchaseCount: { type: Number, default: 0 },
    lastPurchaseAt: { type: Date, default: null },
    lastPaymentAt: { type: Date, default: null },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)
supplierSchema.index({ status: 1, createdAt: -1 })

// supplierId: SUP-1001, SUP-1002 … (auto-generated)
supplierSchema.plugin(autoIdPlugin, { field: 'supplierId', prefix: 'SUP-', sequence: 'supplier' })

// Medicine / packaging type used by product variants (Carton, Box, Strip …)
const medicineTypeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)

// Top Health Concerns (Diabetes, Heart Care, Skin Care …) — shown like tags on products
const healthConcernSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    slug: { type: String, default: '', trim: true },
    image: { type: String, default: '' },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
  },
  { timestamps: true },
)

// healthConcernId: HC-1001, HC-1002 … (auto-generated)
healthConcernSchema.plugin(autoIdPlugin, {
  field: 'healthConcernId',
  prefix: 'HC-',
  sequence: 'healthConcern',
})

export const DEFAULT_MEDICINE_TYPES = ['Carton', 'Box', 'Strip']

export const Category = mongoose.model('Category', categorySchema)
export const MedicineType = mongoose.model('MedicineType', medicineTypeSchema)
export const HealthConcern = mongoose.model('HealthConcern', healthConcernSchema)
export const SubCategory = mongoose.model('SubCategory', subCategorySchema)
export const ChildCategory = mongoose.model('ChildCategory', childCategorySchema)
export const Brand = mongoose.model('Brand', brandSchema)
export const Supplier = mongoose.model('Supplier', supplierSchema)
