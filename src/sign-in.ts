import {
  AuthorizationError,
  CimdFetchError,
  authorizationErrorRedirect,
  type ConsentDescription,
} from '@cloudflare/workers-oauth-provider'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { Env } from './env'

export const scopes = ['mail', 'offline_access']

const accessUrl = (env: Env) =>
  `${env.ACCESS_TEAM_URL}/cdn-cgi/access/sso/oidc/${env.ACCESS_CLIENT_ID}`
const callbackUrl = (env: Env) => `${env.PUBLIC_URL}/callback`

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

const page = (content: string) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Email access</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0 auto; max-width: 420px; padding: 48px 20px; font: 17px/1.5 system-ui, sans-serif; }
  h1 { font-size: 26px; line-height: 1.2; }
  form { display: grid; gap: 12px; margin-top: 24px; }
  button { min-height: 48px; font: 600 16px/1 system-ui, sans-serif; }
</style>
<main>${content}</main>
</html>`

const consentPage = (details: ConsentDescription, handle: string) => {
  const name = escapeHtml(details.clientName)
  return page(`<h1>Let ${name} use your email?</h1>
<p>It will be able to read all your mail, write drafts, and move or flag emails. It cannot send or permanently delete.</p>
<p>It stays connected for up to 30 days, then asks you to sign in again.</p>
<p>${
    details.clientDomain
      ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
      : 'This app named itself; the name is not verified.'
  } ${
    details.redirectIsLoopback
      ? '<strong>Access goes to an app on this computer.</strong> Continue only if you just started this.'
      : `Access goes to <strong>${escapeHtml(details.redirectHost)}</strong>.`
  }</p>
<form method="post">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<button name="decision" value="approve">Allow and sign in</button>
<button name="decision" value="deny">Not now</button>
</form>`)
}

const failed = (message: string, status: number) =>
  new Response(
    page(`<h1>Not connected</h1><p>${escapeHtml(message)}</p>
<p>Go back to your app and connect again.</p>`),
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      },
    },
  )

const redirect = (location: string, headers: Headers) => {
  headers.set('Location', location)
  return new Response(null, { status: 302, headers })
}

const challenge = async (verifier: string) =>
  Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  ).toString('base64url')

const authorize = async (request: Request, env: Env) => {
  const oauth = env.OAUTH_PROVIDER
  if (request.method === 'GET') {
    const authRequest = await oauth.parseAuthRequest(request)
    const details = await oauth.describeConsent(authRequest)
    const consent = await oauth.beginConsent(authRequest)
    consent.headers.set('content-type', 'text/html; charset=utf-8')
    return new Response(consentPage(details, consent.handle), {
      headers: consent.headers,
    })
  }
  if (request.method !== 'POST')
    return new Response('Method not allowed', { status: 405 })

  const form = await request.formData()
  const handle = String(form.get('handle') ?? '')
  if (form.get('decision') !== 'approve') {
    const denied = await oauth.denyConsent(request, handle)
    return redirect(denied.redirectTo, denied.headers)
  }
  // The page describes full access, so grant that even if the app asked for less.
  const approved = await oauth.approveConsent(request, handle, { scope: scopes })
  const verifier = crypto.randomUUID() + crypto.randomUUID()
  const upstream = await oauth.beginUpstream(approved.request, {
    data: { verifier },
    headers: approved.headers,
  })
  const access = new URL(`${accessUrl(env)}/authorization`)
  access.search = new URLSearchParams({
    response_type: 'code',
    client_id: env.ACCESS_CLIENT_ID,
    redirect_uri: callbackUrl(env),
    scope: 'openid email',
    state: upstream.state,
    code_challenge: await challenge(verifier),
    code_challenge_method: 'S256',
  }).toString()
  return redirect(access.href, upstream.headers)
}

/** Trades the Cloudflare Access code for the verified Google email. */
const signedInEmail = async (env: Env, code: string, verifier: string) => {
  const response = await fetch(`${accessUrl(env)}/token`, {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: callbackUrl(env),
      client_id: env.ACCESS_CLIENT_ID,
      client_secret: env.ACCESS_CLIENT_SECRET,
      code_verifier: verifier,
    }),
  })
  if (!response.ok) throw new Error(`Access token exchange: ${response.status}`)
  const { id_token } = await response.json<{ id_token: string }>()
  const { payload } = await jwtVerify(
    id_token,
    createRemoteJWKSet(new URL(`${accessUrl(env)}/jwks`)),
    {
      issuer: accessUrl(env),
      audience: env.ACCESS_CLIENT_ID,
      algorithms: ['RS256'],
      requiredClaims: ['exp'],
    },
  )
  if (payload.email_verified === false) return ''
  return String(payload.email ?? '').toLowerCase()
}

const callback = async (request: Request, env: Env) => {
  const oauth = env.OAUTH_PROVIDER
  const resumed = await oauth.finishUpstream<{ verifier: string }>(request)
  const code = new URL(request.url).searchParams.get('code')
  const email = code
    ? await signedInEmail(env, code, resumed.data.verifier)
    : ''
  if (!email || email !== env.ALLOWED_EMAIL.trim().toLowerCase())
    return redirect(
      authorizationErrorRedirect(resumed.request, 'access_denied'),
      resumed.headers,
    )
  const { redirectTo } = await oauth.completeAuthorization({
    request: resumed.request,
    userId: email,
    metadata: {},
    scope: resumed.request.scope,
    props: { email, version: env.SIGN_IN_VERSION },
  })
  return redirect(redirectTo, resumed.headers)
}

export const signIn = {
  async fetch(request: Request, env: Env) {
    const { pathname } = new URL(request.url)
    if (pathname !== '/authorize' && pathname !== '/callback')
      return new Response('Not found', { status: 404 })
    if (!env.ACCESS_CLIENT_ID || !env.ACCESS_CLIENT_SECRET || !env.ALLOWED_EMAIL)
      return failed('Sign-in has not been set up yet.', 503)
    try {
      return await (pathname === '/authorize' ? authorize : callback)(
        request,
        env,
      )
    } catch (error) {
      if (error instanceof AuthorizationError)
        return error.redirectTo
          ? Response.redirect(error.redirectTo, 302)
          : failed(error.description, 400)
      if (error instanceof CimdFetchError)
        return failed('This app could not be verified.', 400)
      // The full error can contain the signed-in person's details.
      console.error('Sign-in failed', (error as Error).name)
      return failed('Sign-in could not be completed.', 500)
    }
  },
}
