# Wrapped on GitLab and GitHub Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One set of stats scripts for GitLab and GitHub, with one small adapter per site.

**Architecture:** Each adapter fetches its site's API and translates it, with pure functions, into one shared data shape. `fetch.mjs` picks the adapter from config. The stats scripts read only the shared shape.

**Tech Stack:** Node 24+, plain ESM `.mjs`, no packages. Tests use `node:test` and `node:assert/strict`.

**Spec:** `docs/superpowers/specs/2026-12-13-gitlab-and-github-design.md`

## Global Constraints

- No packages. Node 24 or newer.
- The folder is not a git repo: no commit steps. The user commits when asked.
- Node prefix for every command: `export NVM_DIR=$HOME/.nvm; . "$NVM_DIR/nvm.sh" >/dev/null; nvm use 24 >/dev/null 2>&1;`
- Frozen GitLab data from an earlier run (config.json, data/, stats_*.json). Never edit it; copy it.
- Tokens only from `GITLAB_TOKEN` or `GITHUB_TOKEN`. Never printed. For GitHub test runs: `GITHUB_TOKEN=$(security find-generic-password -s wrapped-github -w)`.
- Saved data: the shared shape only. Files 0600, folders 0700.
- Lines at most 120 characters. Names say what they hold and what they're keyed by.

## Review Focus

1. GitHub answers 403 with `x-ratelimit-remaining: 0`: the run waits for the reset, it does not skip the repo as denied.
2. A GitHub search with more than 1,000 results: split by month; the fetched count must equal GitHub's `issueCount`, or the run stops.
3. A PR with more than 100 files or commits: paged, so size and commits are complete.
4. A deleted GitHub user (author null): shown as `ghost`, no crash.
5. A runner with no reviews or no PRs: stats fields are null or 0, no crash.

---

### Task 1: HTTP core and file safety in common.mjs

**Files:**
- Modify: `scripts/common.mjs` (replace `get`, `getAll`, `save`; drop `API`)
- Create: `scripts/test/common.test.mjs`

**Interfaces:**
- Produces:
  - `SITE`: `{type, url, api, graphql}` from config `site` (default `{type: 'gitlab', url: 'https://gitlab.com'}`); GitHub: api `https://api.github.com`, graphql `https://api.github.com/graphql`, Enterprise `${url}/api/v3`, `${url}/api/graphql`; GitLab api `${url}/api/v4`.
  - `request(url, {method = 'GET', body, headers}) -> {json, headers}`: adds the token only when `url` starts with `SITE.api` or equals `SITE.graphql`; throws `Denied` on 403/404 (except rate limit); retries network errors, 429, 5xx.
  - `waitMs(status, headers, attempt) -> number | null`: null means do not retry.
  - `save(name, data)`: writes `data/<name>.json` with mode 0o600, folder 0o700.

- [ ] **Step 1: Write the failing tests** in `scripts/test/common.test.mjs`:
  - `refuses a token for another origin`: `request('https://evil.example/x')` with a token set throws before any network call.
  - `refuses http`: config url `http://gitlab.example` makes loading `SITE` fail.
  - `rate limit is a wait`: `waitMs(403, {'x-ratelimit-remaining': '0', 'x-ratelimit-reset': <now+30s>}, 0)` is between 29,000 and 31,000.
  - `retry-after wins`: `waitMs(429, {'retry-after': '7'}, 0) === 7000`.
  - `denied is final`: `waitMs(404, {}, 0) === null`.
  - `saved files are private`: after `save('t', {})`, the file mode is 0o600.
- [ ] **Step 2: Run** `node --test scripts/test/` in a temp work folder. Expected: FAIL.
- [ ] **Step 3: Implement** in `scripts/common.mjs`. Tests load config from a temp folder.
- [ ] **Step 4: Run** the same command. Expected: PASS.

### Task 2: GitLab adapter, pure translate

**Files:**
- Create: `scripts/sites/gitlab.mjs`
- Create: `scratchpad/migrate_run2.mjs` (one-off, outside the repo)

**Interfaces:**
- Produces (pure, no network):
  - `toChange(mr, {notes, commits, pipelines, jobsByPipeline, emoji, size}, isMine) -> Change`
  - `toTeamChange(mr, {notes, size}) -> TeamChange`
  - `toReviewed(events, reviewerMrs, ownIds) -> Reviewed[]`
  - `toDiff(files) -> [{path, patch, added, deleted}]`
  - `activityTimes(events) -> string[]`
- Shapes exactly as in the spec's "Shared shape" section. Change `id` keeps `${project_id}!${iid}`; `repo` is today's `proj(mr)`.

- [ ] **Step 1: Write `migrate_run2.mjs`**: reads run2's raw files and writes `run3/data/mine.json` and `run3/data/team.json` with the functions above; copies config, jira and calendar files.
- [ ] **Step 2: Check the translation**: commits with `mine` across authored, deduped by sha and in window: 319. Reviewed entries with actions: 33. Authored: 74. Team changes: the count of team MRs with details today.
- [ ] **Step 3: Check data minimization**: `grep -c '@' run3/data/mine.json` finds only the runner's own comment text; no `author_email` key anywhere.

### Task 3: Stats on the shared shape

**Files:**
- Modify: `scripts/stats_me.mjs`, `scripts/stats_team.mjs`, `scripts/scan_agents.mjs:76`, `scripts/common.mjs` (remove `proj`, `key`, `mine`, `ownCommits`, `resetUsernames`, `fetchMrSize`, `WINDOW`; `isReview` and `teamOf` take shared-shape fields)

**Interfaces:**
- Consumes: `data/mine.json`, `data/team.json` (Task 2).

- [ ] **Step 1: Run** all 5 stats scripts in run3. Expected: each `stats_*.json` is byte-identical to run2's. Any difference is a bug in Task 2 or 3, never a reason to change the expected file.
- [ ] **Step 2: Run** them a second time. Expected: identical to the first.
- [ ] **Step 3: Empty runner**: a temp folder with `mine.json` holding empty lists. Expected: all scripts exit 0, counts 0, medians null.

### Task 4: GitLab fetch and fetch.mjs

**Files:**
- Modify: `scripts/sites/gitlab.mjs` (add `fetchMine()`, `fetchTeam(usernames)`)
- Create: `scripts/fetch.mjs`
- Delete: `scripts/fetch_me.mjs`, `scripts/fetch_team.mjs`

**Interfaces:**
- Produces: every adapter exports `fetchMine() -> {authored, reviewed, activity_times, diffs}` and `fetchTeam(usernames) -> {changes}`. `fetch.mjs me|team` validates `SITE.type`, imports `./sites/${SITE.type}.mjs`, saves `mine` or `team`.

- [ ] **Step 1: Live run** in a fresh copy of run2's config: `node fetch.mjs me`, `node fetch.mjs team`, then all stats.
- [ ] **Step 2: Compare** with run2's stats. Expected: identical. Any difference is explained by data that changed on GitLab since, shown with the item.
- [ ] **Step 3: Time** both fetches; report seconds.

### Task 5: GitHub adapter

**Files:**
- Create: `scripts/sites/github.mjs`
- Create: `scripts/test/github.test.mjs` with fixtures saved from a real answer of Task 6 (trimmed to 2 PRs)

**Interfaces:**
- Same exports as Task 4, plus pure `toChange(pr, me)`, `toTeamChange(pr)`, `toDiff(files)`.
- Mapping (from the spec's "Where the sites differ"):
  - Review state APPROVED → `approve`, CHANGES_REQUESTED → `request_changes`, COMMENTED and issue comments → `comment`, REVIEW_DISMISSED_EVENT → `reset` (who = the dismissed review's author), each PullRequestCommit after `createdAt` → `push` with count 1.
  - Check run conclusion: SUCCESS → success; FAILURE, TIMED_OUT, STARTUP_FAILURE → failed; CANCELLED → canceled; SKIPPED, NEUTRAL → skipped; ACTION_REQUIRED → manual; none → running. A pipeline is a check suite with a workflow run; job stage = workflow name.
  - Reactions: THUMBS_UP thumbsup, THUMBS_DOWN thumbsdown, LAUGH laughing, HOORAY tada, CONFUSED confused, HEART heart, ROCKET rocket, EYES eyes.
  - `mine` commit: author login equals the runner and parents < 2.
  - `asked`: a REVIEW_REQUESTED_EVENT naming the runner.
  - Null author → `{username: 'ghost', name: 'ghost'}`.
- [ ] **Step 1: Write the tests**: `toChange` on the fixture gives the expected kinds, counts, size without lockfiles, pipeline statuses; a null author gives ghost; a fixture with `files.pageInfo.hasNextPage` makes the fetch page on (checked by a fake `request`); a search whose fetched count differs from `issueCount` stops the run with a message naming the query.
- [ ] **Step 2: Implement**, run tests. Expected: PASS.

### Task 6: Live GitHub runs

- [ ] **Step 1: Pick the public project**: active in 2026, 4 to 8 people with 10+ merged PRs, GitHub Actions, reviews. Report the pick and why.
- [ ] **Step 2: Team mode** on its maintainers in `scratchpad/gh_public/`: fetch, stats_team. Check 10 numbers by hand against github.com. Report GraphQL points used and seconds.
- [ ] **Step 3: Personal mode** on your own account in `scratchpad/gh_me/`: fetch, stats_me, scan_agents not needed. Check every number by hand (5 PRs).
- [ ] **Step 4: Delete** `scratchpad/gh_public/` after the report.

### Task 7: Skill, docs and final review

**Files:**
- Modify: `SKILL.md` (site config, both tokens, MR or PR wording, fetch.mjs commands, GitHub limits in the footer rule)

- [ ] **Step 1: Update SKILL.md**. Walk each step in order: does each input exist yet?
- [ ] **Step 2: Fresh review** (Opus, high), one agent, all lenses: correctness, security, performance, overkill, the spec.
- [ ] **Step 3: Fix** every finding in scope, then rerun Tasks 3, 4 and 6's checks and the tests. Report each with its numbers.
