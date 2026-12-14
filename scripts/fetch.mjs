// `node fetch.mjs me`: fetches with the adapter for the configured site and saves the shared shape.
import { SITE, ME, fail, save } from './common.mjs';

const USAGE = 'Usage: node fetch.mjs me';
if (process.argv.length !== 3 || process.argv[2] !== 'me') fail(USAGE);
const site = await import(`./sites/${SITE.type}.mjs`);

const startedMs = Date.now();
if (!ME) fail('config.json needs "me" with your "username".');
const mine = await site.fetchMine();
save('mine', mine);
console.log(`mine: ${mine.authored.length} authored, ${mine.reviewed.length} reviewed,`,
  `${mine.activity_times.length} activity times, ${Object.keys(mine.diffs).length} diffs`);
console.log(`seconds ${Math.round((Date.now() - startedMs) / 1000)}`);
