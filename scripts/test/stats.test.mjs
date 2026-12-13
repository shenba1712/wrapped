// The stats scripts run in a child process on a temp work folder, as a user runs them.
// With nothing in the data they must still exit 0, with counts 0 and medians null.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPTS = ['stats_me', 'stats_team', 'scan_agents', 'stats_jira', 'stats_meetings_docs'];

const CONFIG = {
  year: 2026, until: '2026-12-13', tz: 'Europe/Berlin', me: { username: 'me', emails: [] },
  teams: [{ id: 'alpha', label: 'ALPHA', name: 'Alpha Team', projects: ['ABC'], members: ['ann', 'bob'] }],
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
    team: { changes: [] },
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

  const alpha = stats('team').alpha;
  assert.deepEqual([alpha.mrs, alpha.merged, alpha.repos, alpha.how.reviews], [0, 0, 0, 0]);
  assert.deepEqual(
    [alpha.how.first_review_wait_h, alpha.how.size_median, alpha.facts.longest_lived, alpha.odd.biggest_merged],
    [null, null, null, null]);

  assert.deepEqual([stats('agents').sessions, stats('agents').typed_prompts], [0, 0]);

  const { jira } = stats('jira');
  assert.deepEqual([jira.tickets, jira.done, jira.busiest_created_day, jira.first, jira.latest, jira.oldest_open],
    [0, 0, [null, 0], null, null, null]);
});

// What a GitHub run can produce: a closed change, no branch, a deleted user, a review known only from its
// actions, a comment with empty text, a diff GitHub left out, a team member with no changes.
test('edge data from a site run: stats_me and stats_team exit 0 and read it', () => {
  const ghost = { username: 'ghost', name: 'ghost' };
  const change = (id, overrides) => ({
    id, repo: 'repo', repo_path: 'org/repo', number: 1, title: `ABC-1 ${id}`, branch: 'ABC-1',
    author: { username: 'me', name: 'Me' }, state: 'merged', created: '2026-03-02T09:00:00Z',
    merged: '2026-03-03T09:00:00Z', size: { add: 5, rem: 1, files: 1 }, commits: [], activity: [], pipelines: [],
    reactions: [], ...overrides,
  });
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
    team: {
      changes: [
        { id: 'org/repo#3', repo: 'repo', repo_path: 'org/repo', title: 'ABC-2 bob', branch: 'ABC-2',
          author: { username: 'bob', name: 'Bob' }, created: '2026-03-02T09:00:00Z', merged: '2026-03-04T09:00:00Z',
          comments: 1, size: { add: 3, rem: 0, files: 1 }, activity: [] },
        { id: 'org/repo#4', repo: 'repo', repo_path: 'org/repo', title: 'ABC-3 gone', branch: null, author: ghost,
          created: '2026-03-02T09:00:00Z', merged: null, comments: 0, size: { add: 1, rem: 1, files: 1 },
          activity: [{ who: 'ghost', name: null, at: '2026-03-02T10:00:00Z', kind: 'approve' }] },
      ],
    },
  });
  runScripts(folder, ['stats_me', 'stats_team']);

  const me = readStats(folder, 'me');
  assert.deepEqual([me.mrs.opened, me.mrs.merged, me.ci.pipelines], [2, 1, 1]); // the closed change is not merged
  assert.equal(me.diff.too_large_files, 1);
  assert.deepEqual([me.reviews_done.mrs, me.reviews_done.comments, me.reviews_done.comment_chars_mean], [1, 1, 0]);

  const alpha = readStats(folder, 'team').alpha;
  assert.deepEqual([alpha.mrs, alpha.merged, alpha.members], [2, 1, ['ann', 'bob']]); // ann has no changes
  assert.deepEqual(Object.keys(alpha.mrs_by_author).sort(), ['Bob', 'ghost']);
});
