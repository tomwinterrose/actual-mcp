import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { publish } from './publish.js';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { once } from 'node:events';
import { aggregate } from './aggregate.js';
import { application } from './http.js';
import { report, snapshot } from './report.js';
const month = '2025-02';
const alias = { category: 'Food', group: 'Living' };
const secret = 'PRIVATE-CANARY';
const raw = {
  notes: secret,
  id: secret,
  date: '2025-02-14',
  payee: secret,
  account: secret,
  category: 'a',
  amount: -12345,
};
const groups = [
  { categories: [{ id: 'a', budgeted: 15000, name: secret }, { id: 'b' }] },
  { is_income: true, categories: [{ id: 'i' }] },
];
const allowed = { a: alias, i: { category: 'Income', group: 'Income' } };
const row = aggregate(
  month,
  groups,
  [
    raw,
    { ...raw, id: 'refund', amount: 345 },
    { ...raw, transfer_id: secret },
    { ...raw, category: 'b' },
    {
      ...raw,
      id: 'split',
      subtransactions: [
        { amount: -300, category: 'a' },
        { amount: -500, category: 'b' },
      ],
    },
    ...[30000, 10000, 1000].map((amount) => ({ amount, category: 'i' })),
  ],
  allowed
);
beforeEach(() => {
  vi.stubEnv('POLICY_SHA256', 'a'.repeat(64));
});
afterEach(() => {
  vi.unstubAllEnvs();
});
const data = { policy: 'a'.repeat(64), months: [row], currency: 'USD', refreshedAt: new Date().toISOString() };
it('nets refunds, counts split legs once, excludes transfers and private categories', () => {
  expect(row).toEqual({ month, income: 41000, categories: [{ ...alias, spent: 12300, budgeted: 15000 }] });
  expect(report('monthly_summary', { month }, () => data).months).toEqual([
    { month, income: 41000, expenses: 12300, net: 28700, savingsRate: 0.7 },
  ]);
  expect(report('monthly_budget', { month }, () => data).months).toMatchObject([{ categories: [{ remaining: 2700 }] }]);
  expect(report('monthly_spending', { month }, () => data).months).toMatchObject([
    { groups: [{ group: 'Living', spent: 12300 }] },
  ]);
  expect(JSON.stringify(snapshot.parse(data))).not.toMatch(/PRIVATE|12345|2025-02-14/);
});
it('suppresses singleton splits and dependent totals', () => {
  const isolated = aggregate(month, groups, [{ ...raw, subtransactions: [raw, raw] }], allowed);
  expect(isolated.categories[0].spent).toBeNull();
  expect(report('monthly_summary', { month }, () => ({ ...data, months: [isolated] })).months).toMatchObject([
    { expenses: null, net: null, savingsRate: null },
  ]);
});
it('rejects extra fields and unbounded ranges, withholds stale data', () => {
  expect(() => report('monthly_summary', { month }, () => ({ ...data, notes: secret }))).toThrow();
  expect(() => report('category_trends', { start: month, end: '2026-02' }, () => data)).toThrow();
  expect(report('category_trends', { start: month, end: month }, () => data).months).toMatchObject([
    { month, categories: [{ spent: 12300 }] },
  ]);
  const stale = report('monthly_summary', { month }, () => ({ ...data, refreshedAt: new Date(0).toISOString() }));
  expect(stale.status).toBe('stale');
  expect(stale.months).toBeUndefined();
});
it('requires scoped access and rejects direct protocol bypasses on loopback', async () => {
  const issuer = 'https://issuer.example';
  const resource = 'https://budget.example/mcp';
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const retired = await generateKeyPair('RS256');
  const sign = (
    scope = 'budget.read',
    aud = resource,
    exp = '5m',
    iat = Math.floor(Date.now() / 1000),
    key = privateKey,
    subject = 'owner',
    authority = issuer
  ): Promise<string> =>
    new SignJWT({ scope })
      .setProtectedHeader({ alg: 'RS256', typ: 'at+jwt' })
      .setSubject(subject)
      .setAudience(aud)
      .setIssuer(authority)
      .setIssuedAt(iat)
      .setExpirationTime(exp)
      .sign(key);
  const read = vi.fn(() => data);
  const listener = application(resource, issuer, 'owner', { keys: [await exportJWK(publicKey)] }, read).listen(
    0,
    '127.0.0.1'
  );
  await once(listener, 'listening');
  try {
    const address = listener.address();
    if (!address || typeof address === 'string') throw Error();
    const call = (token: string, method = 'tools/list', params: object = {}): Promise<Response> =>
      fetch('http://127.0.0.1:' + address.port + '/mcp', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
    for (const token of [
      '',
      secret,
      await sign(undefined, issuer),
      await sign(undefined, resource, '5m', undefined, retired.privateKey),
      await sign(undefined, resource, '5m', undefined, privateKey, 'other'),
      await sign(undefined, resource, '5m', undefined, privateKey, 'owner', 'https://other.invalid'),
      await sign(undefined, resource, '0s'),
      await sign(undefined, resource, '1h'),
      await sign(undefined, resource, '5m', Math.floor(Date.now() / 1000) + 60),
    ])
      expect((await call(token)).status).toBe(401);
    expect((await call(await sign('other'))).status).toBe(403);
    const token = await sign();
    const discovery = await (await call(token)).json();
    expect(discovery.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      'monthly_summary',
      'monthly_spending',
      'monthly_budget',
      'category_trends',
    ]);
    expect((await call('')).headers.get('www-authenticate')).toContain(
      'resource_metadata="https://budget.example/.well-known/oauth-protected-resource/mcp"'
    );
    const metadata = await fetch('http://127.0.0.1:' + address.port + '/.well-known/oauth-protected-resource/mcp');
    expect(await metadata.json()).toMatchObject({ resource, authorization_servers: [issuer] });
    for (const method of ['resources/read', 'prompts/get', 'resources/list']) {
      const result = await (await call(token, method, { uri: secret })).text();
      expect(result).toContain('-32601');
      expect(result).not.toContain(secret);
    }
    for (const name of [
      'query',
      'run-bank-sync',
      'create-transaction',
      'get-transactions',
      '__proto__',
      'monthly_budget',
    ]) {
      const result = await (await call(token, 'tools/call', { name, arguments: { month, sql: secret } })).text();
      expect(result).toContain('"isError":true');
      expect(result).not.toContain(secret);
    }
    expect(read).not.toHaveBeenCalled();
    const result = await (await call(token, 'tools/call', { name: 'monthly_summary', arguments: { month } })).text();
    expect(result).toContain('28700');
    expect(result).not.toMatch(/PRIVATE|12345|2025-02-14/);
    read.mockImplementation(() => {
      throw Error(secret);
    });
    const failure = await (await call(token, 'tools/call', { name: 'monthly_summary', arguments: { month } })).text();
    expect(failure).toContain('unavailable');
    expect(failure).not.toContain(secret);
  } finally {
    listener.close();
  }
});
it('publishes only validated aggregates and keeps the last good file on failure', () => {
  const dir = mkdtempSync(tmpdir() + '/synthetic-');
  const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')];
  try {
    publish(dir, data);
    expect(() => publish(dir, { ...data, raw })).toThrow();
    expect(readdirSync(dir)).toEqual(['report.json']);
    const file = readFileSync(dir + '/report.json', 'utf8');
    expect(JSON.parse(file)).toEqual(data);
    expect(file).not.toMatch(/PRIVATE|12345|2025-02-14/);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true });
  }
});
it('suppresses zero entries, duplicate contributors and cancelling split legs', () => {
  const extras = [
    { ...raw, id: 'zero', amount: 0 },
    { ...raw, id: 'cancel', subtransactions: [raw, { ...raw, amount: 12345 }] },
  ];
  const isolated = aggregate(month, groups, [raw, ...extras, { ...raw, id: 'second' }, raw], allowed);
  expect(isolated.categories[0].spent).toBeNull();
  expect(aggregate(month, groups, [raw, ...extras], allowed).categories[0].spent).toBeNull();
  expect(() => report('monthly_budget', { month }, () => ({ ...data, policy: 'b'.repeat(64) }))).toThrow();
});
