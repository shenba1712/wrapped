// Shared helpers. Every script runs from a work folder holding config.json and data/.
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';

/** Prints the message and stops the run. */
export function fail(message) {
  console.error(message);
  process.exit(1);
}

export const CFG = JSON.parse(readFileSync('config.json', 'utf8'));
if (!/^\d{4}-\d\d-\d\d$/.test(CFG.until ?? '')) fail('config.json needs "until": the run date as YYYY-MM-DD.');
const YEAR = CFG.year;
export const ME = CFG.me?.username; // no "me" in the no-code mode: no code site is used

/** Where the API of the configured site lives. Only https: a token must never travel in clear text. */
function siteAddresses({ type = 'gitlab', url } = {}) {
  if (type !== 'gitlab' && type !== 'github') {
    fail(`config.json site.type must be "gitlab" or "github", not "${type}".`);
  }
  const baseUrl = url ?? (type === 'github' ? 'https://github.com' : 'https://gitlab.com');
  if (!URL.canParse(baseUrl) || new URL(baseUrl).protocol !== 'https:') {
    fail(`config.json site.url must be an https address, not "${baseUrl}".`);
  }
  const parsed = new URL(baseUrl); // lowercases the host, so GitHub.com is still github.com
  const siteUrl = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  if (type === 'gitlab') return { type, api: `${siteUrl}/api/v4`, graphql: undefined };
  if (siteUrl === 'https://github.com') {
    return { type, api: 'https://api.github.com', graphql: 'https://api.github.com/graphql' };
  }
  return { type, api: `${siteUrl}/api/v3`, graphql: `${siteUrl}/api/graphql` };
}
export const SITE = siteAddresses(CFG.site);
export const LOCKFILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', '.terraform.lock.hcl'];
export const LANGUAGE_BY_EXT = {
  '.md': 'Markdown', '.ts': 'TypeScript', '.tsx': 'TypeScript', '.js': 'JavaScript', '.jsx': 'JavaScript',
  '.mjs': 'JavaScript', '.py': 'Python', '.java': 'Java', '.kt': 'Kotlin', '.go': 'Go', '.rb': 'Ruby', '.php': 'PHP',
  '.cs': 'C#', '.tf': 'Terraform', '.hcl': 'Terraform', '.sh': 'Shell', '.graphql': 'GraphQL', '.json': 'JSON',
  '.yml': 'YAML', '.yaml': 'YAML', '.css': 'CSS', '.scss': 'CSS', '.html': 'HTML', '.sql': 'SQL',
};

export const load = name => JSON.parse(readFileSync(`data/${name}.json`, 'utf8'));

/** Saved data stays private to the user, also when the file or folder already existed. */
export function save(name, data) {
  mkdirSync('data', { recursive: true, mode: 0o700 });
  chmodSync('data', 0o700);
  const file = `data/${name}.json`;
  writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function writeStats(file, stats) {
  writeFileSync(file, JSON.stringify(stats, null, 1), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export const round = (value, digits = 0) => Number(value.toFixed(digits));

export function middleValue(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

export const median = values => (values.length ? round(middleValue(values), 1) : null);
export const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
export const sum = values => values.reduce((total, value) => total + value, 0);
export const count = (items, test) => items.filter(test).length;
export const pct = (part, whole) => (whole ? round(100 * part / whole) : null);

/** Smaller first; null before everything else. */
export const compare = (a, b) => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1);

/** Compares lists element by element. */
export function compareTuples(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = Array.isArray(a[i]) ? compareTuples(a[i], b[i]) : compare(a[i], b[i]);
    if (order) return order;
  }
  return a.length - b.length;
}

/** The biggest or smallest tuple, null when there are none. */
export const maxTuple = tuples =>
  (tuples.length ? tuples.reduce((best, tuple) => (compareTuples(tuple, best) > 0 ? tuple : best)) : null);
export const minTuple = tuples =>
  (tuples.length ? tuples.reduce((best, tuple) => (compareTuples(tuple, best) < 0 ? tuple : best)) : null);
export const earliest = (items, valueOf = item => item) =>
  items.reduce((best, item) => (valueOf(item) < valueOf(best) ? item : best));
export const latest = (items, valueOf = item => item) =>
  items.reduce((best, item) => (valueOf(item) > valueOf(best) ? item : best));

export const words = text => text.split(/\s+/).filter(Boolean);

export class Counter extends Map {
  add(key, by = 1) {
    this.set(key, (this.get(key) ?? 0) + by);
    return this;
  }
  addAll(keys) {
    for (const key of keys) this.add(key);
    return this;
  }
  total() {
    return sum([...this.values()]);
  }
}

/** Counts per key. Each item adds weightOf(item), 1 by default. */
export function tally(items, keyOf = item => item, weightOf = () => 1) {
  const counter = new Counter();
  for (const item of items) counter.add(keyOf(item), weightOf(item));
  return counter;
}

/** [key, count] pairs, highest count first, ties by key. The order never depends on the order of the data. */
export function rank(counter, limit) {
  const ranked = [...counter].sort((a, b) => b[1] - a[1] || compare(a[0], b[0]));
  return limit === undefined ? ranked : ranked.slice(0, limit);
}

export const byKey = counter => [...counter].sort((a, b) => compare(a[0], b[0]));

export const countLines = (diff, sign) => count(diff.split('\n'), line => line.startsWith(sign));

// GitLab bot users have "_bot_" in their name; GitHub writes "[bot]" after a bot's login
export const isBot = username =>
  username.includes('_bot_') || username.endsWith('[bot]') || (CFG.bots ?? []).includes(username);

/** A comment, approval or change request (an activity entry) by someone other than the change author. Bots left out. */
export function isReview(activity, changeAuthor) {
  return activity.who !== changeAuthor && !isBot(activity.who)
    && ['comment', 'approve', 'request_changes'].includes(activity.kind);
}

// Times
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];
const wallClockFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: CFG.tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric',
});
const pad = number => String(number).padStart(2, '0');

/** The wall clock in the config time zone at an instant, as if that wall clock were UTC. Used for the date fields. */
function wallClockMs(instantMs) {
  const parts = wallClockFormat.formatToParts(instantMs);
  const part = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
  const millis = ((instantMs % 1000) + 1000) % 1000;
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second, millis);
}

/** A moment in the config time zone. Fields read like the wall clock there. Compares and subtracts as the instant. */
class LocalTime {
  constructor(instantMs) {
    this.instantMs = instantMs;
    const wall = new Date(wallClockMs(instantMs));
    this.year = wall.getUTCFullYear();
    this.month = wall.getUTCMonth() + 1;
    this.day = wall.getUTCDate();
    this.hour = wall.getUTCHours();
    this.minute = wall.getUTCMinutes();
    this.weekday = (wall.getUTCDay() + 6) % 7; // Monday is 0
  }
  valueOf() { return this.instantMs; }
  get date() { return `${this.year}-${pad(this.month)}-${pad(this.day)}`; }
  get yearMonth() { return `${this.year}-${pad(this.month)}`; }
  get dayName() { return DAY_NAMES[this.weekday]; }
  get dayShort() { return this.dayName.slice(0, 3); }
  get monthShort() { return MONTH_NAMES[this.month - 1].slice(0, 3); }
  get clock() { return `${pad(this.hour)}:${pad(this.minute)}`; }
}

/** A site, Jira or calendar time in the config time zone. A bare date or time counts as wall clock there. */
export function loc(timestamp) {
  const text = timestamp.replace(/Z$/, '+00:00').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'); // Jira writes +0100
  if (/[+-]\d\d:\d\d$/.test(text)) return new LocalTime(Date.parse(text));
  const [year, month, day, hour = 0, minute = 0, second = 0] = text.split(/[-T:]/).map(Number);
  const asIfUtc = Date.UTC(year, month - 1, day, hour, minute, Math.floor(second), Math.round((second % 1) * 1000));
  const firstGuess = asIfUtc - (wallClockMs(asIfUtc) - asIfUtc);
  return new LocalTime(asIfUtc - (wallClockMs(firstGuess) - firstGuess));
}

// Real elapsed time, so a span across a clock change is not an hour off.
export const secondsBetween = (start, end) => (end - start) / 1000;
export const daysBetween = (start, end) => Math.floor(secondsBetween(start, end) / 86400);
export const hoursBetween = (start, end) => secondsBetween(start, end) / 3600;

/** In the config year and before "until" (the run date), so a rerun later the same day gives the same numbers. */
export function inWindow(timestamp) {
  const time = loc(timestamp);
  return time.year === YEAR && time.date < CFG.until;
}

/** The name from the config, else the fallback. */
export const displayName = (username, fallback = username) => CFG.names?.[username] ?? fallback;

/** Map of sha to [commit, change id] for the runner's own commits in the window, each once (stacked changes share
 * commits, the last change wins). Merge commits are never mine: the adapter decides `mine`. */
export function ownCommits(authored) {
  const commitBySha = new Map();
  for (const change of authored) {
    for (const commit of change.commits) {
      if (commit.mine && inWindow(commit.at)) commitBySha.set(commit.sha, [commit, change.id]);
    }
  }
  return commitBySha;
}

// HTTP
/** 403 or 404: the token can't see this (for example a repo the token can't read). */
export class Denied extends Error {}

/** Runs work; a request the token can't see (Denied) is counted and gives the fallback instead, so a hidden repo
 * doesn't stop the run. report() prints "Skipped <count> <message>" when any were skipped. */
export function skipDenied(message) {
  let denied = 0;
  const orSkip = async (work, fallback) => {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof Denied)) throw error;
      denied++;
      return fallback;
    }
  };
  const report = () => {
    if (denied) console.log(`Skipped ${denied} ${message}`);
  };
  return { orSkip, report };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const BACKOFF_STATUSES = [429, 500, 502, 503, 504];
const MAX_RETRIES = 4;
const LONG_WAIT_MS = 60_000; // also the least GitHub wants after a secondary rate limit

/** Waits ms. Only rate-limit waits get over a minute (backoff stops at 16 s): those print one line. */
export async function waitFor(ms) {
  if (ms > LONG_WAIT_MS) console.error(`Waiting ${Math.round(ms / 1000)} s before the next call.`);
  await sleep(ms);
}

/** 2, 4, 8, 16 seconds; null after 4 retries. */
const backoffMs = attempt => (attempt >= MAX_RETRIES ? null : 2000 * 2 ** attempt);

/** Milliseconds to wait before trying again, or null when a retry is pointless. headers: lowercase names.
 * Waiting for a rate limit never gives up: the limit resets. Other retries stop after 4.
 * bodyText: GitHub says "secondary rate limit" in the body of a 403 or 429 and asks for at least a minute. */
export function waitMs(status, headers, attempt, bodyText = '') {
  if (!(status === 403 || BACKOFF_STATUSES.includes(status))) return null;
  const retryAfterSeconds = Number(headers['retry-after']);
  if (headers['retry-after'] && Number.isFinite(retryAfterSeconds)) return retryAfterSeconds * 1000;
  const resetSeconds = Number(headers['x-ratelimit-reset']);
  if (headers['x-ratelimit-remaining'] === '0' && headers['x-ratelimit-reset'] && Number.isFinite(resetSeconds)) {
    return Math.max(0, resetSeconds * 1000 - Date.now()) + 1000;
  }
  if ((status === 403 || status === 429) && /secondary rate limit/i.test(bodyText)) return LONG_WAIT_MS;
  return status === 403 ? null : backoffMs(attempt); // a 403 with quota left is a denial
}

/** Only the site's own API and GraphQL addresses get the token. The path must match at a "/" boundary. */
function isSiteAddress(url) {
  if (!URL.canParse(url)) return false;
  const address = new URL(url);
  const api = new URL(SITE.api);
  if (SITE.graphql) {
    const graphql = new URL(SITE.graphql);
    if (address.origin === graphql.origin && address.pathname === graphql.pathname) return true;
  }
  const apiPath = api.pathname.replace(/\/$/, '');
  return address.origin === api.origin && (address.pathname === apiPath || address.pathname.startsWith(`${apiPath}/`));
}

function authHeaders() {
  const [name, scope] = SITE.type === 'github'
    ? ['GITHUB_TOKEN', 'a fine-grained read-only token: contents, pull requests, actions, metadata. As resource'
      + " owner pick the organization that holds your work: a token reads one owner's private repos only"]
    : ['GITLAB_TOKEN', 'scope read_api'];
  const token = process.env[name];
  if (!token) fail(`${name} is not set. Set it in your shell (${scope}) and run again.`);
  if (SITE.type === 'gitlab') return { 'PRIVATE-TOKEN': token };
  return {
    Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
  };
}

/** The "message" of an error answer, when the body is JSON with one. */
function messageIn(bodyText) {
  try {
    const { message } = JSON.parse(bodyText);
    return typeof message === 'object' && message !== null ? JSON.stringify(message) : message; // GitLab nests some
  } catch {
    return undefined;
  }
}

/** One call to the site's API. Retries network errors, 429 and 5xx. Returns the parsed body and lowercase headers. */
export async function request(url, { method = 'GET', body } = {}) {
  if (!isSiteAddress(url)) throw new Error('Refused: not under the configured site API, so no token is sent.');
  const path = new URL(url).pathname;
  const hasBody = body !== undefined;
  const init = {
    method,
    headers: { ...(hasBody && { 'Content-Type': 'application/json' }), ...authHeaders() },
    body: hasBody ? JSON.stringify(body) : undefined,
    redirect: 'manual', // a redirect could carry the token to another host
  };
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
    } catch (error) { // network hiccup or timeout: retry like a 5xx
      const wait = backoffMs(attempt);
      if (wait === null) throw error;
      await waitFor(wait);
      continue;
    }
    const responseHeaders = Object.fromEntries(response.headers);
    if (response.ok) {
      const text = await response.text();
      return { json: text ? JSON.parse(text) : null, headers: responseHeaders };
    }
    const bodyText = await response.text();
    const wait = waitMs(response.status, responseHeaders, attempt, bodyText);
    if (wait !== null) {
      await waitFor(wait);
      continue;
    }
    if (response.status === 403 || response.status === 404) {
      const siteMessage = messageIn(bodyText);
      throw new Denied(siteMessage ? `${path}: ${siteMessage}` : path);
    }
    throw new Error(`${SITE.type} answered ${response.status} for ${path}`);
  }
}

/** Runs work on every item, at most `limit` at a time, and returns the results in item order. */
export async function mapLimit(items, limit, work) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Teams: config lists each team's Jira projects and members (site usernames).
export const TEAMS = CFG.teams ?? [];
const TEAM_BY_PROJECT = Object.fromEntries(TEAMS.flatMap(team => team.projects.map(project => [project, team.id])));
export const TICKET = /\b([A-Z][A-Z0-9]+)-\d+\b/;

/** A change counts for the team of the Jira ticket in its title or branch.
 * No known ticket: the author's home team (config home_by_username, else their only team). */
export function teamOf(change) {
  const ticket = change.title.match(TICKET) ?? (change.branch ?? '').match(TICKET);
  if (ticket && ticket[1] in TEAM_BY_PROJECT) return TEAM_BY_PROJECT[ticket[1]];
  const author = change.author.username;
  const home = CFG.home_by_username?.[author];
  if (home) return home;
  return TEAMS.find(team => team.members.includes(author))?.id ?? null;
}
