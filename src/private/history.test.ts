import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { it, expect, afterEach } from 'vitest';
import { history, checkpoint } from './history.js';
import { publish } from './publish.js';
const dir = mkdtempSync(tmpdir() + '/history-');
const policy = 'a'.repeat(64);
const data = {
  months: [{ month: '2025-02', categories: [], income: null }],
  policy,
  currency: 'USD',
  refreshedAt: new Date().toISOString(),
};
afterEach(() => rmSync(dir, { recursive: true, force: true }));
it('invalidates history on rotation without allowing a second release', () => {
  expect(history(dir, policy)).toEqual({ through: '', months: [] });
  publish(dir, data);
  expect(() => history(dir, policy)).toThrow();
  checkpoint(dir, policy, '2025-02');
  expect(history(dir, 'b'.repeat(64))).toEqual({ through: '2025-02', months: [] });
  expect(existsSync(dir + '/report.json')).toBe(false);
  expect(history(dir, policy)).toEqual({ through: '2025-02', months: [] });
});
