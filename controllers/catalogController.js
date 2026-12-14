import {
  Category,
  SubCategory,
  ChildCategory,
  Brand,
  Supplier,
  MedicineType,
  HealthConcern,
  DEFAULT_MEDICINE_TYPES,
} from '../models/Catalog.js'
import mongoose from 'mongoose'
import Product from '../models/Product.js'

const toSlug = (text = '') =>
  text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]+/g, '')

export async function getAllCatalog(req, res, next) {
  try {
    const [categories, subCategories, childCategories, brands, suppliers, medicineTypes, healthConcerns] =
      await Promise.all([
        Category.find().sort({ createdAt: -1 }),
        SubCategory.find().sort({ createdAt: -1 }),
        ChildCategory.find().sort({ createdAt: -1 }),
        Brand.find().sort({ createdAt: -1 }),
        Supplier.find().sort({ createdAt: -1 }),
        MedicineType.find().sort({ createdAt: 1 }),
        HealthConcern.find().sort({ createdAt: 1 }),
      ])

    res.json({
      success: true,
      data: {
        categories: await withProductCounts(categories),
        subCategories,
        childCategories,
        brands,
        suppliers,
        medicineTypes,
        healthConcerns: await withHealthConcernCounts(healthConcerns),
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * Attach `productCount` (number of products in that category) to each category.
 * One aggregate query for the whole list — no N+1 queries.
 */
async function withProductCounts(categories = []) {
  const list = categories.map((c) => (typeof c.toObject === 'function' ? c.toObject() : c))
  if (list.length === 0) return list
  const counts = await Product.aggregate([
    { $match: { category: { $in: list.map((c) => c.name) } } },
    { $group: { _id: '$category', count: { $sum: 1 } } },
  ])
  const byName = new Map(counts.map((r) => [r._id, r.count]))
  return list.map((c) => ({ ...c, productCount: byName.get(c.name) || 0 }))
}

const categoryLookup = (id) => Category.idLookup(id)

/**
 * Startup task: sync every id counter with existing ids and give an id to
 * documents created before auto ids existed (oldest first).
 */
export async function syncCatalogIds() {
  const models = { Category, SubCategory, ChildCategory, Brand, HealthConcern, Supplier }
  for (const [name, Model] of Object.entries(models)) {
    const assigned = await Model.syncAutoIds()
    if (assigned > 0) console.log(`Assigned auto ids to ${assigned} existing ${name} documents`)
  }
}

export async function getCategoryById(req, res, next) {
  try {
    const doc = await Category.findOne(categoryLookup(req.params.id))
    if (!doc) return res.status(404).json({ success: false, message: 'Category not found' })
    const [data] = await withProductCounts([doc])
    res.json({ success: true, data })
  } catch (error) {
    next(error)
  }
}

export async function getCategories(req, res, next) {
  try {
    const categories = await withProductCounts(await Category.find().sort({ createdAt: -1 }))
    res.json({ success: true, count: categories.length, data: categories })
  } catch (error) {
    next(error)
  }
}

export async function getSubCategories(req, res, next) {
  try {
    const filter = req.query.categoryName ? { categoryName: req.query.categoryName } : {}
    const subCategories = await SubCategory.find(filter).sort({ createdAt: -1 })
    res.json({ success: true, count: subCategories.length, data: subCategories })
  } catch (error) {
    next(error)
  }
}

export async function getChildCategories(req, res, next) {
  try {
    const filter = {}
    if (req.query.categoryName) filter.categoryName = req.query.categoryName
    if (req.query.subCategoryName) filter.subCategoryName = req.query.subCategoryName
    const childCategories = await ChildCategory.find(filter).sort({ createdAt: -1 })
    res.json({ success: true, count: childCategories.length, data: childCategories })
  } catch (error) {
    next(error)
  }
}

export async function getBrands(req, res, next) {
  try {
    const brands = await Brand.find().sort({ createdAt: -1 })
    res.json({ success: true, count: brands.length, data: brands })
  } catch (error) {
    next(error)
  }
}

export async function getSuppliers(req, res, next) {
  try {
    const suppliers = await Supplier.find().sort({ createdAt: -1 })
    res.json({ success: true, count: suppliers.length, data: suppliers })
  } catch (error) {
    next(error)
  }
}

export async function createCategory(req, res, next) {
  try {
    const name = String(req.body.name || req.body.categoryName || '').trim()
    if (!name) return res.status(400).json({ success: false, message: 'Category name is required' })
    const existing = await Category.findOne({ name: new RegExp(`^${escapeRegex(name)}$`, "i") })
    if (existing) return res.json({ success: true, data: existing })
    const doc = await Category.create({
      name,
      slug: req.body.slug || toSlug(name),
      image: req.body.image || req.body.categoryImg || '',
      showOnHome: req.body.showOnHome !== false,
      status: req.body.status || 'Active',
    })
    res.status(201).json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function updateCategory(req, res, next) {
  try {
    const name = req.body.name || req.body.categoryName
    const update = {
      ...(name ? { name: name.trim(), slug: req.body.slug || toSlug(name) } : {}),
      ...(req.body.status ? { status: req.body.status } : {}),
      ...(req.body.showOnHome !== undefined ? { showOnHome: req.body.showOnHome } : {}),
      ...(req.body.image !== undefined || req.body.categoryImg !== undefined
        ? { image: req.body.image ?? req.body.categoryImg }
        : {}),
    }
    const doc = await Category.findOneAndUpdate(categoryLookup(req.params.id), update, {
      new: true,
      runValidators: true,
    })
    if (!doc) return res.status(404).json({ success: false, message: 'Category not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteCategory(req, res, next) {
  try {
    const doc = await Category.findOneAndDelete(categoryLookup(req.params.id))
    if (!doc) return res.status(404).json({ success: false, message: 'Category not found' })
    res.json({ success: true, message: 'Category deleted', data: { categoryId: doc.categoryId } })
  } catch (error) {
    next(error)
  }
}

export async function createSubCategory(req, res, next) {
  try {
    const name = String(req.body.name || '').trim()
    const categoryName = String(req.body.categoryName || '').trim()
    if (!name || !categoryName) {
      return res.status(400).json({
        success: false,
        message: 'SubCategory name and categoryName are required',
      })
    }
    const existing = await SubCategory.findOne({
      categoryName,
      name: new RegExp(`^${escapeRegex(name)}$`, "i"),
    })
    if (existing) return res.json({ success: true, data: existing })
    const doc = await SubCategory.create({
      name,
      categoryName,
      image: req.body.image || req.body.subcategoryImg || '',
      status: req.body.status || 'Active',
    })
    res.status(201).json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function updateSubCategory(req, res, next) {
  try {
    const update = {
      ...(req.body.name ? { name: req.body.name.trim() } : {}),
      ...(req.body.categoryName ? { categoryName: req.body.categoryName.trim() } : {}),
      ...(req.body.status ? { status: req.body.status } : {}),
      ...(req.body.image !== undefined || req.body.subcategoryImg !== undefined
        ? { image: req.body.image ?? req.body.subcategoryImg }
        : {}),
    }
    const doc = await SubCategory.findOneAndUpdate(SubCategory.idLookup(req.params.id), update, {
      new: true,
      runValidators: true,
    })
    if (!doc) return res.status(404).json({ success: false, message: 'SubCategory not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteSubCategory(req, res, next) {
  try {
    const doc = await SubCategory.findOneAndDelete(SubCategory.idLookup(req.params.id))
    if (!doc) return res.status(404).json({ success: false, message: 'SubCategory not found' })
    res.json({ success: true, message: 'SubCategory deleted', data: { subCategoryId: doc.subCategoryId } })
  } catch (error) {
    next(error)
  }
}

export async function createChildCategory(req, res, next) {
  try {
    const name = String(req.body.name || '').trim()
    const categoryName = String(req.body.categoryName || '').trim()
    const subCategoryName = String(req.body.subCategoryName || req.body.subcategoryName || '').trim()
    if (!name || !categoryName || !subCategoryName) {
      return res.status(400).json({
        success: false,
        message: 'ChildCategory name, categoryName, and subCategoryName are required',
      })
    }
    const existing = await ChildCategory.findOne({
      categoryName,
      subCategoryName,
      name: new RegExp(`^${escapeRegex(name)}$`, "i"),
    })
    if (existing) return res.json({ success: true, data: existing })
    const doc = await ChildCategory.create({
      name,
      categoryName,
      subCategoryName,
      image: req.body.image || req.body.childCategoryImg || '',
      status: req.body.status || 'Active',
    })
    res.status(201).json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function updateChildCategory(req, res, next) {
  try {
    const subName = req.body.subCategoryName || req.body.subcategoryName
    const update = {
      ...(req.body.name ? { name: req.body.name.trim() } : {}),
      ...(req.body.categoryName ? { categoryName: req.body.categoryName.trim() } : {}),
      ...(subName ? { subCategoryName: subName.trim() } : {}),
      ...(req.body.status ? { status: req.body.status } : {}),
      ...(req.body.image !== undefined || req.body.childCategoryImg !== undefined
        ? { image: req.body.image ?? req.body.childCategoryImg }
        : {}),
    }
    const doc = await ChildCategory.findOneAndUpdate(ChildCategory.idLookup(req.params.id), update, {
      new: true,
      runValidators: true,
    })
    if (!doc) return res.status(404).json({ success: false, message: 'ChildCategory not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteChildCategory(req, res, next) {
  try {
    const doc = await ChildCategory.findOneAndDelete(ChildCategory.idLookup(req.params.id))
    if (!doc) return res.status(404).json({ success: false, message: 'ChildCategory not found' })
    res.json({ success: true, message: 'ChildCategory deleted', data: { childCategoryId: doc.childCategoryId } })
  } catch (error) {
    next(error)
  }
}

export async function createBrand(req, res, next) {
  try {
    const name = String(req.body.name || req.body.brandName || '').trim()
    if (!name) return res.status(400).json({ success: false, message: 'Brand name is required' })
    const existing = await Brand.findOne({ name: new RegExp(`^${escapeRegex(name)}$`, "i") })
    if (existing) return res.json({ success: true, data: existing })
    const doc = await Brand.create({
      name,
      slug: req.body.slug || toSlug(name),
      tagline: req.body.tagline || '',
      country: req.body.country || 'Bangladesh',
      image: req.body.image || req.body.brandImg || '',
      status: req.body.status || 'Active',
    })
    res.status(201).json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function updateBrand(req, res, next) {
  try {
    const name = req.body.name || req.body.brandName
    const update = {
      ...(name ? { name: name.trim(), slug: req.body.slug || toSlug(name) } : {}),
      ...(req.body.tagline !== undefined ? { tagline: req.body.tagline } : {}),
      ...(req.body.country !== undefined ? { country: req.body.country } : {}),
      ...(req.body.status ? { status: req.body.status } : {}),
      ...(req.body.image !== undefined || req.body.brandImg !== undefined
        ? { image: req.body.image ?? req.body.brandImg }
        : {}),
    }
    const doc = await Brand.findOneAndUpdate(Brand.idLookup(req.params.id), update, {
      new: true,
      runValidators: true,
    })
    if (!doc) return res.status(404).json({ success: false, message: 'Brand not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteBrand(req, res, next) {
  try {
    const doc = await Brand.findOneAndDelete(Brand.idLookup(req.params.id))
    if (!doc) return res.status(404).json({ success: false, message: 'Brand not found' })
    res.json({ success: true, message: 'Brand deleted', data: { brandId: doc.brandId } })
  } catch (error) {
    next(error)
  }
}

export async function createSupplier(req, res, next) {
  try {
    const name = String(req.body.name || '').trim()
    if (!name) return res.status(400).json({ success: false, message: 'Supplier name is required' })
    const existing = await Supplier.findOne({ name: new RegExp(`^${escapeRegex(name)}$`, "i") })
    if (existing) return res.json({ success: true, data: existing })
    const doc = await Supplier.create({
      name,
      phone: req.body.phone || '',
      email: req.body.email || '',
      address: req.body.address || '',
    })
    res.status(201).json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

/* ───────────── Medicine Types (variant packaging) ───────────── */

const escapeRegex = (text = '') => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Seed default types (Carton, Box, Strip) once, when the collection is empty. */
export async function seedDefaultMedicineTypes() {
  const count = await MedicineType.estimatedDocumentCount()
  if (count === 0) {
    await MedicineType.insertMany(DEFAULT_MEDICINE_TYPES.map((name) => ({ name })), {
      ordered: false,
    }).catch(() => {})
  }
}

export async function getMedicineTypes(req, res, next) {
  try {
    const filter = req.query.status ? { status: req.query.status } : {}
    const types = await MedicineType.find(filter).sort({ createdAt: 1 })
    res.json({ success: true, count: types.length, data: types })
  } catch (error) {
    next(error)
  }
}

export async function createMedicineType(req, res, next) {
  try {
    const name = String(req.body.name || '').trim()
    if (!name) {
      return res.status(400).json({ success: false, message: 'Medicine type name is required' })
    }
    const existing = await MedicineType.findOne({ name: new RegExp(`^${escapeRegex(name)}$`, 'i') })
    if (existing) return res.json({ success: true, data: existing })
    const doc = await MedicineType.create({ name, status: req.body.status || 'Active' })
    res.status(201).json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function updateMedicineType(req, res, next) {
  try {
    const update = {
      ...(req.body.name ? { name: String(req.body.name).trim() } : {}),
      ...(req.body.status ? { status: req.body.status } : {}),
    }
    const doc = await MedicineType.findByIdAndUpdate(req.params.id, update, {
      new: true,
      runValidators: true,
    })
    if (!doc) return res.status(404).json({ success: false, message: 'Medicine type not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteMedicineType(req, res, next) {
  try {
    const doc = await MedicineType.findByIdAndDelete(req.params.id)
    if (!doc) return res.status(404).json({ success: false, message: 'Medicine type not found' })
    res.json({ success: true, message: 'Medicine type deleted' })
  } catch (error) {
    next(error)
  }
}

/* ───────────── Top Health Concerns ───────────── */

const healthConcernLookup = (id) => HealthConcern.idLookup(id)

/** Attach productCount to each health concern with a single aggregate query. */
async function withHealthConcernCounts(concerns = []) {
  const list = concerns.map((c) => (typeof c.toObject === 'function' ? c.toObject() : c))
  if (list.length === 0) return list
  const counts = await Product.aggregate([
    { $match: { healthConcerns: { $in: list.map((c) => c.healthConcernId) } } },
    { $unwind: '$healthConcerns' },
    { $group: { _id: '$healthConcerns', count: { $sum: 1 } } },
  ])
  const byId = new Map(counts.map((r) => [r._id, r.count]))
  return list.map((c) => ({ ...c, productCount: byId.get(c.healthConcernId) || 0 }))
}

export async function getHealthConcerns(req, res, next) {
  try {
    const filter = req.query.status ? { status: req.query.status } : {}
    const docs = await HealthConcern.find(filter).sort({ createdAt: 1 })
    const data = await withHealthConcernCounts(docs)
    res.json({ success: true, count: data.length, data })
  } catch (error) {
    next(error)
  }
}

export async function getHealthConcernById(req, res, next) {
  try {
    const doc = await HealthConcern.findOne(healthConcernLookup(req.params.id))
    if (!doc) return res.status(404).json({ success: false, message: 'Health concern not found' })
    const [data] = await withHealthConcernCounts([doc])
    res.json({ success: true, data })
  } catch (error) {
    next(error)
  }
}

export async function createHealthConcern(req, res, next) {
  try {
    const name = String(req.body.name || req.body.typeName || '').trim()
    if (!name) {
      return res.status(400).json({ success: false, message: 'Health concern name is required' })
    }
    const existing = await HealthConcern.findOne({
      name: new RegExp(`^${escapeRegex(name)}$`, 'i'),
    })
    if (existing) return res.json({ success: true, data: existing })
    const doc = await HealthConcern.create({
      name,
      slug: toSlug(name),
      image: req.body.image || '',
      status: req.body.status || 'Active',
    })
    res.status(201).json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function updateHealthConcern(req, res, next) {
  try {
    const name = String(req.body.name || req.body.typeName || '').trim()
    const update = {
      ...(name ? { name, slug: toSlug(name) } : {}),
      ...(req.body.image !== undefined ? { image: req.body.image } : {}),
      ...(req.body.status ? { status: req.body.status } : {}),
    }
    const doc = await HealthConcern.findOneAndUpdate(healthConcernLookup(req.params.id), update, {
      new: true,
      runValidators: true,
    })
    if (!doc) return res.status(404).json({ success: false, message: 'Health concern not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteHealthConcern(req, res, next) {
  try {
    const doc = await HealthConcern.findOneAndDelete(healthConcernLookup(req.params.id))
    if (!doc) return res.status(404).json({ success: false, message: 'Health concern not found' })
    // remove the deleted concern from every product that used it
    await Product.updateMany(
      { healthConcerns: doc.healthConcernId },
      { $pull: { healthConcerns: doc.healthConcernId } },
    )
    res.json({ success: true, message: 'Health concern deleted', data: { healthConcernId: doc.healthConcernId } })
  } catch (error) {
    next(error)
  }
}
