// The stats scripts run in a child process on a temp work folder, as a user runs them.
// With nothing in the data they must still exit 0, with counts 0 and medians null.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPTS = ['stats_me', 'scan_agents', 'stats_jira', 'stats_meetings_docs'];

const CONFIG = {
  year: 2026, until: '2026-12-13', tz: 'Europe/Berlin', me: { username: 'me', emails: [] },
};

/** A work folder with config.json and data/<name>.json for each entry of dataByName. */
function workFolder(dataByName) {
  const folder = mkdtempSync(join(tmpdir(), 'wrapped-stats-test-'));
  writeFileSync(join(folder, 'config.json'), JSON.stringify(CONFIG));
  mkdirSync(join(folder, 'data'));
  for (const [name, data] of Object.entries(dataByName)) {
    writeFileSync(join(folder, 'data', `${name}.json`), JSON.stringify(data));
  }
  return folder;
}

/** Runs the scripts in a child process. HOME is the work folder, so scan_agents finds no session files. */
function runScripts(folder, scripts) {
  for (const script of scripts) {
    const result = spawnSync(process.execPath, [new URL(`../${script}.mjs`, import.meta.url).pathname], {
      cwd: folder, env: { PATH: process.env.PATH, HOME: folder }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, `${script}: ${result.stderr}`);
  }
}

const readStats = (folder, name) => JSON.parse(readFileSync(join(folder, `stats_${name}.json`), 'utf8'));

test('every stats script exits 0 on empty data: counts 0, medians null', () => {
  const folder = workFolder({
    mine: { authored: [], reviewed: [], activity_times: [], diffs: {} },
    jira: [],
    jira_status_categories: {},
  });
  runScripts(folder, SCRIPTS);
  const stats = name => readStats(folder, name);

  const me = stats('me');
  assert.deepEqual(
    [me.commits.total, me.mrs.opened, me.mrs.merged, me.reviews_done.mrs, me.active_days, me.ci.pipelines],
    [0, 0, 0, 0, 0, 0]);
  assert.deepEqual([me.commits.per_mr_median, me.mr_size.median, me.review_of_mine.first_wait_h_median,
    me.reviews_done.speed.median_h, me.reviews_done.first_event, me.diff.repos_per_active_day[0]],
  [null, null, null, null, null, null]);
  assert.deepEqual([me.months, me.commits.milestones], [{}, []]);

  assert.deepEqual([stats('agents').sessions, stats('agents').typed_prompts, stats('agents').by_month], [0, 0, {}]);

  const { jira } = stats('jira');
  assert.deepEqual([jira.tickets, jira.done, jira.busiest_created_day, jira.first, jira.latest, jira.oldest_open],
    [0, 0, [null, 0], null, null, null]);
});

const ghost = { username: 'ghost', name: 'ghost' };
const change = (id, overrides) => ({
  id, repo: 'repo', repo_path: 'org/repo', number: 1, title: `ABC-1 ${id}`, branch: 'ABC-1',
  author: { username: 'me', name: 'Me' }, state: 'merged', created: '2026-03-02T09:00:00Z',
  merged: '2026-03-03T09:00:00Z', size: { add: 5, rem: 1, files: 1 }, commits: [], activity: [], pipelines: [],
  reactions: [], ...overrides,
});

// What a real run can produce: a closed change, no branch, a deleted user, a review known only from its
// actions, a comment with empty text, a diff the site left out.
test('edge data from a real run: stats_me exits 0 and reads it', () => {
  const merged = change('org/repo#1', {
    commits: [{ sha: 'aaa', at: '2026-03-02T08:00:00Z', title: 'feat: x', mine: true }],
    activity: [
      { who: 'bob', name: 'Bob', at: '2026-03-02T10:00:00Z', kind: 'comment' },
      { who: 'ghost', name: 'ghost', at: '2026-03-02T11:00:00Z', kind: 'push' },
    ],
    pipelines: [{ status: 'success', jobs: [] }],
  });
  const closed = change('org/repo#2', { state: 'closed', merged: null, branch: null, author: ghost });
  const reviewedOnlyFromActions = {
    id: 'org/other#9', author: null, created: null, asked: false,
    actions: [{ kind: 'comment', at: '2026-03-05T09:00:00Z', text: '' }],
  };
  const folder = workFolder({
    mine: {
      authored: [merged, closed], reviewed: [reviewedOnlyFromActions], activity_times: ['2026-03-02T08:00:00Z'],
      diffs: { aaa: [{ path: 'big.ts', patch: null, added: false, deleted: false }] },
    },
  });
  runScripts(folder, ['stats_me']);

  const me = readStats(folder, 'me');
  assert.deepEqual([me.mrs.opened, me.mrs.merged, me.ci.pipelines], [2, 1, 1]); // the closed change is not merged
  assert.equal(me.diff.too_large_files, 1);
  assert.deepEqual([me.reviews_done.mrs, me.reviews_done.comments, me.reviews_done.comment_chars_mean], [1, 1, 0]);
  assert.deepEqual(Object.keys(me.months), ['2026-03']);
  assert.deepEqual([me.months['2026-03'].commits, me.months['2026-03'].mrs_opened], [me.commits.total, me.mrs.opened]);
  assert.equal(me.months['2026-03'].review_first_response_median_h, null); // the one review was not asked for
});

const DAY_MS = 86_400_000;

test('commit milestones are dated by the nth commit in time order, not data order', () => {
  // 120 commits, one a day from 5 January, listed newest first; the 100th is on 14 April
  const shas = Array.from({ length: 120 }, (_, index) => `sha${index}`);
  const commits = shas.map((sha, index) => ({
    sha, at: new Date(Date.UTC(2026, 0, 5, 10) + index * DAY_MS).toISOString(), title: 'feat: x', mine: true,
  })).reverse();
  const folder = workFolder({
    mine: {
      authored: [change('org/repo#1', { commits })], reviewed: [], activity_times: [],
      diffs: Object.fromEntries(shas.map(sha => [sha, []])),
    },
  });
  runScripts(folder, ['stats_me']);

  assert.deepEqual(readStats(folder, 'me').commits.milestones, [[100, '2026-04-14']]);
});

// Months are in the config time zone: 22:30 UTC on 31 March is already 1 April in Berlin.
test('stats_me months: commits, MRs, reviews and pipelines per month', () => {
  const commit = (sha, at) => ({ sha, at, title: 'feat: x', mine: true });
  const reviewed = (id, created, actions) => ({
    id, author: { username: 'ann', name: 'Ann' }, created, asked: true,
    actions: actions.map(([kind, at]) => ({ kind, at, text: 'ok' })),
  });
  const first = change('org/api#1', {
    repo: 'api', title: 'feat A', created: '2026-01-10T09:00:00Z', merged: '2026-02-02T09:00:00Z',
    size: { add: 100, rem: 20, files: 2 },
    commits: [commit('a1', '2026-01-10T08:00:00Z'), commit('a2', '2026-01-10T09:00:00Z'),
      commit('a3', '2026-01-11T08:00:00Z')],
    pipelines: [{ status: 'failed', jobs: [] }, { status: 'success', jobs: [] }],
  });
  const second = change('org/web#2', {
    repo: 'web', title: 'fix B', created: '2026-01-20T09:00:00Z', merged: '2026-01-21T09:00:00Z',
    size: { add: 300, rem: 0, files: 1 }, commits: [commit('b1', '2026-03-31T22:30:00Z')],
    pipelines: [{ status: 'failed', jobs: [] }],
  });
  const third = change('org/api#3', {
    repo: 'api', title: 'chore C', state: 'opened', created: '2026-02-05T09:00:00Z', merged: null,
    size: { add: 10, rem: 5, files: 1 },
  });
  const folder = workFolder({
    mine: {
      authored: [first, second, third],
      reviewed: [
        reviewed('org/x#1', '2026-02-01T09:00:00Z',
          [['comment', '2026-02-01T11:00:00Z'], ['approve', '2026-03-01T09:00:00Z']]),
        reviewed('org/x#2', '2026-02-10T09:00:00Z', [['comment', '2026-02-10T15:00:00Z']]),
        reviewed('org/x#3', '2026-03-02T09:00:00Z', [['comment', '2026-03-02T10:30:00Z']]),
      ],
      activity_times: ['2026-01-10T08:00:00Z', '2026-01-10T15:00:00Z', '2026-01-11T08:00:00Z', '2026-02-05T09:00:00Z',
        '2026-03-31T22:30:00Z'],
      diffs: { a1: [], a2: [], a3: [], b1: [] },
    },
  });
  runScripts(folder, ['stats_me']);

  const { months } = readStats(folder, 'me');
  assert.deepEqual(Object.keys(months), ['2026-01', '2026-02', '2026-03', '2026-04']);
  const { commits, mrs } = readStats(folder, 'me');
  const sumOf = key => Object.values(months).reduce((total, month) => total + month[key], 0);
  assert.deepEqual([sumOf('commits'), sumOf('mrs_opened')], [commits.total, mrs.opened]);
  const noMrs = { mrs_opened: 0, mrs_merged: 0, first_mr_in_repo: [], biggest_mr: null };
  assert.deepEqual(months, {
    '2026-01': {
      commits: 3, active_days: 2, busiest_day: ['2026-01-10', 2], mrs_opened: 2, mrs_merged: 1,
      first_mr_in_repo: ['api', 'web'], biggest_mr: [300, 'fix B'],
      reviews_done: 0, review_first_response_median_h: null, failed_pipelines: 2,
    },
    '2026-02': { // api is not a first again; A merged here; the review of x#1 counts here and in March
      commits: 0, active_days: 1, busiest_day: null, mrs_opened: 1, mrs_merged: 1,
      first_mr_in_repo: [], biggest_mr: [15, 'chore C'],
      reviews_done: 2, review_first_response_median_h: 4, failed_pipelines: 0,
    },
    '2026-03': {
      commits: 0, active_days: 0, busiest_day: null, ...noMrs,
      reviews_done: 2, review_first_response_median_h: 1.5, failed_pipelines: 0,
    },
    '2026-04': {
      commits: 1, active_days: 1, busiest_day: ['2026-04-01', 1], ...noMrs,
      reviews_done: 0, review_first_response_median_h: null, failed_pipelines: 0,
    },
  });
});

test('months run in calendar order: October comes after September', () => {
  const commit = (sha, at) => ({ sha, at, title: 'feat: x', mine: true });
  const folder = workFolder({
    mine: {
      authored: [change('org/api#1', {
        state: 'opened', created: '2026-09-10T09:00:00Z', merged: null,
        commits: [commit('a1', '2026-09-10T08:00:00Z'), commit('a2', '2026-10-02T08:00:00Z')],
      })],
      reviewed: [], activity_times: [], diffs: { a1: [], a2: [] },
    },
  });
  mkdirSync(join(folder, '.claude/projects/repo'), { recursive: true });
  writeFileSync(join(folder, '.claude/projects/repo/s1.jsonl'), ['2026-09-10T10:00:00Z', '2026-10-02T10:00:00Z']
    .map((timestamp, i) => JSON.stringify({
      type: 'user', uuid: `u${i}`, timestamp, sessionId: 's1', cwd: '/work/repo', message: { content: 'ship it' },
    })).join('\n'));
  runScripts(folder, ['stats_me', 'scan_agents']);

  assert.deepEqual(Object.keys(readStats(folder, 'me').months), ['2026-09', '2026-10']);
  assert.deepEqual(Object.keys(readStats(folder, 'agents').by_month), ['2026-09', '2026-10']);
});

// The journal can use only what each source dates: a Confluence page's date is its latest edit by anyone, so only
// the runner's comments count per month
test('Jira, calendar and Confluence by month: what each source can date, months in order', () => {
  const ticket = (key, status, created, resolved) =>
    ({ key, summary: 'x', type: 'Task', status, created, resolved, labels: [], priority: 'Medium' });
  const folder = workFolder({
    jira: [
      ticket('ABC-1', 'Done', '2026-10-05T09:00:00.000+0200', '2026-10-20T09:00:00.000+0200'),
      ticket('ABC-2', 'Done', '2026-09-03T09:00:00.000+0200', '2026-09-30T23:30:00.000+0000'), // 1 Oct in Berlin
      ticket('ABC-3', 'To Do', '2026-09-10T09:00:00.000+0200', null),
      ticket('ABC-4', 'Done', '2025-12-01T09:00:00.000+0100', '2025-12-02T09:00:00.000+0100'), // last year: left out
    ],
    jira_status_categories: { Done: 'done', 'To Do': 'new' },
    confluence: [
      { type: 'comment', title: 'Re: Plan', modified: '2026-09-10T10:00:00.000Z', text: 'ok?' },
      { type: 'comment', title: 'Re: Plan', modified: '2026-10-02T10:00:00.000Z', text: 'done' },
      { type: 'page', title: 'Plan', modified: '2026-10-01T10:00:00.000Z', text: null },
    ],
  });
  const meeting = (start, end, me = 'accepted') => JSON.stringify({
    id: start, summary: 'Sync', start, end, type: 'DEFAULT', status: 'confirmed', me, organizer_self: false,
    attendees: 3, recurring: false, free: false, meet: true,
  });
  mkdirSync(join(folder, 'data/calendar'));
  writeFileSync(join(folder, 'data/calendar/2026-09.jsonl'), [
    meeting('2026-09-14T10:00:00+02:00', '2026-09-14T11:00:00+02:00'),
    meeting('2026-09-15T10:00:00+02:00', '2026-09-15T10:30:00+02:00'),
    meeting('2026-10-06T10:00:00+02:00', '2026-10-06T12:00:00+02:00'),
    meeting('2026-10-07T10:00:00+02:00', '2026-10-07T12:00:00+02:00', 'declined'), // not attended: left out
  ].join('\n'));
  runScripts(folder, ['stats_jira', 'stats_meetings_docs']);

  assert.deepEqual(readStats(folder, 'jira').jira.by_month,
    { '2026-09': { created: 2, resolved: 0 }, '2026-10': { created: 1, resolved: 2 } });
  const { calendar, confluence } = readStats(folder, 'meetings_docs');
  assert.deepEqual(calendar.by_month,
    { '2026-09': { meetings: 2, meeting_hours: 1.5 }, '2026-10': { meetings: 1, meeting_hours: 2 } });
  assert.deepEqual(confluence.by_month, { '2026-09': { comments: 1 }, '2026-10': { comments: 1 } });
  assert.deepEqual(Object.keys(confluence.by_month), ['2026-09', '2026-10']);
});

test('scan_agents: a prompt sent by a script is not typed, unless that version never marks typed prompts', () => {
  const prompt = (uuid, version, text, origin) => JSON.stringify({
    type: 'user', uuid, version, origin, timestamp: '2026-03-10T10:00:00Z', sessionId: uuid, cwd: '/work/repo',
    message: { content: text },
  });
  const folder = workFolder({});
  mkdirSync(join(folder, '.claude/projects/repo'), { recursive: true });
  writeFileSync(join(folder, '.claude/projects/repo/s1.jsonl'), [
    prompt('u1', '2.0', 'typed', { kind: 'human' }),
    prompt('u2', '2.0', 'sent by a script'),
    prompt('u3', '1.0', 'typed in an old version'),
  ].join('\n'));
  runScripts(folder, ['scan_agents']);

  const { typed_prompts, sessions, by_month } = readStats(folder, 'agents');
  assert.deepEqual([typed_prompts, sessions, by_month], [2, 2, { '2026-03': { prompts: 2 } }]);
});

test('scan_agents: typed prompts per month, and their text for the skill to look through', () => {
  const prompt = (uuid, timestamp, text) => JSON.stringify({
    type: 'user', uuid, timestamp, sessionId: 's1', cwd: '/work/repo', message: { content: text },
  });
  const folder = workFolder({});
  mkdirSync(join(folder, '.claude/projects/repo'), { recursive: true });
  writeFileSync(join(folder, '.claude/projects/repo/s1.jsonl'), [
    prompt('u1', '2026-03-10T10:00:00Z', 'Why is the build slow?'),
    prompt('u2', '2026-03-11T10:00:00Z', 'fix the build'),
    prompt('u3', '2026-03-11T11:00:00Z', `pasted ${'x'.repeat(400)}`), // pasted text is not a typed prompt
    prompt('u4', '2026-03-31T22:30:00Z', 'ship it'), // 1 April in Berlin
  ].join('\n'));
  runScripts(folder, ['scan_agents']);

  const stats = readStats(folder, 'agents');
  assert.deepEqual(stats.by_month, { '2026-03': { prompts: 2 }, '2026-04': { prompts: 1 } });
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'data/prompts.json'), 'utf8')), [
    { date: '2026-03-10', hour: 11, text: 'Why is the build slow?' },
    { date: '2026-03-11', hour: 11, text: 'fix the build' },
    { date: '2026-04-01', hour: 0, text: 'ship it' },
  ]);
});

// MR size: the typical and average size, and the size the biggest quarter starts at (nearest rank)
test('stats_me MR size: median, mean and upper quartile of merged MRs', () => {
  const merged = (id, add) => change(id, {
    created: '2026-01-10T09:00:00Z', merged: '2026-01-11T09:00:00Z', size: { add, rem: 0, files: 1 },
  });
  const folder = workFolder({ mine: {
    authored: [merged('org/api#1', 100), merged('org/api#2', 200), merged('org/api#3', 300), merged('org/api#4', 1400)],
    reviewed: [], activity_times: [], diffs: {} } });
  runScripts(folder, ['stats_me']);
  assert.deepEqual(readStats(folder, 'me').mr_size,
    { median: 250, mean: 500, upper_quartile: 300, biggest: [1400, 'ABC-1 org/api#4'] });
});

// A chart folds its small bars into "N others", so the stats keep every repo and commit type, not a top few.
test('stats_me lists lines added for every repo and every commit type', () => {
  const repos = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'];
  const types = ['feat', 'fix', 'docs', 'test', 'chore', 'refactor', 'ci', 'perf', 'build', 'style', 'revert'];
  const authored = repos.map((repo, index) => change(`org/${repo}#1`, {
    repo, repo_path: `org/${repo}`,
    commits: [{ sha: `s${index}`, at: '2026-03-02T08:00:00Z', title: `${types[index]}: x`, mine: true }],
  }));
  authored[0].commits.push(...types.slice(repos.length).map((type, index) => (
    { sha: `t${index}`, at: '2026-03-02T08:00:00Z', title: `${type}: x`, mine: true })));
  const diffs = Object.fromEntries(repos.map((repo, index) => [`s${index}`,
    [{ path: 'a.ts', patch: '+x\n'.repeat(index + 1), added: false, deleted: false }]]));
  types.slice(repos.length).forEach((type, index) => { diffs[`t${index}`] = []; });
  const folder = workFolder({ mine: { authored, reviewed: [], activity_times: [], diffs } });
  runScripts(folder, ['stats_me']);

  const stats = readStats(folder, 'me');
  assert.equal(stats.diff.added_by_repo.length, 7);
  assert.equal(stats.commits.types.length, 11);
});

test('an MR merged after the window is opened in the window, not merged in it', () => {
  // until is 2026-12-13: data stops at the end of 12 December
  const mergedLate = change('org/repo#1', { created: '2026-12-10T09:00:00Z', merged: '2026-12-13T09:00:00Z' });
  const mergedInTime = change('org/repo#2', { created: '2026-12-10T09:00:00Z', merged: '2026-12-11T09:00:00Z' });
  const folder = workFolder({
    mine: { authored: [mergedLate, mergedInTime], reviewed: [], activity_times: [], diffs: {} },
  });
  mkdirSync(join(folder, '.claude/projects/repo'), { recursive: true });
  writeFileSync(join(folder, '.claude/projects/repo/s1.jsonl'), JSON.stringify({
    type: 'user', uuid: 'u1', timestamp: '2026-12-10T10:00:00Z', sessionId: 's1', cwd: '/work/repo',
    message: { content: 'ship it' },
  }));
  runScripts(folder, ['stats_me', 'scan_agents']);

  const me = readStats(folder, 'me');
  assert.deepEqual([me.mrs.opened, me.mrs.merged, me.months['2026-12'].mrs_merged], [2, 1, 1]);
  assert.deepEqual(readStats(folder, 'agents').prompts_per_merged_mr, [['repo', 1, 1, 1]]);
});
