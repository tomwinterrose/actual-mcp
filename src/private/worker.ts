import { refresh } from './refresh.js';
if (!process.send) process.exit(1);
refresh().then(
  () => process.exit(0),
  () => process.exit(1)
);
