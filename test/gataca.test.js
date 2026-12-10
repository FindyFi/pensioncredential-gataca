import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createClient, handleErrors, AuthError } from '../gataca.js'

const config = { api_id: 'id', api_password: 'pw', tenant: 't', login_url: 'https://login.test/' }
const API = 'https://api.test/thing'

function jwt(expSeconds) {
  const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  return `${b64({ alg: 'none' })}.${b64({ exp: expSeconds })}.sig`
}

// A fake Gataca: login returns a fresh token unless loginFails is set; the API
// accepts only the latest issued, unexpired token and answers 401 otherwise.
let gataca
const realFetch = globalThis.fetch

beforeEach(() => {
  gataca = { logins: 0, apiCalls: 0, loginFails: false, validToken: null, rejectAll: false }
  globalThis.fetch = async (url, params) => {
    if (url === config.login_url) {
      gataca.logins++
      if (gataca.loginFails) {
        return new Response('{"error":"bad credentials"}', { status: 401 })
      }
      gataca.validToken = jwt(Math.floor(Date.now() / 1000) + 3600)
      return new Response(null, { status: 200, headers: { token: gataca.validToken, token_type: 'jwt' } })
    }
    gataca.apiCalls++
    const ok = !gataca.rejectAll && params.headers.Authorization === `jwt ${gataca.validToken}`
    return new Response(ok ? '{"ok":true}' : '{}', { status: ok ? 200 : 401 })
  }
})

afterEach(() => {
  globalThis.fetch = realFetch
})

test('logs in before the first request', async () => {
  const client = createClient(config, 'tpl')
  const resp = await client.request(API)
  assert.equal(resp.status, 200)
  assert.equal(gataca.logins, 1)
  assert.equal(gataca.apiCalls, 1)
})

test('reuses the token while it is valid', async () => {
  const client = createClient(config, 'tpl')
  await client.request(API)
  await client.request(API)
  await client.request(API)
  assert.equal(gataca.logins, 1)
})

test('logs in again before a token expires', async () => {
  const soon = jwt(Math.floor(Date.now() / 1000) + 30)
  const client = createClient(config, 'tpl', { authorization: `jwt ${soon}` })
  const resp = await client.request(API)
  assert.equal(resp.status, 200)
  assert.equal(gataca.logins, 1)
  assert.equal(gataca.apiCalls, 1, 'no wasted call with the old token')
})

test('logs in again and retries once when Gataca answers 401', async () => {
  // a token the client believes is valid, but Gataca no longer accepts
  const revoked = jwt(Math.floor(Date.now() / 1000) + 3600)
  const client = createClient(config, 'tpl', { authorization: `jwt ${revoked}` })
  const resp = await client.request(API)
  assert.equal(resp.status, 200)
  assert.equal(gataca.logins, 1)
  assert.equal(gataca.apiCalls, 2)
})

test('retries only once when Gataca keeps rejecting', async () => {
  gataca.rejectAll = true
  const client = createClient(config, 'tpl')
  const resp = await client.request(API)
  assert.equal(resp.status, 401)
  assert.equal(gataca.logins, 2)
  assert.equal(gataca.apiCalls, 2)
})

test('throws AuthError instead of looping when login fails', async () => {
  gataca.loginFails = true
  const client = createClient(config, 'tpl')
  await assert.rejects(client.request(API), AuthError)
  assert.equal(gataca.logins, 1)
  assert.equal(gataca.apiCalls, 0)
})

function fakeResponse() {
  return {
    headersSent: false, status: null, body: '',
    setHeader() {},
    writeHead(status) { this.status = status; this.headersSent = true },
    end(body = '') { this.body += body },
  }
}

test('handleErrors shows the credentials page on AuthError', async () => {
  const res = fakeResponse()
  await handleErrors(async () => { throw new AuthError() })({}, res)
  assert.equal(res.status, 500)
  assert.match(res.body, /Tunnistustiedot eivät kelpaa/)
})

test('handleErrors answers 502 on other errors', async () => {
  const res = fakeResponse()
  const quiet = console.error
  console.error = () => {}
  try {
    await handleErrors(async () => { throw new Error('boom') })({}, res)
  } finally {
    console.error = quiet
  }
  assert.equal(res.status, 502)
})
