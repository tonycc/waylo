// 用电脑上真实的 Claude Code 或 Codex 走一遍界面小改，会消耗少量额度。用法：node test/real.mjs Claude [测试目录]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { sh } from './fixture.ts';
import { files } from './sample.ts';

const [agent = 'Claude', base = tmpdir()] = process.argv.slice(2);
const root = realpathSync(mkdtempSync(join(base, `waylo-real-${agent}-`))), path = join(root, 'booking');
for (const [f, s] of Object.entries(files)) { mkdirSync(join(path, f, '..'), { recursive: true }); writeFileSync(join(path, f), s); }

const note = (name, ok, more = '') => { console.log(`${ok ? '通过' : '未通过'} | ${name} | ${more}`); if (!ok) process.exitCode = 1; };
const app = await _electron.launch({ executablePath: electron, args: [join(import.meta.dirname, '..')], env: { ...process.env, WAYLO_DATA: join(root, 'user'), WAYLO_TIMES: '1' } });
app.process().stdout.on('data', (b) => { for (const l of String(b).split('\n')) if (l.includes('[用时]')) console.log('    ' + l.trim()); });
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(1)} 秒`;
try {
  const page = await app.firstWindow(); page.setDefaultTimeout(240_000);
  const css = () => readFileSync(join(path, 'src/app.css'), 'utf8'), log = async () => (await page.locator('.item').allInnerTexts()).join('\n').slice(-1500);
  const finish = async () => { await page.waitForTimeout(1000); await page.getByRole('button', { name: '先停下' }).waitFor({ state: 'detached' }); };
  const say = async (text) => { const t = Date.now(); await page.getByLabel('想做什么、改什么').fill(text); await page.keyboard.press('Enter'); await finish(); return secs(t); };
  const fresh = async () => { await page.locator('.pj div.lat').first().hover(); await page.getByRole('button', { name: /^在“.*”里开始新会话$/ }).first().click(); await page.getByText('这次想做什么？').waitFor(); };
  await page.locator('.side .foot').waitFor(); await page.getByText('正在查看').first().waitFor({ state: 'detached' });
  console.log('电脑上的 AI：' + (await page.locator('.gr').allInnerTexts()).slice(-2).join('，').replace(/\n+/g, ' '));
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path);
  await page.getByRole('button', { name: '打开文件夹' }).click();
  let t = Date.now(); await page.getByLabel('想做什么、改什么').waitFor(); note('直接进入对话，预览默认关闭', await page.locator('.view').count() === 0, secs(t));
  await page.locator('.tools .tb').first().click(); await page.getByRole('button', { name: `只用 ${agent}` }).click();
  // 只聊天时：不存档、不装组件，也不动项目
  const files0 = () => readdirSync(path).sort().join(); const was = files0();
  let used = await say('现在有几门课？'); note('还没准备时提问，只有回答', files0() === was && /3|三/.test(await log()) && await page.locator('.item').count() === 2, used + '；' + (await log()).slice(-200));
  await fresh(); t = Date.now(); await page.getByRole('button', { name: '打开预览' }).click(); await page.getByText('正在使用').waitFor(); note('安装组件并启动预览', true, secs(t));

  used = await say('把报名按钮改成绿色，再大一点');
  const done = await page.getByText('改好了，已经用上').count(); note('界面小改', done === 1 && !css().includes('#1f3c93') && sh(path, 'status', '--porcelain') === '', used); console.log(await log());
  await page.screenshot({ path: join(root, 'done.png') });
  if (done) { await page.getByRole('button', { name: '回退到这次改动之前' }).click(); await page.getByText('这次改动已经回退').waitFor(); note('回退', css() === files['src/app.css']); }

  const head = sh(path, 'rev-parse', 'HEAD');
  await fresh(); used = await say('现在有几门课？'); note('提问', sh(path, 'rev-parse', 'HEAD') === head && /3|三/.test(await log()), used + '；' + (await log()).slice(-200));
  await fresh(); used = await say('标题有点小，不太显眼'); note('说得含糊的小改', await page.getByText('改好了，已经用上').count() === 1, used + '；' + (await log()).slice(-300));
  const head2 = sh(path, 'rev-parse', 'HEAD');
  await fresh(); used = await say('课程报满后，让客人可以排候补'); note('新功能先给方案或先问清楚，不动代码', sh(path, 'rev-parse', 'HEAD') === head2 && await page.locator('.flow').count() === 0, used + '；' + (await log()).slice(-300));

  await fresh(); await page.getByLabel('想做什么、改什么').fill('把标题改成“青石巷约课”'); await page.keyboard.press('Enter');
  await page.locator('.log .spin').first().waitFor(); await page.waitForTimeout(3000); t = Date.now(); await page.getByRole('button', { name: '先停下' }).click(); await page.getByText('已经停下，项目没有受影响').waitFor(); note('中途停下', sh(path, 'rev-parse', 'HEAD') === head2 && sh(path, 'status', '--porcelain') === '', secs(t));
  assert.equal(sh(path, 'branch', '--format=%(refname:short)'), 'main');
} catch (e) { note('运行', false, e.message.slice(0, 500)); } finally { await app.close(); console.log('测试目录：' + root); }
