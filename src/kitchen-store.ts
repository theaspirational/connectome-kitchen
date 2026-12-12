import { runStore } from './kitchen/store.js';
try { await runStore(process.argv.slice(2)); }
catch (error) {
  console.error('kitchen-store:', error instanceof Error ? error.message : 'failed');
  process.exitCode = 1;
}
