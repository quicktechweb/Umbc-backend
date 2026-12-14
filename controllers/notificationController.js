import mongoose from 'mongoose'
import CustomerNotification from '../models/CustomerNotification.js'
import { saveDeviceToken, removeDeviceToken, notifyCustomer } from '../services/notificationService.js'
import { isPushEnabled } from '../utils/firebase.js'
import { getPagination, buildPaginationMeta } from '../utils/pagination.js'

/**
 * App notifications (Authorization: Bearer <customer token>)
 *
 *   POST   /api/customers/fcm-token                 save this device's FCM token
 *   DELETE /api/customers/fcm-token                 remove it (on logout)
 *   GET    /api/customers/notifications             my notifications + unreadCount
 *   GET    /api/customers/notifications/unread-count
 *   PATCH  /api/customers/notifications/read-all
 *   PATCH  /api/customers/notifications/:id/read
 *   DELETE /api/customers/notifications/:id
 *   POST   /api/customers/notifications/test        send a test push to my devices
 */

const toResponse = (n) => ({
  id: n._id,
  type: n.type,
  title: n.title,
  body: n.body,
  image: n.image || '',
  data: n.data instanceof Map ? Object.fromEntries(n.data) : n.data || {},
  isRead: n.isRead,
  readAt: n.readAt,
  createdAt: n.createdAt,
})

const unreadCount = (customerId) => CustomerNotification.countDocuments({ customer: customerId, isRead: false })

/** POST /api/customers/fcm-token   { "fcmToken": "...", "platform": "android" | "ios" | "web" } */
export async function registerFcmToken(req, res, next) {
  try {
    const token = String(req.body?.fcmToken ?? req.body?.token ?? '').trim()
    if (!token) {
      return res.status(400).json({ success: false, message: 'fcmToken is required', errors: { fcmToken: 'Required' } })
    }
    if (token.length > 4096) {
      return res.status(400).json({ success: false, message: 'fcmToken is too long' })
    }
    await saveDeviceToken(req.customer._id, token, req.body?.platform)
    res.json({ success: true, message: 'Device registered for notifications', pushEnabled: isPushEnabled() })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/customers/fcm-token   { "fcmToken": "..." } — call on logout */
export async function deleteFcmToken(req, res, next) {
  try {
    const token = String(req.body?.fcmToken ?? req.body?.token ?? req.query.fcmToken ?? '').trim()
    if (!token) return res.status(400).json({ success: false, message: 'fcmToken is required' })
    const removed = await removeDeviceToken(req.customer._id, token)
    res.json({ success: true, message: removed ? 'Device removed' : 'Device was not registered' })
  } catch (error) {
    next(error)
  }
}

/** GET /api/customers/notifications?page=1&limit=12&unread=true&type=order_placed */
export async function getMyNotifications(req, res, next) {
  try {
    const { page, limit, skip } = getPagination(req.query)
    const filter = { customer: req.customer._id }
    if (String(req.query.unread) === 'true') filter.isRead = false
    if (req.query.type) filter.type = String(req.query.type)

    const [items, totalItems, unread] = await Promise.all([
      CustomerNotification.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
      CustomerNotification.countDocuments(filter),
      unreadCount(req.customer._id),
    ])
    res.json({
      success: true,
      unreadCount: unread,
      data: items.map(toResponse),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
    })
  } catch (error) {
    next(error)
  }
}

/** GET /api/customers/notifications/unread-count — for the bell badge */
export async function getUnreadCount(req, res, next) {
  try {
    res.json({ success: true, unreadCount: await unreadCount(req.customer._id) })
  } catch (error) {
    next(error)
  }
}

const isObjectId = (id) => mongoose.Types.ObjectId.isValid(id) && /^[a-f\d]{24}$/i.test(id)

/** PATCH /api/customers/notifications/:id/read */
export async function markNotificationRead(req, res, next) {
  try {
    const { id } = req.params
    if (!isObjectId(id)) return res.status(404).json({ success: false, message: 'Notification not found' })
    const n = await CustomerNotification.findOneAndUpdate(
      { _id: id, customer: req.customer._id },
      { $set: { isRead: true, readAt: new Date() } },
      { new: true },
    ).lean()
    if (!n) return res.status(404).json({ success: false, message: 'Notification not found' })
    res.json({ success: true, data: toResponse(n), unreadCount: await unreadCount(req.customer._id) })
  } catch (error) {
    next(error)
  }
}

/** PATCH /api/customers/notifications/read-all */
export async function markAllNotificationsRead(req, res, next) {
  try {
    const r = await CustomerNotification.updateMany(
      { customer: req.customer._id, isRead: false },
      { $set: { isRead: true, readAt: new Date() } },
    )
    res.json({ success: true, message: `${r.modifiedCount} notification(s) marked as read`, unreadCount: 0 })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/customers/notifications/:id */
export async function deleteNotification(req, res, next) {
  try {
    const { id } = req.params
    if (!isObjectId(id)) return res.status(404).json({ success: false, message: 'Notification not found' })
    const r = await CustomerNotification.deleteOne({ _id: id, customer: req.customer._id })
    if (r.deletedCount === 0) return res.status(404).json({ success: false, message: 'Notification not found' })
    res.json({ success: true, message: 'Notification deleted', unreadCount: await unreadCount(req.customer._id) })
  } catch (error) {
    next(error)
  }
}

/** POST /api/customers/notifications/test — check that push reaches my phone */
export async function sendTestNotification(req, res, next) {
  try {
    const n = await notifyCustomer(req.customer, {
      type: 'general',
      title: 'Test notification 🔔',
      body: 'Push notifications are working on this device.',
      data: { screen: 'notifications' },
    })
    if (!n) return res.status(500).json({ success: false, message: 'Could not send the notification' })
    res.json({
      success: true,
      pushEnabled: isPushEnabled(),
      push: n.push, // status: sent | partial | failed | no_device | disabled
      data: toResponse(n),
    })
  } catch (error) {
    next(error)
  }
}
