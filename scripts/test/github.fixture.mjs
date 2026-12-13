// Built from GitHub's documented schema; Task 6 replaces it with a trimmed real answer.
// One page of the AUTHORED search (sites/github.mjs): two PRs, every connection on its last page.

const lastPage = nodes => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
const user = (login, name) => ({ __typename: 'User', login, name });
const commit = ({ id, oid, at, login, parents = 1, checkSuites = [] }) => ({
  commit: {
    id, oid, authoredDate: at, committedDate: at, messageHeadline: `commit ${oid}`, parents: { totalCount: parents },
    author: { user: login ? user(login, null) : null }, checkSuites: lastPage(checkSuites),
  },
});
const suite = (id, workflowName, conclusion, runs) => ({
  id, conclusion, workflowRun: workflowName ? { workflow: { name: workflowName } } : null, checkRuns: lastPage(runs),
});
const run = (name, conclusion, startedAt, completedAt) => ({ name, conclusion, startedAt, completedAt });
const review = (id, state, login, submittedAt, body = '', inlineBodies = []) => ({
  __typename: 'PullRequestReview', id, state, submittedAt, body, author: user(login, `${login} name`),
  comments: lastPage(inlineBodies.map(inlineBody => ({ body: inlineBody }))),
});

export const MERGED_PR = {
  id: 'PR_merged', number: 12, title: 'feat(ABC-1): widgets', state: 'MERGED',
  createdAt: '2026-03-02T09:00:00Z', mergedAt: '2026-03-03T09:00:00Z', headRefName: 'ABC-1-widgets',
  author: user('me', 'Me Myself'), repository: { name: 'widgets', nameWithOwner: 'octo-org/widgets' },
  files: lastPage([
    { path: 'src/a.ts', additions: 10, deletions: 2 },
    { path: 'package-lock.json', additions: 500, deletions: 300 },
    { path: 'README.md', additions: 1, deletions: 0 },
  ]),
  commits: lastPage([
    commit({ id: 'C_own', oid: 'own1', at: '2026-03-02T08:00:00Z', login: 'me', checkSuites: [
      suite('CS_ci', 'CI', 'FAILURE', [
        run('lint', 'FAILURE', '2026-03-02T08:01:00Z', '2026-03-02T08:02:00Z'),
        run('test', 'SUCCESS', '2026-03-02T08:01:00Z', '2026-03-02T08:06:00Z'),
      ]),
      suite('CS_app', null, 'SUCCESS', []), // another app's suite: not a pipeline
    ] }),
    commit({ id: 'C_merge', oid: 'merge1', at: '2026-03-02T10:00:00Z', login: 'me', parents: 2 }),
    commit({ id: 'C_ann', oid: 'ann1', at: '2026-03-02T11:00:00Z', login: 'ann', checkSuites: [
      suite('CS_deploy', 'Deploy', 'CANCELLED', [
        run('build', 'TIMED_OUT', '2026-03-02T11:01:00Z', '2026-03-02T11:31:00Z'),
        run('ship', null, '2026-03-02T11:31:00Z', null),
      ]),
    ] }),
  ]),
  timelineItems: lastPage([
    review('R_bob1', 'APPROVED', 'bob', '2026-03-02T12:00:00Z', '', ['nit: rename']),
    review('R_cy', 'CHANGES_REQUESTED', 'cy', '2026-03-02T12:30:00Z', 'please split this'),
    review('R_bob2', 'COMMENTED', 'bob', '2026-03-02T13:00:00Z', 'why?', ['and here?', 'typo']),
    { __typename: 'IssueComment', createdAt: '2026-03-02T14:00:00Z', body: 'ann@work.com says hi',
      author: user('ann', 'Ann A') },
    review('R_dan', 'DISMISSED', 'dan', '2026-03-02T15:00:00Z'),
    { __typename: 'ReviewDismissedEvent', createdAt: '2026-03-02T16:00:00Z', previousReviewState: 'APPROVED',
      review: { id: 'R_dan', author: user('dan', 'dan name') } },
    { __typename: 'ReviewRequestedEvent', requestedReviewer: { login: 'bob' } },
  ]),
  reactions: lastPage([
    { content: 'THUMBS_UP', user: user('ann', 'Ann A') },
    { content: 'HOORAY', user: user('bob', null) },
  ]),
};

export const OPEN_PR = {
  id: 'PR_open', number: 5, title: 'chore: tools', state: 'OPEN',
  createdAt: '2026-04-10T09:00:00Z', mergedAt: null, headRefName: 'tools',
  author: user('me', 'Me Myself'), repository: { name: 'tools', nameWithOwner: 'octo-org/tools' },
  files: lastPage([{ path: 'logo.png', additions: 0, deletions: 0 }]),
  commits: lastPage([
    commit({ id: 'C_own2', oid: 'own2', at: '2026-04-10T08:00:00Z', login: 'ME', checkSuites: [
      suite('CS_release', 'Release', null, []),
    ] }),
  ]),
  timelineItems: lastPage([]),
  reactions: lastPage([]),
};

export const searchAnswer = (nodes, issueCount = nodes.length) =>
  ({ data: { search: { issueCount, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });
