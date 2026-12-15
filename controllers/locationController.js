import { getLocationTree, matches } from '../services/locationService.js'

/**
 * Bangladesh locations API (public, read-only) — data/locations.json
 *
 *   GET /api/locations                       full tree: division → districts → upazilas → thanas (with lat/lng)
 *   GET /api/locations?division=Rajshahi     one division only
 *   GET /api/locations/divisions             dropdown lists (no children) …
 *   GET /api/locations/districts?division=Rajshahi
 *   GET /api/locations/upazilas?district=Bogura
 *   GET /api/locations/thanas?upazila=Bogura Sadar
 *   GET /api/locations/search?q=bagha        find any place by Bangla / English name
 *
 * Filters accept the id (rajshahi.bogura), the English name, the Bangla name or the full name.
 */

const point = ({ id, name, nameEn, nameBn, lat, lng }) => ({ id, name, nameEn, nameBn, lat, lng })

const stats = (tree) => {
  let districts = 0
  let upazilas = 0
  let thanas = 0
  let withLatLng = 0
  let places = 0
  const seen = (n) => {
    places += 1
    if (n.lat !== null && n.lng !== null) withLatLng += 1
  }
  for (const dv of tree) {
    seen(dv)
    for (const ds of dv.districts) {
      districts += 1
      seen(ds)
      for (const up of ds.upazilas) {
        upazilas += 1
        seen(up)
        for (const th of up.thanas) {
          thanas += 1
          seen(th)
        }
      }
    }
  }
  return { divisions: tree.length, districts, upazilas, thanas, withLatLng, missingLatLng: places - withLatLng }
}

const flat = (tree) => {
  const out = { districts: [], upazilas: [], thanas: [] }
  for (const dv of tree) {
    for (const ds of dv.districts) {
      out.districts.push({ ...point(ds), division: dv.nameEn, divisionId: dv.id, upazilaCount: ds.upazilas.length })
      for (const up of ds.upazilas) {
        out.upazilas.push({ ...point(up), district: ds.nameEn, districtId: ds.id, division: dv.nameEn, thanaCount: up.thanas.length })
        for (const th of up.thanas) {
          out.thanas.push({ ...point(th), upazila: up.nameEn, upazilaId: up.id, district: ds.nameEn, districtId: ds.id, division: dv.nameEn })
        }
      }
    }
  }
  return out
}

/** GET /api/locations?division= */
export async function getLocations(req, res, next) {
  try {
    const tree = getLocationTree()
    const division = String(req.query.division || '').trim()
    const data = division ? tree.filter((d) => matches(d, division)) : tree
    if (division && !data.length) return res.status(404).json({ success: false, message: `Division "${division}" not found` })
    res.set('Cache-Control', 'public, max-age=3600')
    res.json({ success: true, summary: stats(data), data })
  } catch (error) {
    next(error)
  }
}

/** GET /api/locations/divisions */
export async function getDivisions(req, res, next) {
  try {
    const data = getLocationTree().map((d) => ({ ...point(d), districtCount: d.districts.length }))
    res.set('Cache-Control', 'public, max-age=3600')
    res.json({ success: true, count: data.length, data })
  } catch (error) {
    next(error)
  }
}

/** GET /api/locations/districts?division= */
export async function getDistricts(req, res, next) {
  try {
    const tree = getLocationTree()
    const key = String(req.query.division || '').trim()
    const divisionIds = key ? new Set(tree.filter((dv) => matches(dv, key)).map((dv) => dv.id)) : null
    if (divisionIds && !divisionIds.size) return res.status(404).json({ success: false, message: `Division "${key}" not found` })
    const data = flat(tree).districts.filter((d) => !divisionIds || divisionIds.has(d.divisionId))
    res.set('Cache-Control', 'public, max-age=3600')
    res.json({ success: true, count: data.length, data })
  } catch (error) {
    next(error)
  }
}

/** GET /api/locations/upazilas?district= */
export async function getUpazilas(req, res, next) {
  try {
    const tree = getLocationTree()
    const key = String(req.query.district || '').trim()
    const districtIds = key ? new Set(tree.flatMap((dv) => dv.districts.filter((ds) => matches(ds, key)).map((ds) => ds.id))) : null
    if (districtIds && !districtIds.size) return res.status(404).json({ success: false, message: `District "${key}" not found` })
    const data = flat(tree).upazilas.filter((u) => !districtIds || districtIds.has(u.districtId))
    res.set('Cache-Control', 'public, max-age=3600')
    res.json({ success: true, count: data.length, data })
  } catch (error) {
    next(error)
  }
}

/** GET /api/locations/thanas?upazila=&district= */
export async function getThanas(req, res, next) {
  try {
    const tree = getLocationTree()
    const upKey = String(req.query.upazila || '').trim()
    const dsKey = String(req.query.district || '').trim()
    const upIds = upKey
      ? new Set(tree.flatMap((dv) => dv.districts.flatMap((ds) => ds.upazilas.filter((u) => matches(u, upKey)).map((u) => u.id))))
      : null
    if (upIds && !upIds.size) return res.status(404).json({ success: false, message: `Upazila "${upKey}" not found` })
    const dsIds = dsKey ? new Set(tree.flatMap((dv) => dv.districts.filter((ds) => matches(ds, dsKey)).map((ds) => ds.id))) : null
    const data = flat(tree).thanas.filter((t) => (!upIds || upIds.has(t.upazilaId)) && (!dsIds || dsIds.has(t.districtId)))
    res.set('Cache-Control', 'public, max-age=3600')
    res.json({ success: true, count: data.length, data })
  } catch (error) {
    next(error)
  }
}

/** GET /api/locations/search?q=&limit= */
export async function searchLocations(req, res, next) {
  try {
    const q = String(req.query.q || '').trim().toLowerCase()
    if (q.length < 2) return res.status(400).json({ success: false, message: 'Type at least 2 characters (q)' })
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100)
    const tree = getLocationTree()
    const f = flat(tree)
    const all = [
      ...tree.map((d) => ({ ...point(d), type: 'division', path: d.nameEn })),
      ...f.districts.map((d) => ({ ...d, type: 'district', path: `${d.nameEn}, ${d.division}` })),
      ...f.upazilas.map((u) => ({ ...u, type: 'upazila', path: `${u.nameEn}, ${u.district}, ${u.division}` })),
      ...f.thanas.map((t) => ({ ...t, type: 'thana', path: `${t.nameEn}, ${t.upazila}, ${t.district}` })),
    ]
    const score = (p) => {
      const en = p.nameEn.toLowerCase()
      const bn = p.nameBn.toLowerCase()
      if (en === q || bn === q) return 3
      if (en.startsWith(q) || bn.startsWith(q)) return 2
      if (en.includes(q) || bn.includes(q)) return 1
      return 0
    }
    const data = all
      .map((p) => ({ p, s: score(p) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.p.nameEn.localeCompare(b.p.nameEn))
      .slice(0, limit)
      .map((x) => x.p)
    res.json({ success: true, count: data.length, data })
  } catch (error) {
    next(error)
  }
}
