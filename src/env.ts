import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'

export type Env = {
  OAUTH_KV: KVNamespace
  OAUTH_PROVIDER: OAuthHelpers
  PUBLIC_URL: string
  ACCESS_TEAM_URL: string
  IMAP_HOST: string
  SIGN_IN_VERSION: string
  // Secrets
  ACCESS_CLIENT_ID: string
  ACCESS_CLIENT_SECRET: string
  ALLOWED_EMAIL: string
  MAIL_USER: string
  MAIL_PASSWORD: string
}
