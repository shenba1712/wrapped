// Fill templates/share.html (the boarding pass section of the personal page) from the stats files into
// share/pass.html. Only allow-listed values go in:
// no ticket keys, MR or PR titles, colleagues or calendar titles.
// The persona and the year title come from the page writer, in share_text.json.
// Each is checked first: its numbers must come from the stats files, and it names no ticket or colleague.
// Usage: make_share.mjs
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CFG, SITE, TICKET, fail, latest } from './common.mjs';

const isGithub = SITE.type === 'github';
const REQUEST_WORD = isGithub ? 'PR' : 'MR';
const MM_PER_LINE = 4.2; // one printed line, stacked
const PERSONA_MAX = 40;
const TITLE_MAX = 70;
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

// [meters, name], lowest first. One global ladder. Each name reads after "Taller than".
const LADDER = [
  [0.74, 'a desk'], // EN 527-1 fixed desk, 740 mm (ranges 720 to 760 mm)
  [2, 'a door'], // European interior doors, 2.0 to 2.1 m (keyway-schlusseldienst.de, "How high are doors?")
  [5.5, 'a giraffe'], // adult male, up to 5.5 m (San Diego Zoo Wildlife Alliance)
  [26, 'the Brandenburg Gate'], // 26 m (Wikipedia infobox, visitberlin.de)
  [96, 'Big Ben'], // Elizabeth Tower, 96 m (Wikipedia; UK Parliament says 96.3 m)
  [157, 'Cologne Cathedral'], // south tower 157.22 m (Cologne Cathedral Chapter, dom-zu-koeln.de)
  [330, 'the Eiffel Tower'], // 330 m with the antenna of March 2022 (Wikipedia, Paris Le Guide)
  [828, 'the Burj Khalifa'], // 828 m architectural height (Emaar, CTBUH)
  [8849, 'Mount Everest'], // 8,848.86 m, Nepal and China, December 2020 (rounded to the meter)
];

/** The stack of lines added, and the tallest landmark it passes. Null when it is below the lowest rung. */
function heightFact(linesAdded) {
  const meters = Number((linesAdded * MM_PER_LINE / 1000).toFixed(1)); // the card shows this, so compare this
  const passed = LADDER.filter(([landmarkMeters]) => landmarkMeters <= meters);
  if (!passed.length) return null;
  return { meters, landmark: passed.at(-1)[1] };
}

const thousands = value => value.toLocaleString('en-US');
const oneDecimal = value => value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Every number inside a parsed JSON value. */
function numbersIn(value) {
  if (typeof value === 'number') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(numbersIn);
  return [];
}

const wholeWordIn = (text, word) => new RegExp(
  `(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text);

/** Problems with one piece of text: a ticket key, a number that is in no stats file, a colleague's first name, a repo.
 * allowedNumbers: strings, each in its plain and its en-US form. names and repos: words to keep off the card. */
function checkText(text, allowedNumbers, names, repos) {
  const problems = [];
  const ticket = text.match(TICKET);
  if (ticket) problems.push(`has a Jira ticket key (${ticket[0]})`);
  for (const found of text.match(NUMBER) ?? []) {
    const number = found.replace(/,+$/, ''); // "1,234, then" ends the number before the comma
    if (!allowedNumbers.has(number)) problems.push(`has the number ${number}, which is in no stats file`);
  }
  for (const name of names) if (wholeWordIn(text, name)) problems.push(`names a colleague (${name})`);
  for (const repo of repos) if (wholeWordIn(text, repo)) problems.push(`names a repo (${repo})`);
  return problems;
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const me = readJson('stats_me.json');
const agents = existsSync('stats_agents.json') ? readJson('stats_agents.json') : null; // no agents source: no prompts
const meetings = existsSync('stats_meetings_docs.json') ? readJson('stats_meetings_docs.json') : {};

if (!existsSync('share_text.json')) {
  fail([
    'share_text.json is missing. Write {"persona": "...", "title": "..."} in the work folder, then run again.',
    `At most ${PERSONA_MAX} characters for the persona, ${TITLE_MAX} for the title.`,
  ].join('\n'));
}
const shareText = readJson('share_text.json');

// calendar.hours_per_week is not allowed: its window starts at the first event, so it reads low.
const meetingsWithoutHoursPerWeek = { ...meetings, calendar: { ...meetings.calendar, hours_per_week: null } };
const allowedNumbers = new Set([CFG.year, ...[me, agents ?? {}, meetingsWithoutHoursPerWeek].flatMap(numbersIn)]
  .flatMap(number => [String(number), thousands(number)]));
// The first word of each name, at least 3 letters, but never the runner's own. emoji_received holds [emoji, name].
const names = [...new Set([
  ...me.review_of_mine.commenters.map(([name]) => name),
  ...me.review_of_mine.reviewers.map(([name]) => name),
  ...me.review_of_mine.resets_by_reviewer.map(([name]) => name), // raw usernames
  ...me.reviews_done.authors_reviewed.map(([name]) => name),
  ...me.emoji_received.map(([, name]) => name),
  ...Object.values(CFG.names ?? {}),
].map(name => name.split(/\s+/)[0])
  .filter(first => first.replace(/[^\p{L}]/gu, '').length >= 3 && first.toLowerCase() !== CFG.me.first_name?.toLowerCase()))];
const repos = [...new Set([...me.mrs.by_project, ...me.diff.added_by_repo].map(([repo]) => repo))];

const problems = [];
const checked = (label, text, maxLength) => {
  if (typeof text !== 'string' || !text.trim()) return problems.push(`${label} must be a non-empty text.`);
  if (text.length > maxLength) problems.push(`${label} is ${text.length} characters, at most ${maxLength}: "${text}"`);
  for (const problem of checkText(text, allowedNumbers, names, repos)) problems.push(`${label} ${problem}: "${text}"`);
};
checked('The persona', shareText.persona, PERSONA_MAX);
checked('The title', shareText.title, TITLE_MAX);
if (problems.length) fail(`share_text.json has problems:\n${problems.map(problem => `- ${problem}`).join('\n')}`);

const commitCountByHour = new Map(me.commits.by_hour);
const language = me.diff.languages[0]?.[0] ?? '';
const height = heightFact(me.diff.added);
const peakHour = commitCountByHour.size ? latest([...commitCountByHour], ([, commits]) => commits)[0] : null;
const data = {
  YEAR: CFG.year,
  REQUEST_WORD,
  REQUEST_SIGN: isGithub ? '#' : '!', // how the site writes a reference: !2026 or #2026
  NAME: CFG.me.first_name ?? '',
  PERSONA: shareText.persona,
  TITLE: shareText.title,
  ADDED: `+${thousands(me.diff.added)}`,
  REMOVED: `-${thousands(me.diff.removed)}`,
  COMMITS: thousands(me.commits.total),
  MERGED: thousands(me.mrs.merged),
  STREAK: String(me.commits.longest_workday_streak.workdays),
  LANGUAGE: language,
  PROMPTS: agents ? thousands(agents.typed_prompts) : null,
  PEAK: peakHour,
  HEIGHT: height && { text: oneDecimal(height.meters), landmark: height.landmark, mm_per_line: MM_PER_LINE },
};
const PLACEHOLDER = 'const DATA = {/* filled by make_share.mjs */};';
const page = readFileSync(join(import.meta.dirname, '..', 'templates', 'share.html'), 'utf8');
if (page.split(PLACEHOLDER).length !== 2) throw new Error(`The template needs exactly one ${PLACEHOLDER}`);
mkdirSync('share', { recursive: true });
const dataJson = JSON.stringify(data).replaceAll('<', '\\u003c'); // no value can close the script tag
// A replacer function, so a $ in the data is not read as a replace pattern
writeFileSync('share/pass.html', page.replace(PLACEHOLDER, () => `const DATA = ${dataJson};`));
console.log('share/pass.html', JSON.stringify(data));
