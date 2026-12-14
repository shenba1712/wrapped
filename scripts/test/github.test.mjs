// The GitHub adapter: translate functions on a GraphQL answer, and the fetch with a stubbed fetch.
// common.mjs (imported by the adapter) reads config.json from the current folder, so load it from a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MERGED_PR, OPEN_PR, searchAnswer } from './github.fixture.mjs';

const folder = mkdtempSync(join(tmpdir(), 'wrapped-github-test-'));
writeFileSync(join(folder, 'config.json'), JSON.stringify({
  year: 2026, until: '2026-12-13', site: { type: 'github' }, me: { username: 'me' },
}));
process.chdir(folder);
const { toChange, toReviewed, toDiff, activityTimes, unlinkedCommitEmails, fetchMine } =
  await import('../sites/github.mjs');
const { isBot } = await import('../common.mjs');

const GHOST = { username: 'ghost', name: 'ghost' };

// Each inline review comment is a comment, like a GitLab diff note; a review body is one more when not empty
test('a PR becomes a change: kinds, pushes, size without lockfiles, pipelines, reactions, own commits', () => {
  const change = toChange(MERGED_PR);
  assert.deepEqual(change, {
    id: 'octo-org/widgets#12', repo: 'widgets', repo_path: 'octo-org/widgets', title: 'feat(ABC-1): widgets',
    branch: 'ABC-1-widgets', author: { username: 'me', name: 'Me Myself' }, created: '2026-03-02T09:00:00Z',
    merged: '2026-03-03T09:00:00Z', number: 12, state: 'merged', size: { add: 11, rem: 2, files: 2 },
    commits: [
      { sha: 'own1', at: '2026-03-02T08:00:00Z', title: 'commit own1', mine: true },
      { sha: 'merge1', at: '2026-03-02T10:00:00Z', title: 'commit merge1', mine: false },
      { sha: 'ann1', at: '2026-03-02T11:00:00Z', title: 'commit ann1', mine: false },
    ],
    activity: [
      { who: 'bob', name: 'bob name', at: '2026-03-02T12:00:00Z', kind: 'approve' },
      { who: 'bob', name: 'bob name', at: '2026-03-02T12:00:00Z', kind: 'comment' },
      { who: 'cy', name: 'cy name', at: '2026-03-02T12:30:00Z', kind: 'request_changes' },
      { who: 'cy', name: 'cy name', at: '2026-03-02T12:30:00Z', kind: 'comment' },
      { who: 'bob', name: 'bob name', at: '2026-03-02T13:00:00Z', kind: 'comment' },
      { who: 'bob', name: 'bob name', at: '2026-03-02T13:00:00Z', kind: 'comment' },
      { who: 'bob', name: 'bob name', at: '2026-03-02T13:00:00Z', kind: 'comment' },
      { who: 'ann', name: 'Ann A', at: '2026-03-02T14:00:00Z', kind: 'comment' },
      { who: 'dan', name: 'dan name', at: '2026-03-02T15:00:00Z', kind: 'approve' },
      { who: 'dan', name: 'dan name', at: '2026-03-02T16:00:00Z', kind: 'reset' },
      { who: 'me', name: 'me', at: '2026-03-02T10:00:00Z', kind: 'push' },
      { who: 'ann', name: 'ann', at: '2026-03-02T11:00:00Z', kind: 'push' },
    ],
    pipelines: [
      { status: 'failed', jobs: [
        { name: 'lint', stage: 'CI', status: 'failed', seconds: 60 },
        { name: 'test', stage: 'CI', status: 'success', seconds: 300 },
      ] },
      { status: 'canceled', jobs: [
        { name: 'build', stage: 'Deploy', status: 'failed', seconds: 1800 },
        { name: 'ship', stage: 'Deploy', status: 'running', seconds: 0 },
      ] },
    ],
    reactions: [{ name: 'thumbsup', who: 'ann', whoName: 'Ann A' }, { name: 'tada', who: 'bob', whoName: 'bob' }],
  });
  assert.ok(!JSON.stringify(change).includes('@work.com'));

  const open = toChange(OPEN_PR);
  assert.deepEqual([open.state, open.merged, open.size], ['open', null, { add: 0, rem: 0, files: 1 }]);
  assert.deepEqual(open.pipelines, [{ status: 'running', jobs: [] }]);
  assert.equal(open.commits[0].mine, true, 'logins ignore case');
});

test('people: null is ghost, a bot keeps "[bot]" and counts as a bot', () => {
  const pr = structuredClone(MERGED_PR);
  pr.author = null;
  pr.timelineItems.nodes[0].author = null;
  pr.timelineItems.nodes[5].review.author = null;
  pr.reactions.nodes[0].user = null;
  pr.commits.nodes[2].commit.author.user = null;
  pr.timelineItems.nodes[2].author = { __typename: 'Bot', login: 'dependabot' };
  const change = toChange(pr);
  assert.deepEqual(change.author, GHOST);
  const people = entry => [entry.kind, entry.who, entry.name];
  assert.deepEqual(change.activity.filter(entry => entry.who === 'ghost').map(people),
    [['approve', 'ghost', 'ghost'], ['comment', 'ghost', 'ghost'], ['reset', 'ghost', 'ghost'],
      ['push', 'ghost', 'ghost']]);
  assert.deepEqual(change.reactions[0], { name: 'thumbsup', who: 'ghost', whoName: 'ghost' });
  const botEntry = change.activity.find(entry => entry.at === '2026-03-02T13:00:00Z');
  assert.equal(botEntry.who, 'dependabot[bot]');
  assert.ok(isBot(botEntry.who));
  assert.deepEqual(toReviewed([{ ...reviewedPr(), author: null }])[0].author, GHOST);
});

/** A colleague's PR as the REVIEWED search reads it. */
function reviewedPr() {
  const comment = (login, at, body) =>
    ({ __typename: 'IssueComment', createdAt: at, body, author: { __typename: 'User', login, name: null } });
  const review = (state, login, at, body, inlineBodies = []) => ({
    __typename: 'PullRequestReview', id: `R_${at}`, state, submittedAt: at, body, author: { login },
    comments: { pageInfo: { hasNextPage: false }, nodes: inlineBodies.map(inlineBody => ({ body: inlineBody })) },
  });
  return {
    id: 'PR_ann', number: 9, createdAt: '2026-05-01T09:00:00Z',
    author: { __typename: 'User', login: 'ann', name: 'Ann A' },
    repository: { nameWithOwner: 'octo-org/api' },
    timelineItems: { pageInfo: { hasNextPage: false }, nodes: [
      { __typename: 'ReviewRequestedEvent', requestedReviewer: { login: 'Me' } },
      review('COMMENTED', 'me', '2026-05-01T10:00:00Z', '', ['nit: rename?', 'why not a map?']),
      review('APPROVED', 'me', '2026-05-01T11:00:00Z', 'lgtm'),
      comment('me', '2026-05-01T12:00:00Z', null),
      comment('bob', '2026-05-01T13:00:00Z', 'a colleague secret'),
      review('COMMENTED', 'bob', '2026-05-01T13:30:00Z', '', ['a colleague inline secret']),
      review('PENDING', 'me', null, 'an unsent draft', ['an unsent inline draft']),
    ] },
  };
}

test('reviewed: asked from a review request naming the runner; only the runner\'s actions, text on comments', () => {
  const reviewed = toReviewed([reviewedPr()]);
  assert.deepEqual(reviewed, [{
    id: 'octo-org/api#9', author: { username: 'ann', name: 'Ann A' }, created: '2026-05-01T09:00:00Z', asked: true,
    actions: [
      { kind: 'comment', at: '2026-05-01T10:00:00Z', text: 'nit: rename?' },
      { kind: 'comment', at: '2026-05-01T10:00:00Z', text: 'why not a map?' },
      { kind: 'approve', at: '2026-05-01T11:00:00Z' },
      { kind: 'comment', at: '2026-05-01T11:00:00Z', text: 'lgtm' },
      { kind: 'comment', at: '2026-05-01T12:00:00Z', text: '' },
    ],
  }]);
  assert.ok(!/secret|draft/.test(JSON.stringify(reviewed)));
  const notAsked = reviewedPr();
  notAsked.timelineItems.nodes[0].requestedReviewer = { login: 'bob' };
  assert.equal(toReviewed([notAsked])[0].asked, false);

  // Active days: own PRs, own non-merge commits, own comments on own PRs, review actions
  const authored = [toChange(MERGED_PR)];
  authored[0].activity.push({ who: 'me', name: 'Me', at: '2026-03-04T08:00:00Z', kind: 'comment' });
  assert.deepEqual(activityTimes(authored, reviewed), ['2026-03-02T09:00:00Z', '2026-03-02T08:00:00Z',
    '2026-03-04T08:00:00Z', '2026-05-01T10:00:00Z', '2026-05-01T10:00:00Z', '2026-05-01T11:00:00Z',
    '2026-05-01T11:00:00Z', '2026-05-01T12:00:00Z']);
});

test('diff: no patch with lines is too large (null), no patch without lines is binary or empty (\'\')', () => {
  assert.deepEqual(toDiff([
    { filename: 'a.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+x' },
    { filename: 'big.json', status: 'modified', additions: 9000, deletions: 3 },
    { filename: 'logo.png', status: 'removed', additions: 0, deletions: 0 },
  ]), [
    { path: 'a.ts', patch: '@@ -0,0 +1 @@\n+x', added: true, deleted: false },
    { path: 'big.json', patch: null, added: false, deleted: false },
    { path: 'logo.png', patch: '', added: false, deleted: true },
  ]);
});

// Fetching, with fetch answering from a route
const json = (body, headers = {}) => new Response(JSON.stringify(body), { status: 200, headers });
const EMPTY_SEARCH = searchAnswer([]);
const JANUARY = 'created:2025-12-31..2026-01-31';

/** Runs work with fetch answering route(url, graphql body or null) and returns the calls as [url, body]. */
async function withSite(route, work) {
  const realFetch = globalThis.fetch;
  const realToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'fake-token-for-tests';
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push([url, body]);
    return route(new URL(url), body);
  };
  try {
    await work();
  } finally {
    globalThis.fetch = realFetch;
    if (realToken === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = realToken;
  }
  return calls;
}

/** Runs work where fail() would end the process; returns what it printed before stopping. */
async function stoppedRun(work) {
  const realExit = process.exit;
  const realError = console.error;
  const printed = [];
  process.exit = code => { throw new Error(`exit ${code}`); };
  console.error = line => printed.push(line);
  try {
    await assert.rejects(work, /exit 1/);
  } finally {
    process.exit = realExit;
    console.error = realError;
  }
  return printed;
}

const lastPageOf = nodes => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

test('a PR or review with more than one page: the fetch asks for the next pages and counts them all', async () => {
  const pr = structuredClone(MERGED_PR);
  pr.files.pageInfo = { hasNextPage: true, endCursor: 'FILES_1' };
  pr.timelineItems.nodes[2].comments.pageInfo = { hasNextPage: true, endCursor: 'REVIEW_COMMENTS_1' };
  const nextPageById = {
    PR_merged: { files: lastPageOf([{ path: 'src/b.ts', additions: 4, deletions: 1 }]) },
    R_bob2: { comments: lastPageOf([{ body: 'one more' }]) },
  };
  let result;
  const calls = await withSite((url, body) => {
    if (url.pathname.startsWith('/repos/')) return json({ files: [] });
    if (body.variables.id) return json({ data: { node: nextPageById[body.variables.id] } });
    return json(body.variables.searchText.includes(JANUARY) ? searchAnswer([pr]) : EMPTY_SEARCH);
  }, async () => { result = await fetchMine(); });
  const pageCalls = calls.filter(([, body]) => body?.variables.id);
  assert.deepEqual(pageCalls.map(([, body]) => body.variables),
    [{ id: 'PR_merged', after: 'FILES_1' }, { id: 'R_bob2', after: 'REVIEW_COMMENTS_1' }]);
  assert.match(pageCalls[0][1].query, /files\(first: 100, after: \$after\)/);
  const commentsOf = change => change.activity.filter(entry => entry.kind === 'comment').length;
  assert.deepEqual(result.authored.map(change => [change.size, commentsOf(change)]),
    [[{ add: 15, rem: 3, files: 3 }, 7]]);
});

test('a search stops the run when it returns fewer PRs than it counts, or answers with errors', async () => {
  // Every search answers alike, so no concurrent search goes on after the stop
  const short = await stoppedRun(() => withSite(() => json(searchAnswer([MERGED_PR], 1001)), () => fetchMine()));
  assert.match(short.join('\n'),
    /search "is:pr author:me created:2025-12-31\.\.2026-01-31 sort:created-asc" counts 1001.*more than 1,000 results/);

  const failed = await stoppedRun(() => withSite(() => json({ data: null, errors: [{ message: 'Bad query' }] }),
    () => fetchMine()));
  assert.match(failed.join('\n'), /Bad query/);

  // A denial that names no path can't be tied to a PR, so it stops the run too
  const unplaced = await stoppedRun(() => withSite(() => json({ data: null, errors: [
    { type: 'FORBIDDEN', message: 'SSO required' }] }), () => fetchMine()));
  assert.match(unplaced.join('\n'), /SSO required/);

  // A denial of the whole search, not of one PR in it, stops the run too
  const wholeSearch = await stoppedRun(() => withSite(() => json({ data: { search: null }, errors: [
    { type: 'FORBIDDEN', path: ['search'], message: 'search not allowed' }] }), () => fetchMine()));
  assert.match(wholeSearch.join('\n'), /search not allowed/);

  // A 403 on the search call itself (outside orSkip) stops the run with the site's message, not a stack trace
  const refused = await stoppedRun(() => withSite(() => new Response('{"message":"Resource not accessible"}',
    { status: 403 }), () => fetchMine()));
  assert.match(refused.join('\n'), /search "is:pr author:me .*refused.*Resource not accessible/);

  // Under 1,000 results the cap is not the cause, so the message does not blame it
  const changing = await stoppedRun(() => withSite(() => json(searchAnswer([MERGED_PR], 3)), () => fetchMine()));
  assert.match(changing.join('\n'), /counts 3 PRs but returned 1\. Results changed while paging; run again\./);
  assert.doesNotMatch(changing.join('\n'), /1,000/);
});

test('PRs GitHub denies (FORBIDDEN or NOT_FOUND, such as an org with SSO) are skipped and counted', async () => {
  const paged = structuredClone(MERGED_PR);
  paged.files.pageInfo = { hasNextPage: true, endCursor: 'FILES_1' };
  const fine = { ...structuredClone(MERGED_PR), id: 'PR_fine', number: 13 };
  // GitHub sets a denied search result to null and puts the error at its position
  const firstPage = searchAnswer([paged, null, fine]);
  firstPage.errors = [{ type: 'FORBIDDEN', path: ['search', 'nodes', 1], message: 'SAML enforcement' }];
  const logged = [];
  const realLog = console.log;
  console.log = line => logged.push(line);
  let result;
  try {
    await withSite((url, body) => {
      if (url.pathname.startsWith('/repos/')) return json({ files: [] });
      if (body.variables.id) {
        return json({ data: { node: null }, errors: [{ type: 'NOT_FOUND', path: ['node'], message: 'gone' }] });
      }
      return json(body.variables.searchText.includes(JANUARY) ? firstPage : EMPTY_SEARCH);
    }, async () => { result = await fetchMine(); });
  } finally {
    console.log = realLog;
  }
  assert.deepEqual(result.authored.map(change => change.id), ['octo-org/widgets#13']);
  assert.deepEqual(logged, ["Skipped 2 PRs or commit diffs the token can't see (403, 404, FORBIDDEN or NOT_FOUND)."]);
});

test('a spent GraphQL rate limit (200 with errors, no quota left) is a wait, then the run goes on', async () => {
  let calls = 0;
  let result;
  const waitedMs = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, ms) => { // record the wait, do not really wait
    waitedMs.push(ms);
    return realSetTimeout(callback, 0);
  };
  try {
    await withSite(() => (calls++ === 0
      ? json({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] },
        { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 30) })
      : json(EMPTY_SEARCH)), async () => { result = await fetchMine(); });
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.equal(waitedMs.length, 1);
  assert.ok(waitedMs[0] > 25_000 && waitedMs[0] <= 31_000, `waited ${waitedMs[0]} ms`);
  assert.deepEqual(result, { authored: [], reviewed: [], activity_times: [], diffs: {} });
});

test('own fetch: pages commits and check runs, and a diff over its REST pages; diffs only of own non-merge commits',
  async () => {
    const pr = structuredClone(MERGED_PR);
    pr.commits.pageInfo = { hasNextPage: true, endCursor: 'COMMITS_1' };
    const suite = pr.commits.nodes[0].commit.checkSuites.nodes[0];
    suite.checkRuns.pageInfo = { hasNextPage: true, endCursor: 'RUNS_1' };
    const lateCommit = {
      commit: {
        id: 'C_late', oid: 'own3', authoredDate: '2026-03-05T08:00:00Z', committedDate: '2026-03-05T08:00:00Z',
        messageHeadline: 'commit own3', parents: { totalCount: 1 },
        author: { user: { __typename: 'User', login: 'me', name: null } }, checkSuites: lastPageOf([]),
      },
    };
    const nextPageById = {
      PR_merged: { commits: lastPageOf([lateCommit]) },
      CS_ci: { checkRuns: lastPageOf([
        { name: 'e2e', conclusion: 'SUCCESS', startedAt: '2026-03-02T08:07:00Z', completedAt: '2026-03-02T08:09:00Z' },
      ]) },
    };
    const file = name => ({ filename: name, status: 'modified', additions: 1, deletions: 0, patch: '+x' });
    let result;
    const calls = await withSite((url, body) => {
      if (url.pathname.endsWith('/commits/own1')) { // two REST pages, linked like GitHub does
        return url.searchParams.get('page') === '1'
          ? json({ files: [file('a.ts')] }, { link: '<https://api.github.com/next>; rel="next"' })
          : json({ files: [file('b.ts')] });
      }
      if (url.pathname.startsWith('/repos/')) return json({ files: [file('a.ts')] });
      if (body.variables.id) return json({ data: { node: nextPageById[body.variables.id] } });
      const isJanuary = body.variables.searchText.includes('author:me created:2025-12-31');
      return json(isJanuary ? searchAnswer([pr, OPEN_PR]) : EMPTY_SEARCH);
    }, async () => { result = await fetchMine(); });
    assert.deepEqual(calls.map(([url]) => new URL(url)).filter(url => url.pathname.startsWith('/repos/'))
      .map(url => url.pathname + url.search).sort(), [
      '/repos/octo-org/tools/commits/own2?per_page=100&page=1',
      '/repos/octo-org/widgets/commits/own1?per_page=100&page=1',
      '/repos/octo-org/widgets/commits/own1?per_page=100&page=2',
      '/repos/octo-org/widgets/commits/own3?per_page=100&page=1',
    ]);
    assert.deepEqual(Object.keys(result.diffs).sort(), ['own1', 'own2', 'own3']);
    assert.deepEqual(result.diffs.own1.map(diff => diff.path), ['a.ts', 'b.ts']);
    assert.deepEqual(result.authored.map(change => change.id), ['octo-org/widgets#12', 'octo-org/tools#5']);
    const [merged] = result.authored;
    assert.deepEqual(merged.commits.map(commit => commit.sha), ['own1', 'merge1', 'ann1', 'own3']);
    assert.deepEqual(merged.pipelines[0].jobs.map(job => job.name), ['lint', 'test', 'e2e']);
  });

test('commit emails on own PRs that GitHub links to no account are listed, most commits first; merges skipped', () => {
  const commit = (email, login, parents = 1) => ({ commit: { parents: { totalCount: parents }, author: { email, user: login ? { login } : null } } });
  const pr = (...commits) => ({ commits: { nodes: commits } });
  const prs = [
    pr(commit('me@work.com', 'me'), commit('Me@Home.com', null), commit('old@box.com', null, 2)),
    pr(commit('me@home.com', null), commit('ann@laptop.com', null)),
  ];
  assert.deepEqual(unlinkedCommitEmails(prs), [['me@home.com', 2], ['ann@laptop.com', 1]]);
});
