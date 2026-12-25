#!/usr/bin/env node
import { readFileSync, rmSync } from 'node:fs';
import { application } from './private/http.js';
const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const socket = '/socket/mcp.sock';
try {
  const app = application(
    process.env.RESOURCE!,
    process.env.ISSUER!,
    process.env.SUBJECT!,
    JSON.parse(readFileSync('/config/jwks.json', 'utf8')),
    () => json('/snapshot/report.json')
  );
  process.umask(0o007);
  rmSync(socket, { force: true });
  app.listen(socket).on('error', () => process.exit(1));
} catch {
  process.exit(1);
}
