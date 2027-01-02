// 用电脑上真实的 AI 在一个 Electron 应用里做一次小改动，再走完一个新功能。会消耗额度，试用时会弹出应用的窗口。先构建，再运行：node test/real-desktop.mjs [测试目录]
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { desktop, sh } from './fixture.ts';

const root = realpathSync(mkdtempSync(join(process.argv[2] ?? tmpdir(), 'waylo-desktop-'))), path = desktop(root), mine = join(root, '平时的数据'), began = Date.now(), LIMIT = 20 * 60_000;
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(0)} 秒`, note = (what, ok, more = '') => { console.log(`${ok ? '通过' : '未通过'} | ${what} | ${more}`); if (!ok) process.exitCode = 1; };
const app = await _electron.launch({ executablePath: electron, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(import.meta.dirname, '..')], env: { ...process.env, WAYLO_DATA: join(root, 'user'), BOOKING_DATA: mine } });
let page, shots = 0;
try {
  page = await app.firstWindow(); page.setDefaultTimeout(30_000);
  const call = (m, ...x) => page.evaluate(async ([m, x]) => { const r = await window.waylo.call(m, x); if (!r.ok) throw new Error(r.error); return r.value; }, [m, x]), shot = async (what) => { await page.waitForTimeout(500); await page.screenshot({ path: join(root, `${++shots}-${what}.png`) }); };
  for (let t = Date.now(); (await call('init')).agents.some((x) => x.status === 'checking') && Date.now() - t < 60_000;) await page.waitForTimeout(300);
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path); await page.getByRole('button', { name: '打开文件夹' }).click(); await page.getByRole('button', { name: '打开应用' }).waitFor();
  const settle = async () => { for (let n = 0; n < 3;) { if (Date.now() - began > LIMIT) throw new Error('总时间太长，停下'); await page.waitForTimeout(700); n = (await call('init')).tasks.some((t) => t.status === 'running' || t.talking) ? 0 : n + 1; } };
  const say = async (text) => { const t = Date.now(); await page.getByLabel('想做什么、改什么').fill(text); await page.keyboard.press('Enter'); await page.waitForTimeout(1500); await settle(); console.log(`    “${text}” ${secs(t)}`); };
  const press = async (name) => { const t = Date.now(); await page.getByRole('button', { name, disabled: false }).last().click(); await page.waitForTimeout(1500); await settle(); console.log(`    点“${name}” ${secs(t)}`); };
  const count = (text) => page.locator('.card:not(.used)').filter({ hasText: text }).count(), html = () => readFileSync(join(path, 'index.html'), 'utf8'), before = html();

  await say('把报名按钮改成绿色'); note('小改动：改好、启动检查过、有前后对比', html() !== before && await page.locator('.ba img').count() === 2); await shot('small');
  await say('加一个新功能：点报名前先填姓名，报名后在下面的名单里显示，关掉应用再打开名单还在。只分一个任务，不用先做原型');
  for (let i = 0; i < 3 && !await page.getByRole('button', { name: '按这个开始' }).count(); i++) await say('你来定就行，尽量简单，只分一个任务');
  note('先给方案', await page.locator('.plan').count() > 0); await press('按这个开始');
  if (await count('先看看样子对不对')) await press('就照这个做');
  note('开发、检查完，请用户试用', await count('请你试一试') === 1, secs(began)); await shot('try'); console.log(await page.locator('.card:not(.used)').last().innerText());
  await page.getByRole('button', { name: '打开应用，试新的版本' }).last().click(); await page.getByText('应用已经在它自己的窗口里打开').waitFor({ timeout: 60_000 }); note('新版本在自己的窗口里打开', true); await shot('open');
  await press('可以，用上'); note('用上，流程消失', await page.locator('.flow').count() === 0 && sh(path, 'status', '--porcelain') === '', secs(began)); await shot('done');
  console.log((await page.locator('.acth').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')).join('；')); console.log(sh(path, 'log', '--format=%h %s', '--stat'));
} catch (e) { note('运行', false, e.message.slice(0, 600)); await page?.screenshot({ path: join(root, 'error.png') }).catch(() => {}); console.log((await page?.locator('.item').allInnerTexts().catch(() => []))?.join('\n').slice(-2000)); }
finally { await app.close(); console.log(`总用时 ${secs(began)}，测试目录：${root}`); }
