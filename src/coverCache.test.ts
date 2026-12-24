import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAX_CACHED_COVERS, keepSeenCovers } from './coverCache'
import { gbaBoxArtUrls } from './featuredGames'

const mirrorUrl = (name: string) => gbaBoxArtUrls(name)[0]
const siteUrl = (name: string) => gbaBoxArtUrls(name)[1]

let stored: Map<string, unknown>
let stop: () => void
let mirrorStatus: number

beforeEach(() => {
  stored = new Map()
  const cache = {
    match: async (url: string) => stored.get(url),
    put: async (url: string, response: unknown) => { stored.set(url, response) },
    delete: async (url: string) => stored.delete(url),
    keys: async () => [...stored.keys()].map((url) => ({ url })),
  }
  vi.stubGlobal('caches', { open: async () => cache })
  mirrorStatus = 200
  // Without CORS, a page cannot read the status, for a picture or an error page. Only the mirror allows it.
  vi.stubGlobal('fetch', vi.fn(async (url: string, { mode }: RequestInit) => {
    if (mode === 'no-cors') return { type: 'opaque', status: 0, ok: false }
    if (url.startsWith('https://thumbnails.libretro.com/')) throw new TypeError('Failed to fetch')
    return { type: 'cors', status: mirrorStatus, ok: mirrorStatus === 200 }
  }))
  stop = keepSeenCovers()
})

afterEach(() => {
  stop()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function image(src: string, event: 'load' | 'error') {
  const element = document.createElement('img')
  element.src = src
  document.body.append(element)
  element.dispatchEvent(new Event(event))
}

const settle = () => new Promise((resolve) => setTimeout(resolve))

it.each([['the mirror', mirrorUrl, 'cors'], ['the libretro site', siteUrl, 'opaque']])('keeps a cover from %s once it has been shown', async (_, coverUrl, type) => {
  image(coverUrl('Homebrew (World)'), 'load')
  await vi.waitFor(() => expect([...stored]).toEqual([[coverUrl('Homebrew (World)'), expect.objectContaining({ type })]]))
})

it('does not keep an error page of the mirror', async () => {
  mirrorStatus = 429
  image(mirrorUrl('Limited'), 'load')
  await settle()
  expect(fetch).toHaveBeenCalled()
  expect(stored.size).toBe(0)
})

it('does not keep a cover that failed to load', async () => {
  image(mirrorUrl('Unknown'), 'error')
  await settle()
  expect(stored.size).toBe(0)
})

it('drops a stored cover that turns out not to be a picture, so it is fetched again', async () => {
  stored.set(mirrorUrl('Broken'), {})
  image(mirrorUrl('Broken'), 'error')
  await vi.waitFor(() => expect(stored.size).toBe(0))
})

it('leaves other pictures alone', async () => {
  image('/boxart/golden-sun.webp', 'load')
  image('data:image/png;base64,AAAA', 'load')
  await settle()
  expect(stored.size).toBe(0)
})

it('does not download a cover it already has', async () => {
  stored.set(mirrorUrl('Kept'), {})
  image(mirrorUrl('Kept'), 'load')
  await settle()
  expect(fetch).not.toHaveBeenCalled()
})

it('downloads a cover once when the page shows it twice, as with its reflection', async () => {
  image(mirrorUrl('Twice'), 'load')
  image(mirrorUrl('Twice'), 'load')
  await vi.waitFor(() => expect(stored.size).toBe(1))
  await settle()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('drops the oldest covers beyond the limit', async () => {
  for (let index = 0; index < MAX_CACHED_COVERS; index += 1) stored.set(mirrorUrl(`Game ${index}`), {})
  image(mirrorUrl('Newest'), 'load')
  await vi.waitFor(() => expect(stored.has(mirrorUrl('Game 0'))).toBe(false))
  expect(stored.size).toBe(MAX_CACHED_COVERS)
  expect(stored.has(mirrorUrl('Game 1'))).toBe(true)
  expect(stored.has(mirrorUrl('Newest'))).toBe(true)
})
