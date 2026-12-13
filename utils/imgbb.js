/**
 * Upload an image buffer to ImgBB and return its public URL.
 * Requires IMGBB_API_KEY in .env.
 */
export async function uploadToImgBB(buffer, filename = 'image.jpg', mimetype = 'image/jpeg') {
  const key = process.env.IMGBB_API_KEY
  if (!key) {
    const err = new Error('Image upload is not configured (IMGBB_API_KEY missing)')
    err.status = 500
    throw err
  }

  const form = new FormData()
  form.append('image', new Blob([buffer], { type: mimetype }), filename)

  let json
  try {
    const res = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(30_000),
    })
    json = await res.json().catch(() => null)
  } catch {
    json = null
  }

  const url = json?.data?.display_url || json?.data?.url
  if (!json?.success || !url) {
    const err = new Error(json?.error?.message || 'Image upload failed, please try again')
    err.status = 502
    throw err
  }
  return url
}
