// Fill templates/share.html from the stats files into share/index.html. Only allow-listed values go in:
// no ticket keys, MR or PR titles, colleagues or calendar titles.
// The persona and the year title come from the page writer.
// Usage: make_share.mjs "<persona>" "<year title, no internal names>"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CFG, SITE, TICKET, fail, latest } from './common.mjs';

const [persona, title] = process.argv.slice(2, 4);
if (title === undefined) fail('Usage: make_share.mjs "<persona>" "<year title, no internal names>"');
if ([persona, title].some(text => TICKET.test(text))) {
  fail('The persona and the year title must not contain a Jira ticket key (like ABC-123).');
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const me = readJson('stats_me.json');
const agents = readJson('stats_agents.json');
const calendar = existsSync('stats_meetings_docs.json') ? readJson('stats_meetings_docs.json').calendar : {};
const isGithub = SITE.type === 'github';
const REQUEST_WORD = isGithub ? 'PR' : 'MR';
const thousands = value => value.toLocaleString('en-US');
const commitCountByHour = new Map(me.commits.by_hour);
const labels = [
  `${thousands(me.commits.total)} commits`,
  `${thousands(me.mrs.merged)} ${REQUEST_WORD}s merged`,
  `${me.commits.longest_workday_streak.workdays}-workday streak`,
  `${me.diff.languages[0][0]} first`,
  `${thousands(agents.typed_prompts)} prompts to agents`,
];
const speed = me.reviews_done.speed.tier;
if (speed) labels.push(`reviews: ${speed.toLowerCase()}`);
if (calendar.hours_per_week != null) labels.push(`${calendar.hours_per_week} h of meetings a week`);
const [peakHour] = latest([...commitCountByHour], ([, commits]) => commits);
const data = {
  YEAR: CFG.year,
  REQUEST_WORD,
  REQUEST_SIGN: isGithub ? '#' : '!', // how the site writes a reference: !2026 or #2026
  NAME: CFG.me.first_name ?? '',
  PERSONA: persona,
  TITLE: title,
  ADDED: `+${thousands(me.diff.added)}`,
  REMOVED: `-${thousands(me.diff.removed)}`,
  HOURS: Object.fromEntries(commitCountByHour),
  PEAK: peakHour,
  LABELS: labels,
};
const PLACEHOLDER = 'const DATA = {/* filled by make_share.mjs */};';
const page = readFileSync(join(import.meta.dirname, '..', 'templates', 'share.html'), 'utf8');
if (page.split(PLACEHOLDER).length !== 2) throw new Error(`The template needs exactly one ${PLACEHOLDER}`);
mkdirSync('share', { recursive: true });
const dataJson = JSON.stringify(data).replaceAll('<', '\\u003c'); // no value can close the script tag
// A replacer function, so a $ in the data is not read as a replace pattern
writeFileSync('share/index.html', page.replace(PLACEHOLDER, () => `const DATA = ${dataJson};`));
console.log('share/index.html', JSON.stringify(data));
