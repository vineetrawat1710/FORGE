// Postman-compatible scripting sandbox (runs inside an isolated V8 context: no network, no files, no timers).
// Exposes globalThis.__run(ctxJson, script) -> JSON string with tests, logs and variable changes.
(function () {
  'use strict'

  function fmt(v) {
    try {
      if (typeof v === 'string') return JSON.stringify(v.length > 120 ? v.slice(0, 120) + '…' : v)
      if (v === undefined) return 'undefined'
      if (typeof v === 'function') return '[Function]'
      const s = JSON.stringify(v)
      if (s === undefined) return String(v)
      return s.length > 160 ? s.slice(0, 160) + '…' : s
    } catch (e) { return String(v) }
  }

  function deepEqual(a, b) {
    if (a === b) return true
    if (typeof a === 'number' && typeof b === 'number' && a !== a && b !== b) return true
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
    if (Array.isArray(a) !== Array.isArray(b)) return false
    const ka = Object.keys(a), kb = Object.keys(b)
    if (ka.length !== kb.length) return false
    return ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]))
  }

  function typeOf(v) {
    if (v === null) return 'null'
    if (Array.isArray(v)) return 'array'
    if (v instanceof RegExp) return 'regexp'
    if (v instanceof Date) return 'date'
    return typeof v
  }

  class AssertionError extends Error { constructor(message) { super(message); this.name = 'AssertionError' } }

  // ---------------------------------------------------------------- chai-style expect
  function Assertion(obj, flags) { this._obj = obj; this._flags = Object.assign({}, flags) }
  const P = Assertion.prototype
  function check(self, ok, msg, negMsg) {
    const negate = !!self._flags.negate
    if (negate ? ok : !ok) throw new AssertionError(negate ? negMsg : msg)
    return self
  }
  ;['to', 'be', 'been', 'is', 'that', 'which', 'and', 'has', 'have', 'with', 'at', 'of', 'same', 'but', 'does', 'still', 'also', 'own']
    .forEach(w => Object.defineProperty(P, w, { get() { return this } }))
  Object.defineProperty(P, 'not', { get() { this._flags.negate = !this._flags.negate; return this } })
  Object.defineProperty(P, 'deep', { get() { this._flags.deep = true; return this } })
  Object.defineProperty(P, 'nested', { get() { this._flags.nested = true; return this } })
  Object.defineProperty(P, 'any', { get() { this._flags.any = true; return this } })
  Object.defineProperty(P, 'all', { get() { this._flags.all = true; return this } })

  const STATES = {
    ok: [v => !!v, 'to be truthy'],
    true: [v => v === true, 'to be true'],
    false: [v => v === false, 'to be false'],
    null: [v => v === null, 'to be null'],
    undefined: [v => v === undefined, 'to be undefined'],
    NaN: [v => typeof v === 'number' && v !== v, 'to be NaN'],
    exist: [v => v !== null && v !== undefined, 'to exist'],
    empty: [v => v == null ? true : (typeof v === 'string' || Array.isArray(v)) ? v.length === 0 : typeof v === 'object' ? Object.keys(v).length === 0 : false, 'to be empty'],
  }
  for (const name of Object.keys(STATES)) {
    const [fn, desc] = STATES[name]
    Object.defineProperty(P, name, { get() { return check(this, fn(this._obj), `expected ${fmt(this._obj)} ${desc}`, `expected ${fmt(this._obj)} not ${desc}`) } })
  }

  P.equal = P.equals = P.eq = function (v) {
    if (this._flags.deep) return this.eql(v)
    return check(this, this._obj === v, `expected ${fmt(this._obj)} to equal ${fmt(v)}`, `expected ${fmt(this._obj)} to not equal ${fmt(v)}`)
  }
  P.eql = P.eqls = function (v) {
    return check(this, deepEqual(this._obj, v), `expected ${fmt(this._obj)} to deeply equal ${fmt(v)}`, `expected ${fmt(this._obj)} to not deeply equal ${fmt(v)}`)
  }
  P.above = P.gt = P.greaterThan = function (n) { return check(this, this._obj > n, `expected ${fmt(this._obj)} to be above ${n}`, `expected ${fmt(this._obj)} to be at most ${n}`) }
  P.below = P.lt = P.lessThan = function (n) { return check(this, this._obj < n, `expected ${fmt(this._obj)} to be below ${n}`, `expected ${fmt(this._obj)} to be at least ${n}`) }
  P.least = P.gte = function (n) { return check(this, this._obj >= n, `expected ${fmt(this._obj)} to be at least ${n}`, `expected ${fmt(this._obj)} to be below ${n}`) }
  P.most = P.lte = function (n) { return check(this, this._obj <= n, `expected ${fmt(this._obj)} to be at most ${n}`, `expected ${fmt(this._obj)} to be above ${n}`) }
  P.within = function (a, b) { return check(this, this._obj >= a && this._obj <= b, `expected ${fmt(this._obj)} to be within ${a}..${b}`, `expected ${fmt(this._obj)} to not be within ${a}..${b}`) }
  P.a = P.an = function (t) {
    t = String(t).toLowerCase()
    const art = /^[aeiou]/.test(t) ? 'an' : 'a'
    return check(this, typeOf(this._obj) === t, `expected ${fmt(this._obj)} to be ${art} ${t}`, `expected ${fmt(this._obj)} not to be ${art} ${t}`)
  }
  P.include = P.includes = P.contain = P.contains = function (v) {
    const o = this._obj
    let ok = false
    if (typeof o === 'string') ok = o.includes(String(v))
    else if (Array.isArray(o)) ok = o.some(x => (this._flags.deep || (typeof v === 'object' && v !== null)) ? deepEqual(x, v) : x === v)
    else if (o && typeof o === 'object' && v && typeof v === 'object') ok = Object.keys(v).every(k => deepEqual(o[k], v[k]))
    return check(this, ok, `expected ${fmt(o)} to include ${fmt(v)}`, `expected ${fmt(o)} to not include ${fmt(v)}`)
  }
  P.string = function (s) { return check(this, typeof this._obj === 'string' && this._obj.includes(s), `expected ${fmt(this._obj)} to contain ${fmt(s)}`, `expected ${fmt(this._obj)} to not contain ${fmt(s)}`) }
  P.match = P.matches = function (re) { return check(this, re.test(String(this._obj)), `expected ${fmt(this._obj)} to match ${re}`, `expected ${fmt(this._obj)} not to match ${re}`) }
  P.oneOf = function (list) { return check(this, list.some(x => deepEqual(x, this._obj)), `expected ${fmt(this._obj)} to be one of ${fmt(list)}`, `expected ${fmt(this._obj)} to not be one of ${fmt(list)}`) }
  P.satisfy = P.satisfies = function (fn) { return check(this, !!fn(this._obj), `expected ${fmt(this._obj)} to satisfy the given function`, `expected ${fmt(this._obj)} to not satisfy the given function`) }
  P.lengthOf = P.length = function (n) {
    const len = this._obj == null ? undefined : this._obj.length
    return check(this, len === n, `expected ${fmt(this._obj)} to have a length of ${n} but got ${len}`, `expected ${fmt(this._obj)} to not have a length of ${n}`)
  }
  P.property = function (name, ...rest) {
    const o = this._obj
    let has = false, val
    if (this._flags.nested) {
      val = o
      has = String(name).split('.').every(part => {
        if (val === null || val === undefined || !(part in Object(val))) return false
        val = val[part]; return true
      })
      if (!has) val = undefined
    } else {
      has = o !== null && o !== undefined && name in Object(o)
      val = has ? o[name] : undefined
    }
    const ok = rest.length ? has && deepEqual(val, rest[0]) : has
    const what = rest.length ? `property ${fmt(name)} of ${fmt(rest[0])}` : `property ${fmt(name)}`
    check(this, ok, `expected ${fmt(o)} to have ${what}${rest.length && has ? ` but got ${fmt(val)}` : ''}`, `expected ${fmt(o)} to not have ${what}`)
    return (!this._flags.negate && !rest.length) ? new Assertion(val) : this
  }
  P.keys = P.key = function (...keys) {
    if (keys.length === 1 && Array.isArray(keys[0])) keys = keys[0]
    const actual = this._obj && typeof this._obj === 'object' ? Object.keys(this._obj) : []
    const ok = this._flags.any ? keys.some(k => actual.includes(k)) : keys.every(k => actual.includes(k)) && (!this._flags.all || actual.length === keys.length)
    return check(this, ok, `expected ${fmt(this._obj)} to have keys ${fmt(keys)}`, `expected ${fmt(this._obj)} to not have keys ${fmt(keys)}`)
  }
  P.members = function (list) {
    const o = Array.isArray(this._obj) ? this._obj : []
    const ok = o.length === list.length && list.every(x => o.some(y => deepEqual(x, y)))
    return check(this, ok, `expected ${fmt(o)} to have the same members as ${fmt(list)}`, `expected ${fmt(o)} to not have the same members as ${fmt(list)}`)
  }

  // ---------------------------------------------------------------- pm.response assertions
  function ResponseAssertion(res, negate) { this._res = res; this._negate = !!negate }
  const R = ResponseAssertion.prototype
  ;['to', 'be', 'have', 'and', 'is', 'has', 'with'].forEach(w => Object.defineProperty(R, w, { get() { return this } }))
  Object.defineProperty(R, 'not', { get() { return new ResponseAssertion(this._res, !this._negate) } })
  function rcheck(self, ok, msg, negMsg) {
    if (self._negate ? ok : !ok) throw new AssertionError(self._negate ? negMsg : msg)
    return self
  }
  const CLASSES = {
    ok: [c => c >= 200 && c < 300, '2xx'], success: [c => c >= 200 && c < 300, '2xx'],
    info: [c => c >= 100 && c < 200, '1xx'], redirection: [c => c >= 300 && c < 400, '3xx'],
    error: [c => c >= 400, '4xx or 5xx'], clientError: [c => c >= 400 && c < 500, '4xx'], serverError: [c => c >= 500, '5xx'],
    badRequest: [c => c === 400, '400'], unauthorized: [c => c === 401, '401'], forbidden: [c => c === 403, '403'],
    notFound: [c => c === 404, '404'], rateLimited: [c => c === 429, '429'], accepted: [c => c === 202, '202'],
  }
  for (const name of Object.keys(CLASSES)) {
    const [fn, label] = CLASSES[name]
    Object.defineProperty(R, name, { get() { return rcheck(this, fn(this._res.code), `expected response code to be ${label} but got ${this._res.code}`, `expected response code to not be ${label} but got ${this._res.code}`) } })
  }
  Object.defineProperty(R, 'json', { get() {
    let ok = true; try { JSON.parse(this._res.text()) } catch (e) { ok = false }
    return rcheck(this, ok, 'expected response body to be valid JSON', 'expected response body to not be JSON')
  } })
  R.status = function (expected) {
    if (typeof expected === 'number') return rcheck(this, this._res.code === expected, `expected response to have status code ${expected} but got ${this._res.code}`, `expected response to not have status code ${expected}`)
    return rcheck(this, String(this._res.status).toLowerCase() === String(expected).toLowerCase(), `expected response to have status reason ${fmt(expected)} but got ${fmt(this._res.status)}`, `expected response to not have status reason ${fmt(expected)}`)
  }
  R.header = function (name, value) {
    const actual = this._res.headers.get(name)
    if (value === undefined) return rcheck(this, actual !== undefined, `expected response to have header ${fmt(name)}`, `expected response to not have header ${fmt(name)}`)
    return rcheck(this, actual === String(value), `expected response header ${fmt(name)} to be ${fmt(value)} but got ${fmt(actual)}`, `expected response header ${fmt(name)} to not be ${fmt(value)}`)
  }
  R.body = function (expected) {
    const text = this._res.text()
    if (expected === undefined) return rcheck(this, text.length > 0, 'expected response to have a body', 'expected response to not have a body')
    if (typeof expected === 'string') return rcheck(this, text === expected, `expected response body to equal ${fmt(expected)}`, `expected response body to not equal ${fmt(expected)}`)
    let parsed; try { parsed = JSON.parse(text) } catch (e) { parsed = undefined }
    return rcheck(this, deepEqual(parsed, expected), `expected response body to deeply equal ${fmt(expected)}`, `expected response body to not deeply equal ${fmt(expected)}`)
  }
  R.jsonBody = function (path, value) {
    let parsed; try { parsed = JSON.parse(this._res.text()) } catch (e) { return rcheck(this, false, 'expected response body to be valid JSON', '') }
    if (path === undefined) return this
    const a = new Assertion(parsed, { nested: true, negate: this._negate })
    value === undefined ? a.property(path) : a.property(path, value)
    return this
  }
  R.responseTime = function () { return new Assertion(this._res.responseTime) }

  // ---------------------------------------------------------------- run
  globalThis.__run = function (ctxJson, script) {
    const ctx = JSON.parse(ctxJson)
    const out = { tests: [], logs: [], env_set: {}, env_unset: [], variables: {}, globals_set: {}, globals_unset: [], collection_set: {}, collection_unset: [], request: null, error: null, next_request_set: false, next_request: null, send_calls: [] }
    const dataRow = Object.assign({}, ctx.iteration_data || {})
    const env = Object.assign({}, ctx.environment || {})
    const locals = Object.assign({}, ctx.variables || {})
    const str = v => (v === undefined || v === null) ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v))

    const log = level => (...args) => {
      if (out.logs.length >= 200) return
      out.logs.push({ level, message: args.map(a => typeof a === 'string' ? a : fmt(a)).join(' ').slice(0, 2000) })
    }
    const consoleObj = { log: log('LOG'), info: log('INFO'), warn: log('WARNING'), error: log('ERROR'), debug: log('LOG') }

    const environment = {
      name: ctx.environment_name || null,
      get: k => env[k],
      has: k => Object.prototype.hasOwnProperty.call(env, k),
      set: (k, v) => { k = String(k); env[k] = str(v); out.env_set[k] = env[k]; out.env_unset = out.env_unset.filter(x => x !== k) },
      unset: k => { k = String(k); delete env[k]; delete out.env_set[k]; if (!out.env_unset.includes(k)) out.env_unset.push(k) },
      toObject: () => Object.assign({}, env),
      replaceIn: s => String(s).replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (m, k) => k in env ? env[k] : m),
    }
    const scoped = store => ({
      get: k => store[k],
      has: k => Object.prototype.hasOwnProperty.call(store, k),
      set: (k, v) => { store[String(k)] = str(v); if (store === locals) out.variables[String(k)] = store[String(k)] },
      unset: k => { delete store[k] },
      toObject: () => Object.assign({}, store),
      clear: () => { for (const k of Object.keys(store)) delete store[k] },
    })
    const globalsStore = Object.assign({}, ctx.globals || {})
    const collectionStore = Object.assign({}, ctx.collection_variables || {})
    // pm.globals / pm.collectionVariables: changes are reported back and saved, like pm.environment
    const tracked = (store, setOut, unsetKey) => Object.assign(scoped(store), {
      set: (k, v) => { k = String(k); store[k] = str(v); setOut[k] = store[k]; out[unsetKey] = out[unsetKey].filter(x => x !== k) },
      unset: k => { k = String(k); delete store[k]; delete setOut[k]; if (!out[unsetKey].includes(k)) out[unsetKey].push(k) },
      clear: () => { for (const k of Object.keys(store)) { delete store[k]; delete setOut[k]; if (!out[unsetKey].includes(k)) out[unsetKey].push(k) } },
      replaceIn: s => String(s).replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (m, k) => k in store ? store[k] : m),
    })
    const variables = Object.assign(scoped(locals), {
      get: k => (k in locals ? locals[k] : k in dataRow ? dataRow[k] : k in collectionStore ? collectionStore[k] : k in env ? env[k] : globalsStore[k]),
      has: k => k in locals || k in dataRow || k in env || k in collectionStore || k in globalsStore,
      replaceIn: s => String(s).replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (m, k) => { const v = variables.get(k); return v === undefined ? m : v }),
    })

    // request (editable in pre-request scripts)
    const req = ctx.request || {}
    const reqState = { method: req.method || 'GET', url: req.url || '', headers: (req.headers || []).map(h => ({ key: h.key, value: h.value })), body: req.body == null ? '' : String(req.body), changed: false }
    const touch = () => { reqState.changed = true }
    const findHeader = k => reqState.headers.findIndex(h => h.key.toLowerCase() === String(k).toLowerCase())
    const urlObj = { toString: () => reqState.url, getHost: () => { try { return reqState.url.split('://').pop().split('/')[0] } catch (e) { return '' } } }
    const request = {
      get method() { return reqState.method }, set method(v) { reqState.method = String(v).toUpperCase(); touch() },
      get url() { return urlObj }, set url(v) { reqState.url = String(v); touch() },
      headers: {
        get: k => { const i = findHeader(k); return i < 0 ? undefined : reqState.headers[i].value },
        has: k => findHeader(k) >= 0,
        add: h => { reqState.headers.push({ key: String(h.key), value: str(h.value) }); touch() },
        upsert: h => { const i = findHeader(h.key); if (i < 0) reqState.headers.push({ key: String(h.key), value: str(h.value) }); else reqState.headers[i].value = str(h.value); touch() },
        remove: k => { const i = findHeader(k); if (i >= 0) { reqState.headers.splice(i, 1); touch() } },
        toObject: () => Object.fromEntries(reqState.headers.map(h => [h.key, h.value])),
      },
      body: {
        get raw() { return reqState.body }, set raw(v) { reqState.body = str(v); touch() },
        toString: () => reqState.body,
        update: v => { reqState.body = typeof v === 'object' && v !== null && 'raw' in v ? str(v.raw) : str(v); touch() },
      },
    }

    // a response object (pm.response, and the answer handed to a pm.sendRequest callback)
    const makeResponse = r => {
      const lower = {}
      for (const k of Object.keys(r.headers || {})) lower[k.toLowerCase()] = r.headers[k]
      let jsonCache
      const response = {
        code: r.code, status: r.status || '', responseTime: r.responseTime, responseSize: r.size,
        headers: {
          get: k => lower[String(k).toLowerCase()],
          has: k => String(k).toLowerCase() in lower,
          toObject: () => Object.assign({}, r.headers || {}),
          all: () => Object.keys(r.headers || {}).map(k => ({ key: k, value: r.headers[k] })),
        },
        cookies: { get: k => (r.cookies || {})[k], has: k => k in (r.cookies || {}), toObject: () => Object.assign({}, r.cookies || {}) },
        text: () => r.body || '',
        json: () => {
          if (jsonCache === undefined) {
            try { jsonCache = JSON.parse(r.body || '') } catch (e) { throw new Error('Response body is not valid JSON, so pm.response.json() cannot parse it. Use pm.response.text() instead.') }
          }
          return jsonCache
        },
      }
      Object.defineProperty(response, 'to', { get() { return new ResponseAssertion(response) } })
      return response
    }
    // response (tests only)
    const response = ctx.response ? makeResponse(ctx.response) : undefined

    // pm.sendRequest: the script has no network. Calls are recorded, Forge sends them (same safety checks as a
    // normal send) and runs the script again with the answers; callbacks run after the script body, as in Postman.
    const answers = Array.isArray(ctx.send_answers) ? ctx.send_answers : []
    const pendingCallbacks = []
    let sendIndex = 0
    const normalizeSend = spec => {
      if (typeof spec === 'string') return { method: 'GET', url: spec, headers: [], body: null }
      if (!spec || typeof spec !== 'object') throw new Error('pm.sendRequest needs a URL or a request object like { url, method, header, body }.')
      const url = typeof spec.url === 'object' && spec.url !== null ? String(spec.url.raw || spec.url.toString()) : String(spec.url || '')
      let headers = []
      const h = spec.header || spec.headers
      if (Array.isArray(h)) headers = h.filter(x => x && x.key).map(x => ({ key: String(x.key), value: str(x.value) }))
      else if (h && typeof h === 'object') headers = Object.keys(h).map(k => ({ key: k, value: str(h[k]) }))
      let body = null
      const b = spec.body
      if (typeof b === 'string') body = b
      else if (b && typeof b === 'object') {
        if (b.mode === 'urlencoded' && Array.isArray(b.urlencoded)) {
          body = b.urlencoded.filter(x => x && x.key && !x.disabled).map(x => encodeURIComponent(x.key) + '=' + encodeURIComponent(str(x.value))).join('&')
          if (!headers.some(x => x.key.toLowerCase() === 'content-type')) headers.push({ key: 'Content-Type', value: 'application/x-www-form-urlencoded' })
        } else if (b.raw !== undefined) body = typeof b.raw === 'string' ? b.raw : JSON.stringify(b.raw)
      }
      return { method: String(spec.method || 'GET').toUpperCase(), url, headers, body }
    }
    const sendRequest = (spec, callback) => {
      const index = sendIndex++
      const normalized = normalizeSend(spec)
      if (index < answers.length) {
        if (typeof callback === 'function') pendingCallbacks.push({ callback, answer: answers[index] })
      } else {
        out.send_calls.push(normalized)
      }
    }

    const pm = {
      environment, variables,
      globals: tracked(globalsStore, out.globals_set, 'globals_unset'),
      collectionVariables: tracked(collectionStore, out.collection_set, 'collection_unset'),
      request, response,
      info: { requestName: ctx.request_name || '', eventName: ctx.phase === 'test' ? 'test' : 'prerequest', iteration: ctx.iteration || 0, iterationCount: ctx.iteration_count || 1 },
      iterationData: {
        get: k => dataRow[k], has: k => Object.prototype.hasOwnProperty.call(dataRow, k),
        toObject: () => Object.assign({}, dataRow), toJSON: () => Object.assign({}, dataRow),
        unset: k => { delete dataRow[k] },
      },
      execution: { setNextRequest: name => { out.next_request_set = true; out.next_request = name == null ? null : String(name) } },
      setNextRequest: name => { out.next_request_set = true; out.next_request = name == null ? null : String(name) },
      expect: v => new Assertion(v),
      test: (name, fn) => {
        const t0 = Date.now()
        try {
          if (typeof fn === 'function') {
            const r = fn()
            if (r && typeof r.then === 'function') throw new Error('Async test functions are not supported; write the test synchronously.')
          }
          out.tests.push({ name: String(name), passed: true, error: null })
        } catch (e) {
          out.tests.push({ name: String(name), passed: false, error: (e && e.message) ? String(e.message) : String(e) })
        }
        void t0
      },
      sendRequest,
      require: () => { throw new Error('require() is not available in Forge scripts.') },
    }
    pm.test.skip = name => out.tests.push({ name: String(name), passed: true, skipped: true, error: null })
    pm.expect.fail = msg => { throw new AssertionError(msg || 'expect.fail()') }

    const legacyTests = {}
    try {
      const fn = new Function('pm', 'postman', 'console', 'tests', 'responseBody', 'responseCode', 'responseTime', 'environment', 'globals', '"use strict";\n' + script)
      fn(pm, pm, consoleObj, legacyTests,
        ctx.response ? (ctx.response.body || '') : undefined,
        ctx.response ? { code: ctx.response.code, name: ctx.response.status } : undefined,
        ctx.response ? ctx.response.responseTime : undefined,
        environment.toObject(), Object.assign({}, globalsStore))
      // answered pm.sendRequest callbacks run after the script body; a callback may send again
      for (let i = 0; i < pendingCallbacks.length && i < 50; i++) {
        const { callback, answer } = pendingCallbacks[i]
        if (answer && answer.error) callback({ message: String(answer.error), toString: () => String(answer.error) }, undefined)
        else callback(null, makeResponse(answer || {}))
      }
    } catch (e) {
      out.error = (e && e.name && e.name !== 'Error' ? e.name + ': ' : '') + ((e && e.message) ? e.message : String(e))
    }
    for (const name of Object.keys(legacyTests)) out.tests.push({ name, passed: !!legacyTests[name], error: legacyTests[name] ? null : 'tests["' + name + '"] was false' })

    if (reqState.changed) out.request = { method: reqState.method, url: reqState.url, headers: reqState.headers, body: reqState.body }
    return JSON.stringify(out)
  }
})()
