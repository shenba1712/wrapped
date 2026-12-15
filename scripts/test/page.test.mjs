// build_page runs in a child process on a temp work folder, as a user runs it: page_data.json and share/pass.html in,
// out/index.html out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const CONFIG = { year: 2026, until: '2026-12-13', tz: 'Europe/Berlin', me: { username: 'me' } };
const PAGE_DATA = {
  text: { who: 'Sam' },
  nums: [['12', 'MRs merged']],
  journal: [{ month: 'March', dates: '1 to 31 March', headline: 'A start', entries: ['</script><b>x'], note: ['Win', 'ok'] }],
};
const PASS = '<section id="pass" class="band">the pass</section>';

/** Runs build_page in a fresh work folder. Pass null for pass to leave share/pass.html out. */
function runBuild({ pageData = PAGE_DATA, pass = PASS, config = CONFIG } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'wrapped-page-test-'));
  writeFileSync(join(folder, 'config.json'), JSON.stringify(config));
  writeFileSync(join(folder, 'page_data.json'), JSON.stringify(pageData));
  if (pass) {
    mkdirSync(join(folder, 'share'));
    writeFileSync(join(folder, 'share', 'pass.html'), pass);
  }
  const result = spawnSync(process.execPath, [new URL('../build_page.mjs', import.meta.url).pathname], {
    cwd: folder, env: { PATH: process.env.PATH, HOME: folder }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const file = join(folder, 'out', 'index.html');
  const modeOf = path => statSync(path).mode & 0o777;
  return { page: readFileSync(file, 'utf8'), mode: modeOf(file), folderMode: modeOf(join(folder, 'out')) };
}

const dataIn = page => JSON.parse(page.match(/<script id="data" type="application\/json">(.*?)<\/script>/s)[1]);

test('the page holds the data with every < escaped, the pass after the number strip and a link back at the end', () => {
  const { page, mode, folderMode } = runBuild();
  assert.deepEqual([folderMode, mode], [0o700, 0o600]);
  assert.ok(!page.includes('</script><b>x'), 'an MR title must not end the data script');
  assert.equal(dataIn(page).journal[0].entries[0], '</script><b>x');
  const nums = page.indexOf('data-need="nums"'), pass = page.indexOf(PASS), journal = page.indexOf('data-need="journal"');
  assert.ok(nums < pass && pass < journal, 'the pass sits between the number strip and the journal');
  assert.ok(page.lastIndexOf('href="#pass"') > page.indexOf('data-need="forecast"'), 'the link back comes last');
  assert.ok(!page.includes('<!--PASS'), 'no placeholder is left');
});

test('the years on the page come from the config', () => {
  const { page } = runBuild({ config: { ...CONFIG, year: 2030 }, pass: '<section id="pass">Your ticket to {{next_year}}</section>' });
  for (const text of ['<title>Wrapped 2030</title>', '<h1>Wrapped 2030</h1>', 'Journal 2030', 'Your 2031, forecast',
    'Your ticket to 2031', 'grab your ticket to 2031']) {
    assert.ok(page.includes(text), `"${text}" is not on the page`);
  }
  assert.ok(!/\{\{|2026|2027/.test(page.replace(/<script id="data".*?<\/script>/s, '')), 'no placeholder or fixed year is left');
});

test('no share/pass.html: no pass and no link back', () => {
  const { page } = runBuild({ pass: null });
  assert.ok(!page.includes('id="pass"'));
  assert.ok(!page.includes('href="#pass"'));
});
