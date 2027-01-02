// 端到端测试：真实的 Waylo 窗口和一个真实的 Electron 应用，用假 agent 走完小改动和一个新功能，在应用自己的窗口里试用
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { desktop, sh, temp, longer } from './fixture.ts';

const root = temp(), path = desktop(root), mine = join(root, '平时的数据'), shots = process.env.SHOTS; mkdirSync(mine);
const box = process.getuid?.() === 0;
const app = await _electron.launch({ executablePath: electron, args: [...(box ? ['--no-sandbox'] : []), join(import.meta.dirname, '..')], env: { ...process.env, ...(box && { ELECTRON_DISABLE_SANDBOX: '1' }), WAYLO_DATA: join(root, 'user'), WAYLO_TEST_AGENT: join(import.meta.dirname, 'mock-agent.mjs'), BOOKING_DATA: mine } });
const failures = []; let n = 0, page;
const times = (dir) => (existsSync(join(dir, 'times.txt')) ? Number(readFileSync(join(dir, 'times.txt'), 'utf8')) : 0), alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what, fn) => { for (let i = 0; i < longer(200); i++) { if (fn()) return; await page.waitForTimeout(100); } throw new Error(`等太久了：${what}`); };
try {
  page = await app.firstWindow(); page.setDefaultTimeout(longer(30000)); page.on('pageerror', (e) => failures.push(e.message));
  const shot = async (name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: join(shots, `desktop-${++n}-${name}.png`) }); } };
  const say = async (text) => { await page.getByLabel('想做什么、改什么').fill(text); await page.keyboard.press('Enter'); }, view = page.locator('.view');
  await page.locator('.side .foot').getByText('可以用').waitFor();
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path);
  await page.getByRole('button', { name: '打开文件夹' }).click(); await page.getByRole('button', { name: '打开应用' }).waitFor(); await shot('home');

  // 小改动：在后台启动检查，有改之前和改之后的样子；不动用户平时的数据，也不留下应用写的文件
  const T = Date.now(); await say('把按钮改成绿色'); await page.getByText('改好了，已经用上').waitFor({ timeout: 150000 }); console.log('小改动用了', Date.now() - T); assert.equal(await page.locator('.ba img').count(), 2); assert.match(readFileSync(join(path, 'index.html'), 'utf8'), /#1f7a4d/); assert.equal(times(mine), 0, '检查不能用用户平时的数据');
  assert.doesNotMatch(sh(path, 'ls-files'), /last-run/); await shot('small');
  await page.locator('.acth').first().click(); await page.getByText('应用能正常打开').waitFor(); assert.equal(await page.getByText('手机上显示正常').count(), 0);
  // 改坏了要发现
  await say('改坏它'); await page.getByText('改好了，已经用上').nth(1).waitFor(); await page.locator('.acth').last().click(); await page.getByText('检查发现 1 个问题').waitFor(); assert.doesNotMatch(readFileSync(join(path, 'index.html'), 'utf8'), /throw/);

  // 检查时应用在项目里写了一个文件，那是应用自己的，这里先去掉
  writeFileSync(join(path, '.git/info/exclude'), 'last-run.txt\n');
  await page.locator('.acts').getByRole('button', { name: '打开应用' }).last().click(); await view.getByText('应用已经在它自己的窗口里打开').waitFor(); await shot('open'); assert.equal(times(mine), 1);
  const pid = () => Number(readFileSync(join(path, 'last-run.txt'), 'utf8')), first = pid(); assert.ok(alive(first));
  await view.getByRole('button', { name: '切到应用窗口' }).click(); await page.waitForTimeout(300); assert.equal(times(mine), 1, '切换窗口不应该再启动一次');
  await page.getByRole('button', { name: '收起侧面板' }).click(); await page.waitForTimeout(500); assert.ok(alive(first), '收起侧面板不应该关掉应用');

  // 新功能：检查后请用户在应用自己的窗口里试，用单独的数据
  await say('做功能：留错的候补按钮'); await page.getByText('方案：候补').waitFor(); await page.getByRole('button', { name: '按这个开始' }).click();
  await page.getByText('“留错的候补按钮”做好了，请你试一试').waitFor(); await page.getByText('不会动到它们').waitFor(); await page.getByText('Claude 发现 1 个问题').waitFor(); assert.equal(await page.getByText('试用前，我先操作一遍').count(), 0); assert.ok(alive(first), '检查不应该关掉用户正在用的应用'); await shot('try');
  await page.getByRole('button', { name: '打开应用，试新的版本' }).click(); await view.getByText('应用已经在它自己的窗口里打开').waitFor(); await view.getByText('新版本，还没用上').waitFor(); await until('关掉旧的', () => !alive(first)); assert.equal(times(mine), 1, '试用不能动用户平时的数据'); await shot('trial');
  // 试用后再提要求：关掉窗口，改好重新检查
  await say('字再大一点'); await page.getByText('请你试一试').nth(1).waitFor(); await view.getByRole('button', { name: '打开新版本' }).click(); await view.getByText('应用已经在它自己的窗口里打开').waitFor();
  await page.getByRole('button', { name: '可以，用上', disabled: false }).click(); await page.getByText('做好了，已经用上').waitFor(); assert.match(readFileSync(join(path, 'index.html'), 'utf8'), /候补按钮[\s\S]*字再大一点|字再大一点[\s\S]*候补按钮/); assert.doesNotMatch(sh(path, 'ls-files'), /last-run/);

  // 开着的时候又改了：提示重新启动。用户自己关掉窗口，就显示没有打开
  await view.getByRole('button', { name: '打开应用', exact: true }).click(); await view.getByText('应用已经在它自己的窗口里打开').waitFor(); assert.equal(times(mine), 2); await say('改标题'); await view.getByText('打开的还是改动之前的样子').waitFor(); await shot('stale');
  await view.getByRole('button', { name: '重新启动' }).click(); await until('重新启动', () => times(mine) === 3); await view.getByRole('button', { name: '切到应用窗口' }).waitFor();
  if (process.platform !== 'win32') process.kill(pid(), 'SIGTERM'); else await view.getByRole('button', { name: '关闭应用' }).click();
  await view.getByText('应用会在它自己的窗口里打开').waitFor(); await shot('closed');
  // 启动不了时说明原因
  writeFileSync(join(path, 'main.js'), 'throw new Error("缺了一块")'); await view.getByRole('button', { name: '打开应用', exact: true }).click(); await view.getByText('应用没有启动起来').waitFor({ timeout: longer(20000) }); await view.getByText('缺了一块').waitFor(); await shot('failed');
  sh(path, 'checkout', '--', 'main.js'); await view.getByRole('button', { name: '再试一次' }).click(); await view.getByRole('button', { name: '切到应用窗口' }).waitFor();
  const left = pid(); await app.close(); page.waitForTimeout = (ms) => new Promise((r) => setTimeout(r, ms)); await until('退出后关掉应用', () => !alive(left));
  assert.deepEqual(failures, []); console.log('桌面应用测试通过');
} catch (e) { console.error('停在：', (await app.windows()[0]?.locator('.wl').innerText({ timeout: 2000 }).catch(() => ''))?.slice(-1500)); console.error(failures.join('\n')); if (shots) await page?.screenshot({ path: join(shots, 'desktop-error.png') }).catch(() => {}); throw e; } finally { await app.close().catch(() => {}); }
