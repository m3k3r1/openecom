// The agent endpoint at /mcp: where an AI agent reaches the tools in ./tools
// over MCP, as streamable HTTP. It keeps no session. Every request is checked
// by itself and served by a server made for it.
//
// A request gets in with an agent token in its Authorization header and in no
// other way. The endpoint is mounted outside /api/, so the session cookie of
// the web app is never read here: a page that got a signed-in browser to send
// a request would get nowhere with it. A request that names the origin of
// another site is refused whatever else it carries.

import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { productName } from '../../shared/name';
import type { AppDeps } from '../app';
import { type AgentIdentity, verifyAgentToken } from '../auth/tokens';
import { registerTools, SERVER_INSTRUCTIONS } from './tools';

// The version of the tool set, as an agent's client sees it. Raise it when a
// tool changes what it takes or what it answers.
const TOOLS_VERSION = '1.0.0';

function sameOrigin(origin: string, own: string): boolean {
  try {
    return new URL(origin).origin === own;
  } catch {
    // Not an origin at all, such as the `null` a browser sends from a sandboxed page.
    return false;
  }
}

export function mcpRoutes(deps: Pick<AppDeps, 'db' | 'env' | 'vexqo' | 'billing'>) {
  const ownOrigin = new URL(deps.env.APP_URL).origin;

  // One handler for the whole server. It makes a new MCP server for every
  // request, with the tools of the token that request came with.
  const handler = createMcpHandler(
    (context) => {
      const agent = context.authInfo?.extra?.agent as AgentIdentity | undefined;
      if (!agent) throw new Error('A request reached the agent tools without the identity of a token');
      const server = new McpServer(
        { name: productName, version: TOOLS_VERSION },
        { instructions: SERVER_INSTRUCTIONS },
      );
      registerTools(server, deps, agent);
      return server;
    },
    { onerror: (error) => console.error('The agent endpoint met an error.', error) },
  );

  const routes = new Hono();

  routes.all('/', async (c) => {
    // A browser names the page a request comes from. An agent's client is no
    // browser and names none.
    const origin = c.req.header('origin');
    if (origin !== undefined && !sameOrigin(origin, ownOrigin)) {
      return c.json({ code: 'FORBIDDEN', message: 'The agent endpoint takes no request from another site.' }, 403);
    }

    const sent = /^Bearer +(\S+)$/i.exec(c.req.header('authorization') ?? '');
    const agent = sent?.[1] ? verifyAgentToken(deps.db, sent[1], Date.now()) : null;
    if (!agent) {
      return c.json(
        {
          code: 'UNAUTHORIZED',
          message:
            'Send an agent token in the Authorization header, as "Bearer <token>". A token is made in the ' +
            'settings of the app.',
        },
        401,
        { 'WWW-Authenticate': 'Bearer' },
      );
    }

    return handler.fetch(c.req.raw, {
      authInfo: {
        // The id of the token stands in for the token: its secret goes no further than the check above.
        token: agent.tokenId,
        clientId: agent.tokenId,
        scopes: agent.maySpend ? ['read', 'spend'] : ['read'],
        extra: { agent },
      },
    });
  });

  return routes;
}
