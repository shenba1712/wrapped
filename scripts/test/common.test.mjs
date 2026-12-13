// common.mjs reads config.json from the current folder when it loads, so each test loads it
// from its own temp work folder. A fresh import per test (query string) gives a fresh SITE.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const COMMON_PATH = new URL('../common.mjs', import.meta.url).pathname;
const FAKE_TOKEN = 'fake-token-for-tests';
const startFolder = process.cwd();
const realFetch = globalThis.fetch;
const realEnv = { GITLAB_TOKEN: process.env.GITLAB_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN };
let importCount = 0;

const makeWorkFolder = (site, extraConfig = {}) => {
  const folder = mkdtempSync(join(tmpdir(), 'wrapped-test-'));
  writeFileSync(join(folder, 'config.json'), JSON.stringify({ year: 2026, until: '2026-12-13', site, ...extraConfig }));
  return folder;
};

async function loadCommon(site, extraConfig) {
  process.chdir(makeWorkFolder(site, extraConfig));
  return import(`${pathToFileURL(COMMON_PATH).href}?${importCount++}`);
}

/** Loads common.mjs in its own process, for cases where fail() exits. */
function runInChild(site, code) {
  return spawnSync(process.execPath, ['--input-type=module', '-e',
    `const common = await import(${JSON.stringify(pathToFileURL(COMMON_PATH).href)}); ${code}`], {
    cwd: makeWorkFolder(site),
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  });
}

/** Replaces fetch with a stub that answers from a list of responses and records the calls. */
function stubFetch(...responses) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return responses.shift() ?? new Response('{}', { status: 200 });
  };
  return calls;
}

beforeEach(() => {
  process.env.GITLAB_TOKEN = FAKE_TOKEN;
  process.env.GITHUB_TOKEN = FAKE_TOKEN;
});

afterEach(() => {
  process.chdir(startFolder);
  globalThis.fetch = realFetch;
  for (const [name, value] of Object.entries(realEnv)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

test('refuses a token for another origin', async () => {
  const { request } = await loadCommon({ type: 'gitlab', url: 'https://gitlab.com' });
  const calls = stubFetch();
  await assert.rejects(request('https://evil.example/x'));
  await assert.rejects(request('https://gitlab.com.evil.example/api/v4/user'));
  await assert.rejects(request('https://gitlab.com/api/v4evil'));
  await assert.rejects(request('https://gitlab.com/api/v4/../x'));
  await assert.rejects(request('http://gitlab.com/api/v4/user'));
  assert.equal(calls.length, 0);
});

test('refuses http', () => {
  const { status, stderr } = runInChild({ type: 'gitlab', url: 'http://gitlab.example' }, '');
  assert.equal(status, 1);
  assert.match(stderr, /https/);
});

test('refuses an unknown site type', () => {
  const { status, stderr } = runInChild({ type: 'bitbucket' }, '');
  assert.equal(status, 1);
  assert.match(stderr, /gitlab/);
  assert.match(stderr, /github/);
});

test('a missing token names the variable and the scope', () => {
  const gitlab = runInChild({ type: 'gitlab' }, `await common.request(common.SITE.api + '/user');`);
  assert.equal(gitlab.status, 1);
  assert.match(gitlab.stderr, /GITLAB_TOKEN/);
  assert.match(gitlab.stderr, /read_api/);
  const github = runInChild({ type: 'github' }, `await common.request(common.SITE.api + '/user');`);
  assert.equal(github.status, 1);
  assert.match(github.stderr, /GITHUB_TOKEN/);
});

test('SITE has the api and graphql addresses of each site', async () => {
  const urlsBySite = {
    'gitlab default': [{}, 'https://gitlab.com/api/v4', undefined],
    'gitlab self-hosted': [{ type: 'gitlab', url: 'https://git.example.com/' }, 'https://git.example.com/api/v4',
      undefined],
    'github default': [{ type: 'github' }, 'https://api.github.com', 'https://api.github.com/graphql'],
    'github with capitals': [{ type: 'github', url: 'https://GitHub.com/' }, 'https://api.github.com',
      'https://api.github.com/graphql'],
    'github enterprise': [{ type: 'github', url: 'https://ghe.example.com' }, 'https://ghe.example.com/api/v3',
      'https://ghe.example.com/api/graphql'],
  };
  for (const [name, [site, api, graphql]] of Object.entries(urlsBySite)) {
    const { SITE } = await loadCommon(site);
    assert.equal(SITE.api, api, name);
    assert.equal(SITE.graphql, graphql, name);
  }
});

test('GitLab sends PRIVATE-TOKEN, GitHub sends a bearer token', async () => {
  const gitlab = await loadCommon({ type: 'gitlab' });
  let calls = stubFetch();
  await gitlab.request(`${gitlab.SITE.api}/user`);
  assert.equal(calls[0].options.headers['PRIVATE-TOKEN'], FAKE_TOKEN);
  assert.equal(calls[0].options.headers.Authorization, undefined);

  const github = await loadCommon({ type: 'github' });
  calls = stubFetch();
  await github.request(github.SITE.graphql, { method: 'POST', body: { query: '{viewer{login}}' } });
  const { headers } = calls[0].options;
  assert.equal(headers.Authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(headers.Accept, 'application/vnd.github+json');
  assert.equal(headers['X-GitHub-Api-Version'], '2022-11-28');
  assert.equal(headers['PRIVATE-TOKEN'], undefined);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.body, '{"query":"{viewer{login}}"}');
});

test('rate limit is a wait, however many retries came before', async () => {
  const { waitMs } = await loadCommon({ type: 'github' });
  const resetInSeconds = Math.floor(Date.now() / 1000) + 30;
  const headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetInSeconds) };
  for (const status of [403, 429]) {
    const wait = waitMs(status, headers, 10); // attempt 10 is past the retry cap
    assert.ok(wait >= 29_000 && wait <= 31_000, `waited ${wait} ms`);
  }
});

test('retry-after wins', async () => {
  const { waitMs } = await loadCommon({ type: 'gitlab' });
  assert.equal(waitMs(429, { 'retry-after': '7' }, 0), 7000);
  assert.equal(waitMs(403, { 'retry-after': '7', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1' }, 0), 7000);
  assert.equal(waitMs(429, { 'retry-after': '7' }, 10), 7000); // also past the retry cap
});

test('a secondary rate limit (403 or 429 saying so, no other hint) waits 60 s, however many retries came before',
  async () => {
    const { waitMs } = await loadCommon({ type: 'github' });
    const body = 'You have exceeded a secondary rate limit. Please wait a few minutes.';
    for (const status of [403, 429]) assert.equal(waitMs(status, {}, 10, body), 60_000);
    assert.equal(waitMs(403, { 'x-ratelimit-remaining': '12' }, 0, body), 60_000);
    assert.equal(waitMs(403, { 'retry-after': '7' }, 0, body), 7000); // retry-after wins
    assert.equal(waitMs(403, {}, 0, 'Resource not accessible by personal access token'), null); // a denial
    assert.equal(waitMs(500, {}, 10, body), null); // only 403 and 429 carry it
  });

test('request waits 60 s on a 403 that names a secondary rate limit, then goes on', async () => {
  const { request, Denied, SITE } = await loadCommon({ type: 'github' });
  const waitedMs = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, ms) => { // record the wait, do not really wait
    waitedMs.push(ms);
    return realSetTimeout(callback, 0);
  };
  const realError = console.error;
  console.error = () => {};
  try {
    const calls = stubFetch(
      new Response('{"message":"You have exceeded a secondary rate limit."}', { status: 403 }),
      new Response('{"ok":true}', { status: 200 }),
    );
    assert.deepEqual((await request(`${SITE.api}/user`)).json, { ok: true });
    assert.equal(calls.length, 2);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    console.error = realError;
  }
  assert.deepEqual(waitedMs, [60_000]);

  stubFetch(new Response('{"message":"Resource not accessible"}', { status: 403 }));
  await assert.rejects(request(`${SITE.api}/user`),
    error => error instanceof Denied && /Resource not accessible/.test(error.message));
});

test('denied is final', async () => {
  const { waitMs } = await loadCommon({ type: 'gitlab' });
  assert.equal(waitMs(404, {}, 0), null);
  assert.equal(waitMs(403, {}, 0), null);
  assert.equal(waitMs(403, { 'x-ratelimit-remaining': '12' }, 0), null);
});

test('429 and 5xx back off for 4 retries, then give up', async () => {
  const { waitMs } = await loadCommon({ type: 'gitlab' });
  for (const status of [429, 500, 502, 503, 504]) {
    assert.deepEqual([0, 1, 2, 3, 4].map(attempt => waitMs(status, {}, attempt)), [2000, 4000, 8000, 16000, null]);
  }
  assert.equal(waitMs(400, {}, 0), null);
});

test('a wait over 60 seconds prints one line with the time, nothing else', async () => {
  const { request, SITE } = await loadCommon({ type: 'github' });
  const lines = [];
  const realError = console.error;
  const realSetTimeout = globalThis.setTimeout;
  console.error = line => lines.push(line);
  globalThis.setTimeout = callback => realSetTimeout(callback, 0); // do not really wait
  try {
    stubFetch(
      new Response('{}', { status: 403, headers: { 'retry-after': '61', 'x-secret-header': 'hidden-value' } }),
      new Response('{}', { status: 403, headers: { 'retry-after': '5' } }),
      new Response('{}', { status: 200 }),
    );
    await request(`${SITE.api}/user?secret=query`);
  } finally {
    console.error = realError;
    globalThis.setTimeout = realSetTimeout;
  }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /61 s/);
  assert.doesNotMatch(lines[0], /secret|hidden|fake-token|user/);
});

test('request answers json and lowercase headers, and throws Denied on 404', async () => {
  const { request, Denied, SITE } = await loadCommon({ type: 'gitlab' });
  stubFetch(new Response('{"id":1}', { status: 200, headers: { 'X-Next-Page': '2' } }));
  const answer = await request(`${SITE.api}/user`);
  assert.deepEqual(answer.json, { id: 1 });
  assert.equal(answer.headers['x-next-page'], '2');

  stubFetch(new Response('{}', { status: 404 }));
  await assert.rejects(request(`${SITE.api}/projects/1`), Denied);

  stubFetch(new Response('{"message":{"base":["Project not found"]}}', { status: 404 }));
  await assert.rejects(request(`${SITE.api}/projects/1`),
    error => error instanceof Denied && /Project not found/.test(error.message));

  stubFetch(new Response('{}', { status: 400 }));
  await assert.rejects(request(`${SITE.api}/projects/1`), /400.*\/api\/v4\/projects\/1/);
});

test('a redirect is not followed, so the token stays on the site', async () => {
  const { request, SITE } = await loadCommon({ type: 'gitlab' });
  const calls = stubFetch(new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }));
  await assert.rejects(request(`${SITE.api}/user`), /302/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.redirect, 'manual');
});

test('saved files are private', async () => {
  const { save } = await loadCommon({ type: 'gitlab' });
  save('t', {});
  assert.equal(statSync('data/t.json').mode & 0o777, 0o600);
  assert.equal(statSync('data').mode & 0o777, 0o700);
});

test('stats files are private too', async () => {
  const { writeStats } = await loadCommon({ type: 'gitlab' });
  writeStats('stats_t.json', {});
  assert.equal(statSync('stats_t.json').mode & 0o777, 0o600);
});

test('isReview and teamOf read shared-shape fields', async () => {
  const { isReview, teamOf } = await loadCommon({ type: 'gitlab' }, {
    bots: ['ci_user'],
    teams: [{ id: 'alpha', projects: ['ABC'], members: ['ann'] }, { id: 'beta', projects: ['XYZ'], members: ['bob'] }],
    home_by_username: { cy: 'beta' },
  });
  assert.equal(isReview({ who: 'bob', kind: 'comment' }, 'ann'), true);
  assert.equal(isReview({ who: 'bob', kind: 'request_changes' }, 'ann'), true);
  assert.equal(isReview({ who: 'ann', kind: 'comment' }, 'ann'), false); // the author
  assert.equal(isReview({ who: 'ci_user', kind: 'approve' }, 'ann'), false); // a bot
  assert.equal(isReview({ who: 'bob', kind: 'push' }, 'ann'), false);
  assert.equal(isReview({ who: 'bob', kind: 'reset' }, 'ann'), false);

  const change = (title, branch, username) => ({ title, branch, author: { username } });
  assert.equal(teamOf(change('XYZ-7 a thing', 'x', 'ann')), 'beta'); // ticket in the title
  assert.equal(teamOf(change('a thing', 'feature/XYZ-7', 'ann')), 'beta'); // ticket in the branch
  assert.equal(teamOf(change('a thing', 'x', 'cy')), 'beta'); // home team from the config
  assert.equal(teamOf(change('a thing', null, 'ann')), 'alpha'); // the author's only team
  assert.equal(teamOf(change('a thing', 'x', 'dee')), null);
});
