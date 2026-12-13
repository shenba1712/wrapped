// GitLab adapter: raw GitLab answers in, the shared shape out (see the design spec, "Shared shape").
// The translate functions are pure: no network, no files. Nothing of a raw GitLab object is copied across.
import { CFG, SITE, ME, LOCKFILES, request, skipDenied, mapLimit, countLines, sum, fail } from '../common.mjs';

const CONCURRENCY = 8;

// One day of margin each side: the API filters in UTC, the stats in the config time zone (inWindow)
const WINDOW = {
  created_after: `${CFG.year - 1}-12-31T00:00:00Z`, created_before: `${CFG.year + 1}-01-02T00:00:00Z`, scope: 'all',
};
const MY_EMAILS = new Set((CFG.me?.emails ?? []).map(email => email.toLowerCase()));

const key = mr => `${mr.project_id}!${mr.iid}`;

/** The runner's own commit. Merge commits are left out: their lines come from other branches. */
const mine = commit => MY_EMAILS.has(commit.author_email.toLowerCase()) && commit.parent_ids.length < 2;

/** Who lost an approval, from a "reset approvals from @a @b ..." system note. */
const resetUsernames = body =>
  body.startsWith('reset approvals') ? [...body.matchAll(/@([\w.-]+)/g)].map(match => match[1]) : [];

// GitLab paging
async function getAll(path, params = {}) {
  const items = [];
  for (let page = 1; page;) {
    const query = new URLSearchParams({ ...params, per_page: 100, page });
    const { json, headers } = await request(`${SITE.api}${path}?${query}`);
    items.push(...json);
    page = Number(headers['x-next-page'] || 0);
  }
  return items;
}

/** The MR's own diff size, lockfiles left out: lines added and removed, and files. */
async function fetchMrSize(projectId, iid) {
  const diffs = await getAll(`/projects/${projectId}/merge_requests/${iid}/diffs`);
  const files = diffs.filter(file => !LOCKFILES.some(name => file.new_path.endsWith(name)));
  return {
    add: sum(files.map(file => countLines(file.diff, '+'))),
    rem: sum(files.map(file => countLines(file.diff, '-'))),
    files: files.length,
  };
}

const PUSH_NOTE = /^added \d+ (?:new )?commit/;
const STATE_BY_GITLAB_STATE = { opened: 'open', locked: 'open', merged: 'merged', closed: 'closed' };

// GitLab shows a deleted user as null; "ghost" is what GitLab itself calls them
const personOf = user =>
  (user ? { username: user.username, name: user.name ?? null } : { username: 'ghost', name: 'ghost' });

/** What a note says about the change: comment, approve, request_changes, push, or one reset per lost approval. */
function activityOfNote(note) {
  const at = note.created_at;
  const author = personOf(note.author);
  const entry = (kind, who = author.username, name = author.name) => ({ who, name, at, kind });
  if (!note.system) return [entry('comment')];
  const body = note.body ?? '';
  if (body.startsWith('approved')) return [entry('approve')];
  if (body.startsWith('requested changes')) return [entry('request_changes')];
  if (PUSH_NOTE.test(body)) return [entry('push')];
  return resetUsernames(body).map(username => entry('reset', username, null));
}

function changeOf(mr) {
  const repoPath = mr.references.full.split('!')[0];
  return {
    id: key(mr), repo: repoPath.split('/').at(-1), repo_path: repoPath, title: mr.title,
    branch: mr.source_branch, author: personOf(mr.author), created: mr.created_at, merged: mr.merged_at ?? null,
  };
}

/** One of the runner's own MRs. jobsByPipeline is keyed `${project_id}:${pipeline id}`. */
export function toChange(mr, { notes, commits, pipelines, jobsByPipeline, emoji, size }) {
  return {
    ...changeOf(mr),
    number: mr.iid,
    state: STATE_BY_GITLAB_STATE[mr.state],
    size,
    commits: commits.map(commit => ({
      sha: commit.id, at: commit.authored_date, title: commit.title, mine: mine(commit),
    })),
    activity: notes.flatMap(activityOfNote),
    pipelines: pipelines.map(pipeline => ({
      status: pipeline.status,
      jobs: (jobsByPipeline[`${pipeline.project_id}:${pipeline.id}`] ?? []).map(job => ({
        name: job.name, stage: job.stage, status: job.status, seconds: job.duration ?? 0,
      })),
    })),
    reactions: emoji.map(reaction => {
      const person = personOf(reaction.user);
      return { name: reaction.name, who: person.username, whoName: person.name };
    }),
  };
}

/** A team member's MR. Notes are raw GitLab notes: only their kind and time are kept, never their text. */
export function toTeamChange(mr, { notes, size }) {
  return {
    ...changeOf(mr),
    comments: mr.user_notes_count,
    size,
    activity: notes.flatMap(activityOfNote),
  };
}

/** The review action in an activity event: an approval or a comment on a merge request. Otherwise null. */
function reviewActionOf(event) {
  if (event.action_name === 'approved' && event.target_type === 'MergeRequest') {
    return { id: `${event.project_id}!${event.target_iid}`, action: { kind: 'approve', at: event.created_at } };
  }
  const note = event.note ?? {};
  if (event.action_name === 'commented on' && note.noteable_type === 'MergeRequest') {
    const action = { kind: 'comment', at: event.created_at, text: note.body };
    return { id: `${event.project_id}!${note.noteable_iid}`, action };
  }
  return null;
}

/** Other people's MRs: those the runner was asked to review (reviewerMrs) and those they approved or commented on.
 * ownIds are the runner's own MR ids, left out. An MR known only from events has no author or created date. */
export function toReviewed(events, reviewerMrs, ownIds) {
  const reviewedById = new Map();
  for (const mr of reviewerMrs) {
    if (ownIds.has(key(mr))) continue;
    reviewedById.set(key(mr), {
      id: key(mr), author: personOf(mr.author), created: mr.created_at, asked: true, actions: [],
    });
  }
  for (const event of events) {
    const found = reviewActionOf(event);
    if (!found || ownIds.has(found.id)) continue;
    if (!reviewedById.has(found.id)) {
      reviewedById.set(found.id, { id: found.id, author: null, created: null, asked: false, actions: [] });
    }
    reviewedById.get(found.id).actions.push(found.action);
  }
  return [...reviewedById.values()];
}

/** The files of one commit. patch is null only where GitLab left the diff out as too large;
 * a binary or empty file keeps patch ''. */
export const toDiff = files => files.map(file => ({
  path: file.new_path, patch: file.too_large ? null : file.diff, added: file.new_file, deleted: file.deleted_file,
}));

/** When the runner was active: every event in the activity feed, whatever its kind. */
export const activityTimes = events => events.map(event => event.created_at);

// Fetching. Raw answers are translated as they come in; only the shared shape is ever saved.
const MY_EVENT_RANGE = { after: `${CFG.year - 1}-12-30`, before: `${CFG.year + 1}-01-02` };

const SKIPPED = "requests the token can't see (403 or 404).";

/** The runner's own year: authored and reviewed MRs, activity times and diffs of their own commits. */
export async function fetchMine() {
  if (!CFG.me?.id) fail('config.json needs "me" with "username" and the GitLab user "id".');
  const { orSkip, report } = skipDenied(SKIPPED);
  const getAllOrSkip = (path, params) => orSkip(() => getAll(path, params), []);
  const events = await getAll(`/users/${CFG.me.id}/events`, MY_EVENT_RANGE);
  const authored = await getAll('/merge_requests', { ...WINDOW, author_username: ME });
  const reviewerMrs = await getAll('/merge_requests', { ...WINDOW, reviewer_username: ME });

  const detailByMrId = new Map(await mapLimit(authored, CONCURRENCY, async mr => {
    const base = `/projects/${mr.project_id}/merge_requests/${mr.iid}`;
    return [key(mr), {
      notes: await getAllOrSkip(`${base}/notes`), commits: await getAllOrSkip(`${base}/commits`),
      pipelines: await getAllOrSkip(`${base}/pipelines`), emoji: await getAllOrSkip(`${base}/award_emoji`),
      size: await orSkip(() => fetchMrSize(mr.project_id, mr.iid), null),
    }];
  }));

  // Size is required in the shape: an MR whose diff the token can't see is left out, as in fetchTeam
  const visible = authored.filter(mr => detailByMrId.get(key(mr)).size);
  const projectIdBySha = new Map(visible.flatMap(mr =>
    detailByMrId.get(key(mr)).commits.filter(mine).map(commit => [commit.id, mr.project_id])));
  const diffs = Object.fromEntries(await mapLimit([...projectIdBySha], CONCURRENCY, async ([sha, projectId]) =>
    [sha, toDiff(await getAllOrSkip(`/projects/${projectId}/repository/commits/${sha}/diff`))]));

  // Stacked MRs share pipelines: ask for each one once
  const pipelineByJobsKey = new Map([...detailByMrId.values()].flatMap(detail =>
    detail.pipelines.map(pipeline => [`${pipeline.project_id}:${pipeline.id}`, pipeline])));
  const jobsByPipeline = Object.fromEntries(await mapLimit([...pipelineByJobsKey], CONCURRENCY,
    async ([jobsKey, pipeline]) => [jobsKey, await getAllOrSkip(
      `/projects/${pipeline.project_id}/pipelines/${pipeline.id}/jobs`, { include_retried: 'true' })]));

  const changes = visible.map(mr => toChange(mr, { ...detailByMrId.get(key(mr)), jobsByPipeline }));
  report();
  return {
    authored: changes,
    reviewed: toReviewed(events, reviewerMrs, new Set(authored.map(key))),
    activity_times: activityTimes(events),
    diffs,
  };
}

/** Every listed member's MRs for the year, with each MR's note kinds and diff size. An MR the token can't see
 * is skipped and counted. */
export async function fetchTeam(usernames) {
  const { orSkip, report } = skipDenied(SKIPPED);
  const mrs = (await mapLimit(usernames, CONCURRENCY,
    username => getAll('/merge_requests', { ...WINDOW, author_username: username }))).flat();
  const changes = await mapLimit(mrs, CONCURRENCY, mr => orSkip(async () => {
    const notes = await getAll(`/projects/${mr.project_id}/merge_requests/${mr.iid}/notes`, { sort: 'asc' });
    return toTeamChange(mr, { notes, size: await fetchMrSize(mr.project_id, mr.iid) });
  }, null));
  report();
  return { changes: changes.filter(Boolean) };
}
