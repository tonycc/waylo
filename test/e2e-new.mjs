// 端到端测试：在真实窗口里从零做一个新项目，用假 agent 走完原型、开发、检查、操作一遍和试用，再从列表移除
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { sh, temp, longer } from './fixture.ts';

const root = temp(), place = join(root, '我的项目'), path = join(place, '约课小站'), shots = process.env.SHOTS; mkdirSync(place);
const launch = () => _electron.launch({ executablePath: electron, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), ...(shots ? ['--force-device-scale-factor=2'] : []), join(import.meta.dirname, '..')], env: { ...process.env, WAYLO_DATA: join(root, 'user'), WAYLO_TEST_AGENT: join(import.meta.dirname, 'mock-agent.mjs') } });
let app = await launch(); const failures = []; let n = 0, page;
try {
  page = await app.firstWindow(); page.setDefaultTimeout(longer(20000)); page.on('pageerror', (e) => failures.push(e.message));
  const shot = async (name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: join(shots, `new-${++n}-${name}.png`) }); } };
  const say = async (text) => { await page.getByLabel('想做什么、改什么').fill(text); await page.keyboard.press('Enter'); };
  /** 预览里正在显示的页面 */
  const inside = (code) => app.evaluate(async ({ webContents }, c) => { for (const w of webContents.getAllWebContents()) if (w.getType() === 'webview') { const r = await w.executeJavaScript(c).catch(() => ''); if (r) return r; } return ''; }, code);
  const shows = async (text) => { for (let i = 0; i < 100; i++) { if ((await inside('document.body.innerText')).includes(text)) return; await page.waitForTimeout(100); } throw new Error(`预览里没有“${text}”`); };
  await page.locator('.side .foot').getByText('可以用').waitFor(); await page.getByText('还没有项目').waitFor(); await shot('first'); // 第一次打开就是主界面
  await page.getByLabel('给项目起个名字').fill('约课小站');
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, place);
  await page.getByRole('button', { name: '换个位置' }).click(); await page.getByText(`放在 ${place}`).waitFor(); await shot('create');
  await page.getByRole('button', { name: '新建', exact: true }).click(); await page.getByText('想做一个什么？').waitFor(); await shot('blank'); assert.equal(sh(path, 'log', '--format=%s'), '新建项目');

  await say('做一个约课网页：忘存的报名'); await page.getByText('方案：约课网页').waitFor(); await page.getByText('名单只存在这台电脑的浏览器里').waitFor(); await shot('plan');
  await page.getByRole('button', { name: '按这个开始' }).click(); await page.getByText('先看看样子对不对').waitFor(); assert.equal(await page.locator('.view').count(), 0, '预览应该默认关闭');
  await page.getByRole('button', { name: '打开原型' }).click(); await shows('原型：约课'); await page.locator('.view').getByText('等你确认').waitFor(); await shot('proto');
  // 对话变窄时，项目名称和分支名要完整
  assert.deepEqual(await page.locator('.where').evaluate((e) => [...e.querySelectorAll('.wf .cut, .wb .cut')].map((x) => [x.textContent, x.scrollWidth <= x.clientWidth])), [['约课小站', true], ['main', true]]);
  // 预览打开后对话变窄，进度行里的文字和箭头不能叠在一起
  assert.ok(await page.locator('.fh').evaluate((e) => { const r = [...e.children].map((x) => x.getBoundingClientRect()).filter((x) => x.width); return e.scrollWidth <= e.clientWidth && r.every((x, i) => !i || x.left >= r[i - 1].right - 1) && [...e.children].every((x) => x.tagName !== 'SMALL' || x.scrollWidth <= x.clientWidth); }), '进度行挤在一起了');
  await say('标题再大一点'); await shows('标题再大一点'); await page.getByRole('button', { name: '就照这个做', disabled: false }).click();

  await page.getByText('试用前，我先操作一遍').waitFor(); await shot('steps'); assert.equal(await page.getByText('正在按步骤操作').count(), 0, '确认之前不能操作'); assert.equal(await page.getByText('留给你自己试').count(), 1);
  await page.getByRole('button', { name: '开始操作' }).click();
  // 故意留下“点了没有保存”：要在请用户试用之前发现，并修好
  await page.getByText('第 2 步没有通过').waitFor(); await page.getByText('操作过一遍，2 步都通过').waitFor(); await page.getByText('“忘存的报名”做好了，请你试一试').waitFor(); assert.equal(await page.getByText('试用前，我先操作一遍').count(), 1, '步骤没变时不再问');
  await page.getByRole('button', { name: '打开预览，看新的样子' }).last().click(); await shows('拉坯入门'); assert.doesNotMatch(await inside('document.body.innerText'), /测试小明/, '测试内容不能留在用户的预览里'); await shot('try');
  await page.getByRole('button', { name: '可以，用上' }).click(); await page.getByText('做好了，已经用上').waitFor(); await page.locator('.flow').waitFor({ state: 'detached' }); await shows('拉坯入门'); await page.getByText('正在使用').waitFor(); await shot('done');
  assert.match(readFileSync(join(path, 'app.js'), 'utf8'), /localStorage\.setItem/); assert.deepEqual(readdirSync(path).sort(), ['.git', '.gitignore', 'app.js', 'index.html']); assert.equal(sh(path, 'status', '--porcelain'), '');
  for (const [text, want] of [['把标题改一下', '青石巷约课']]) { await say(text); await page.getByText('改好了，已经用上').waitFor(); await shows(want); }

  // 用上以后，原型和方案还能在侧面板里找到；项目文件夹里的文档和原型也在
  mkdirSync(join(path, 'docs/原型'), { recursive: true }); writeFileSync(join(path, 'docs/说明.md'), '---\na: 1\n---\n# 约课说明\n\n<p align="center">给客人看的</p>\n\n| 课 | 时间 |\n|---|---|\n| 拉坯 | 周六 |\n\n见 [首页](../index.html)'); writeFileSync(join(path, 'docs/原型/首页 草稿.html'), '<h1>草稿</h1>'); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('button', { name: '文档', exact: true }).click(); await page.getByRole('region', { name: '方案' }).getByRole('button', { name: /约课网页/ }).waitFor(); await shot('docs'); await page.locator('.lb', { hasText: '说明.md' }).click(); await page.locator('.paper td', { hasText: '拉坯' }).waitFor(); assert.doesNotMatch(await page.locator('.paper').innerText(), /align|a: 1/); await page.locator('.paper .fl[title^="index.html"]').waitFor(); await shot('doc');
  await page.getByRole('button', { name: '返回列表' }).click(); await page.locator('.lb', { hasText: '约课网页' }).click(); await page.locator('.paper').getByText('名单只存在这台电脑的浏览器里').waitFor(); await shot('plan-done');
  await page.getByRole('button', { name: '原型', exact: true }).click(); await shows('标题再大一点'); await page.getByRole('button', { name: '返回列表' }).click(); await page.locator('.lb').nth(1).waitFor(); await shot('looks'); await page.locator('.lb', { hasText: '首页 草稿' }).click(); await shows('草稿'); await page.getByRole('button', { name: '返回列表' }).click(); await page.locator('.lb', { hasText: '约课网页' }).click(); await shows('原型：约课'); await shot('look');
  rmSync(join(path, 'docs'), { recursive: true }); await page.getByRole('button', { name: '应用预览', exact: true }).click();

  // 左侧列出全部项目和各自的会话，点会话直接切换
  const side = page.locator('.side'), proj = (name) => page.locator('.pj', { has: page.getByRole('button', { name: `收起：${name}` }).or(page.getByRole('button', { name: `展开：${name}` })) });
  await page.getByRole('button', { name: '新建项目', exact: true }).click(); await page.getByLabel('给项目起个名字').fill('第二个'); await page.getByRole('button', { name: '新建', exact: true }).click(); await page.getByText('在“第二个”里开始新会话').waitFor();
  assert.equal(await page.locator('.view').count(), 0); assert.equal(await page.locator('.pj').count(), 2); await proj('第二个').getByText('还没有会话').waitFor(); await say('现在有多少门课'); await page.getByText('现在有 3 门课。').waitFor(); await proj('第二个').locator('[aria-current=true]').waitFor(); await shot('two');
  await proj('约课小站').locator('ul .row').first().click(); await page.getByText('方案：约课网页').waitFor(); assert.equal(await page.getByText('现在有 3 门课。').count(), 0); assert.deepEqual(await side.locator('.pn').allInnerTexts().then((x) => x.map((t) => t.trim().split('\n').at(-1))), ['第二个', '约课小站'], '切换后顺序不变');
  await page.getByRole('button', { name: '收起：约课小站' }).click(); assert.equal(await proj('约课小站').locator('ul').count(), 0); await page.getByRole('button', { name: '展开：约课小站' }).click();
  // 重新打开时直接回到上次的项目
  await app.close(); app = await launch(); page = await app.firstWindow(); page.setDefaultTimeout(longer(20000)); page.on('pageerror', (e) => failures.push(e.message));
  await page.getByText('在“约课小站”里开始新会话').waitFor(); assert.equal(await page.locator('.pj').count(), 2); await shot('again');
  await page.locator('.pj', { hasText: '约课小站' }).locator('div.lat').hover(); await page.getByRole('button', { name: '从列表移除：约课小站' }).click(); await page.getByText('“约课小站”已从列表移除').waitFor(); await page.getByText('在“第二个”里开始新会话').waitFor(); assert.equal(await page.locator('.pj').count(), 1); assert.ok(existsSync(join(path, 'index.html')));
  await page.locator('.pj div.lat').hover(); await page.getByRole('button', { name: '从列表移除：第二个' }).click(); await page.getByText('还没有项目').waitFor(); await page.getByLabel('给项目起个名字').waitFor(); await shot('removed');
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path); await page.getByRole('button', { name: '打开文件夹' }).click(); await page.locator('.pj ul .row').first().waitFor(); assert.equal(await page.locator('.pj ul .row em').count(), 1, '记录应该还在');
  assert.deepEqual(failures, []); console.log('新建项目测试通过');
} catch (e) { console.error('停在：', (await app.windows()[0]?.locator('.log').innerText({ timeout: 2000 }).catch(() => ''))?.slice(-800)); console.error(failures.join('\n')); if (shots) await page?.screenshot({ path: join(shots, 'new-error.png') }).catch(() => {}); throw e; } finally { await app.close(); }
