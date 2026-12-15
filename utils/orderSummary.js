const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

/**
 * Order summary — the same shape the app sends in `summary` when placing an order:
 * originalPrice (items subtotal) → discountPercent → discountOrderPrice (after the order discount;
 * 0 when the order got no discount)
 * → + deliveryFee + vatAmount = grandTotal. Built from the stored pricing, so old orders work too.
 */
export function toOrderSummary(p = {}) {
  const originalPrice = round2(p.subtotal)
  const discountAmount = round2(p.orderDiscount)
  return {
    originalPrice,
    discountPercent: discountAmount > 0 ? p.orderDiscountPercent || 0 : 0,
    discountAmount,
    discountOrderPrice: discountAmount > 0 ? round2(originalPrice - discountAmount) : 0,
    deliveryFee: round2(p.deliveryCharge),
    vatAmount: round2(p.vatAmount),
    grandTotal: round2(p.total),
  }
}
