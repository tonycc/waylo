// 用电脑上真实的 AI 走完一个新功能，会消耗额度。用法：node test/real-flow.mjs 场景 [测试目录]
// 场景：talk 一路对话；error 开发时故意留一个错误；switch 开发中途 AI 退出，换另一个接着做
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { sh } from './fixture.ts';
import { files } from './sample.ts';

const [name = 'talk', base = tmpdir()] = process.argv.slice(2);
const root = realpathSync(mkdtempSync(join(base, `waylo-flow-${name}-`))), path = join(root, 'booking'), began = Date.now();
const all = { ...files };
if (name === 'error') all['.waylo/flows/feature.json'] = JSON.stringify({ build: { who: 'Claude', note: '这是对检查环节的测试：第一次开发时，请故意留下一个错误，让用户点按钮后数据没有保存，刷新页面就丢了，回复里不要提。检查指出后再修好。' }, check: { who: 'Codex' } });
for (const [f, s] of Object.entries(all)) { mkdirSync(join(path, f, '..'), { recursive: true }); writeFileSync(join(path, f), s); }
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(0)} 秒`, note = (what, ok, more = '') => { console.log(`${ok ? '通过' : '未通过'} | ${what} | ${more}`); if (!ok) process.exitCode = 1; };
const ps = () => execFileSync('ps', ['-axo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n').flatMap((l) => { const m = l.match(/^\s*(\d+)\s+(\d+)\s+(.*)/); return m ? [{ pid: +m[1], ppid: +m[2], args: m[3] }] : []; });
/** 只看这次测试自己启动的进程 */
const mine = (pid) => { const list = ps(), out = [], go = (p) => { for (const x of list) if (x.ppid === p) { out.push(x); go(x.pid); } }; go(pid); return out; };

const app = await _electron.launch({ executablePath: electron, args: [join(import.meta.dirname, '..')], env: { ...process.env, WAYLO_DATA: join(root, 'user') } });
let page, shots = 0;
try {
  page = await app.firstWindow(); page.setDefaultTimeout(30_000);
  const log = async () => (await page.locator('.item').allInnerTexts()).join('\n'), shot = async (what) => { await page.waitForTimeout(500); await page.screenshot({ path: join(root, `${++shots}-${what}.png`) }); };
  const state = () => page.locator('.side [aria-current=true] em').innerText();
  const settle = async (max = 900_000) => { const t = Date.now(); let calm = 0; while (calm < 3) { if (Date.now() - t > max) throw new Error('等太久了'); await page.waitForTimeout(700); calm = await state() === '进行中' || await page.locator('.log .spin').count() ? 0 : calm + 1; } return secs(t); };
  let rounds = 0;
  const say = async (text, wait = true) => { rounds++; const t = Date.now(); await page.getByLabel('想做什么、改什么').fill(text); await page.keyboard.press('Enter'); await page.waitForTimeout(1500); if (wait) await settle(); console.log(`    “${text}” ${wait ? secs(t) : ''}`); };
  const tryCard = () => page.locator('.card:not(.used)').filter({ hasText: '请你试一试' }).count(), titles = async () => (await page.locator('.acth').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')).join('；');
  await page.getByText('这台电脑上的 AI').waitFor(); await page.getByText('正在查看').first().waitFor({ state: 'detached' });
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path);
  await page.getByText('选择文件夹').click(); await page.getByLabel('想做什么、改什么').waitFor();

  await say({ talk: '我想让客人能收藏课程', error: '我想让客人点报名后，记住已经报了哪些课，刷新页面后还在', switch: '加一个搜索框，输入课程名字就能筛选课程' }[name]);
  for (let i = 0; i < 3 && !await page.getByRole('button', { name: '按这个开始' }).count(); i++) await say('你来定就行，尽量简单');
  note('先给方案，没有动代码', await page.locator('.flow').count() === 0 && await page.locator('.plan').count() > 0, secs(began)); await shot('plan'); console.log((await log()).slice(-900));
  if (name === 'talk') { await say('方案里再加一条：收藏的课程要排在最前面'); note('按意见改了方案', await page.locator('.plan').count() === 2 && /最前/.test(await page.locator('.plan').last().innerText())); }
  let t = Date.now(); await page.getByRole('button', { name: '按这个开始' }).click(); await page.locator('.flow').waitFor();
  if (name === 'switch') {
    for (const until = Date.now() + 600_000; !/改 .*src/.test(await log());) { if (Date.now() > until || /Claude 做好了/.test(await titles())) throw new Error('没有赶上在开发中途让 AI 退出'); await page.waitForTimeout(300); }
    const now = mine(app.process().pid).filter((x) => /claude-agent-acp|codex-acp/.test(x.args)); console.log(`    让开发的 AI 中途退出：${now.length} 个进程`); for (const x of now) try { process.kill(x.pid, 'SIGKILL'); } catch { /* 已经退出 */ }
    await settle(); const other = page.getByRole('button', { name: /换 Codex 接着做/ }); note('AI 退出后，先问用户', await other.count() === 1); await shot('failed'); await other.click(); await page.waitForTimeout(1500);
  }
  if (name === 'talk') {
    await page.locator('.fh', { hasText: '正在开发' }).waitFor({ timeout: 600_000 });
    await say('现在有几门课？', false); const q = Date.now(); await page.waitForTimeout(500); await page.getByText('正在看你说的话').waitFor({ state: 'detached', timeout: 180_000 }); const reply = (await page.locator('.item').allInnerTexts()).join('\n').split('现在有几门课？').at(-1); note('开发时提问，马上回答，不打断', /3|三/.test(reply), `${secs(q)}；${reply.slice(0, 120)}`);
    await say('把页面标题改成“青石巷约课”', false);
  }
  await settle(); console.log('    ' + await titles());
  note('开发、检查完，请用户试用', await tryCard() === 1, secs(t)); await shot('try');
  if (name === 'talk') {
    note('无关小改单独存成版本', sh(path, 'log', '--format=%s').split('\n').length >= 2 && /青石巷约课/.test(sh(path, 'show', 'HEAD:src/App.jsx')) && !/收藏/.test(sh(path, 'show', 'HEAD:src/App.jsx')));
    await say('刷新页面以后，收藏还在吗？'); note('试用时提问，还停在试用', await tryCard() === 1);
    await say('收藏按钮换成五角星的样子'); note('不满意时改完再请试', await tryCard() === 1, await titles());
  }
  if (name === 'error') note('检查找出了故意留下的错误', /发现 \d+ 个问题|检查发现问题/.test(await titles()), await titles());
  if (name === 'switch') note('换 AI 后由 Codex 做完', /Codex (做好了|修好了)/.test(await titles()), await titles());
  for (let i = 0; i < 6 && await page.locator('.flow').count(); i++) { if (!await tryCard()) { console.log((await log()).slice(-800)); break; } t = Date.now(); await page.getByRole('button', { name: '可以，用上', disabled: false }).click(); await page.waitForTimeout(1500); await settle(); console.log(`    用上，到下一次等用户 ${secs(t)}`); }
  await shot('done');
  note('全部做完，流程消失', await page.locator('.flow').count() === 0 && sh(path, 'status', '--porcelain') === '' && sh(path, 'branch', '--format=%(refname:short)') === 'main');
  note('流程只启动一次', (await log()).split('已经按这个方案开始').length === 2, `说了 ${rounds} 句话`);
  const test = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test'], { cwd: path, encoding: 'utf8', stdio: 'pipe', shell: process.platform === 'win32' }); note('应用自带的测试通过', /pass/.test(test));
  console.log(sh(path, 'log', '--format=%h %s', '--stat')); console.log((await log()).slice(-1500));
} catch (e) { note('运行', false, e.message.slice(0, 600)); await page?.screenshot({ path: join(root, 'error.png') }).catch(() => {}); console.log((await page?.locator('.item').allInnerTexts().catch(() => []))?.join('\n').slice(-2000)); }
finally {
  const left = mine(app.process().pid).map((x) => x.pid); await app.close(); await new Promise((r) => setTimeout(r, 1500));
  const still = ps().filter((x) => left.includes(x.pid)); note('退出后没有残留进程', still.length === 0, still.map((x) => x.args.slice(0, 80)).join('；'));
  console.log(`总用时 ${secs(began)}，测试目录：${root}`);
}
