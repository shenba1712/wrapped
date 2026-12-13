// GitHub adapter: raw GitHub answers in, the shared shape out (see the design spec, "Shared shape").
// GraphQL for lists and details, REST only for the runner's own commit diffs. The translate functions are pure.
import {
  CFG, SITE, ME, LOCKFILES, Denied, skipDenied, request, waitMs, waitFor, mapLimit, sum, fail,
} from '../common.mjs';

const CONCURRENCY = 2;

const isMe = login => login?.toLowerCase() === ME.toLowerCase(); // GitHub logins ignore case

const GHOST = { username: 'ghost', name: 'ghost' };

/** GitHub shows a deleted user as null. GraphQL drops "[bot]" from a bot's login; it is put back, as REST and the web
 * show it, so isBot knows it. A user without a display name keeps the login as name. */
function personOf(actor) {
  if (!actor) return GHOST;
  const username = actor.__typename === 'Bot' ? `${actor.login}[bot]` : actor.login;
  return { username, name: actor.name || username };
}

// GraphQL text. Every connection is asked with the same text on its first page and on the pages after it.
const PAGE_INFO = 'pageInfo { hasNextPage endCursor }';
const PERSON = '__typename login ... on User { name }';

/** A connection on a node type. pageQuery asks the node (by id) for the page after a cursor. */
function connection(nodeType, field, args, nodeFields) {
  const text = after => `${field}(${args}${after}) { ${PAGE_INFO} nodes { ${nodeFields} } }`;
  const nextPage = text(', after: $after');
  return {
    field,
    firstPage: text(''),
    pageQuery: `query($id: ID!, $after: String!) { node(id: $id) { ... on ${nodeType} { ${nextPage} } } }`,
  };
}

const FILES = connection('PullRequest', 'files', 'first: 100', 'path additions deletions');
const REVIEW_COMMENTS = connection('PullRequestReview', 'comments', 'first: 50', 'body');
const TIMELINE = connection('PullRequest', 'timelineItems',
  'first: 100, itemTypes: [PULL_REQUEST_REVIEW, ISSUE_COMMENT, REVIEW_DISMISSED_EVENT, REVIEW_REQUESTED_EVENT]', `
  __typename
  ... on PullRequestReview { id state submittedAt body author { ${PERSON} } ${REVIEW_COMMENTS.firstPage} }
  ... on IssueComment { createdAt body author { ${PERSON} } }
  ... on ReviewDismissedEvent { createdAt previousReviewState review { id author { ${PERSON} } } }
  ... on ReviewRequestedEvent { requestedReviewer { ... on User { login } } }`);
const REACTIONS = connection('PullRequest', 'reactions', 'first: 100', `content user { ${PERSON} }`);
const CHECK_RUNS = connection('CheckSuite', 'checkRuns', 'first: 50', 'name conclusion startedAt completedAt');
const CHECK_SUITES = connection('Commit', 'checkSuites', 'first: 10',
  `id conclusion workflowRun { workflow { name } } ${CHECK_RUNS.firstPage}`);
const COMMITS = connection('PullRequest', 'commits', 'first: 50', `commit {
  id oid authoredDate committedDate messageHeadline parents(first: 1) { totalCount } author { user { ${PERSON} } }
  ${CHECK_SUITES.firstPage} }`);
// Team changes need only when each commit came, for push entries
const TEAM_COMMITS = connection('PullRequest', 'commits', 'first: 100',
  `commit { committedDate author { user { ${PERSON} } } }`);

const PR_FIELDS = `id number title state createdAt mergedAt headRefName author { ${PERSON} }
  repository { name nameWithOwner }`;

/** What each search reads of a PR. Page sizes keep a call under GitHub's 500,000 node limit. */
const AUTHORED = {
  pageSize: 10,
  prFields: `${PR_FIELDS} ${FILES.firstPage} ${COMMITS.firstPage} ${TIMELINE.firstPage} ${REACTIONS.firstPage}`,
  connections: [FILES, COMMITS, TIMELINE, REVIEW_COMMENTS, REACTIONS, CHECK_SUITES, CHECK_RUNS],
};
const TEAM = {
  pageSize: 25,
  prFields: `${PR_FIELDS} ${FILES.firstPage} ${TEAM_COMMITS.firstPage} ${TIMELINE.firstPage}`,
  connections: [FILES, TEAM_COMMITS, TIMELINE, REVIEW_COMMENTS],
};
const REVIEWED = {
  pageSize: 25,
  prFields: `id number createdAt author { ${PERSON} } repository { nameWithOwner } ${TIMELINE.firstPage}`,
  connections: [TIMELINE, REVIEW_COMMENTS],
};

// Translating
const STATE_BY_GITHUB_STATE = { OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' };
const KIND_BY_REVIEW_STATE = { APPROVED: 'approve', CHANGES_REQUESTED: 'request_changes' };
const REVIEW_KINDS = ['approve', 'request_changes', 'comment'];
const STATUS_BY_CONCLUSION = {
  SUCCESS: 'success', FAILURE: 'failed', TIMED_OUT: 'failed', STARTUP_FAILURE: 'failed', CANCELLED: 'canceled',
  SKIPPED: 'skipped', NEUTRAL: 'skipped', ACTION_REQUIRED: 'manual',
  STALE: 'canceled', // GitHub gave up on a run that never finished
};
const EMOJI_BY_REACTION = {
  THUMBS_UP: 'thumbsup', THUMBS_DOWN: 'thumbsdown', LAUGH: 'laughing', HOORAY: 'tada', CONFUSED: 'confused',
  HEART: 'heart', ROCKET: 'rocket', EYES: 'eyes',
};

const statusOf = conclusion => (conclusion ? STATUS_BY_CONCLUSION[conclusion] : 'running');
const changeId = pr => `${pr.repository.nameWithOwner}#${pr.number}`;

/** The runner's own commit. Merge commits are left out: their lines come from other branches. */
const mine = commit => isMe(commit.author?.user?.login) && commit.parents.totalCount < 2;

/** The PR's own diff size, lockfiles left out: lines added and removed, and files. */
function sizeOf(pr) {
  const files = pr.files.nodes.filter(file => !LOCKFILES.some(name => file.path.endsWith(name)));
  return {
    add: sum(files.map(file => file.additions)), rem: sum(files.map(file => file.deletions)), files: files.length,
  };
}

/** What the timeline says: [{kind, actor, at, body}]. A review gives its approval or change request, then one comment
 * for its body when not empty and one per inline comment, like GitLab diff notes. A dismissed review counts as what it
 * was before; the dismissal of an approval is a reset of its author. Review requests say nothing here (see
 * toReviewed). */
function timelineActions(items) {
  const previousStateByReviewId = new Map(
    items.filter(item => item.__typename === 'ReviewDismissedEvent' && item.review)
      .map(item => [item.review.id, item.previousReviewState]));
  return items.flatMap(item => {
    if (item.__typename === 'IssueComment') {
      return [{ kind: 'comment', actor: item.author, at: item.createdAt, body: item.body }];
    }
    if (item.__typename === 'PullRequestReview') {
      if (item.state === 'PENDING') return []; // an unsent draft
      const action = (kind, body) => ({ kind, actor: item.author, at: item.submittedAt, body });
      const kind = KIND_BY_REVIEW_STATE[item.state === 'DISMISSED' ? previousStateByReviewId.get(item.id) : item.state];
      return [
        ...(kind ? [action(kind)] : []),
        ...(item.body ? [action('comment', item.body)] : []),
        ...item.comments.nodes.map(comment => action('comment', comment.body)),
      ];
    }
    if (item.__typename === 'ReviewDismissedEvent' && item.previousReviewState === 'APPROVED') {
      return [{ kind: 'reset', actor: item.review?.author, at: item.createdAt }];
    }
    return [];
  });
}

/** Activity without text: the timeline, and one push per commit that came after the PR was opened. */
function activityOf(pr) {
  const entry = (kind, actor, at) => {
    const person = personOf(actor);
    return { who: person.username, name: person.name, at, kind };
  };
  const pushes = pr.commits.nodes.map(node => node.commit)
    .filter(commit => Date.parse(commit.committedDate) > Date.parse(pr.createdAt))
    .map(commit => entry('push', commit.author?.user, commit.committedDate));
  return [...timelineActions(pr.timelineItems.nodes).map(({ kind, actor, at }) => entry(kind, actor, at)), ...pushes];
}

function changeOf(pr) {
  return {
    id: changeId(pr), repo: pr.repository.name, repo_path: pr.repository.nameWithOwner, title: pr.title,
    branch: pr.headRefName, author: personOf(pr.author), created: pr.createdAt, merged: pr.mergedAt ?? null,
  };
}

/** A pipeline is a check suite with a workflow run (GitHub Actions); its jobs are the suite's check runs. */
function pipelineOf(suite) {
  return {
    status: statusOf(suite.conclusion),
    jobs: suite.checkRuns.nodes.map(run => ({
      name: run.name, stage: suite.workflowRun.workflow.name, status: statusOf(run.conclusion),
      seconds: run.startedAt && run.completedAt ? (Date.parse(run.completedAt) - Date.parse(run.startedAt)) / 1000 : 0,
    })),
  };
}

/** One of the runner's own PRs, from a fully paged AUTHORED answer. */
export function toChange(pr) {
  const commits = pr.commits.nodes.map(node => node.commit);
  return {
    ...changeOf(pr),
    number: pr.number,
    state: STATE_BY_GITHUB_STATE[pr.state],
    size: sizeOf(pr),
    commits: commits.map(commit => ({
      sha: commit.oid, at: commit.authoredDate, title: commit.messageHeadline, mine: mine(commit),
    })),
    activity: activityOf(pr),
    pipelines: commits.flatMap(commit => commit.checkSuites.nodes.filter(suite => suite.workflowRun).map(pipelineOf)),
    reactions: pr.reactions.nodes.map(reaction => {
      const person = personOf(reaction.user);
      return { name: EMOJI_BY_REACTION[reaction.content], who: person.username, whoName: person.name };
    }),
  };
}

/** A team member's PR, from a fully paged TEAM answer. Comments are issue comments and comment reviews. */
export function toTeamChange(pr) {
  const activity = activityOf(pr);
  return {
    ...changeOf(pr),
    comments: activity.filter(entry => entry.kind === 'comment').length,
    size: sizeOf(pr),
    activity,
  };
}

/** Other people's PRs from REVIEWED answers: whether the runner was asked to review, and the runner's own reviews and
 * comments. Comment text is the runner's own; other people's text is never kept. */
export function toReviewed(prs) {
  return prs.map(pr => {
    const items = pr.timelineItems.nodes;
    return {
      id: changeId(pr), author: personOf(pr.author), created: pr.createdAt,
      asked: items.some(item => item.__typename === 'ReviewRequestedEvent' && isMe(item.requestedReviewer?.login)),
      actions: timelineActions(items)
        .filter(action => isMe(action.actor?.login) && REVIEW_KINDS.includes(action.kind))
        .map(({ kind, at, body }) => (kind === 'comment' ? { kind, at, text: body ?? '' } : { kind, at })),
    };
  });
}

/** The files of one commit (REST). GitHub leaves out the patch of a binary file (no lines) and of a too large one. */
export const toDiff = files => files.map(file => ({
  path: file.filename,
  patch: file.patch ?? (file.additions + file.deletions === 0 ? '' : null),
  added: file.status === 'added',
  deleted: file.status === 'removed',
}));

/** When the runner was active: GitHub's activity feed keeps only 90 days, so this is the runner's PRs, own commits,
 * comments on their own PRs and review actions. */
export const activityTimes = (authored, reviewed) => [
  ...authored.map(change => change.created),
  ...authored.flatMap(change => change.commits.filter(commit => commit.mine).map(commit => commit.at)),
  ...authored.flatMap(change => change.activity.filter(entry => entry.kind === 'comment' && isMe(entry.who))
    .map(entry => entry.at)),
  ...reviewed.flatMap(entry => entry.actions.map(action => action.at)),
];

// Fetching. Only the shared shape is ever saved.

const DENIED_ERROR_TYPES = ['FORBIDDEN', 'NOT_FOUND'];

const failOn = errors => fail(`GitHub GraphQL: ${errors.map(error => error.message).join('; ')}`);

/** One GraphQL call: its data, and the errors that are denials (FORBIDDEN or NOT_FOUND, such as an org with SSO
 * enforcement); the caller decides what they cover. Any other error stops the run: partial data would give wrong
 * numbers. */
async function graphql(query, variables) {
  for (;;) {
    const { json, headers } = await request(SITE.graphql, { method: 'POST', body: { query, variables } });
    const errors = json.errors ?? [];
    if (errors.every(error => DENIED_ERROR_TYPES.includes(error.type))) return { data: json.data, denied: errors };
    // A spent GraphQL rate limit comes as 200 with errors and no quota left: wait like for a 403 that says so
    const wait = waitMs(403, headers, 0);
    if (wait === null) failOn(errors);
    await waitFor(wait);
  }
}

/** Pages on every connection in a GraphQL answer, nested ones too, until none has a next page. A connection's holder
 * (the object with the field) has an id, so its next page is asked by that id. */
async function completePages(holder, connections) {
  for (const [field, value] of Object.entries(holder)) {
    if (!value || typeof value !== 'object') continue;
    const paged = connections.find(known => known.field === field);
    while (paged && value.pageInfo.hasNextPage) {
      const { data, denied } = await graphql(paged.pageQuery, { id: holder.id, after: value.pageInfo.endCursor });
      if (denied.length) throw new Denied(`${field} of ${holder.id}`); // the asked node is part of this PR
      const { node } = data;
      value.nodes.push(...node[field].nodes);
      value.pageInfo = node[field].pageInfo;
    }
    await completePages(value, connections);
  }
}

const SKIPPED = "PRs or commit diffs the token can't see (403, 404, FORBIDDEN or NOT_FOUND).";

/** The search position of the PR a denial covers: its path is search, nodes, position, ... Otherwise null. */
const deniedPosition = path =>
  (path?.[0] === 'search' && path[1] === 'nodes' && Number.isInteger(path[2]) ? path[2] : null);

/** Every PR a search finds, fully paged; a denied PR is skipped. GitHub returns at most 1,000 results per search: a
 * search that returns fewer than it counts stops the run. */
async function searchPrs(searchText, { pageSize, prFields, connections }, orSkip) {
  const query = `query($searchText: String!, $after: String) {
    search(query: $searchText, type: ISSUE, first: ${pageSize}, after: $after) {
      issueCount ${PAGE_INFO} nodes { ... on PullRequest { ${prFields} } } } }`;
  const prsWithDenial = []; // [pr, denied]; a denied pr is null
  let issueCount;
  for (let after = null, hasNextPage = true; hasNextPage;) {
    let answer;
    try {
      answer = await graphql(query, { searchText, after });
    } catch (error) { // the call itself was refused (403 or 404): outside orSkip, so stop here
      if (error instanceof Denied) fail(`GitHub search "${searchText}" was refused: ${error.message}`);
      throw error;
    }
    const { data, denied } = answer;
    const notOnePr = denied.filter(error => deniedPosition(error.path) === null);
    if (notOnePr.length) failOn(notOnePr); // the whole search or no place: nothing to skip
    const deniedIndexes = new Set(denied.map(error => deniedPosition(error.path)));
    const { search } = data;
    issueCount = search.issueCount;
    prsWithDenial.push(...search.nodes.map((pr, index) => [pr, deniedIndexes.has(index)]));
    ({ hasNextPage, endCursor: after } = search.pageInfo);
  }
  if (prsWithDenial.length !== issueCount) {
    const cause = issueCount > 1000
      ? 'The search has more than 1,000 results, which GitHub does not return.'
      : 'Results changed while paging; run again.';
    fail(`GitHub search "${searchText}" counts ${issueCount} PRs but returned ${prsWithDenial.length}. ${cause}`);
  }
  const prs = [];
  for (const [pr, denied] of prsWithDenial) {
    prs.push(await orSkip(async () => {
      if (denied) throw new Denied(searchText); // the denied node is null: GitHub says nothing more of it
      await completePages(pr, connections);
      return pr;
    }, null));
  }
  return prs.filter(Boolean);
}

/** Runs the searches, at most CONCURRENCY at a time, and returns each PR once. */
async function searchAll(searchTexts, reads, orSkip) {
  const prs = (await mapLimit(searchTexts, CONCURRENCY, searchText => searchPrs(searchText, reads, orSkip))).flat();
  return [...new Map(prs.map(pr => [pr.id, pr])).values()];
}

const isoDay = ms => new Date(ms).toISOString().slice(0, 10);

/** [first, last] day of each month of the config year, up to "until", for searches by month. A day of margin at both
 * ends: search dates are UTC, the stats use the config time zone. */
function monthRanges() {
  const lastDay = [CFG.until, `${CFG.year + 1}-01-01`].sort()[0];
  const ranges = [];
  for (let month = 0; month < 12; month++) {
    const first = month ? isoDay(Date.UTC(CFG.year, month, 1)) : `${CFG.year - 1}-12-31`;
    if (first > lastDay) break;
    const last = month < 11 ? isoDay(Date.UTC(CFG.year, month + 1, 0)) : lastDay;
    ranges.push([first, last < lastDay ? last : lastDay]);
  }
  return ranges;
}

const authoredSearches = username => monthRanges()
  .map(([first, last]) => `is:pr author:${username} created:${first}..${last} sort:created-asc`);

/** Others' PRs the runner reviewed, commented on, or still has a review request on (a request ends when the review
 * comes, so reviewed-by: covers the rest). By month of last update, so a review in the year of an older PR is found;
 * the last month is open-ended for PRs updated after "until". */
function reviewedSearches() {
  const ranges = monthRanges();
  const lastDay = ranges.at(-1)[1];
  const updatedRanges = ranges
    .map(([first, last], index) => (index === ranges.length - 1 ? `>=${first}` : `${first}..${last}`));
  return ['reviewed-by', 'commenter', 'review-requested'].flatMap(qualifier => updatedRanges.map(range =>
    `is:pr ${qualifier}:${ME} -author:${ME} updated:${range} created:<=${lastDay} sort:created-asc`));
}

/** The files of one commit, 100 per page. */
async function commitFiles(repoPath, sha) {
  const files = [];
  for (let page = 1; ; page++) {
    const { json, headers } = await request(`${SITE.api}/repos/${repoPath}/commits/${sha}?per_page=100&page=${page}`);
    files.push(...json.files);
    if (!headers.link?.includes('rel="next"')) return files;
  }
}

/** The runner's own year: authored and reviewed PRs, activity times and diffs of their own commits. */
export async function fetchMine() {
  const { orSkip, report } = skipDenied(SKIPPED);
  const authored = (await searchAll(authoredSearches(ME), AUTHORED, orSkip)).map(toChange);
  const reviewed = toReviewed(await searchAll(reviewedSearches(), REVIEWED, orSkip));

  // A commit the token can't see keeps an empty diff, as on GitLab
  const repoPathBySha = new Map(authored.flatMap(change =>
    change.commits.filter(commit => commit.mine).map(commit => [commit.sha, change.repo_path])));
  const diffs = Object.fromEntries(await mapLimit([...repoPathBySha], CONCURRENCY, async ([sha, repoPath]) =>
    [sha, await orSkip(async () => toDiff(await commitFiles(repoPath, sha)), [])]));
  report();

  return { authored, reviewed, activity_times: activityTimes(authored, reviewed), diffs };
}

/** Every listed member's PRs for the year, with each PR's activity kinds and diff size. A PR the token can't see is
 * skipped and counted. */
export async function fetchTeam(usernames) {
  const { orSkip, report } = skipDenied(SKIPPED);
  const prs = await searchAll(usernames.flatMap(authoredSearches), TEAM, orSkip);
  report();
  return { changes: prs.map(toTeamChange) };
}
