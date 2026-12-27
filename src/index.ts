import { env } from 'cloudflare:workers'
import {
  OAuthProvider,
  insufficientScope,
  type OAuthResourceContext,
} from '@cloudflare/workers-oauth-provider'
import { McpServer } from '@modelcontextprotocol/server'
import { createMcpHandler } from 'agents/mcp/server'
import type { Env } from './env'
import { scopes, signIn } from './sign-in'
import { registerTools } from './tools'

const { PUBLIC_URL, ALLOWED_EMAIL, SIGN_IN_VERSION } = env as unknown as Env

const mcp = createMcpHandler(() => {
  const server = new McpServer({ name: 'email', version: '0.1.0' })
  registerTools(server)
  return server
})

export default new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: {
    fetch(request: Request, env: Env, ctx: ExecutionContext) {
      const { auth, props } = ctx as OAuthResourceContext<{
        email: string
        version?: string
      }>
      if (!auth.scope.includes('mail')) return insufficientScope(auth, ['mail'])
      // Changing either setting cuts off every app that is already connected.
      if (
        props.email !== ALLOWED_EMAIL?.trim().toLowerCase() ||
        (props.version ?? '1') !== SIGN_IN_VERSION
      )
        return new Response('Forbidden', { status: 403 })
      return mcp(request, env, ctx)
    },
  },
  defaultHandler: signIn,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: scopes,
  requiredScopes: ['mail'],
  resourceMetadata: {
    resource: `${PUBLIC_URL}/mcp`,
    authorization_servers: [PUBLIC_URL],
  },
})
