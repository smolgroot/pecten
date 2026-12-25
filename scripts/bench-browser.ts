// Runs the benchmark page in headless Chrome, at full speed and with the CPU slowed down 4x, and
// prints both tables. Needs an installed Chrome or Chromium (set CHROME to its path if it is not
// found), the release WASM build, and the results of the native benchmark for the same core.
// Usage: pnpm run bench:browser, which produces both first.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

// Chrome's own preset for a mid-range phone.
const PHONE_SLOWDOWN = 4
const PAGE_LOAD_TIMEOUT_MS = 30_000
const CHROME_PATHS = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']

const chromePath = process.env.CHROME ?? CHROME_PATHS.find((path) => existsSync(path))
if (!chromePath) throw new Error('Chrome not found; set CHROME to its path')

type Reply = { id?: number; result?: unknown; error?: { message: string } }

/** A Chrome DevTools Protocol connection to one page. */
async function connect(url: string) {
  const socket = new WebSocket(url)
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>()
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve)
    socket.addEventListener('error', () => reject(new Error('Could not connect to Chrome')))
  })
  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(String(data)) as Reply
    const call = reply.id === undefined ? undefined : pending.get(reply.id)
    if (!call) return
    pending.delete(reply.id!)
    if (reply.error) call.reject(new Error(reply.error.message))
    else call.resolve(reply.result)
  })
  socket.addEventListener('close', () => {
    for (const call of pending.values()) call.reject(new Error('Chrome closed the connection'))
  })
  let lastId = 0
  return <T>(method: string, params: object = {}) => new Promise<T>((resolve, reject) => {
    lastId += 1
    pending.set(lastId, { resolve: resolve as (value: unknown) => void, reject })
    socket.send(JSON.stringify({ id: lastId, method, params }))
  })
}

/** Chrome writes the port it chose into its profile directory once it listens. */
async function debuggingPort(profile: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then((text) => text.split('\n')[0], () => '')
    if (port) return port
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('Chrome did not start')
}

const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, host: '127.0.0.1', hmr: false }, logLevel: 'error' })
const profile = await mkdtemp(join(tmpdir(), 'pecten-bench-'))
let stopChrome = async () => {}
try {
  await server.listen()
  const address = server.httpServer!.address()
  if (address === null || typeof address === 'string') throw new Error('The dev server has no port')
  const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' })
  const ended = new Promise<string>((resolve) => {
    chrome.once('error', ({ message }) => resolve(message))
    chrome.once('close', (code) => resolve(`exit code ${code}`))
  })
  stopChrome = async () => {
    chrome.kill()
    await ended
  }
  const port = await Promise.race([
    debuggingPort(profile),
    ended.then((reason) => { throw new Error(`Chrome did not start: ${reason}`) }),
  ])
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[]
  const send = await connect(targets.find(({ type }) => type === 'page')!.webSocketDebuggerUrl)
  const { product } = await send<{ product: string }>('Browser.getVersion')
  console.log(product)
  await send('Page.enable')

  for (const rate of [1, PHONE_SLOWDOWN]) {
    await send('Emulation.setCPUThrottlingRate', { rate })
    await send('Page.navigate', { url: `http://127.0.0.1:${address.port}/bench/index.html` })
    // `benchmark` appears once the page's module has run.
    const { result, exceptionDetails } = await send<{ result: { value: string[][] }; exceptionDetails?: { exception?: { description?: string } } }>('Runtime.evaluate', {
      expression: `(async () => {
        const deadline = Date.now() + ${PAGE_LOAD_TIMEOUT_MS}
        while (!window.benchmark) {
          if (Date.now() > deadline) throw new Error('The benchmark page did not load')
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        await window.benchmark
        return [...document.querySelectorAll('tr')].map((row) => [...row.cells].map((cell) => cell.textContent))
      })()`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'The benchmark page failed')
    console.log(`\nCPU slowdown: ${rate}x`)
    for (const [name, ...numbers] of result.value) {
      console.log(name.padEnd(19) + numbers.map((text) => text.padStart(11)).join(''))
    }
  }
} finally {
  await stopChrome()
  await server.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5 })
}
