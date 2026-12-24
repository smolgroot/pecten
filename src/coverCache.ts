import { BOX_ART_MIRROR_URL, BOX_ART_URLS } from './featuredGames'

/** The service worker answers cover requests from this cache; vite.config.ts names it too. */
const COVER_CACHE = 'libretro-covers'
/** Browsers may charge several megabytes of quota for each response they cannot read, whatever its size. */
export const MAX_CACHED_COVERS = 60

/** Covers being stored. The home page shows each one twice, the second time as its reflection. */
const storing = new Set<string>()

async function storeCover(url: string) {
  const cache = await caches.open(COVER_CACHE)
  if (await cache.match(url, { ignoreVary: true })) return
  // The picture was just shown, so this normally comes from the browser's HTTP cache.
  const readable = url.startsWith(BOX_ART_MIRROR_URL)
  const response = await fetch(url, { mode: readable ? 'cors' : 'no-cors', credentials: 'omit', cache: 'force-cache' })
  if (readable && !response.ok) return
  await cache.put(url, response)
  // Keys are in the order they were stored.
  const kept = await cache.keys()
  await Promise.all(kept.slice(0, Math.max(0, kept.length - MAX_CACHED_COVERS)).map((request) => cache.delete(request.url, { ignoreVary: true })))
}

async function keepCover(url: string) {
  if (storing.has(url)) return
  storing.add(url)
  try {
    await storeCover(url)
  } finally {
    storing.delete(url)
  }
}

async function dropCover(url: string) {
  await (await caches.open(COVER_CACHE)).delete(url, { ignoreVary: true })
}

/**
 * Keeps the libretro covers that the page shows, so they also show offline. The libretro site sends no CORS
 * headers, so neither the page nor the service worker can read whether its response is a cover or an error page.
 * Only the image element knows: a cover is stored once it has loaded, and dropped if a stored one fails to.
 * Returns a function that stops it.
 */
export function keepSeenCovers() {
  const handle = ({ type, target }: Event) => {
    if (!(target instanceof HTMLImageElement) || !BOX_ART_URLS.some((url) => target.src.startsWith(url))) return
    // Without storage the covers still work online.
    void (type === 'load' ? keepCover(target.src) : dropCover(target.src)).catch(() => {})
  }
  // Image events do not bubble, but they can be captured.
  document.addEventListener('load', handle, true)
  document.addEventListener('error', handle, true)
  return () => {
    document.removeEventListener('load', handle, true)
    document.removeEventListener('error', handle, true)
  }
}
