import mongoose from 'mongoose'

/**
 * A notification for one app customer (the app's notification list).
 * Every notification is saved here; it is ALSO pushed to the customer's
 * devices through Firebase when push is configured.
 */
// welcome / account = sign-up & approval · order_placed / order_status / payment = orders · general = test & announcements
export const NOTIFICATION_TYPES = ['welcome', 'account', 'order_placed', 'order_status', 'payment', 'general']

const customerNotificationSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
    userId: { type: String, required: true }, // USR-1001
    type: { type: String, enum: NOTIFICATION_TYPES, default: 'general' },
    title: { type: String, required: true, trim: true, maxlength: 150 },
    body: { type: String, default: '', trim: true, maxlength: 1000 },
    image: { type: String, default: '' },
    data: { type: Map, of: String, default: {} }, // e.g. { orderId: 'ORD-100001', screen: 'order_details' }
    isRead: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
    push: {
      status: { type: String, enum: ['sent', 'partial', 'failed', 'no_device', 'disabled'], default: 'disabled' },
      successCount: { type: Number, default: 0 },
      failureCount: { type: Number, default: 0 },
    },
  },
  { timestamps: true },
)

customerNotificationSchema.index({ customer: 1, createdAt: -1 })
customerNotificationSchema.index({ customer: 1, isRead: 1 })

export default mongoose.model('CustomerNotification', customerNotificationSchema)
