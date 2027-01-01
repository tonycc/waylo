// 端到端测试：一个 AI 都没有的新电脑，从装好、登录到做完一次小改动，全部在窗口里完成；再导出日志
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { project, temp, longer } from './fixture.ts';

const root = temp(), path = project(root), shots = process.env.SHOTS, out = join(root, '日志.txt');
const app = await _electron.launch({ executablePath: electron, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(import.meta.dirname, '..')], env: { ...process.env, WAYLO_DATA: join(root, 'user'), WAYLO_TEST_NEW: '1', WAYLO_TEST_AGENT: join(import.meta.dirname, 'mock-agent.mjs') } });
const failures = []; let n = 0;
try {
  const page = await app.firstWindow(); page.setDefaultTimeout(longer(15000)); page.on('pageerror', (e) => failures.push(e.message));
  const shot = async (name) => { if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: join(shots, `start-${++n}-${name}.png`) }); } };
  await app.evaluate(({ dialog, shell }, [p, o]) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); dialog.showSaveDialog = async () => ({ canceled: false, filePath: o }); shell.showItemInFolder = () => {}; }, [path, out]);
  // 登录不成功时说明原因，可以取消，也可以换一个
  await page.getByText('先接上一个 AI').waitFor(); await shot('new');
  await page.getByRole('button', { name: '登录 Codex' }).click(); await page.getByText('请在打开的网页上登录').waitFor(); await page.getByText('Codex 登录没有完成，可以再试一次。').waitFor(); await shot('failed');
  await page.getByRole('button', { name: '登录 Codex' }).click(); await page.getByRole('button', { name: '取消', exact: true }).last().click(); await page.getByRole('button', { name: '登录 Codex' }).waitFor();
  // 装好后直接接着登录，登录好了提示就消失
  await page.getByRole('button', { name: '安装并登录 Claude' }).click(); await page.getByText('正在安装').waitFor(); await shot('installing'); await page.getByText('请在打开的网页上登录').waitFor(); await page.getByText('先接上一个 AI').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '打开它的文件夹' }).click(); await page.getByLabel('想做什么、改什么').fill('把按钮改成绿色'); await page.keyboard.press('Enter'); await page.getByText('改好了，已经用上').waitFor(); assert.match(readFileSync(join(path, 'index.html'), 'utf8'), /#1f7a4d/);
  // 版本和导出日志：不带用户名、邮箱和密钥
  await app.evaluate((_, h) => { console.error(`[测试] ${h}/a someone@example.com sk-abcdefghijklmnop token=abcdefgh`); }, homedir());
  await page.getByRole('button', { name: '设置', exact: true }).click(); await page.getByRole('button', { name: '通用' }).click(); await page.getByText('从代码运行，不会自动更新').waitFor(); await shot('about');
  await page.getByRole('button', { name: '导出日志' }).click(); await page.getByText('日志已经导出').waitFor(); assert.ok(existsSync(out)); const text = readFileSync(out, 'utf8');
  assert.match(text, /版本：\d/); assert.match(text, /Claude：ready/); assert.match(text, /\[测试\] ~\/a <邮箱> <密钥> token=<密钥>/); assert.ok(!text.includes(homedir() + '/')); assert.ok(!text.includes('绿色'), '日志里不应该有对话');
  // 界面停掉后自己重新打开
  process.on('uncaughtException', (e) => { if (e.message !== 'Target crashed') { console.error(e); process.exit(1); } }); // Playwright 看到界面停掉时会自己报错
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(); }); 
  for (let i = 0; ; i++) { const ok = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript("!!document.querySelector('.side')").catch(() => false)).catch(() => false); if (ok) break; if (i > 60) throw new Error('界面没有重新打开'); await new Promise((r) => setTimeout(r, 150)); }
  assert.deepEqual(failures, []); console.log('新电脑：安装、登录、小改、导出日志、界面恢复都正常');
} catch (e) { console.error('停在：', (await app.windows()[0]?.locator('.log').innerText({ timeout: 2000 }).catch(() => ''))?.slice(-800)); throw e; } finally { await app.close().catch(() => {}); }
