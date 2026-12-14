import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getMessaging } from 'firebase-admin/messaging'

/**
 * Firebase Cloud Messaging (push notifications).
 *
 * Key file: backend/config/firebase-notification.json
 *   Firebase Console → Project settings → Service accounts → Generate new private key
 *   → paste the downloaded JSON into that file (it is git-ignored — never commit it).
 * Another location can be set with FIREBASE_SERVICE_ACCOUNT_PATH in .env.
 *
 * While the file is empty / invalid, push is simply OFF: notifications are still
 * saved in the database (the app's notification list works), nothing crashes.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_PATH = path.join(__dirname, '..', 'config', 'firebase-notification.json')

let messaging = null
let initialized = false

function loadServiceAccount() {
  const file = process.env.FIREBASE_SERVICE_ACCOUNT_PATH
    ? path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT_PATH)
    : DEFAULT_PATH
  if (!fs.existsSync(file)) return { error: `key file not found (${file})` }
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!json.project_id || !json.client_email || !json.private_key) {
      return { error: 'key file is empty — paste the service account JSON into config/firebase-notification.json' }
    }
    return { json }
  } catch {
    return { error: 'key file is not valid JSON' }
  }
}

/** Firebase Messaging, or null when push is not configured. */
export function getFirebaseMessaging() {
  if (initialized) return messaging
  initialized = true
  const { json, error } = loadServiceAccount()
  if (error) {
    console.warn(`[firebase] Push notifications OFF: ${error}`)
    return null
  }
  try {
    const app = getApps()[0] || initializeApp({ credential: cert(json) })
    messaging = getMessaging(app)
    console.log(`[firebase] Push notifications ON (project: ${json.project_id})`)
  } catch (err) {
    console.warn(`[firebase] Push notifications OFF: ${err.message}`)
    messaging = null
  }
  return messaging
}

export const isPushEnabled = () => Boolean(getFirebaseMessaging())
