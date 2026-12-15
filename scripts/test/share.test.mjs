// make_share runs in a child process on a temp work folder, as a user runs it: stats files and share_text.json in,
// share/pass.html (a section for the personal page) or a failure message out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const CONFIG = {
  year: 2026, until: '2026-12-13', tz: 'Europe/Berlin', me: { username: 'me', first_name: 'Sam' },
  names: { 'me.two': 'Sam Smith', 'gwen.h': 'Gwendolyn Hart' },
};

const MR_TITLE = 'ABC-77 Rework the secret billing flow';
const statsMe = (overrides = {}) => ({
  commits: { total: 1234, by_hour: [[9, 40], [14, 90], [22, 10]], longest_workday_streak: { workdays: 12, ends: '2026-05-08' } },
  mrs: { merged: 56, by_project: [['collections-service', 30]] },
  diff: {
    added: 84210, removed: 31002, languages: [['TypeScript', 70000], ['Markdown', 900]],
    added_by_repo: [['collections-service', 60000], ['od-agent-skills', 9000]],
  },
  reviews_done: { speed: { tier: 'Under 4 hours' }, authors_reviewed: [['Dana Lee', 2]] },
  review_of_mine: {
    commenters: [['Carlos Ruiz', 3]], reviewers: [['Brigitte Schmidt', 4]], resets_by_reviewer: [['fgruber', 2]],
  },
  emoji_received: [['tada', 'Emil Krause']],
  ci: { most_pipelines_on_one_mr: [3, MR_TITLE] },
  ...overrides,
});
const statsAgents = { typed_prompts: 2048 };
const MEETINGS = { calendar: { meeting_hours: 41.5, hours_per_week: 9.5 } };
const SHARE_TEXT = { persona: 'The Quiet Shipper', title: 'feat(2026): 1,234 commits of small merges' };

/** Runs make_share in a fresh work folder. Pass null for shareText, agents or meetings to leave that file out. */
function runShare({ shareText = SHARE_TEXT, me = statsMe(), agents = statsAgents, meetings = MEETINGS, config = CONFIG } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'wrapped-share-test-'));
  const write = (name, data) => writeFileSync(join(folder, name), JSON.stringify(data));
  write('config.json', config);
  write('stats_me.json', me);
  if (agents) write('stats_agents.json', agents);
  if (meetings) write('stats_meetings_docs.json', meetings);
  if (shareText) write('share_text.json', shareText);
  const result = spawnSync(process.execPath, [new URL('../make_share.mjs', import.meta.url).pathname], {
    cwd: folder, env: { PATH: process.env.PATH, HOME: folder }, encoding: 'utf8',
  });
  const page = result.status === 0 ? readFileSync(join(folder, 'share', 'pass.html'), 'utf8') : null;
  return { status: result.status, stderr: result.stderr, page, folder };
}

const dataIn = page => JSON.parse(page.match(/const DATA = (\{.*\});/)[1]);
const withTitle = title => ({ ...SHARE_TEXT, title });
const rejected = (run, ...parts) => {
  assert.equal(run.status, 1, 'the run should fail');
  for (const part of parts) assert.ok(run.stderr.includes(part), `"${part}" is not in: ${run.stderr}`);
};

test('good text writes share/pass.html, a page section with exactly the allow-listed data', () => {
  const run = runShare({ shareText: { ...SHARE_TEXT, persona: 'The <b>Shipper' } });
  assert.equal(run.status, 0, run.stderr);
  const modeOf = path => statSync(join(run.folder, path)).mode & 0o777;
  assert.deepEqual([modeOf('share'), modeOf('share/pass.html')], [0o700, 0o600]);
  const data = dataIn(run.page);
  assert.deepEqual(Object.keys(data).sort(), [
    'YEAR', 'REQUEST_WORD', 'REQUEST_SIGN', 'NAME', 'PERSONA', 'TITLE', 'ADDED', 'REMOVED', 'COMMITS', 'MERGED', 'STREAK',
    'LANGUAGE', 'PROMPTS', 'PEAK', 'HEIGHT'].sort());
  assert.deepEqual(
    [data.YEAR, data.REQUEST_WORD, data.REQUEST_SIGN, data.NAME, data.PERSONA, data.TITLE],
    [2026, 'MR', '!', 'Sam', 'The <b>Shipper', SHARE_TEXT.title]);
  assert.deepEqual(
    [data.ADDED, data.REMOVED, data.COMMITS, data.MERGED, data.STREAK, data.LANGUAGE, data.PROMPTS, data.PEAK],
    ['+84,210', '-31,002', '1,234', '56', '12', 'TypeScript', '2,048', 14]);
  assert.deepEqual(data.HEIGHT, { text: '353.7', landmark: 'the Eiffel Tower', mm_per_line: 4.2 });
  assert.ok(run.page.includes('The \\u003cb>Shipper'), 'a "<" must not reach the page as a tag');
  assert.ok(!run.page.includes(MR_TITLE), 'an MR title must not reach the page');
  assert.ok(!run.page.includes('Brigitte') && !run.page.includes('billing'));
  assert.ok(run.page.trimStart().startsWith('<section id="pass"'), 'the pass is a section, not a page');
  assert.ok(!/<html|<body|<head/i.test(run.page), 'a section has no html, head or body');
});

test('on GitHub the pass says PR and writes the flight as #2026', () => {
  const run = runShare({ config: { ...CONFIG, site: { type: 'github' } } });
  assert.equal(run.status, 0, run.stderr);
  const data = dataIn(run.page);
  assert.deepEqual([data.REQUEST_WORD, data.REQUEST_SIGN], ['PR', '#']);
  // The drawing reads those two values: no wording fixed to GitLab is left in it
  for (const gitlabOnly of ['Flight !', 'MR merged', 'MRs merged']) assert.ok(!run.page.includes(gitlabOnly), gitlabOnly);
});

test('no agents data: the card still comes out, with no prompt count', () => {
  const run = runShare({ agents: null });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(dataIn(run.page).PROMPTS, null);
});

test('a person with small numbers still gets a card, with no height fact', () => {
  const me = statsMe({
    commits: { total: 3, by_hour: [[10, 3]], longest_workday_streak: { workdays: 1, ends: '2026-02-02' } },
    mrs: { merged: 0, by_project: [] },
    diff: { added: 40, removed: 2, languages: [['Markdown', 40]], added_by_repo: [['notes', 40]] },
  });
  const run = runShare({ me, shareText: withTitle('feat(2026): 3 commits') });
  assert.equal(run.status, 0, run.stderr);
  const data = dataIn(run.page);
  assert.deepEqual([data.HEIGHT, data.COMMITS, data.MERGED], [null, '3', '0']);
});

test('a number in the persona or title must be in a stats file, with or without the thousands comma', () => {
  assert.equal(runShare({ shareText: withTitle('1234 commits, 2,048 prompts in 2026') }).status, 0);
  rejected(runShare({ shareText: withTitle('1,235 commits') }), '1,235');
  rejected(runShare({ shareText: { ...SHARE_TEXT, persona: 'The 2027 dreamer' } }), '2027');
  // A dot or a comma in the wrong place is a different number, not a spelling of 1,234 or 41.5
  rejected(runShare({ shareText: withTitle('1.234 commits') }), '1.234');
  rejected(runShare({ shareText: withTitle('41,5 h of meetings') }), '41,5');
});

test('a ticket key is rejected, in the persona and the title', () => {
  rejected(runShare({ shareText: { ...SHARE_TEXT, persona: 'The SEOF-12 fan' } }), 'SEOF-12');
  rejected(runShare({ shareText: withTitle('Year of SEOF-12') }), 'SEOF-12');
});

test('a colleague named in the stats is rejected, whichever list holds the name', () => {
  for (const [first, text] of [
    ['Brigitte', 'Thanks Brigitte for 56 reviews'], // review_of_mine.reviewers
    ['Carlos', 'Carlos left 56 comments'], // review_of_mine.commenters
    ['Dana', 'I read 56 MRs from DANA'], // reviews_done.authors_reviewed
    ['Emil', 'Emil sent 56 emoji'], // emoji_received
    ['fgruber', 'FGruber reset 56 approvals'], // review_of_mine.resets_by_reviewer: a raw username
  ]) {
    rejected(runShare({ shareText: withTitle(text) }), first);
  }
  // Only whole words count: "Danaher" is not Dana.
  assert.equal(runShare({ shareText: withTitle('Read 56 Danaher docs') }).status, 0);
});

test('a repo name or a teammate from config names is rejected, the runner\'s own name is not', () => {
  rejected(runShare({ shareText: withTitle('feat(collections-service): 56 merges') }), 'collections-service');
  rejected(runShare({ shareText: { ...SHARE_TEXT, persona: 'The OD-Agent-Skills Tutor' } }), 'od-agent-skills');
  rejected(runShare({ shareText: withTitle('56 merges with Gwendolyn') }), 'Gwendolyn');
  assert.equal(runShare({ shareText: withTitle('Sam merged 56 MRs') }).status, 0);
});

test('a number from the calendar needs stats_meetings_docs.json', () => {
  const shareText = withTitle('41.5 h of meetings');
  assert.equal(runShare({ shareText }).status, 0);
  rejected(runShare({ shareText, meetings: null }), '41.5');
});

// Its window starts at the first event, so it reads low next to the hours a person counts
test('the calendar hours per week are not an allowed number', () => {
  rejected(runShare({ shareText: withTitle('9.5 h of meetings a week') }), '9.5');
});

test('a persona up to 40 characters and a title up to 70', () => {
  assert.equal(runShare({ shareText: { ...SHARE_TEXT, persona: 'x'.repeat(40) } }).status, 0);
  rejected(runShare({ shareText: { ...SHARE_TEXT, persona: 'x'.repeat(41) } }), 'persona');
  assert.equal(runShare({ shareText: withTitle('x'.repeat(70)) }).status, 0);
  rejected(runShare({ shareText: withTitle('x'.repeat(71)) }), 'title');
  rejected(runShare({ shareText: { persona: 'The Quiet Shipper' } }), 'title');
});

test('all problems come in one message', () => {
  const run = runShare({ shareText: { persona: 'The SEOF-12 fan', title: '9999 MRs with Carlos' } });
  rejected(run, 'SEOF-12', '9999', 'Carlos');
});

const withLinesAdded = added => statsMe({
  diff: { added, removed: 2, languages: [['TypeScript', added]], added_by_repo: [['api', added]] },
});
const heightFor = added => dataIn(runShare({ me: withLinesAdded(added) }).page).HEIGHT;

test('no share_text.json: the message gives the shape and the limits', () => {
  rejected(runShare({ shareText: null }), 'share_text.json is missing', '{"persona": "...", "title": "..."}',
    'At most 40 characters for the persona, 70 for the title.');
});

test('the height fact is the stack of lines added at 4.2 mm, with the tallest landmark it passes', () => {
  // 177 lines are 0.7434 m, above the desk (0.74 m) but shown as 0.7 m: the card must not compare 0.7 m to the desk
  assert.equal(heightFor(177), null);
  assert.deepEqual(heightFor(179), { text: '0.8', landmark: 'a desk', mm_per_line: 4.2 });
  assert.deepEqual(heightFor(28571), { text: '120.0', landmark: 'Big Ben', mm_per_line: 4.2 }); // 119.998 m
});
