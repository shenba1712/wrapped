// `node fetch.mjs me|team`: fetches with the adapter for the configured site and saves the shared shape.
import { SITE, TEAMS, ME, fail, save } from './common.mjs';

const USAGE = 'Usage: node fetch.mjs me|team';
const mode = process.argv[2];
if (process.argv.length !== 3 || !['me', 'team'].includes(mode)) fail(USAGE);
const site = await import(`./sites/${SITE.type}.mjs`);

const startedMs = Date.now();
if (mode === 'me') {
  if (!ME) fail('config.json needs "me" with your "username".');
  const mine = await site.fetchMine();
  save('mine', mine);
  console.log(`mine: ${mine.authored.length} authored, ${mine.reviewed.length} reviewed,`,
    `${mine.activity_times.length} activity times, ${Object.keys(mine.diffs).length} diffs`);
} else {
  const usernames = [...new Set(TEAMS.flatMap(team => team.members))].sort();
  if (!usernames.length) fail('config.json needs "teams" with members.');
  const team = await site.fetchTeam(usernames);
  save('team', team);
  console.log(`team: ${team.changes.length} changes from ${usernames.length} members`);
}
console.log(`seconds ${Math.round((Date.now() - startedMs) / 1000)}`);
