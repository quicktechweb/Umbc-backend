import mongoose from 'mongoose'
import * as XLSX from 'xlsx'
import Product from '../models/Product.js'
import BranchStock from '../models/BranchStock.js'

/**
 * Generate sequential unique productId like PRD-1001, PRD-1002...
 */
async function getNextProductNumber() {
  const latest = await Product.find({}, { productId: 1 }).lean()
  let maxNum = 1000
  for (const doc of latest) {
    const match = /^PRD-(\d+)$/i.exec(doc.productId || '')
    if (match) {
      const n = Number(match[1])
      if (n > maxNum) maxNum = n
    }
  }
  return maxNum + 1
}

function normalizeVariants(raw) {
  if (!raw) return []
  if (Array.isArray(raw)) {
    return raw.map((v, idx) => ({
      id: v.id || `var-${Date.now()}-${idx}`,
      packSize: String(v.packSize || '').trim(),
      sku: String(v.sku || '').trim(),
      oldPrice: Number(v.oldPrice) || 0,
      price: Number(v.price) || 0,
      stock: Number(v.stock) || 0,
    }))
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return normalizeVariants(parsed)
    } catch {
      // Support semicolon separated format: "10 Tabs|SKU-1|120|100|50"
      return raw
        .split(';')
        .map((part, idx) => {
          const [packSize, sku, oldPrice, price, stock] = part.split('|').map((s) => s?.trim())
          if (!packSize) return null
          return {
            id: `var-${Date.now()}-${idx}`,
            packSize,
            sku: sku || '',
            oldPrice: Number(oldPrice) || 0,
            price: Number(price) || 0,
            stock: Number(stock) || 0,
          }
        })
        .filter(Boolean)
    }
  }
  return []
}

function normalizeFlags(raw) {
  if (!raw) return { newArrival: true }
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    const flags = {}
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((key) => {
        flags[key] = true
      })
    return flags
  }
  return {}
}

function normalizeProductPayload(row, generatedId) {
  const purchasePrice = Number(row.purchasePrice)
  const newPrice = Number(row.newPrice ?? row.sellingPrice)
  const oldPrice = row.oldPrice !== undefined && row.oldPrice !== '' ? Number(row.oldPrice) : 0
  const quantity = row.quantity !== undefined && row.quantity !== '' ? Number(row.quantity) : 0

  const errors = []
  if (!String(row.name || '').trim()) errors.push('Product Name is required')
  if (!String(row.category || '').trim()) errors.push('Category is required')
  if (!String(row.supplier || '').trim()) errors.push('Supplier is required')
  if (Number.isNaN(purchasePrice) || purchasePrice <= 0) errors.push('Purchase Price must be > 0')
  if (Number.isNaN(newPrice) || newPrice <= 0) errors.push('New Price must be > 0')
  if (Number.isNaN(quantity) || quantity < 0) errors.push('Quantity cannot be negative')

  if (errors.length > 0) {
    return { valid: false, reason: errors.join(', ') }
  }

  const imagesArr = Array.isArray(row.images)
    ? row.images.filter(Boolean)
    : typeof row.images === 'string' && row.images.trim()
      ? row.images.split(',').map((s) => s.trim()).filter(Boolean)
      : row.image
        ? [row.image]
        : ['/images/med-tablets.jpg']

  const safeOldPrice = Number.isNaN(oldPrice) ? 0 : oldPrice
  const discountAmount =
    safeOldPrice > 0 && newPrice > 0 && safeOldPrice > newPrice
      ? Number((safeOldPrice - newPrice).toFixed(2))
      : 0
  const discountPercent =
    discountAmount > 0 ? Number(((discountAmount / safeOldPrice) * 100).toFixed(2)) : 0

  return {
    valid: true,
    doc: {
      productId: generatedId,
      name: String(row.name).trim(),
      subTitle: String(row.subTitle || '').trim(),
      genericName: String(row.genericName || '').trim(),
      sku: String(row.sku || '').trim(),
      category: String(row.category).trim(),
      subCategory: String(row.subCategory || '').trim(),
      childCategory: String(row.childCategory || '').trim(),
      brand: String(row.brand || 'UMBC Pharma').trim(),
      supplier: String(row.supplier).trim(),
      unit: String(row.unit || 'pcs').trim(),
      purchasePrice,
      oldPrice: safeOldPrice,
      newPrice,
      discountPercent,
      discountAmount,
      sellingPrice: newPrice,
      quantity,
      productType: String(row.productType || 'Direct').trim(),
      preorder: row.preorder === 'Yes' ? 'Yes' : 'No',
      status: row.status === 'Inactive' ? 'Inactive' : 'Active',
      image: imagesArr[0] || '/images/med-tablets.jpg',
      images: imagesArr,
      flags: normalizeFlags(row.flags),
      variants: normalizeVariants(row.variants),
      description: String(row.description || '').trim(),
    },
  }
}

export async function getProducts(req, res, next) {
  try {
    const { category, brand, search } = req.query
    const filter = {}
    if (category) filter.category = category
    if (brand) filter.brand = brand
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { genericName: { $regex: search, $options: 'i' } },
        { productId: { $regex: search, $options: 'i' } },
      ]
    }
    const products = await Product.find(filter).sort({ createdAt: -1 })
    res.json({ success: true, count: products.length, data: products })
  } catch (error) {
    next(error)
  }
}

export async function getProductById(req, res, next) {
  try {
    const { id } = req.params
    const query = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { productId: id.toUpperCase() }] }
      : { productId: id.toUpperCase() }

    const product = await Product.findOne(query)
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' })
    }
    res.json({ success: true, data: product })
  } catch (error) {
    next(error)
  }
}

export async function createProduct(req, res, next) {
  try {
    const nextNum = await getNextProductNumber()
    const productId = `PRD-${nextNum}`
    const checked = normalizeProductPayload(req.body, productId)
    if (!checked.valid) {
      return res.status(400).json({ success: false, message: checked.reason })
    }
    const product = await Product.create(checked.doc)
    res.status(201).json({ success: true, data: product })
  } catch (error) {
    next(error)
  }
}

/**
 * Bulk import products from CSV/Excel file (req.file) OR JSON array (req.body.rows).
 * Returns per-row success/failure breakdown so the UI can show failed rows & retry individually.
 */
export async function bulkImportProducts(req, res, next) {
  try {
    let rows = []
    if (req.file?.buffer) {
      const workbook = XLSX.read(req.file.buffer, { type: 'buffer' })
      const firstSheet = workbook.SheetNames[0]
      if (firstSheet) {
        rows = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheet], { defval: '' })
      }
    } else if (Array.isArray(req.body?.rows)) {
      rows = req.body.rows
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No product rows found in uploaded file or payload',
      })
    }

    let nextNum = await getNextProductNumber()
    const imported = []
    const failed = []

    for (let i = 0; i < rows.length; i += 1) {
      const rawRow = rows[i]
      const rowNumber = rawRow.rowNumber || i + 1
      const candidateId = `PRD-${nextNum}`
      const checked = normalizeProductPayload(rawRow, candidateId)

      if (!checked.valid) {
        failed.push({ rowNumber, data: rawRow, reason: checked.reason })
        continue
      }

      try {
        const created = await Product.create(checked.doc)
        imported.push(created)
        nextNum += 1
      } catch (err) {
        failed.push({
          rowNumber,
          data: rawRow,
          reason: err.message || 'Database insert error',
        })
      }
    }

    res.status(200).json({
      success: true,
      total: rows.length,
      importedCount: imported.length,
      failedCount: failed.length,
      imported,
      failed,
    })
  } catch (error) {
    next(error)
  }
}

export async function updateProduct(req, res, next) {
  try {
    const product = await Product.findByIdAndUpdate(req.params.id, req.body, {
      new: true,
      runValidators: true,
    })
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' })
    }
    res.json({ success: true, data: product })
  } catch (error) {
    next(error)
  }
}

export async function deleteProduct(req, res, next) {
  try {
    const product = await Product.findByIdAndDelete(req.params.id)
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' })
    }
    await BranchStock.deleteMany({ productId: product._id })
    res.json({ success: true, message: 'Product deleted' })
  } catch (error) {
    next(error)
  }
}

export async function getBranchStock(req, res, next) {
  try {
    const filter = req.branchScope ? { branchId: req.branchScope } : {}
    const stock = await BranchStock.find(filter)
      .populate('branchId', 'code name')
      .populate('productId')
    res.json({ success: true, count: stock.length, data: stock })
  } catch (error) {
    next(error)
  }
}

export async function adjustBranchStock(req, res, next) {
  try {
    const { branchId, productId, qty, minAlert } = req.body
    const targetBranch = req.branchScope || branchId
    if (!targetBranch || !productId || qty === undefined) {
      return res.status(400).json({
        success: false,
        message: 'branchId, productId, and qty are required',
      })
    }

    const record = await BranchStock.findOneAndUpdate(
      { branchId: targetBranch, productId },
      {
        $set: {
          qty: Math.max(0, Number(qty)),
          ...(minAlert !== undefined ? { minAlert: Number(minAlert) } : {}),
          lastRestockedAt: new Date(),
        },
      },
      { upsert: true, new: true },
    )
    res.json({ success: true, data: record })
  } catch (error) {
    next(error)
  }
}

export async function transferStock(req, res, next) {
  try {
    const { fromBranchId, toBranchId, productId, qty } = req.body
    const transferQty = Number(qty)
    if (!fromBranchId || !toBranchId || !productId || transferQty <= 0) {
      return res.status(400).json({
        success: false,
        message: 'fromBranchId, toBranchId, productId, and positive qty are required',
      })
    }

    const source = await BranchStock.findOne({ branchId: fromBranchId, productId })
    if (!source || source.qty < transferQty) {
      return res.status(400).json({
        success: false,
        message: 'Insufficient stock in source branch',
      })
    }

    source.qty -= transferQty
    await source.save()

    const dest = await BranchStock.findOneAndUpdate(
      { branchId: toBranchId, productId },
      { $inc: { qty: transferQty }, $set: { lastRestockedAt: new Date() } },
      { upsert: true, new: true },
    )

    res.json({ success: true, message: 'Stock transferred', data: { source, dest } })
  } catch (error) {
    next(error)
  }
}
