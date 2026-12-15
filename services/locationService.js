import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

/**
 * Bangladesh locations from data/locations.json:
 *   divisions[] → districts[] → upazilas[] → thanas[]
 * Thanas may be plain strings ("বাঘা Bagha") or objects ({ name, lat, lng }) once
 * scripts/geocodeLocations.js has added coordinates — both are read the same way.
 * The file is cached and re-read automatically when it changes.
 */
export const LOCATIONS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'locations.json')

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/** "রাজশাহী-সদর Rajshahi Sadar" → { bn: "রাজশাহী সদর", en: "Rajshahi Sadar" } */
export function splitName(raw) {
  const name = String(raw || '').trim()
  const m = name.match(/^([^A-Za-z]+?)\s+([A-Za-z].*)$/)
  if (!m) return { bn: '', en: name }
  return { bn: m[1].replace(/-/g, ' ').trim(), en: m[2].trim() }
}

/** URL-safe id from the English name, unique inside its parent: "rajshahi-sadar". */
const slug = (v) =>
  String(v || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

function node(raw, parentId, used) {
  const name = typeof raw === 'string' ? raw : raw?.name
  const { bn, en } = splitName(name)
  let id = [parentId, slug(en) || 'x'].filter(Boolean).join('.')
  for (let n = 2; used.has(id); n += 1) id = `${id.replace(/~\d+$/, '')}~${n}`
  used.add(id)
  return {
    id,
    name: String(name || '').trim(),
    nameEn: en,
    nameBn: bn,
    lat: num(raw?.lat),
    lng: num(raw?.lng),
  }
}

let cache = { mtimeMs: -1, tree: [] }

/** Normalised tree (cached until the file changes). */
export function getLocationTree() {
  const { mtimeMs } = fs.statSync(LOCATIONS_FILE)
  if (mtimeMs === cache.mtimeMs) return cache.tree

  const json = JSON.parse(fs.readFileSync(LOCATIONS_FILE, 'utf8'))
  const used = new Set()
  const tree = (json.divisions || []).map((dv) => {
    const division = node(dv, '', used)
    division.districts = (dv.districts || []).map((ds) => {
      const district = node(ds, division.id, used)
      district.upazilas = (ds.upazilas || []).map((up) => {
        const upazila = node(up, district.id, used)
        upazila.thanas = (up.thanas || []).map((th) => node(th, upazila.id, used))
        return upazila
      })
      return district
    })
    return division
  })

  cache = { mtimeMs, tree }
  return tree
}

/** Match a division / district / upazila by id, English name, Bangla name or the full name (case-insensitive). */
export function matches(item, key) {
  const k = String(key || '').trim().toLowerCase()
  if (!k) return true
  return [item.id, item.name, item.nameEn, item.nameBn].some((v) => String(v || '').toLowerCase() === k)
}
