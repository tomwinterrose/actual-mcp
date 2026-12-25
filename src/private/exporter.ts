import { refresh } from './refresh.js';
refresh().then(
  () => process.exit(0),
  () => process.exit(1)
);
