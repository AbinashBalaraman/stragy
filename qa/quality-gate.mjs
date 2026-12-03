#!/usr/bin/env node
/**
 * Stragy UI quality gate. Rules live in qa/QUALITY-GATE.md (G1…G12).
 *
 * Opens the running app, walks a few real sessions, and asserts the rules that
 * shipped as bugs. Exits non-zero on any FAIL so a UI change cannot ship blind.
 *
 *   node qa/quality-gate.mjs --base http://127.0.0.1:4300 --sessions 4
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const BASE = arg('base', process.env.GATE_BASE || 'http://127.0.0.1:4300');
const MAX_SESSIONS = Number(arg('sessions', '4'));
const CHROME = process.env.CHROME_BIN || '/data/home/.hermes/tools/chromium-1248/chrome-linux64/chrome';

function password() {
  const candidates = [
    process.env.FRONTEND_PASSWORD,
    path.join(ROOT, '..', 'opencode-app-data', 'password.txt'),
    '/data/home/oc-import/Stragy/opencode-app-data/password.txt',
  ].filter(Boolean);
  for (const file of candidates) {
    try { return fs.readFileSync(file, 'utf8').trim(); } catch { /* next */ }
  }
  return '';
}

const results = [];
function check(id, name, ok, detail = '') {
  results.push({ id, name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const browser = await chromium.launch({ headless: true, executablePath: CHROME });
const context = await browser.newContext({
  httpCredentials: { username: 'opencode', password: password() },
  viewport: { width: 1440, height: 900 },
});
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 180)); });
page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 180)));

await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);

// ---------------------------------------------------------------- G8 console
check('G8', 'no console/page errors on load', consoleErrors.length === 0 && pageErrors.length === 0,
  [...consoleErrors, ...pageErrors].slice(0, 3).join(' | '));

// ------------------------------------------------------------ G10 composer
const composer = await page.evaluate(() => {
  const inner = document.querySelector('.composer-inner');
  const send = document.querySelector('.send');
  const ta = document.querySelector('[data-testid="composer-input"]');
  if (!inner || !send || !ta) return null;
  const cs = getComputedStyle(inner);
  const sr = send.getBoundingClientRect();
  return {
    radius: parseFloat(cs.borderRadius) || 0,
    sendW: Math.round(sr.width),
    sendH: Math.round(sr.height),
    sendLabel: (send.textContent || '').trim(),
    hasTextarea: true,
  };
});
check('G10', 'composer is a usable desk bar with a labelled send target',
  !!composer && composer.radius >= 8 && composer.sendW >= 40 && composer.sendH >= 30 && /Send/i.test(composer.sendLabel || ''),
  composer ? `radius=${composer.radius} send=${composer.sendW}x${composer.sendH} label="${composer.sendLabel}"` : 'composer missing');

// ------------------------------------------------------------- G11 grouping
const groups = await page.locator('[data-testid="session-group"]').count();
const rows = page.locator('[data-testid="session-row"]');
const rowCount = await rows.count();
const rowTexts = [];
for (let i = 0; i < Math.min(rowCount, 40); i++) {
  rowTexts.push((await rows.nth(i).innerText()).replace(/\s*\n+\s*/g, ' · ').trim());
}
const duplicateRows = rowTexts.filter((text, index) => rowTexts.indexOf(text) !== index);
check('G11', 'sessions grouped; every row is distinguishable',
  groups > 0 && duplicateRows.length === 0,
  `groups=${groups}, duplicate-rows=${duplicateRows.length}${duplicateRows.length ? ` (${duplicateRows.slice(0, 2).join(' | ')})` : ''}`);

// --------------------------------------------------------------- walk sessions
const hoverCapable = await page.evaluate(() => window.matchMedia('(hover: hover) and (pointer: fine)').matches);
const problems = { objectObject: [], emptyBlocks: [], consecutive: [], tamilChip: [], headerClock: [], missingFootClock: [], badStamp: [], unnamedTools: [], jsonBlob: [] };

const limit = Math.max(1, Math.min(MAX_SESSIONS, rowCount));
for (let i = 0; i < limit; i++) {
  await rows.nth(i).click();
  await page.waitForTimeout(2500);
  const snap = await page.evaluate(() => {
    const log = document.querySelector('[data-testid="chat-log"]');
    if (!log) return null;
    const msgs = [...log.querySelectorAll('.msg')];
    const text = log.innerText;
    return {
      objectObject: /\[object Object\]/.test(text),
      jsonBlob: /^\s*\{\s*"/m.test(text),
      tamilChip: /Reply in Tamil/.test(text),
      headerClock: log.querySelectorAll('.amark .ts').length,
      emptyBlocks: msgs.filter((m) => {
        if (!m.classList.contains('assistant')) return false;
        const prose = m.querySelector('[data-testid="assistant-text"]');
        const tools = m.querySelector('[data-testid="tool-row"]');
        const img = m.querySelector('img');
        return !(prose && prose.textContent.trim()) && !tools && !img;
      }).length,
      consecutive: (() => {
        let n = 0;
        for (let k = 1; k < msgs.length; k++) {
          if (msgs[k].classList.contains('assistant') && msgs[k - 1].classList.contains('assistant')) n++;
        }
        return n;
      })(),
      userClocks: [...log.querySelectorAll('.ububble .ts')].map((e) => e.textContent.trim()),
      footClocks: [...log.querySelectorAll('[data-testid="answer-time"]')].map((e) => e.textContent.trim()),
      bubbleTimes: [...log.querySelectorAll('.ububble')].length,
      assistantWithText: msgs.filter((m) => m.classList.contains('assistant') && (m.querySelector('[data-testid="assistant-text"]')?.textContent || '').trim()).length,
      unnamed: [...log.querySelectorAll('.tool-name')].filter((e) => !e.textContent.trim() || e.textContent.trim() === 'tool').length,
      actionVisibility: (() => {
        const a = log.querySelector('.answer-actions');
        return a ? getComputedStyle(a).visibility : 'none';
      })(),
    };
  });
  if (!snap) continue;
  if (snap.objectObject) problems.objectObject.push(i);
  if (snap.jsonBlob) problems.jsonBlob.push(i);
  if (snap.emptyBlocks) problems.emptyBlocks.push(`${i}:${snap.emptyBlocks}`);
  if (snap.consecutive) problems.consecutive.push(`${i}:${snap.consecutive}`);
  if (snap.tamilChip) problems.tamilChip.push(i);
  if (snap.headerClock) problems.headerClock.push(`${i}:${snap.headerClock}`);
  if (snap.unnamed) problems.unnamedTools.push(`${i}:${snap.unnamed}`);
  if (snap.bubbleTimes && snap.userClocks.length !== snap.bubbleTimes) problems.missingFootClock.push(`${i}:user`);
  if (snap.assistantWithText && snap.footClocks.length < 1) problems.missingFootClock.push(`${i}:assistant`);
  const stampOk = (s) => /^\d{2}:\d{2}$/.test(s) || /^\d{2} [A-Z][a-z]{2}, \d{2}:\d{2}$/.test(s);
  for (const s of [...snap.userClocks, ...snap.footClocks]) if (s && !stampOk(s)) problems.badStamp.push(`${i}:${s}`);
  if (hoverCapable && snap.actionVisibility !== 'hidden') problems.hiddenActions = [...(problems.hiddenActions || []), i];
}

check('G1', 'no [object Object] payloads', problems.objectObject.length === 0, problems.objectObject.join(','));
check('G2', 'no empty assistant blocks', problems.emptyBlocks.length === 0, problems.emptyBlocks.join(','));
check('G3', 'one turn is one block', problems.consecutive.length === 0, problems.consecutive.join(','));
check('G4', 'no per-message language chip', problems.tamilChip.length === 0, problems.tamilChip.join(','));
check('G5', 'clock inside bubble, at the foot, never in the header',
  problems.headerClock.length === 0 && problems.missingFootClock.length === 0,
  [...problems.headerClock, ...problems.missingFootClock].join(','));
// Headless Chromium often reports hover:none, so verify the rule in the
// stylesheet instead of skipping it.
let g6ok;
let g6detail;
if (hoverCapable) {
  g6ok = !problems.hiddenActions;
  g6detail = (problems.hiddenActions || []).join(',');
} else {
  const declared = await page.evaluate(() => {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules;
      try { rules = Array.from(sheet.cssRules); } catch { continue; }
      for (const rule of rules) {
        if (rule.selectorText === '.answer-actions' && rule.style?.visibility === 'hidden') return true;
      }
    }
    return false;
  });
  g6ok = declared;
  g6detail = declared ? 'verified in stylesheet (hover:none device)' : 'rule missing from stylesheet';
}
check('G6', 'hidden actions really hidden', g6ok, g6detail);
check('G7', 'stamps are market time', problems.badStamp.length === 0, problems.badStamp.slice(0, 4).join(','));
check('G12', 'every tool row is named', problems.unnamedTools.length === 0, problems.unnamedTools.join(','));
if (problems.jsonBlob.length) console.log(`WARN  G1b raw JSON blob in transcript — sessions ${problems.jsonBlob.join(',')}`);

// --------------------------------------------------------------- G9 mobile
const mobile = await context.newPage();
await mobile.setViewportSize({ width: 390, height: 844 });
await mobile.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
await mobile.waitForTimeout(2500);
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
check('G9', 'no mobile horizontal overflow', !overflow);

await browser.close();

const failed = results.filter((r) => !r.ok);
const logPath = path.join(HERE, 'quality-gate.log');
fs.writeFileSync(logPath, [
  `# ${new Date().toISOString()}  base=${BASE}  sessions=${limit}  hover=${hoverCapable}`,
  ...results.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name}${r.detail ? ' — ' + r.detail : ''}`),
  '',
].join('\n'));

console.log(`\nQUALITY GATE: ${failed.length ? `FAIL (${failed.length} rule${failed.length === 1 ? '' : 's'})` : `PASS (${results.length}/${results.length})`}`);
process.exit(failed.length ? 1 : 0);
