import SaleOrder from '../models/SaleOrder.js'
import BranchStock from '../models/BranchStock.js'

export async function getOrders(req, res, next) {
  try {
    const { status, orderType } = req.query
    const filter = {}
    if (req.branchScope) filter.branchId = req.branchScope
    if (status) filter.status = status
    if (orderType) filter.orderType = orderType

    const orders = await SaleOrder.find(filter)
      .populate('branchId', 'code name')
      .sort({ createdAt: -1 })
    res.json({ success: true, count: orders.length, data: orders })
  } catch (error) {
    next(error)
  }
}

/**
 * Create a POS or online order and automatically deduct BranchStock.
 */
export async function createOrder(req, res, next) {
  try {
    const branchId = req.branchScope || req.body.branchId
    const { items, orderType, customerName, customerPhone, discount = 0, chargeFee = 0, paidAmount, paymentMethod, status } = req.body

    if (!branchId || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'branchId and at least one order item are required',
      })
    }

    const subtotal = items.reduce((sum, item) => sum + Number(item.sellingPrice) * Number(item.qty), 0)
    const totalAmount = Math.max(0, subtotal - Number(discount) + Number(chargeFee))
    const paid = paidAmount !== undefined ? Number(paidAmount) : totalAmount
    const dueAmount = Math.max(0, totalAmount - paid)

    // Deduct stock per item in the branch
    for (const item of items) {
      const stockDoc = await BranchStock.findOne({ branchId, productId: item.productId })
      if (stockDoc) {
        stockDoc.qty = Math.max(0, stockDoc.qty - Number(item.qty))
        await stockDoc.save()
      }
    }

    const count = await SaleOrder.countDocuments()
    const invoiceNo = `INV-${10001 + count}`

    const order = await SaleOrder.create({
      invoiceNo,
      branchId,
      orderType: orderType || 'pos',
      customerName: customerName || 'Walk-in Customer',
      customerPhone: customerPhone || '',
      items: items.map((i) => ({
        ...i,
        lineTotal: Number(i.sellingPrice) * Number(i.qty),
      })),
      subtotal,
      discount: Number(discount),
      chargeFee: Number(chargeFee),
      totalAmount,
      paidAmount: paid,
      dueAmount,
      paymentMethod: paymentMethod || 'Cash',
      status: status || 'Delivered',
      createdBy: req.user?._id || null,
    })

    res.status(201).json({ success: true, data: order })
  } catch (error) {
    next(error)
  }
}

export async function updateOrderStatus(req, res, next) {
  try {
    const { status } = req.body
    const order = await SaleOrder.findByIdAndUpdate(
      req.params.id,
      { status },
      { new: true, runValidators: true },
    )
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' })
    }
    res.json({ success: true, data: order })
  } catch (error) {
    next(error)
  }
}
