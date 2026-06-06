// Standalone scan runner — called by cron or manually
import { scanAll } from './ingestion.js';

console.log('=== Growth Radar Scan ===');
console.log(`Started: ${new Date().toISOString()}`);

scanAll()
  .then((result) => {
    console.log(`Done: ${JSON.stringify(result)}`);
    process.exit(0);
  })
  .catch((e) => {
    console.error(`Fatal: ${e.message}`);
    process.exit(1);
  });
