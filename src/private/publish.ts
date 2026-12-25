import { writeFileSync, renameSync, rmSync } from 'node:fs';
import { snapshot } from './report.js';
export function publish(directory: string, input: unknown): void {
  const data = snapshot.parse(input);
  const temp = directory + '/next';
  try {
    writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temp, directory + '/report.json');
  } finally {
    rmSync(temp, { force: true });
  }
}
