// Build out/index.html from templates/page.html and the page writer's page_data.json. It adds the boarding pass from
// share/pass.html (right after the number strip, with a link back at the end).
// Usage: build_page.mjs
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CFG, writePage } from './common.mjs';

const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const data = readJson('page_data.json');

const PASS_LINK = '<section class="band soft"><div class="in"><p class="lede">'
  + 'Before you go: <a href="#pass">grab your ticket to {{next_year}}</a>.</p></div></section>';
const pass = existsSync('share/pass.html') ? readFileSync('share/pass.html', 'utf8') : null;
const dataJson = JSON.stringify(data).replaceAll('<', '\\u003c'); // no MR or PR title can end the script
// Replacer functions, so a $ in the data is not read as a replace pattern
const page = readFileSync(join(import.meta.dirname, '..', 'templates', 'page.html'), 'utf8')
  .replace('<!--PASS-->', () => pass ?? '')
  .replace('<!--PASSLINK-->', () => (pass ? PASS_LINK : ''))
  .replaceAll('{{year}}', CFG.year)
  .replaceAll('{{next_year}}', CFG.year + 1)
  .replace('/*DATA*/', () => dataJson); // last, so the data is never searched for placeholders
writePage('out', 'index.html', page);
console.log('out/index.html', page.length);
