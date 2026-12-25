import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { z } from 'zod';
import { snapshot, type Snapshot } from './report.js';
const state = z.strictObject({
  through: z.string().regex(/^20\d\d-(0[1-9]|1[012])$/),
  policy: z.string().regex(/^[a-f0-9]{64}$/),
});
export function policyId(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** Persist the release watermark before publication. A crash may skip a month but cannot release it twice. */
export function checkpoint(dir: string, policy: string, through: string): void {
  const value = state.parse({ through, policy });
  writeFileSync(dir + '/pending', JSON.stringify(value), { mode: 0o600, flush: true });
  renameSync(dir + '/pending', dir + '/history.json');
}
export function history(dir: string, policy: string): { through: string; months: Snapshot['months'] } {
  const path = dir + '/report.json';
  const prior = dir + '/history.json';
  if (!existsSync(prior)) {
    if (existsSync(path)) throw Error('Unversioned snapshot');
    return { through: '', months: [] };
  }
  const saved = state.parse(JSON.parse(readFileSync(prior, 'utf8')));
  // # Reason: Never recompute a previously disclosed month under a different exclusion policy.
  if (saved.policy !== policy) rmSync(path, { force: true });
  const priorData = existsSync(path) ? snapshot.parse(JSON.parse(readFileSync(path, 'utf8'))) : undefined;
  if (priorData && (priorData.policy !== policy || priorData.currency !== process.env.CURRENCY)) throw Error();
  const months = priorData?.months ?? [];
  if (months.some((row) => row.month > saved.through)) throw Error();
  return { through: saved.through, months };
}
export function settledBefore(now: number): string {
  return new Date(now - 7 * 86400000).toISOString().slice(0, 7);
}
