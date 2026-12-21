#!/usr/bin/env node
// Forge local helper
// Lets the Forge website send requests to localhost and your local network, from this computer.
//
//   node forge-agent.mjs                 start (prints your pairing code)
//   node forge-agent.mjs --new-code      start with a new pairing code (unpairs every browser)
//   node forge-agent.mjs --origin URL    also accept a self-hosted Forge at URL
//
// Safety: it listens on 127.0.0.1 only, answers only Forge's own website, needs the pairing code on every
// call, and only sends to local addresses (localhost, 127.x, 10.x, 172.16-31.x, 192.168.x, *.local ...).
// No dependencies: only modules that ship with Node 18+.

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const VERSION = '1.0.0'
const PORT = 47823
const MAX_BODY = 10 * 1024 * 1024
const ORIGINS = new Set(['https://forge-t5ce.onrender.com', 'http://localhost:5173', 'http://127.0.0.1:5173'])
const CONFIG = path.join(os.homedir(), '.forge-agent.json')

const args = process.argv.slice(2)
for (let i = 0; i < args.length; i++) if (args[i] === '--origin' && args[i + 1]) ORIGINS.add(args[++i].replace(/\/+$/, ''))

function loadCode() {
  if (!args.includes('--new-code')) {
    try { const saved = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); if (typeof saved.code === 'string' && saved.code.length >= 12) return saved.code } catch { /* first run */ }
  }
  const alphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
  const raw = Array.from(crypto.randomBytes(12), b => alphabet[b % alphabet.length]).join('')
  const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`
  fs.writeFileSync(CONFIG, JSON.stringify({ code }), { mode: 0o600 })
  return code
}
const CODE = loadCode()

function sameCode(given) {
  const a = Buffer.from(String(given || '').toUpperCase())
  const b = Buffer.from(CODE)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// ---- which targets are local
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 169 && b === 254) return false // link-local / cloud metadata: never
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 0
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase()
    if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7))
    return v === '::1' || v.startsWith('fc') || v.startsWith('fd')
  }
  return false
}
async function isLocalTarget(host) {
  host = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (net.isIP(host)) return isPrivateIp(host)
  try {
    const found = await dns.lookup(host, { all: true })
    return found.length > 0 && found.every(entry => isPrivateIp(entry.address))
  } catch {
    return false
  }
}

// ---- sending
const DROP_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer'])

function send({ method, url, headers, body, timeout_ms }) {
  return new Promise((resolve) => {
    const target = new URL(url)
    const lib = target.protocol === 'https:' ? https : http
    const outHeaders = {}
    for (const [key, value] of headers || []) {
      const k = String(key).toLowerCase()
      if (DROP_HEADERS.has(k)) continue
      outHeaders[k] = k in outHeaders ? [].concat(outHeaders[k], value) : value
    }
    const payload = body ? Buffer.from(body, 'base64') : null
    if (payload) outHeaders['content-length'] = String(payload.length)
    else delete outHeaders['content-length']
    const req = lib.request(target, {
      method,
      headers: outHeaders,
      timeout: Math.min(Math.max(Number(timeout_ms) || 30000, 1000), 300000),
      rejectUnauthorized: false, // local dev servers usually use self-signed certificates
    }, (res) => {
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BODY) { req.destroy(); resolve({ error: 'Response is larger than 10 MB.' }); return }
        chunks.push(chunk)
      })
      res.on('end', () => {
        const pairs = []
        for (let i = 0; i < res.rawHeaders.length; i += 2) pairs.push([res.rawHeaders[i], res.rawHeaders[i + 1]])
        resolve({ status: res.statusCode, reason: res.statusMessage || '', headers: pairs, body: Buffer.concat(chunks).toString('base64') })
      })
      res.on('error', (err) => resolve({ error: err.message }))
    })
    req.on('timeout', () => { req.destroy(); resolve({ error: 'Timed out waiting for the local server.' }) })
    req.on('error', (err) => resolve({ error: err.code === 'ECONNREFUSED' ? `Nothing is listening on ${target.host}.` : err.message }))
    if (payload) req.write(payload)
    req.end()
  })
}

// ---- the helper's own small HTTP API
function reply(res, origin, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(data))
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => { size += chunk.length; if (size > MAX_BODY * 1.4) { reject(new Error('too large')); req.destroy() } else chunks.push(chunk) })
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch (err) { reject(err) } })
    req.on('error', reject)
  })
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || ''
  if (!ORIGINS.has(origin)) { res.writeHead(403); res.end(); return } // only Forge's own website

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST',
      'Access-Control-Allow-Headers': 'Content-Type, X-Forge-Code',
      'Access-Control-Allow-Private-Network': 'true', // Chrome asks before a public site talks to localhost
      'Access-Control-Max-Age': '600',
      'Vary': 'Origin',
    })
    res.end()
    return
  }

  const paired = sameCode(req.headers['x-forge-code'])
  if (req.method === 'GET' && req.url === '/health') return reply(res, origin, 200, { app: 'forge-agent', version: VERSION, paired })
  if (!paired) return reply(res, origin, 401, { error: 'Wrong pairing code. Copy it from the helper window.' })

  if (req.method === 'POST' && req.url === '/send') {
    let job
    try { job = await readJson(req) } catch { return reply(res, origin, 400, { error: 'Unreadable request.' }) }
    let target
    try { target = new URL(job.url) } catch { return reply(res, origin, 200, { error: 'Invalid URL.' }) }
    if (!['http:', 'https:'].includes(target.protocol)) return reply(res, origin, 200, { error: 'Only http and https are supported.' })
    if (!(await isLocalTarget(target.hostname))) return reply(res, origin, 200, { error: `${target.hostname} is not a local address; the helper only sends to your own machine and network.` })
    const started = Date.now()
    const answer = await send(job)
    console.log(`${new Date().toLocaleTimeString()}  ${job.method} ${target.origin}${target.pathname}  ->  ${answer.error ? 'error: ' + answer.error : answer.status} (${Date.now() - started} ms)`)
    return reply(res, origin, 200, answer)
  }
  reply(res, origin, 404, { error: 'Not found.' })
})

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`Port ${PORT} is busy: the Forge helper is probably already running in another window.`)
  else console.error(err.message)
  process.exit(1)
})

server.listen(PORT, '127.0.0.1', () => {
  console.log('')
  console.log('  Forge local helper is running.')
  console.log('')
  console.log(`  Pairing code:  ${CODE}`)
  console.log('')
  console.log('  In Forge: Settings > Local helper > paste the code. You only do this once per browser.')
  console.log('  Leave this window open while you send requests to localhost. Ctrl+C stops it.')
  console.log('')
})
