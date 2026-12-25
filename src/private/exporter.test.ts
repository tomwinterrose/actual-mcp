import { it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
it('discards worker output and propagates failure without printing canaries', () => {
  const dir = mkdtempSync(tmpdir() + '/worker-');
  try {
    const source = readFileSync(new URL('./exporter.ts', import.meta.url), 'utf8');
    writeFileSync(
      dir + '/exporter.mjs',
      ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext })
    );
    writeFileSync(
      dir + '/worker.js',
      `process.stdout.write('private-key'); process.stderr.write('account-details'); throw Error('ledger')`
    );
    const result = spawnSync(process.execPath, [dir + '/exporter.mjs'], { encoding: 'utf8', timeout: 5000 });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
    writeFileSync(dir + '/worker.js', `process.stdout.write('private-key'); process.exit(0)`);
    const success = spawnSync(process.execPath, [dir + '/exporter.mjs'], { encoding: 'utf8', timeout: 5000 });
    expect(success.status).toBe(0);
    expect(success.stdout + success.stderr).toBe('');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
