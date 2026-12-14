import Customer from '../models/Customer.js'
import CustomerNotification from '../models/CustomerNotification.js'
import { getFirebaseMessaging } from '../utils/firebase.js'

const MAX_DEVICES_PER_CUSTOMER = 10
const PLATFORMS = ['android', 'ios', 'web']
// FCM errors that mean "this token is dead" → remove it
const DEAD_TOKEN_ERRORS = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
])

const normalizePlatform = (p) => {
  const v = String(p || '').trim().toLowerCase()
  return PLATFORMS.includes(v) ? v : 'unknown'
}

/**
 * Save a device's FCM token for a customer.
 * A token belongs to ONE device, so it is removed from any other account first
 * (e.g. someone logged out and another user logged in on the same phone).
 */
export async function saveDeviceToken(customerId, token, platform) {
  const value = String(token || '').trim()
  if (!value || value.length > 4096) return false
  const entry = { token: value, platform: normalizePlatform(platform), updatedAt: new Date() }

  await Customer.updateMany(
    { _id: { $ne: customerId }, 'fcmTokens.token': value },
    { $pull: { fcmTokens: { token: value } } },
  )
  await Customer.updateOne({ _id: customerId }, { $pull: { fcmTokens: { token: value } } })
  await Customer.updateOne(
    { _id: customerId },
    // newest first, keep the last N devices
    { $push: { fcmTokens: { $each: [entry], $position: 0, $slice: MAX_DEVICES_PER_CUSTOMER } } },
  )
  return true
}

export async function removeDeviceToken(customerId, token) {
  const value = String(token || '').trim()
  if (!value) return false
  const r = await Customer.updateOne({ _id: customerId }, { $pull: { fcmTokens: { token: value } } })
  return r.modifiedCount > 0
}

/** FCM data payload values must be strings. */
const stringifyData = (data = {}) =>
  Object.fromEntries(
    Object.entries(data)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]),
  )

/**
 * Save a notification for the customer AND push it to all of their devices.
 * Never throws — a notification problem must not break registration / orders.
 *
 * @param customer  Customer document / object (needs _id and userId)
 * @param payload   { type, title, body, image?, data? }
 */
export async function notifyCustomer(customer, { type = 'general', title, body = '', image = '', data = {} }) {
  try {
    const cleanData = stringifyData(data)
    const notification = await CustomerNotification.create({
      customer: customer._id,
      userId: customer.userId,
      type,
      title,
      body,
      image,
      data: cleanData,
    })

    const messaging = getFirebaseMessaging()
    if (!messaging) {
      notification.push = { status: 'disabled', successCount: 0, failureCount: 0 }
      await notification.save()
      return notification
    }

    const owner = await Customer.findById(customer._id).select('+fcmTokens').lean()
    const tokens = (owner?.fcmTokens || []).map((t) => t.token)
    if (tokens.length === 0) {
      notification.push = { status: 'no_device', successCount: 0, failureCount: 0 }
      await notification.save()
      return notification
    }

    const unread = await CustomerNotification.countDocuments({ customer: customer._id, isRead: false })
    const response = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body, ...(image ? { imageUrl: image } : {}) },
      data: {
        ...cleanData,
        type,
        notificationId: String(notification._id),
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
      },
      android: { priority: 'high', notification: { sound: 'default' } },
      apns: { payload: { aps: { sound: 'default', badge: unread } } },
      webpush: { notification: { icon: image || undefined } },
    })

    // forget tokens of uninstalled apps / logged-out browsers
    const dead = response.responses
      .map((r, i) => (!r.success && DEAD_TOKEN_ERRORS.has(r.error?.code) ? tokens[i] : null))
      .filter(Boolean)
    if (dead.length > 0) {
      await Customer.updateOne({ _id: customer._id }, { $pull: { fcmTokens: { token: { $in: dead } } } })
    }

    notification.push = {
      status:
        response.successCount === tokens.length ? 'sent' : response.successCount > 0 ? 'partial' : 'failed',
      successCount: response.successCount,
      failureCount: response.failureCount,
    }
    await notification.save()
    return notification
  } catch (error) {
    console.error('[notification] failed:', error.message)
    return null
  }
}

/** Run a notification in the background (the API response does not wait for Firebase). */
export const notifyInBackground = (customer, payload) => {
  setImmediate(() => {
    notifyCustomer(customer, payload)
  })
}

// ───────── ready-made messages ─────────

export const welcomeNotification = (customer) => ({
  type: 'welcome',
  title: `Welcome to UMBC, ${customer.fullName.split(' ')[0]}! 🎉`,
  body: `Your account (${customer.userId}) for ${customer.organizationName} is ready. Start ordering medicines at wholesale prices.`,
  data: { screen: 'home', userId: customer.userId },
})

const STATUS_MESSAGES = {
  Accepted: ['Order accepted ✅', 'We have accepted your order and are preparing it.'],
  'In Process': ['Order is being prepared 📦', 'Your medicines are being packed.'],
  'Picked Up': ['Order is on the way 🚚', 'Your order has been handed to the delivery team.'],
  Rescheduled: ['Delivery rescheduled 📅', 'Your delivery has been moved to another time.'],
  Delivered: ['Order delivered 🎉', 'Your order has been delivered. Thank you for ordering with UMBC!'],
  Cancelled: ['Order cancelled', 'Your order has been cancelled.'],
  Returned: ['Order returned', 'Your order has been marked as returned.'],
  Incomplete: ['Action needed on your order ⚠️', 'Your order is on hold — some information is missing. We will contact you.'],
  Pending: ['Order back in queue', 'Your order is pending confirmation again.'],
  'Cancel Request': ['Cancel request received', 'We received your cancel request and will review it shortly.'],
}

/** Push for a status change: "Order ORD-100001: Order is on the way 🚚" */
export const orderStatusNotification = (order, note = '') => {
  const [title, body] = STATUS_MESSAGES[order.status] || ['Order updated', `Status: ${order.status}`]
  return {
    type: 'order_status',
    title: `${order.orderId} · ${title}`,
    body: note ? `${body} Note: ${note}` : body,
    data: { screen: 'order_details', orderId: order.orderId, status: order.status },
  }
}

export const orderPlacedNotification = (order) => {
  const units = order.totalUnits ?? order.items?.reduce((s, i) => s + (i.quantity || 0), 0) ?? 0
  const total = Number(order.pricing?.total || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })
  return {
    type: 'order_placed',
    title: `Order ${order.orderId} placed ✅`,
    body: `${units} unit${units === 1 ? '' : 's'} · Total ৳${total} · ${order.paymentMethod?.label || ''}. We will confirm it soon.`,
    data: { screen: 'order_details', orderId: order.orderId, status: order.status },
  }
}
