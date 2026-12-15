import mongoose from 'mongoose'
import CustomerNotification from '../models/CustomerNotification.js'
import { fcmTokenProblem, readDeviceId, saveDeviceToken, removeDeviceToken, notifyCustomer } from '../services/notificationService.js'
import { isPushEnabled } from '../utils/firebase.js'
import { getPagination, buildPaginationMeta } from '../utils/pagination.js'

/**
 * App notifications (Authorization: Bearer <customer token>)
 *
 *   POST   /api/customers/fcm-token                 save this device's FCM token
 *   DELETE /api/customers/fcm-token                 remove it (on logout)
 *   GET    /api/customers/notifications             ALL my notifications (+ unreadCount)
 *                                                    ?markRead=true  → opening the screen marks them read
 *   GET    /api/customers/notifications/:id         open one (marks it read)
 *   GET    /api/customers/notifications/unread-count
 *   PATCH  /api/customers/notifications/read-all
 *   PATCH  /api/customers/notifications/:id/read
 *   DELETE /api/customers/notifications/:id
 *   POST   /api/customers/notifications/test        send a test push to my devices
 */

// what the app shows as the notification's group / icon
const CATEGORY = {
  welcome: 'account',
  account: 'account',
  order_placed: 'order',
  order_status: 'order',
  payment: 'payment',
  general: 'general',
}

const BD_OFFSET = 6 * 60 * 60 * 1000
const bdDay = (d) => new Date(new Date(d).getTime() + BD_OFFSET).toISOString().slice(0, 10)

/** "Today" / "Yesterday" / "13 Dec 2026" (Bangladesh time) — for list sections. */
function sectionOf(date) {
  const day = bdDay(date)
  const today = bdDay(Date.now())
  const yesterday = bdDay(Date.now() - 24 * 60 * 60 * 1000)
  if (day === today) return 'Today'
  if (day === yesterday) return 'Yesterday'
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", then the date. */
function timeAgo(date) {
  const s = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} day${s < 2 * 86400 ? '' : 's'} ago`
  return sectionOf(date)
}

const toResponse = (n) => ({
  id: n._id,
  type: n.type,
  category: CATEGORY[n.type] || 'general',
  section: sectionOf(n.createdAt),
  timeAgo: timeAgo(n.createdAt),
  title: n.title,
  body: n.body,
  image: n.image || '',
  data: n.data instanceof Map ? Object.fromEntries(n.data) : n.data || {},
  isRead: n.isRead,
  readAt: n.readAt,
  createdAt: n.createdAt,
})

const unreadCount = (customerId) => CustomerNotification.countDocuments({ customer: customerId, isRead: false })

/**
 * POST /api/customers/fcm-token   { "fid": "f4kpPGdCSc2w8c8sJ2IwnG", "platform": "android" | "ios" | "web" }
 * (old apps may send { "fcmToken": "<registration token>" } — both work)
 */
export async function registerFcmToken(req, res, next) {
  try {
    const token = readDeviceId(req.body || {})
    const problem = fcmTokenProblem(token)
    if (problem) return res.status(400).json({ success: false, message: problem, errors: { fcmToken: problem } })
    await saveDeviceToken(req.customer._id, token, req.body?.platform)
    res.json({ success: true, message: 'Device registered for notifications', pushEnabled: isPushEnabled() })
  } catch (error) {
    next(error)
  }
}

/** DELETE /api/customers/fcm-token   { "fcmToken": "..." } — call on logout */
export async function deleteFcmToken(req, res, next) {
  try {
    const token = readDeviceId(req.body || {}) || readDeviceId(req.query || {})
    if (!token) return res.status(400).json({ success: false, message: 'fid (or fcmToken) is required' })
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
    // ?category=order|payment|account|general (optional)
    if (req.query.category) {
      const types = Object.keys(CATEGORY).filter((t) => CATEGORY[t] === String(req.query.category))
      filter.type = { $in: types }
    }

    const [items, totalItems] = await Promise.all([
      CustomerNotification.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
      CustomerNotification.countDocuments(filter),
    ])

    // ?markRead=true — the app opened the notification screen: everything shown becomes read.
    // The response still shows them as unread (isRead: false) so the app can highlight what is new.
    if (String(req.query.markRead) === 'true') {
      const ids = items.filter((n) => !n.isRead).map((n) => n._id)
      if (ids.length) await CustomerNotification.updateMany({ _id: { $in: ids } }, { $set: { isRead: true, readAt: new Date() } })
    }

    const data = items.map(toResponse)
    // grouped for a sectioned list: [{ title: 'Today', items: [...] }, { title: 'Yesterday', … }]
    // hidden for now — each item still has its own `section` ("Today" / "Yesterday" / date)
    // const sections = []
    // for (const n of data) {
    //   const last = sections[sections.length - 1]
    //   if (last && last.title === n.section) last.items.push(n)
    //   else sections.push({ title: n.section, items: [n] })
    // }

    res.json({
      success: true,
      unreadCount: await unreadCount(req.customer._id), // badge after this call
      data,
      // sections,
      pagination: buildPaginationMeta({ page, limit, totalItems }),
    })
  } catch (error) {
    next(error)
  }
}

/** GET /api/customers/notifications/unread-count — for the bell badge */
/** GET /api/customers/notifications/:id — open one notification (it becomes read). */
export async function getMyNotification(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ success: false, message: 'Notification not found' })
    }
    const n = await CustomerNotification.findOneAndUpdate(
      { _id: req.params.id, customer: req.customer._id }, // only the owner can open it
      [{ $set: { isRead: true, readAt: { $ifNull: ['$readAt', '$NOW'] } } }],
      { new: true },
    ).lean()
    if (!n) return res.status(404).json({ success: false, message: 'Notification not found' })
    res.json({ success: true, unreadCount: await unreadCount(req.customer._id), data: toResponse(n) })
  } catch (error) {
    next(error)
  }
}

export async function getUnreadCount(req, res, next) {
  try {
    // Count + the unread notifications themselves (newest first, max 50) so the app can show them
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50)
    const [count, items] = await Promise.all([
      unreadCount(req.customer._id),
      CustomerNotification.find({ customer: req.customer._id, isRead: false })
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
    ])
    res.json({ success: true, unreadCount: count, data: items.map(toResponse) })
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
