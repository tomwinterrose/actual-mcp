import express from 'express';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { names, report, schema } from './report.js';
export function server(read: () => unknown): Server {
  const mcp = new Server({ name: 'household', version: '1.0.0' }, { capabilities: { tools: {} } });
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: names.map((name) => ({
      name,
      description:
        'Closed UTC months YYYY-MM, integer cents. Null means suppressed or undefined. Savings rate is a fraction.',
      annotations: { readOnlyHint: true },
      inputSchema: { ...z.toJSONSchema(schema(name)), type: 'object' as const },
    })),
  }));
  mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const result = report(params.name, params.arguments, read);
      return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch {
      return { isError: true, content: [{ type: 'text', text: 'Invalid request or snapshot unavailable' }] };
    }
  });
  return mcp;
}
export function application(
  resource: string,
  issuer: string,
  subject: string,
  keys: JSONWebKeySet,
  read: () => unknown
): express.Express {
  const app = express();
  const origin = new URL(resource).origin;
  if (
    !subject ||
    resource !== origin + '/mcp' ||
    !resource.startsWith('https://') ||
    new URL(issuer).protocol !== 'https:'
  )
    throw Error();
  const verify = createLocalJWKSet(keys);
  const metadata = origin + '/.well-known/oauth-protected-resource/mcp';
  app.get(['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource'], (_, res) => {
    res.json({
      resource,
      authorization_servers: [issuer],
      scopes_supported: ['budget.read'],
      bearer_methods_supported: ['header'],
    });
  });
  app.use('/mcp', async (req, res, next) => {
    if (req.headers.origin && req.headers.origin !== origin) {
      res.sendStatus(403);
      return;
    }
    const challenge = 'Bearer resource_metadata="' + metadata + '", scope="budget.read"';
    try {
      const token = /^Bearer ([^ ]+)$/i.exec(req.headers.authorization ?? '')?.[1];
      if (!token) throw Error();
      const { payload } = await jwtVerify(token, verify, {
        issuer,
        audience: resource,
        subject,
        algorithms: ['RS256'],
        typ: 'at+jwt',
        requiredClaims: ['exp', 'iat'],
        maxTokenAge: 900,
      });
      if (payload.exp === undefined || payload.iat === undefined || payload.exp - payload.iat > 900) throw Error();
      if (typeof payload.scope !== 'string' || !payload.scope.split(' ').includes('budget.read')) {
        res.set('WWW-Authenticate', challenge + ', error="insufficient_scope"').sendStatus(403);
        return;
      }
    } catch {
      res.set('WWW-Authenticate', challenge).sendStatus(401);
      return;
    }
    next();
  });
  app.post('/mcp', express.json({ limit: '16kb' }), async (req, res) => {
    const mcp = server(read);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => void mcp.close().catch(() => {}));
    await mcp.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_, res) => {
    res.set('Allow', 'POST').sendStatus(405);
  });
  app.use((_: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.sendStatus(400);
  });
  return app;
}
