// 端到端测试：设置页、回复排版、文件菜单、会话管理、排队、补充要求、快捷键和窄窗口
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { project, sh, temp, longer } from './fixture.ts';

const root = temp(), path = project(root), mod = process.platform === 'darwin' ? 'Meta' : 'Control', shots = process.env.SHOTS; writeFileSync(join(path, '.gitignore'), 'x\n'); sh(path, 'add', '-A'); sh(path, 'commit', '-qm', 'x');
const launch = () => _electron.launch({ executablePath: electron, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(import.meta.dirname, '..')], env: { ...process.env, WAYLO_DATA: join(root, 'user'), WAYLO_TEST_BOTH: '1', WAYLO_TEST_AGENT: join(import.meta.dirname, 'mock-agent.mjs') } });
const app = await launch(), failures = []; let n = 0, page;
try {
  page = await app.firstWindow(); page.setDefaultTimeout(longer(15000)); page.on('pageerror', (e) => failures.push(e.message));
  const shot = async (name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: join(shots, `set-${++n}-${name}.png`) }); } };
  const box = page.getByLabel('想做什么、改什么'), say = async (text) => { await box.fill(text); await page.keyboard.press('Enter'); }, flow = () => JSON.parse(readFileSync(join(path, '.waylo/flows/feature.json'), 'utf8'));
  const fresh = async () => { for (let i = 0; ; i++) { /* 列表刚好在动时鼠标会移开，按钮又藏起来，再指一次 */ await page.locator('.pj div.lat').first().hover(); try { await page.getByRole('button', { name: /^在“.*”里开始新会话$/ }).first().click({ timeout: 3000 }); break; } catch (e) { if (i > 3) throw e; } } await page.getByText('这次想做什么？').waitFor(); };
  const wait = async (what, fn) => { for (let i = 0; i < longer(100); i++) { try { if (await fn()) return; } catch { /* 还没好 */ } await page.waitForTimeout(80); } throw new Error(`等太久了：${what}`); };
  await app.evaluate(({ dialog, shell }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); globalThis.did = []; shell.openPath = async (x) => { globalThis.did.push(['open', x]); return ''; }; shell.showItemInFolder = (x) => { globalThis.did.push(['show', x]); }; }, path);
  await page.getByRole('button', { name: '打开它的文件夹' }).click();

  // 回复排版和文件菜单
  await say('看看排版'); await page.locator('.rich h3', { hasText: '现在的课程' }).waitFor(); assert.equal(await page.locator('.rich tbody tr').count(), 2); assert.equal(await page.locator('.rich ol li').count(), 2); assert.equal(await page.locator('.rich a').getAttribute('href'), 'https://example.com/a');
  await page.locator('.cd').getByRole('button', { name: '复制' }).click(); await page.getByText('代码已经复制').waitFor(); assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'const a = 1 < 2;'); await shot('rich');
  await page.locator('.fl').click(); await page.getByRole('menuitem', { name: '用默认程序打开' }).click(); await page.locator('.fl').click(); await page.getByRole('menuitem', { name: '里显示' }).click(); await page.locator('.fl').click(); await page.getByRole('menuitem', { name: '复制路径' }).click(); await page.getByText('路径已经复制').waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.did), [['open', join(path, 'index.html')], ['show', join(path, 'index.html')]]); assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), join(path, 'index.html'));
  await page.getByRole('button', { name: '会话容量：已用 25%' }).click(); await page.getByRole('group', { name: '会话容量' }).waitFor(); await page.keyboard.press('Escape'); assert.equal(await page.locator('.use').count(), 0);

  // 会话重命名和删除
  const list = page.locator('.ses'); await list.first().hover(); await page.getByRole('button', { name: '重命名：课程' }).click(); await page.getByLabel('会话的名字').fill('问课程'); await page.keyboard.press('Enter'); await page.locator('.bar h1', { hasText: '问课程' }).waitFor();
  await list.first().hover(); await page.getByRole('button', { name: '删除会话：问课程' }).click(); await page.getByRole('alertdialog').waitFor(); await shot('delete'); await page.keyboard.press('Escape'); assert.equal(await list.count(), 1);
  await list.first().hover(); await page.getByRole('button', { name: '删除会话：问课程' }).click(); await page.getByRole('button', { name: '删除', exact: true }).click(); await page.getByText('还没有会话').waitFor(); await page.getByText('这次想做什么？').waitFor();

  // 标题旁边的菜单也能重命名和删除
  await say('现在有多少门课'); await page.getByText('现在有 3 门课。').waitFor(); const more = page.getByRole('button', { name: '会话操作' }); await more.click(); await shot('title-menu'); await page.keyboard.press('Escape'); assert.equal(await page.getByRole('menu').count(), 0); await more.click(); await page.getByRole('menuitem', { name: '重命名' }).click(); await page.getByLabel('会话的名字').fill('数一数'); await page.keyboard.press('Enter'); await page.locator('.bar h1', { hasText: '数一数' }).waitFor(); await list.first().getByText('数一数').waitFor();
  await more.click(); await page.getByRole('menuitem', { name: '删除会话' }).click(); await page.getByRole('button', { name: '删除', exact: true }).click(); await page.getByText('还没有会话').waitFor();

  // 没有经验的人要能：增加一次检查、换一个 AI，再恢复默认
  await page.getByRole('button', { name: '设置', exact: true }).click(); await page.locator('.stg').first().waitFor(); await shot('way');
  await page.locator('.stg .nm', { hasText: '检查' }).click(); await page.getByLabel('发现问题后，最多退回几次').selectOption('3'); await page.locator('.stg .nm', { hasText: '开发' }).click(); await page.getByLabel('由谁来做').selectOption('Codex'); await page.getByLabel('特别要求').fill('保持配色'); await page.getByRole('switch', { name: '原型' }).click();
  await wait('存好', () => { const f = flow(); return f.check.max === 3 && f.build.who === 'Codex' && f.build.note === '保持配色' && f.proto.when === 'never'; }); await page.locator('.stg', { hasText: '开发' }).getByText('由 Codex 来做，有特别要求').waitFor(); await page.locator('.stg', { hasText: '检查' }).getByText('现在是 Claude').waitFor(); await shot('way-changed');
  await page.locator('.stg .nm', { hasText: '开发' }).click(); await page.getByRole('button', { name: '全部恢复默认' }).click(); await wait('恢复默认', () => !existsSync(join(path, '.waylo/flows/feature.json'))); await wait('界面也恢复', async () => await page.getByLabel('由谁来做').inputValue() === 'auto' && await page.getByLabel('特别要求').inputValue() === '');
  await page.getByRole('button', { name: '复制一套' }).click(); await page.getByLabel('名字').fill('只改文案'); await page.locator('.flows').getByRole('button', { name: '只改文案' }).waitFor(); await wait('名字存好', () => JSON.parse(readFileSync(join(path, '.waylo/flows/flow-1.json'), 'utf8')).name === '只改文案'); await shot('copy');
  // AI 工具和通用
  await page.getByRole('button', { name: 'AI 工具' }).click(); await page.getByRole('button', { name: 'Claude：选择模型' }).click(); await page.getByLabel('Claude 用哪个模型').selectOption('fast'); await page.getByRole('switch', { name: 'Codex' }).click(); await page.getByText('已经关掉，不会用它').waitFor(); await page.getByRole('switch', { name: 'Claude', exact: true }).click(); await page.getByText('至少要留一个 AI').waitFor(); await shot('ai'); await page.getByRole('switch', { name: 'Codex' }).click();
  await page.getByRole('button', { name: '通用' }).click(); await page.getByRole('button', { name: '深色' }).click(); await page.locator('.wl.dark').waitFor(); await shot('dark'); await page.getByRole('button', { name: '浅色' }).click(); await page.locator('.wl:not(.dark)').waitFor(); await page.getByRole('button', { name: '详细' }).click();
  await page.keyboard.press(`${mod}+/`); await page.getByRole('dialog', { name: '快捷键' }).waitFor(); await shot('keys'); await page.keyboard.press('Escape'); assert.equal(await page.getByRole('dialog').count(), 0); await page.getByRole('button', { name: '回到会话' }).click(); await box.waitFor();

  // 正在改时补充要求；同一个项目的第二个改动排队，自动开始
  await say('现在用的模型是什么'); await page.getByText('现在用 fast。').waitFor(); await fresh();
  await say('把按钮等一会改成绿色'); await page.locator('.log .dots').first().waitFor(); await say('现在有多少门课'); await page.getByText('做完手上这一步就看').waitFor(); await shot('more');
  await fresh(); await say('把标题改一下'); await page.getByText('排队中。').waitFor(); await shot('queue'); await page.getByText('改好了，已经用上').waitFor(); assert.match(readFileSync(join(path, 'index.html'), 'utf8'), /青石巷约课/);
  await page.getByText('动了这些文件').waitFor(); await page.keyboard.press(`${mod}+Shift+BracketRight`); await page.getByText('已经看到').waitFor(); await page.getByText('现在有 3 门课。').waitFor(); assert.match(readFileSync(join(path, 'index.html'), 'utf8'), /#1f7a4d/);
  await fresh(); await say('改很久'); await page.locator('.log .dots').first().waitFor(); await page.keyboard.press('Escape'); await page.getByText('已经停下，项目没有受影响。').waitFor();
  // 停下后也只有“发送”；说“继续”就接着做刚才的事
  assert.equal(await page.getByRole('button', { name: '重新做' }).count(), 0); await page.getByRole('button', { name: '发送' }).waitFor(); assert.equal(await page.locator('.ses em', { hasText: /停下|完成/ }).count(), 0); await say('继续'); await page.locator('.log .acth', { hasText: '正在改' }).waitFor(); await page.keyboard.press('Escape'); await wait('又停下', async () => await page.getByText('已经停下，项目没有受影响。').count() === 2);
  // 确认方案时可以选自己的流程
  await fresh(); await say('做功能：一'); await page.getByLabel('用哪套流程').selectOption({ label: '只改文案' }); await shot('pick');

  // 不带项目的会话：先聊，要动手时选一个项目，会话移过去接着做
  await page.keyboard.press(`${mod}+n`); await page.locator('.bar h1', { hasText: '新会话' }).waitFor(); assert.equal(await page.locator('.where').innerText(), ''); await shot('free'); await say('开课前要准备什么'); await page.getByText('先想好时间和人数。').waitFor(); assert.equal(await page.locator('.free .ses').count(), 1); await page.keyboard.press(`${mod}+Shift+KeyB`); assert.equal(await page.locator('.view').count(), 0);
  await say('把按钮改成绿色'); await page.getByText('要放在哪个项目里做？').waitFor(); await shot('place'); await page.locator('.opt', { hasText: 'booking' }).click(); await page.getByText('已经放进“booking”').waitFor(); await wait('移到项目里', async () => await page.locator('.free').count() === 0 && await page.locator('.wf').innerText() === 'booking'); await page.getByText('没有改动').or(page.getByText('改好了，已经用上')).first().waitFor(); await shot('placed');
  // 新建一个项目再放进去
  await page.getByRole('button', { name: '新会话', exact: true }).click(); await say('做一个约课网页：能报名'); await page.locator('.opt', { hasText: '新建项目' }).click(); await page.getByLabel('给项目起个名字').fill('约课小站'); await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, root); await page.getByRole('button', { name: '换个位置' }).click(); await page.getByText(`放在 ${root}`).waitFor(); await page.getByRole('button', { name: '新建', exact: true }).click(); await page.getByText('方案：约课网页').waitFor(); assert.equal(await page.locator('.wf').innerText(), '约课小站'); assert.equal(await page.locator('.free').count(), 0);
  await page.locator('.pj ul .row', { hasText: '候补' }).click(); await page.getByText('方案：候补').waitFor();

  // 快捷键开关左侧栏和预览；光标在预览里也能用
  await page.keyboard.press(`${mod}+b`); await page.locator('.side').waitFor({ state: 'detached' }); await page.keyboard.press(`${mod}+b`); await page.locator('.side').waitFor();
  await page.keyboard.press(`${mod}+Shift+KeyB`); await page.getByText('正在使用').waitFor();
  await app.evaluate(({ webContents }, m) => { const v = webContents.getAllWebContents().find((w) => w.getType() === 'webview'); for (const type of ['keyDown', 'keyUp']) v.sendInputEvent({ type, keyCode: 'B', modifiers: [m] }); }, mod.toLowerCase()); await page.locator('.side').waitFor({ state: 'detached' }); await page.keyboard.press(`${mod}+b`);
  // 窗口最窄、预览开着时，输入框里的每个按钮都要看得到、点得到。后台可能正开着检查用的窗口，所以不能取第一个窗口
  await (await app.browserWindow(page)).evaluate((w) => w.setSize(760, 520)); await wait('变窄', () => page.evaluate(() => innerWidth <= 760)); await page.locator('.toast').waitFor({ state: 'detached' }); await shot('narrow');
  const seen = await page.evaluate(() => { const c = document.querySelector('.comp').getBoundingClientRect(); return { chat: document.querySelector('.chat').clientWidth, list: [...document.querySelectorAll('.comp button')].filter((b) => b.offsetWidth).map((b) => { const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [b.getAttribute('aria-label'), r.left >= c.left && r.right <= c.right && b.contains(document.elementFromPoint(x, y))]; }) }; });
  assert.deepEqual(seen.list.filter((x) => !x[1]), [], JSON.stringify(seen)); for (const b of ['加文件', '发送']) assert.ok(seen.list.some((x) => x[0] === b), `窄窗口里没有“${b}”`);
  assert.deepEqual(failures, []); console.log(`设置测试通过（最窄时对话宽 ${seen.chat}）`);
} catch (e) { console.error('停在：', (await app.windows()[0]?.locator('.log').innerText({ timeout: 2000 }).catch(() => ''))?.slice(-800)); console.error(failures.join('\n')); await page?.screenshot({ path: '/tmp/waylo-set-error.png' }).catch(() => {}); throw e; } finally { await app.close(); }
