// 端到端测试：启动真实的 Waylo 窗口，用假 agent 走完界面小改和一个新功能。需要先构建（npm run e2e 会自动构建）
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { project, sh, temp, longer } from './fixture.ts';

const root = temp(), path = project(root), shots = process.env.SHOTS;
const launch = (user) => _electron.launch({
  executablePath: electron, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(import.meta.dirname, '..')],
  env: { ...process.env, WAYLO_DATA: join(root, user), WAYLO_TEST_AGENT: join(import.meta.dirname, 'mock-agent.mjs') },
});
const app = await launch('user');
const failures = []; let n = 0;
app.process().stderr.on('data', (b) => { if (/\[engine\]|Uncaught|TypeError/.test(String(b))) failures.push(String(b)); });
const html = () => readFileSync(join(path, 'index.html'), 'utf8');
try {
  const page = await app.firstWindow(); page.setDefaultTimeout(longer(20000));
  page.on('pageerror', (e) => failures.push(e.message));
  const shot = async (name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: join(shots, `${++n}-${name}.png`) }); } };
  const fresh = async () => { for (let i = 0; ; i++) { /* 列表刚好在动时鼠标会移开，按钮又藏起来，再指一次 */ await page.locator('.pj div.lat').first().hover(); try { await page.getByRole('button', { name: /^在“.*”里开始新会话$/ }).first().click({ timeout: 3000 }); break; } catch (e) { if (i > 3) throw e; } } await page.getByText('这次想做什么？').waitFor(); };
  const say = async (text) => { await page.getByLabel('想做什么、改什么').fill(text); await page.keyboard.press('Enter'); };
  await page.locator('.side .foot').getByText('可以用').waitFor(); await shot('start');
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path);
  await page.getByRole('button', { name: '打开文件夹' }).click(); await page.getByLabel('想做什么、改什么').waitFor(); await shot('home');
  assert.equal(await page.locator('.view').count(), 0, '预览应该默认关闭');
  // 输入框下面显示项目名称和分支，点名称看目录；在别的工具里换了分支，回到窗口时更新
  await page.getByRole('button', { name: '项目：booking，看项目目录' }).click(); await page.locator('.fm').getByText(path, { exact: true }).waitFor(); await shot('folder'); await page.keyboard.press('Escape'); await page.getByLabel('代码分支：main', { exact: true }).waitFor();
  sh(path, 'switch', '-qc', 'try-a-very-long-branch-name/for-the-waiting-list-on-the-booking-page'); await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.getByLabel(/^代码分支：try-a/).waitFor(); await shot('branch');
  assert.ok(await page.locator('.where').evaluate((el) => el.scrollWidth <= el.clientWidth && el.lastElementChild.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1), '分支名太长时不应该超出');
  sh(path, 'switch', '-q', 'main'); await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.getByLabel('代码分支：main', { exact: true }).waitFor();
  await page.getByRole('button', { name: '打开预览' }).click(); await page.getByText('正在使用').waitFor(); await shot('preview');

  // 侧面板里的文档：项目文件夹里的 Markdown，可以点进去看，再回到列表
  await page.getByRole('button', { name: '原型', exact: true }).click(); await page.getByText('还没有原型').waitFor(); await page.getByRole('button', { name: '文档', exact: true }).click(); await page.getByText('还没有文档').waitFor(); await shot('empty-docs');
  await page.getByRole('button', { name: '应用预览', exact: true }).click(); await page.getByText('正在使用').waitFor();
  const sizes = await app.evaluate(async ({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === 'webview').executeJavaScript('innerWidth'));
  assert.ok(Math.abs(sizes - (await page.locator('.stage').boundingBox()).width) < 3, `预览宽度不对：${sizes}`);

  await say('把按钮改成绿色'); await page.locator('.log .dots').first().waitFor(); assert.equal(await page.locator('.flow').count(), 0, '小改不应该显示流程'); await shot('running');
  await page.getByText('改好了，已经用上').waitFor(); assert.match(html(), /#1f7a4d/); await page.getByRole('button', { name: '收起侧面板' }).click(); assert.equal(await page.locator('.ba img').count(), 2); await shot('done');
  await page.locator('.acts').getByRole('button', { name: '技术详情' }).click(); await page.locator('.diff').waitFor(); await shot('tech'); await page.getByRole('button', { name: '收起侧面板' }).click();
  await page.getByRole('button', { name: '回退到这次改动之前' }).click(); await page.getByText('这次改动已经回退').waitFor(); assert.match(html(), /#1f3c93/);

  await fresh(); await say('改坏它');
  await page.getByText('改好了，已经用上').waitFor(); await page.locator('.acth').click(); await page.getByText('检查发现 2 个问题').waitFor(); assert.doesNotMatch(html(), /throw/); await shot('fixed');
  // 修小问题：在真实的页面上，改之前点了没反应，改之后有反应，才说修好
  await fresh(); await say('直接改：点报名没反应，先修错'); await page.getByText('改之前没有看到“已报名”，改之后正常').waitFor(); await page.locator('.acth').click(); await page.getByText('操作了一遍，还是不行').waitFor(); assert.match(html(), /已报名/); await shot('proved');
  await fresh(); await say('改登录'); await page.getByText('这次的改动比较大').waitFor(); assert.equal(await page.locator('.view').count(), 0); await shot('ask');
  await page.getByRole('button', { name: '打开预览，看新的样子' }).click(); await page.getByText('新版本，还没用上').waitFor(); await shot('ask-preview');
  await page.getByRole('button', { name: '不要这次改动' }).click(); await page.getByText('项目还是原来的样子').waitFor(); assert.equal(existsSync(join(path, 'login.html')), false);
  await fresh(); await say('现在有多少门课'); await page.getByText('现在有 3 门课。').waitFor(); assert.equal(await page.locator('.item').count(), 2); await shot('question');
  // 新功能：确认方案后走一次流程，开发时可以继续说话
  await page.getByRole('button', { name: '收起侧面板' }).click(); await fresh(); await say('做功能：留错的候补按钮、慢慢做的人数、不要的'); await page.getByText('方案：候补').waitFor(); assert.equal(await page.locator('.flow').count(), 0, '确认前不应该显示流程'); await shot('plan');
  // 方案一出来就能在侧面板里看；右上角的按钮展开，再点收起
  await page.getByRole('button', { name: '展开侧面板' }).click(); await page.getByRole('button', { name: '文档', exact: true }).click(); await page.locator('.paper h3', { hasText: '候补' }).first().waitFor(); await page.locator('.view').getByText('等你确认').waitFor(); await shot('plan-doc'); await page.getByRole('button', { name: '收起侧面板' }).click(); assert.equal(await page.locator('.view').count(), 0);
  await page.getByRole('button', { name: '这次不做“不要的”' }).click(); await page.getByRole('button', { name: '按这个开始' }).click(); await page.locator('.flow').waitFor();
  await page.getByText('试用前，我先操作一遍').waitFor(); await page.getByRole('button', { name: '我自己试' }).click();
  await page.getByText('“留错的候补按钮”做好了，请你试一试').waitFor(); await page.getByText('发现 1 个问题').waitFor(); assert.doesNotMatch(html(), /候补按钮/); assert.equal(await page.locator('.flow li').count(), 4, '进度卡片默认列出全部步骤'); await shot('try');
  // 开着新版本的预览点“用上”，第二个任务要能正常开始。副本删除途中被重新打开的情况由 flow.test 稳定重现
  await page.getByRole('button', { name: '打开预览，看新的样子' }).last().click(); await page.getByText('新版本，还没用上').waitFor(); await page.locator('webview').first().waitFor();
  await page.getByRole('button', { name: '可以，用上' }).click(); await page.getByText('Claude 正在开发：慢慢做的人数').waitFor(); assert.match(html(), /候补按钮/); await say('现在有多少门课'); await page.getByText('现在有 3 门课。').waitFor(); await shot('flow-talk'); await page.getByRole('button', { name: '收起侧面板' }).click();
  await page.getByRole('button', { name: '我自己试', disabled: false }).click();
  await page.getByText('“慢慢做的人数”做好了，请你试一试').waitFor(); await page.getByRole('button', { name: '暂停', exact: true }).click(); await page.getByText('已暂停：').waitFor(); await shot('paused'); await page.locator('.flow').getByRole('button', { name: '接着走' }).click();
  await page.getByRole('button', { name: '可以，用上', disabled: false }).click(); await page.getByText('全部做完了').waitFor(); await page.locator('.flow').waitFor({ state: 'detached' }); await shot('flow-done');
  await fresh(); await say('现在有多少门课'); await page.getByText('现在有 3 门课。').waitFor();
  // 粘贴截图、选文件，一起发给 AI；不在最前面时用系统通知提醒，点通知回到任务
  await app.evaluate(({ Notification, BrowserWindow }) => { globalThis.told = []; Notification.isSupported = () => true; Notification.prototype.show = function () { globalThis.told.push(this); }; BrowserWindow.prototype.isFocused = () => false; });
  await fresh();
  await page.getByLabel('想做什么、改什么').evaluate((el) => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array([137, 80, 78, 71])], '截图.png', { type: 'image/png' })); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); });
  await page.getByLabel('选择要加的文件').setInputFiles({ name: '说明.txt', mimeType: 'text/plain', buffer: Buffer.from('周六上课') });
  await page.getByRole('button', { name: '去掉：说明.txt' }).waitFor(); await shot('files');
  await page.getByRole('button', { name: '发送' }).click(); await page.getByText('图片 1 张；看到了文字').waitFor(); assert.equal(await page.getByRole('button', { name: /^去掉：/ }).count(), 0); await shot('files-sent');
  await fresh(); await page.waitForTimeout(2000);
  assert.equal(await app.evaluate(() => globalThis.told.at(-1).title), '“看一下我附上的文件”做完了'); await app.evaluate(() => globalThis.told.at(-1).emit('click')); await page.getByText('图片 1 张；看到了文字').waitFor();
  // 有没存档的改动：直接进入对话，说了要改什么以后再问
  writeFileSync(join(path, 'notes.md'), 'x');
  await fresh(); await say('改标题'); await page.getByText('你有 1 处改动还没有存档').waitFor(); await shot('unsaved');
  await page.getByRole('button', { name: '存好并继续' }).click(); await page.getByText('改好了，已经用上').waitFor(); assert.match(html(), /青石巷约课/);
  assert.deepEqual(failures, []); console.log('端到端测试通过');
} catch (e) { console.error('停在：', (await app.windows()[0]?.locator('.log').innerText({ timeout: 2000 }).catch(() => ''))?.slice(-800)); console.error(failures.join('\n')); throw e; } finally { await app.close(); }

// 打开预览后马上退出，不能留下预览进程
const quick = join(root, 'quick'); mkdirSync(quick);
writeFileSync(join(quick, 'package.json'), JSON.stringify({ name: 'quick', private: true, scripts: { dev: 'node server.js' } })); writeFileSync(join(quick, 'index.html'), '<h1>x</h1>');
writeFileSync(join(quick, 'server.js'), `const s = require('http').createServer((q, r) => r.end('<h1>x</h1>')).listen(process.env.PORT, '127.0.0.1', () => console.log('http://127.0.0.1:' + s.address().port, ${JSON.stringify(root)}));`);
for (let i = 0; i < 4; i++) {
  const a = await launch(`quit${i}`), page = await a.firstWindow(); page.setDefaultTimeout(longer(20000));
  await a.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, quick);
  await page.getByRole('button', { name: '打开文件夹' }).click(); await page.getByRole('button', { name: '打开预览' }).click();
  if (i % 2) await page.getByText('正在使用').waitFor(); else await page.waitForTimeout(i * 100);
  await a.close();
}
if (process.platform !== 'win32') assert.equal(execFileSync('sh', ['-c', 'ps -axo args= | grep "[n]ode server.js" || true'], { encoding: 'utf8' }), '', '退出后有残留的预览进程');
if (process.platform !== 'win32') assert.equal(execFileSync('sh', ['-c', `ps -axo args= | grep -F '${root}' | grep -v grep || true`], { encoding: 'utf8' }), '', '退出后有残留进程');
console.log('退出后没有残留进程');
