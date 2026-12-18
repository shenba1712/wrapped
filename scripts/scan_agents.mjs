// Agent usage stats from the runner's local Claude Code session files, into stats_agents.json, and the typed
// prompts, into data/prompts.json, where the skill looks for the runner's own habits.
// Reads metadata and the prompts the runner typed. Leaves out pasted text (over 400 characters) and system text.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { homedir } from 'node:os';
import {
  Counter, tally, rank, inWindow, load, save, loc, round, sum, compare, words, writeStats,
} from './common.mjs';

const root = `${homedir()}/.claude/projects`;
const SKIP_PREFIXES = ['Base directory', 'Caveat', 'This session is being continued'];
const PASTE_CHARS = 400; // longer than this is pasted text, not typed

// Sorted, so the first file to hold a repeated line is always the same one. Hidden folders and files are skipped.
const sessionFiles = existsSync(root)
  ? readdirSync(root, { recursive: true })
    .filter(path => path.endsWith('.jsonl') && !path.split('/').some(part => part.startsWith('.')))
    .sort()
  : [];

const sent = []; // every prompt, typed or sent by a script: { entry, prompt }
const seenPrompts = new Set();
const seenResponses = new Set();
const seenToolUses = new Set();
const toolCountByName = new Counter();
const skillCountByName = new Counter();
const responseCountByModel = new Counter();
let subagents = 0;
let interrupts = 0;
for (const file of sessionFiles) {
  const inSubagent = file.includes('/subagents/');
  for (const line of readFileSync(`${root}/${file}`, 'utf8').split('\n').filter(Boolean)) {
    const entry = JSON.parse(line);
    if (!entry.timestamp || !inWindow(entry.timestamp)) continue;
    const message = entry.message || {};
    if (entry.type === 'assistant') {
      // A response is logged as several lines (one per content block), and a resumed session repeats lines:
      // count each response once by its message id and each tool call once by its id
      if (!seenResponses.has(message.id)) {
        seenResponses.add(message.id);
        responseCountByModel.add(message.model ?? null);
      }
      for (const part of message.content || []) {
        if (part.type !== 'tool_use' || seenToolUses.has(part.id)) continue;
        seenToolUses.add(part.id);
        toolCountByName.add(part.name);
        if (part.name === 'Skill') skillCountByName.add(part.input?.skill ?? null);
        if (part.name === 'Agent' || part.name === 'Task') subagents++;
      }
    }
    if (entry.type !== 'user' || inSubagent || entry.isMeta) continue;
    const content = message.content;
    const isString = typeof content === 'string';
    const text = isString
      ? content
      : (content || []).filter(part => part.type === 'text').map(part => part.text ?? '').join(' ');
    if (text.includes('[Request interrupted by user')) {
      interrupts++;
      continue;
    }
    const prompt = isString ? text.trim() : '';
    const isSystemText = !prompt || '<['.includes(prompt[0]) || SKIP_PREFIXES.some(prefix => prompt.startsWith(prefix));
    if (isSystemText || prompt.length > PASTE_CHARS || seenPrompts.has(entry.uuid)) continue;
    seenPrompts.add(entry.uuid);
    sent.push({ entry, prompt });
  }
}

// Claude Code marks a typed prompt with origin "human"; one a script sent has no origin. A version that marks none
// may be too old to do so, so all its prompts count.
const versionsWithOrigin = new Set(sent.filter(({ entry }) => entry.origin).map(({ entry }) => entry.version));
const typedSent = sent.filter(({ entry }) => entry.origin?.kind === 'human' || !versionsWithOrigin.has(entry.version));
const typed = typedSent.map(({ entry, prompt }) => [loc(entry.timestamp), prompt]);
const sessions = new Set(typedSent.map(({ entry }) => entry.sessionId)); // a session counts once the runner types in it
const promptCountByRepo = tally(typedSent, ({ entry }) => basename(entry.cwd || ''));
const prompts = typed.map(([, prompt]) => prompt);
const mergedCountByRepo = new Counter();
if (existsSync('data/mine.json')) {
  const mergedChanges = load('mine').authored.filter(change => change.state === 'merged'
    && inWindow(change.created) && inWindow(change.merged));
  mergedCountByRepo.addAll(mergedChanges.map(change => change.repo));
}
const promptsByMonth = Object.groupBy(typed, ([time]) => time.yearMonth);
const firstWords = prompts.map(prompt => words(prompt.toLowerCase())[0].replace(/^[.,:]+|[.,:]+$/g, ''));
const activeDays = [...new Set(typed.map(([time]) => time.date))].sort();
const stats = {
  sessions: sessions.size,
  typed_prompts: typed.length,
  typed_words: sum(typed.map(([, prompt]) => words(prompt).length)),
  active_days: activeDays.length,
  first_day: activeDays[0] ?? null,
  last_day: activeDays.at(-1) ?? null,
  interrupts,
  subagents,
  responses_by_model: rank(responseCountByModel, 8),
  tools: rank(toolCountByName, 8),
  skills: rank(skillCountByName, 8),
  prompt_hours: rank(tally(typed, ([time]) => time.hour), 3),
  by_month: Object.fromEntries(Object.keys(promptsByMonth).sort().map(month =>
    [month, { prompts: promptsByMonth[month].length }])),
  first_words: rank(tally(firstWords), 5),
  prompts_per_merged_mr: [...mergedCountByRepo]
    .filter(([repo]) => promptCountByRepo.get(repo))
    .map(([repo, mergedCount]) => {
      const promptCount = promptCountByRepo.get(repo);
      return [repo, promptCount, mergedCount, round(promptCount / mergedCount)];
    })
    .sort((a, b) => b[3] - a[3] || compare(a[0], b[0])),
};
save('prompts', typed.map(([time, text]) => ({ date: time.date, hour: time.hour, text })));
writeStats('stats_agents.json', stats);
console.log(JSON.stringify(stats, null, 1));
