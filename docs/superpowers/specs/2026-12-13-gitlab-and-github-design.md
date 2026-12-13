# Wrapped on GitLab and GitHub: design

Approved in chat on 2026-12-13 (option 3, "one shared data shape").

## Why

Anyone, inside the company or outside, can run Wrapped on their own GitLab (gitlab.com or self-hosted) or GitHub account.

## Goals

- One set of stats scripts and pages for both sites.
- Site-specific code is small and lives in one file per site.
- The GitLab numbers stay exactly as they are today.

## Non-goals

- Bitbucket, Azure DevOps and other sites.
- Mixing two sites in one run.
- New stats.

## Anti-goals

- Two copies of the scripts.
- GitHub data dressed up as GitLab objects.
- Storing more personal data than the stats read.

## Approaches

| Option | Verdict |
|---|---|
| 1. Two copies of the scripts | Ruled out by the user |
| 2. Translate GitHub answers into GitLab-shaped objects | A hack: GitLab quirks stay in shared code |
| 3. Each site adapter fetches and translates into one shared shape; stats read only that shape | Picked |

## Layout

```
scripts/
  common.mjs        config, time, math, counters, HTTP core (retries, rate limits, token guard), file IO
  fetch.mjs         `node fetch.mjs me|team`: loads the adapter for config site.type, saves the shared shape
  sites/gitlab.mjs  GitLab REST: fetch and translate
  sites/github.mjs  GitHub GraphQL (lists and details) and REST (commit diffs): fetch and translate
  stats_*.mjs       read only the shared shape; no site knowledge
```

Each adapter's translate functions are pure (raw API answers in, shared shape out), so they can run on saved data.

## Config

```json
"site": {"type": "gitlab", "url": "https://gitlab.com"}
```

- `type`: `gitlab` or `github`. `url`: optional, defaults to gitlab.com or github.com. Self-hosted GitLab and GitHub Enterprise work by setting it.
- Token from the environment: `GITLAB_TOKEN` (scope `read_api`) or `GITHUB_TOKEN` (fine-grained, read-only: contents, pull requests, actions, metadata).
- Pages say "MR" for GitLab and "PR" for GitHub.

## Shared shape

`data/mine.json`:
- `authored`: the runner's changes (MRs or PRs), each:
  - `id`, `repo` (short name, for display), `repo_path` (full path, e.g. group/sub/name or owner/name: counts distinct repos), `number`, `title`, `branch`, `author {username, name}`, `state` (open, merged, closed), `created`, `merged`
  - `size {add, rem, files}`: the change's own diff, lockfiles left out
  - `commits [{sha, at, title, mine}]`: `mine` is decided by the adapter (GitLab: author email in the config emails; GitHub: commit author's login), merge commits are never mine
  - `activity [{who, name, at, kind}]`: kind is `comment`, `approve`, `request_changes`, `reset` (who = the person who lost an approval) or `push` (GitLab: one entry per push; GitHub: one per commit added after the PR opened)
  - `pipelines [{status, jobs [{name, stage, status, seconds}]}]`: statuses use GitLab's words (success, failed, canceled, manual, skipped, running)
  - `reactions [{name, who, whoName}]`: GitLab emoji names
- `reviewed`: other people's changes the runner was asked to review or acted on: `id`, `author`, `created`, `asked` (true when the runner was a requested reviewer), `actions [{kind, at, text?}]` (text only on comment actions, always a string, maybe empty; only the runner's own comments)
- `activity_times`: times of the runner's own activity, for active days
- `diffs {sha: [{path, patch, added, deleted}]}`: the runner's own commits only (merge commits and other people's commits are never saved); `patch` is null when the site leaves the diff out as too large, `''` for a binary or empty file

Rules every adapter keeps:
- A deleted user is `{username: 'ghost', name: 'ghost'}`. The only null person allowed: `reviewed[].author` (with `created` null) when the site's activity feed names the change but not its author; such entries have `asked` false.
- `merged` is set exactly when `state` is `merged`.

`data/team.json`: `changes`, each with `id`, `repo`, `repo_path`, `title`, `branch`, `author`, `created`, `merged`, `comments` (count), `size`, `activity` (no text).

## Where the sites differ

| Need | GitLab | GitHub |
|---|---|---|
| Changes I reviewed or commented on | activity feed (events) | searches `reviewed-by:`, `commenter:`, `review-requested:` |
| Active days | activity feed | my commits, changes and review actions (the feed keeps only 90 days) |
| Asked to review | MRs with me as reviewer | review-request events in each PR's timeline |
| Approval reset | "reset approvals" system note | review-dismissed event (only when the repo dismisses stale approvals) |
| Push | "added N commits" system note | each commit added after the PR opened |
| Pipeline and jobs | pipelines and jobs API | Actions check suites and check runs |

## Security

- Tokens only from the environment. Never logged, never saved.
- The HTTP core attaches a token only to the configured site's API origin, over https. A wrong URL in data or config cannot leak it.
- Saved data is the shared shape only: no colleague emails, no colleague comment text, no code beyond the runner's own diffs. Files 0600, folders 0700.
- Page data stays escaped (`<` as `<`).

## Performance

- GitHub: GraphQL fetches a page of PRs with their reviews, timeline, files and reactions in one call; REST only for the runner's commit diffs.
- GitHub search returns at most 1,000 results per query: queries are split by month.
- Concurrency: GitLab 8, GitHub 2.
- Retries on network errors, 429 and 5xx, honoring Retry-After and rate-limit reset headers. GitHub's 403 with no remaining rate limit is a wait, not a denial. So is a 403 or 429 that says "secondary rate limit": it waits 60 s.
- Each fetch saves once, at the end, in the shared shape (nothing resumes from a partial run).

## Proof

1. Translate the frozen GitLab data (run2) with the GitLab adapter's pure functions, rerun the stats: every stats file equals today's.
2. Live GitLab fetch with the new code: stats equal run1's frozen numbers for the same window.
3. GitHub: team mode on a public project's maintainers, then personal mode on the user's own account. Data kept in the scratchpad and deleted after.
4. Fresh review (one agent, all lenses), claim check, page checks.

## Status

The GitHub path is fixture-tested only: it has not been run against real GitHub yet (Proof 3 is still open).

## Left to the builder

Query shapes, page sizes, file split inside each adapter.
