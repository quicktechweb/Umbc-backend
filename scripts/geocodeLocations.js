/**
 * Adds lat / lng to data/locations.json (division, district, upazila and every thana).
 *
 *   node scripts/geocodeLocations.js              Google Geocoding (needs GOOGLE_MAPS_API_KEY in .env)
 *   node scripts/geocodeLocations.js --force      re-geocode places that already have lat/lng
 *
 * - Resumable: places that already have lat/lng are skipped, and progress is saved every 25 lookups,
 *   so a stopped run continues where it left off.
 * - Thana strings become objects: "বাঘা Bagha" → { "name": "বাঘা Bagha", "lat": 24.19, "lng": 88.83 }.
 *   The API (/api/locations) reads both forms, so it works before, during and after this script.
 * - Each lookup is "<English name>, <parent>, <division>, Bangladesh" and restricted to BD,
 *   so places with the same name in other districts are not mixed up.
 */
import 'dotenv/config'
import fs from 'fs'
import { LOCATIONS_FILE, splitName } from '../services/locationService.js'

const KEY = process.env.GOOGLE_MAPS_API_KEY
const FORCE = process.argv.includes('--force')
if (!KEY) {
  console.error('✗ GOOGLE_MAPS_API_KEY is missing in backend/.env (Google Cloud › Geocoding API).')
  process.exit(1)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const has = (o) => typeof o === 'object' && o !== null && Number.isFinite(o.lat) && Number.isFinite(o.lng)
const clean = (en) => en.replace(/\b(Model|Thana|Upazila)\b/gi, '').replace(/\s+/g, ' ').trim() // "Godagari Model" → "Godagari"

async function geocode(parts) {
  const address = parts.filter(Boolean).join(', ') + ', Bangladesh'
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&components=country:BD&key=${KEY}`
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const res = await fetch(url)
    const json = await res.json()
    if (json.status === 'OK' && json.results.length) {
      const { lat, lng } = json.results[0].geometry.location
      return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 }
    }
    if (json.status === 'ZERO_RESULTS') return { lat: null, lng: null }
    if (json.status === 'OVER_QUERY_LIMIT') {
      await sleep(2000 * attempt)
      continue
    }
    throw new Error(`Google Geocoding: ${json.status} ${json.error_message || ''}`.trim())
  }
  return { lat: null, lng: null }
}

const data = JSON.parse(fs.readFileSync(LOCATIONS_FILE, 'utf8'))
const save = () => fs.writeFileSync(LOCATIONS_FILE, JSON.stringify(data, null, 2) + '\n')
let done = 0
let found = 0
let missed = 0

async function fill(target, parts) {
  if (!FORCE && has(target)) return
  const { lat, lng } = await geocode(parts)
  target.lat = lat
  target.lng = lng
  done += 1
  if (lat === null) {
    missed += 1
    console.log(`  ? not found: ${parts.join(', ')}`)
  } else found += 1
  if (done % 25 === 0) {
    save()
    console.log(`… ${done} looked up (${found} found, ${missed} not found)`)
  }
  await sleep(60) // stay well under Google's 50 requests / second
}

try {
  for (const dv of data.divisions || []) {
    const dvEn = splitName(dv.name).en
    await fill(dv, [`${dvEn} Division`])
    for (const ds of dv.districts || []) {
      const dsEn = splitName(ds.name).en
      await fill(ds, [`${dsEn} District`, dvEn])
      for (const up of ds.upazilas || []) {
        const upEn = splitName(up.name).en
        await fill(up, [upEn, dsEn, dvEn])
        up.thanas = (up.thanas || []).map((th) => (typeof th === 'string' ? { name: th, lat: null, lng: null } : th))
        for (const th of up.thanas) await fill(th, [clean(splitName(th.name).en), dsEn, dvEn])
      }
    }
    console.log(`✓ ${dvEn}`)
  }
} finally {
  save()
  console.log(`Done — ${done} looked up: ${found} found, ${missed} not found. Saved to data/locations.json`)
}
