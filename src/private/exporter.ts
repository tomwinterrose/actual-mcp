import { fork } from 'node:child_process';
// # Reason: Silence SDK output at the process boundary, including native stderr and import-time logs.
const worker = fork(new URL('./worker.js', import.meta.url), [], {
  stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  timeout: 1150000,
  killSignal: 'SIGKILL',
});
worker.on('error', () => process.exit(1));
worker.on('exit', (code) => process.exit(code === 0 ? 0 : 1));
