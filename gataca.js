import { auth } from './auth.js'

// Gataca API tokens are JWTs that expire after an hour. An expired token is
// answered with 401, a missing or unauthorized one with 403.
const REFRESH_MARGIN_MS = 60 * 1000
const FALLBACK_LIFETIME_MS = 50 * 60 * 1000

export class AuthError extends Error {
  constructor() {
    super('Gataca login failed. Incorrect credentials or expired free trial?')
    this.name = 'AuthError'
  }
}

function tokenExpiry(authorization) {
  try {
    const jwt = authorization.split(' ').pop()
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString())
    if (typeof payload.exp === 'number') {
      return payload.exp * 1000
    }
  } catch {
    // not a JWT we can read: fall back to a fixed lifetime
  }
  return Date.now() + FALLBACK_LIFETIME_MS
}

// A client for one Gataca template (ssiconfig). It logs in when needed, before
// the token expires, and once more if Gataca rejects the token. It never
// retries more than once, so a bad login cannot loop.
export function createClient(config, template, initial = {}) {
  let authorization = initial.authorization || null
  let expires = initial.expires ?? (authorization ? tokenExpiry(authorization) : 0)

  async function login() {
    authorization = null
    const result = await auth(config, template)
    if (!result) {
      throw new AuthError()
    }
    authorization = result
    expires = tokenExpiry(result)
    console.log(`Logged in to Gataca for ${template}, token valid until ${new Date(expires).toISOString()}`)
  }

  function send(url, method, body) {
    const params = {
      method,
      headers: {
        'Authorization': authorization,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
    }
    if (body !== undefined) {
      params.body = JSON.stringify(body)
    }
    return fetch(url, params)
  }

  async function request(url, { method = 'GET', body } = {}) {
    if (!authorization || Date.now() > expires - REFRESH_MARGIN_MS) {
      await login()
    }
    const resp = await send(url, method, body)
    if (resp.status != 401 && resp.status != 403) {
      return resp
    }
    console.warn(`Gataca answered ${resp.status}, logging in again`)
    await login()
    return send(url, method, body)
  }

  return { login, request }
}

const authErrorPage = `<!DOCTYPE html>
<html>
 <meta charset="UTF-8">
 <title>Virhe</title>
 <h1>Tunnistustiedot eivät kelpaa!</h1>
 <p>Olisikohan ilmainen kokeilujakso päättynyt?</p>
</html>`

// Wraps a request handler so that a failed Gataca login shows the error page
// and any other error is logged and answered with 502 instead of crashing.
export function handleErrors(handler) {
  return async (req, res) => {
    try {
      await handler(req, res)
    } catch (e) {
      console.error(e instanceof AuthError ? e.message : e)
      if (res.headersSent) {
        res.end()
      } else if (e instanceof AuthError) {
        res.setHeader("Content-Type", "text/html")
        res.writeHead(500)
        res.end(authErrorPage)
      } else {
        res.setHeader("Content-Type", "text/plain")
        res.writeHead(502)
        res.end('Gataca service error')
      }
    }
  }
}
