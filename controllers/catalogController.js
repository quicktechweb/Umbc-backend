import {
  Category,
  SubCategory,
  ChildCategory,
  Brand,
  Supplier,
} from '../models/Catalog.js'

const toSlug = (text = '') =>
  text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]+/g, '')

export async function getAllCatalog(req, res, next) {
  try {
    const [categories, subCategories, childCategories, brands, suppliers] =
      await Promise.all([
        Category.find().sort({ createdAt: -1 }),
        SubCategory.find().sort({ createdAt: -1 }),
        ChildCategory.find().sort({ createdAt: -1 }),
        Brand.find().sort({ createdAt: -1 }),
        Supplier.find().sort({ createdAt: -1 }),
      ])

    res.json({
      success: true,
      data: { categories, subCategories, childCategories, brands, suppliers },
    })
  } catch (error) {
    next(error)
  }
}

export async function getCategories(req, res, next) {
  try {
    const categories = await Category.find().sort({ createdAt: -1 })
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
    const existing = await Category.findOne({ name: new RegExp(`^${name}$`, 'i') })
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
    const doc = await Category.findByIdAndUpdate(req.params.id, update, { new: true })
    if (!doc) return res.status(404).json({ success: false, message: 'Category not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteCategory(req, res, next) {
  try {
    await Category.findByIdAndDelete(req.params.id)
    res.json({ success: true, message: 'Category deleted' })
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
      name: new RegExp(`^${name}$`, 'i'),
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
    const doc = await SubCategory.findByIdAndUpdate(req.params.id, update, { new: true })
    if (!doc) return res.status(404).json({ success: false, message: 'SubCategory not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteSubCategory(req, res, next) {
  try {
    await SubCategory.findByIdAndDelete(req.params.id)
    res.json({ success: true, message: 'SubCategory deleted' })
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
      name: new RegExp(`^${name}$`, 'i'),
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
    const doc = await ChildCategory.findByIdAndUpdate(req.params.id, update, { new: true })
    if (!doc) return res.status(404).json({ success: false, message: 'ChildCategory not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteChildCategory(req, res, next) {
  try {
    await ChildCategory.findByIdAndDelete(req.params.id)
    res.json({ success: true, message: 'ChildCategory deleted' })
  } catch (error) {
    next(error)
  }
}

export async function createBrand(req, res, next) {
  try {
    const name = String(req.body.name || req.body.brandName || '').trim()
    if (!name) return res.status(400).json({ success: false, message: 'Brand name is required' })
    const existing = await Brand.findOne({ name: new RegExp(`^${name}$`, 'i') })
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
    const doc = await Brand.findByIdAndUpdate(req.params.id, update, { new: true })
    if (!doc) return res.status(404).json({ success: false, message: 'Brand not found' })
    res.json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

export async function deleteBrand(req, res, next) {
  try {
    await Brand.findByIdAndDelete(req.params.id)
    res.json({ success: true, message: 'Brand deleted' })
  } catch (error) {
    next(error)
  }
}

export async function createSupplier(req, res, next) {
  try {
    const name = String(req.body.name || '').trim()
    if (!name) return res.status(400).json({ success: false, message: 'Supplier name is required' })
    const existing = await Supplier.findOne({ name: new RegExp(`^${name}$`, 'i') })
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
