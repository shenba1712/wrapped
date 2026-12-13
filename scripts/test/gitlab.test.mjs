// The GitLab adapter's translate functions: raw GitLab answers in, the shared shape out.
// common.mjs (imported by the adapter) reads config.json from the current folder, so load it from a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const folder = mkdtempSync(join(tmpdir(), 'wrapped-gitlab-test-'));
writeFileSync(join(folder, 'config.json'),
  JSON.stringify({ year: 2026, until: '2026-12-13', me: { username: 'me', id: 1, emails: ['me@work.com'] } }));
process.chdir(folder);
const { toChange, toTeamChange, toReviewed, toDiff, activityTimes, fetchMine, fetchTeam } =
  await import('../sites/gitlab.mjs');

const user = (username, name = username) => ({ username, name });
const mr = (overrides = {}) => ({
  project_id: 7, iid: 3, title: 'fix(ABC-1): a thing', source_branch: 'ABC-1', state: 'merged',
  created_at: '2026-03-02T09:00:00Z', merged_at: '2026-03-03T09:00:00Z', user_notes_count: 2,
  references: { full: 'group/sub/my-repo!3' }, author: user('me', 'Me Myself'), ...overrides,
});
const note = (system, body, author = user('ann', 'Ann A'), at = '2026-03-02T10:00:00Z') =>
  ({ system, body, author, created_at: at });
const emptyDetails = {
  notes: [], commits: [], pipelines: [], jobsByPipeline: {}, emoji: [], size: { add: 1, rem: 2, files: 3 },
};

test('system notes become activity kinds; other system notes and all text are dropped', () => {
  const notes = [
    note(false, 'a colleague comment with secret@example.com'),
    note(true, 'approved this merge request', user('bob', 'Bob B')),
    note(true, 'requested changes', user('cy', 'Cy C')),
    note(true, 'added 3 commits\n\n<ul><li>abc</li></ul>', user('me', 'Me Myself')),
    note(true, 'added 1 commit', user('me', 'Me Myself')),
    note(true, 'reset approvals from @bob @cy by pushing to the branch', user('me', 'Me Myself')),
    note(true, 'assigned to @bob'),
    note(true, 'unapproved this merge request'),
    note(true, 'added ~bug label'),
  ];
  const { activity } = toChange(mr(), { ...emptyDetails, notes });
  assert.deepEqual(activity.map(({ kind, who, name }) => [kind, who, name]), [
    ['comment', 'ann', 'Ann A'],
    ['approve', 'bob', 'Bob B'],
    ['request_changes', 'cy', 'Cy C'],
    ['push', 'me', 'Me Myself'],
    ['push', 'me', 'Me Myself'],
    ['reset', 'bob', null],
    ['reset', 'cy', null],
  ]);
  assert.ok(!JSON.stringify(activity).includes('secret@example.com'));
});

test('a change keeps only shared-shape fields; only own non-merge commits are mine; jobs follow their pipeline', () => {
  const commits = [
    { id: 'aaa', authored_date: '2026-03-02T08:00:00+01:00', title: 'feat: x', author_email: 'me@work.com',
      parent_ids: ['p'] },
    { id: 'bbb', authored_date: '2026-03-02T08:30:00+01:00', title: 'fix: y', author_email: 'ann@work.com',
      parent_ids: ['p'] },
    { id: 'ccc', authored_date: '2026-03-02T08:45:00+01:00', title: 'Merge', author_email: 'me@work.com',
      parent_ids: ['p', 'q'] },
  ];
  const pipelines = [{ id: 11, project_id: 7, status: 'failed' }, { id: 12, project_id: 7, status: 'success' }];
  const jobsByPipeline = { '7:11': [
    { name: 'lint', stage: 'test', status: 'failed', duration: 12.5 },
    { name: 'notify', stage: 'post', status: 'skipped', duration: null },
  ] };
  const emoji = [{ name: 'tada', user: user('ann', 'Ann A') }];
  const change = toChange(mr({ state: 'opened', merged_at: null }),
    { ...emptyDetails, commits, pipelines, jobsByPipeline, emoji });
  assert.deepEqual(change, {
    id: '7!3', repo: 'my-repo', repo_path: 'group/sub/my-repo', title: 'fix(ABC-1): a thing',
    branch: 'ABC-1', author: user('me', 'Me Myself'), created: '2026-03-02T09:00:00Z',
    merged: null, number: 3, state: 'open', size: { add: 1, rem: 2, files: 3 },
    commits: [
      { sha: 'aaa', at: '2026-03-02T08:00:00+01:00', title: 'feat: x', mine: true },
      { sha: 'bbb', at: '2026-03-02T08:30:00+01:00', title: 'fix: y', mine: false },
      { sha: 'ccc', at: '2026-03-02T08:45:00+01:00', title: 'Merge', mine: false },
    ],
    activity: [],
    pipelines: [
      { status: 'failed', jobs: [
        { name: 'lint', stage: 'test', status: 'failed', seconds: 12.5 },
        { name: 'notify', stage: 'post', status: 'skipped', seconds: 0 },
      ] },
      { status: 'success', jobs: [] },
    ],
    reactions: [{ name: 'tada', who: 'ann', whoName: 'Ann A' }],
  });
  assert.ok(!JSON.stringify(change).includes('@work.com'));
});

test('a team change counts comments from the MR and keeps no note text', () => {
  const notes = [note(false, null), note(true, 'reset approvals from @bob by pushing to the branch')];
  const change = toTeamChange(mr(), { notes, size: { add: 5, rem: 6, files: 1 } });
  assert.equal(change.comments, 2);
  assert.deepEqual(change.size, { add: 5, rem: 6, files: 1 });
  assert.deepEqual(change.activity.map(entry => [entry.kind, entry.who]), [['comment', 'ann'], ['reset', 'bob']]);
  assert.deepEqual(Object.keys(change).sort(), ['activity', 'author', 'branch', 'comments', 'created', 'id',
    'merged', 'repo', 'repo_path', 'size', 'title']);
});

test('reviewed: asked MRs and MRs known only from events, own MRs left out, text only on comments', () => {
  const asked = mr({ project_id: 8, iid: 5, author: user('ann', 'Ann A') });
  const ownMr = mr({ project_id: 9, iid: 1 });
  const events = [
    { action_name: 'approved', target_type: 'MergeRequest', project_id: 8, target_iid: 5,
      created_at: '2026-03-04T10:00:00Z' },
    { action_name: 'commented on', target_type: 'Note', project_id: 8, created_at: '2026-03-04T09:00:00Z',
      note: { noteable_type: 'MergeRequest', noteable_iid: 5, body: 'please rename' } },
    { action_name: 'commented on', target_type: 'DiffNote', project_id: 10, created_at: '2026-03-05T09:00:00Z',
      note: { noteable_type: 'MergeRequest', noteable_iid: 2, body: 'nit: a typo' } },
    { action_name: 'commented on', target_type: 'Note', project_id: 9, created_at: '2026-03-05T09:00:00Z',
      note: { noteable_type: 'MergeRequest', noteable_iid: 1, body: 'on my own MR' } },
    { action_name: 'commented on', target_type: 'Note', project_id: 8, created_at: '2026-03-05T09:00:00Z',
      note: { noteable_type: 'Issue', noteable_iid: 5, body: 'not a merge request' } },
    { action_name: 'pushed to', target_type: 'Project', project_id: 8, created_at: '2026-03-05T09:00:00Z' },
  ];
  assert.deepEqual(toReviewed(events, [asked, ownMr], new Set(['9!1'])), [
    { id: '8!5', author: user('ann', 'Ann A'), created: '2026-03-02T09:00:00Z', asked: true, actions: [
      { kind: 'approve', at: '2026-03-04T10:00:00Z' },
      { kind: 'comment', at: '2026-03-04T09:00:00Z', text: 'please rename' },
    ] },
    { id: '10!2', author: null, created: null, asked: false, actions: [
      { kind: 'comment', at: '2026-03-05T09:00:00Z', text: 'nit: a typo' },
    ] },
  ]);
});

test('diff: the patch is null only when GitLab left it out as too large', () => {
  const files = [
    { new_path: 'a.ts', diff: '+x\n', new_file: true, deleted_file: false, too_large: false },
    { new_path: 'big.json', diff: '', new_file: false, deleted_file: false, too_large: true },
    { new_path: 'logo.png', diff: '', new_file: false, deleted_file: true, too_large: false },
  ];
  assert.deepEqual(toDiff(files), [
    { path: 'a.ts', patch: '+x\n', added: true, deleted: false },
    { path: 'big.json', patch: null, added: false, deleted: false },
    { path: 'logo.png', patch: '', added: false, deleted: true },
  ]);
});

test('activity times are every event time, whatever the kind', () => {
  assert.deepEqual(activityTimes([{ created_at: 'a', action_name: 'pushed to' }, { created_at: 'b' }]), ['a', 'b']);
});

test('two projects with the same short name stay two repos by repo_path', () => {
  const first = mr({ project_id: 1, references: { full: 'group-a/my-repo!3' } });
  const second = mr({ project_id: 2, references: { full: 'group-b/sub/my-repo!3' } });
  const changes = [first, second].map(raw => toTeamChange(raw, { notes: [], size: { add: 0, rem: 0, files: 0 } }));
  assert.deepEqual(changes.map(change => change.repo), ['my-repo', 'my-repo']);
  assert.deepEqual(changes.map(change => change.repo_path), ['group-a/my-repo', 'group-b/sub/my-repo']);
});

test('a deleted user (null) becomes ghost, in notes, authors, reactions and review lists', () => {
  const ghost = { username: 'ghost', name: 'ghost' };
  const change = toChange(mr({ author: null }), {
    ...emptyDetails, notes: [note(false, 'hi', null), note(true, 'approved this merge request', null)],
    emoji: [{ name: 'tada', user: null }],
  });
  assert.deepEqual(change.author, ghost);
  assert.deepEqual(change.activity.map(entry => [entry.kind, entry.who, entry.name]),
    [['comment', 'ghost', 'ghost'], ['approve', 'ghost', 'ghost']]);
  assert.deepEqual(change.reactions, [{ name: 'tada', who: 'ghost', whoName: 'ghost' }]);
  assert.deepEqual(toReviewed([], [mr({ author: null })], new Set())[0].author, ghost);
});

/** Runs work with fetch answering from route(url) and returns the requested URLs. */
async function withSite(route, work) {
  const realFetch = globalThis.fetch;
  const realToken = process.env.GITLAB_TOKEN;
  process.env.GITLAB_TOKEN = 'fake-token-for-tests';
  const urls = [];
  globalThis.fetch = async url => {
    urls.push(url);
    return route(new URL(url));
  };
  try {
    await work();
  } finally {
    globalThis.fetch = realFetch;
    if (realToken === undefined) delete process.env.GITLAB_TOKEN; else process.env.GITLAB_TOKEN = realToken;
  }
  return urls;
}
const json = (body, headers = {}) => new Response(JSON.stringify(body), { status: 200, headers });

test('lists are read page by page until X-Next-Page is empty', async () => {
  let result;
  const urls = await withSite(({ pathname, searchParams }) => {
    if (pathname.endsWith('/merge_requests')) {
      return searchParams.get('page') === '1'
        ? json([mr({ iid: 1 })], { 'X-Next-Page': '2' }) : json([mr({ iid: 2 })], { 'X-Next-Page': '' });
    }
    return json([]);
  }, async () => { result = await fetchTeam(['ann']); });
  assert.deepEqual(result.changes.map(change => change.id), ['7!1', '7!2']);
  const listUrls = urls.filter(url => url.includes('/merge_requests?'));
  const listPages = listUrls.map(url => new URL(url).searchParams.get('page'));
  assert.deepEqual(listPages, ['1', '2']);
});

test('an MR whose diffs the token cannot see (404) is left out and counted; the run goes on', async () => {
  const commit = (id, author_email, parent_ids) =>
    ({ id, authored_date: '2026-03-02T08:00:00Z', title: id, author_email, parent_ids });
  const file = { new_path: 'a.ts', diff: '+x\n', new_file: false, deleted_file: false, too_large: false };
  const route = ({ pathname }) => {
    if (pathname.endsWith('/users/1/events')) return json([]);
    if (pathname.endsWith('/merge_requests')) return json([mr({ iid: 3 }), mr({ iid: 4 })]);
    if (pathname.endsWith('/merge_requests/3/commits')) {
      return json([commit('own', 'me@work.com', ['p']), commit('merge', 'me@work.com', ['p', 'q']),
        commit('theirs', 'ann@work.com', ['p'])]);
    }
    if (pathname.endsWith('/commits/own/diff')) return json([file]);
    if (pathname.endsWith('/merge_requests/3/diffs')) return json([{ new_path: 'a.js', diff: '+x\n-y\n-z' }]);
    if (pathname.endsWith('/merge_requests/4/diffs')) return new Response('{}', { status: 404 });
    return json([]);
  };
  const logged = [];
  const realLog = console.log;
  console.log = line => logged.push(line);
  let result;
  let urls;
  try {
    urls = await withSite(route, async () => { result = await fetchMine(); });
  } finally {
    console.log = realLog;
  }
  assert.deepEqual(result.authored.map(change => [change.id, change.size]), [['7!3', { add: 1, rem: 2, files: 1 }]]);
  assert.deepEqual(result.reviewed, []);
  // Only the runner's own commit is diffed: a merge commit or a colleague's commit would bring other people's code
  assert.deepEqual(urls.filter(url => url.includes('/repository/commits/')).map(url => new URL(url).pathname),
    ['/api/v4/projects/7/repository/commits/own/diff']);
  assert.deepEqual(result.diffs, { own: [{ path: 'a.ts', patch: '+x\n', added: false, deleted: false }] });
  assert.deepEqual(logged, ["Skipped 1 requests the token can't see (403 or 404)."]);
});
