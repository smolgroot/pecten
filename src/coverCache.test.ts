import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAX_CACHED_COVERS, keepSeenCovers } from './coverCache'
import { gbaBoxArtUrl } from './featuredGames'

let stored: Map<string, unknown>
let stop: () => void

beforeEach(() => {
  stored = new Map()
  const cache = {
    match: async (url: string) => stored.get(url),
    put: async (url: string, response: unknown) => { stored.set(url, response) },
    delete: async (url: string) => stored.delete(url),
    keys: async () => [...stored.keys()].map((url) => ({ url })),
  }
  vi.stubGlobal('caches', { open: async () => cache })
  // What a page gets from a site without CORS headers: no readable status, for a picture or an error page.
  vi.stubGlobal('fetch', vi.fn(async () => ({ type: 'opaque', status: 0, ok: false })))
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

it('keeps a libretro cover once it has been shown', async () => {
  image(gbaBoxArtUrl('Homebrew (World)'), 'load')
  await vi.waitFor(() => expect([...stored.keys()]).toEqual([gbaBoxArtUrl('Homebrew (World)')]))
})

it('does not keep a cover that failed to load', async () => {
  image(gbaBoxArtUrl('Unknown'), 'error')
  await settle()
  expect(stored.size).toBe(0)
})

it('drops a stored cover that turns out not to be a picture, so it is fetched again', async () => {
  stored.set(gbaBoxArtUrl('Broken'), {})
  image(gbaBoxArtUrl('Broken'), 'error')
  await vi.waitFor(() => expect(stored.size).toBe(0))
})

it('leaves other pictures alone', async () => {
  image('/boxart/golden-sun.webp', 'load')
  image('data:image/png;base64,AAAA', 'load')
  await settle()
  expect(stored.size).toBe(0)
})

it('does not download a cover it already has', async () => {
  stored.set(gbaBoxArtUrl('Kept'), {})
  image(gbaBoxArtUrl('Kept'), 'load')
  await settle()
  expect(fetch).not.toHaveBeenCalled()
})

it('downloads a cover once when the page shows it twice, as with its reflection', async () => {
  image(gbaBoxArtUrl('Twice'), 'load')
  image(gbaBoxArtUrl('Twice'), 'load')
  await vi.waitFor(() => expect(stored.size).toBe(1))
  await settle()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('drops the oldest covers beyond the limit', async () => {
  for (let index = 0; index < MAX_CACHED_COVERS; index += 1) stored.set(gbaBoxArtUrl(`Game ${index}`), {})
  image(gbaBoxArtUrl('Newest'), 'load')
  await vi.waitFor(() => expect(stored.has(gbaBoxArtUrl('Game 0'))).toBe(false))
  expect(stored.size).toBe(MAX_CACHED_COVERS)
  expect(stored.has(gbaBoxArtUrl('Game 1'))).toBe(true)
  expect(stored.has(gbaBoxArtUrl('Newest'))).toBe(true)
})
