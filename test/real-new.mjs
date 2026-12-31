// 用电脑上真实的 AI，在真实窗口里从一个想法做出一个新项目，再改三次。会消耗额度。先构建，再运行：node test/real-new.mjs [测试目录]
import { mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { sh } from './fixture.ts';

const root = realpathSync(mkdtempSync(join(process.argv[2] ?? tmpdir(), 'waylo-new-'))), path = join(root, '读书清单'), began = Date.now(), LIMIT = 28 * 60_000;
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(0)} 秒`, note = (what, ok, more = '') => { console.log(`${ok ? '通过' : '未通过'} | ${what} | ${more}`); if (!ok) process.exitCode = 1; };
const app = await _electron.launch({ executablePath: electron, args: [join(import.meta.dirname, '..')], env: { ...process.env, WAYLO_DATA: join(root, 'user') } });
let page, shots = 0;
try {
  page = await app.firstWindow(); page.setDefaultTimeout(30_000);
  const shot = async (what) => { await page.waitForTimeout(500); await page.screenshot({ path: join(root, `${++shots}-${what}.png`) }); };
  const settle = async () => { let calm = 0; while (calm < 3) { if (Date.now() - began > LIMIT) throw new Error('总时间太长，停下'); await page.waitForTimeout(700); calm = await page.locator('.side [aria-current=true] em').innerText() === '进行中' || await page.locator('.log .spin').count() ? 0 : calm + 1; } };
  const say = async (text) => { const t = Date.now(); await page.getByLabel('想做什么、改什么').fill(text); await page.keyboard.press('Enter'); await page.waitForTimeout(1500); await settle(); console.log(`    “${text}” ${secs(t)}`); };
  const card = (text) => page.locator('.card:not(.used)').filter({ hasText: text }), titles = async () => (await page.locator('.acth').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')).join('；');
  const press = async (name) => { const t = Date.now(); await page.getByRole('button', { name, disabled: false }).click(); await page.waitForTimeout(1500); await settle(); console.log(`    点“${name}” ${secs(t)}`); };
  await page.getByText('正在查看').first().waitFor({ state: 'detached' });
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, root);
  await page.getByText('新建项目').click(); await page.getByLabel('给项目起个名字').fill('读书清单'); await page.getByRole('button', { name: '换个位置' }).click(); await page.getByText(`放在 ${root}`).waitFor(); await page.getByRole('button', { name: '新建', exact: true }).click(); await page.getByText('想做一个什么？').waitFor();

  await say('我想做一个记录读过哪些书的网页，尽量简单，只分一个任务');
  for (let i = 0; i < 3 && !await page.getByRole('button', { name: '按这个开始' }).count(); i++) await say('你来定就行，尽量简单，只分一个任务');
  note('先给方案，写了数据规则和先看样子', /数据规则/.test(await page.locator('.plan').last().innerText()) && /先看样子/.test(await page.locator('.plan').last().innerText())); await shot('plan'); console.log(await page.locator('.plan').last().innerText());
  await press('按这个开始'); note('先做原型，还没有写真实功能', await card('先看看样子对不对').count() === 1 && readdirSync(path).every((f) => f.startsWith('.')), secs(began));
  await page.getByRole('button', { name: '打开预览，看新的样子' }).click(); await page.waitForTimeout(4000); await shot('proto'); await page.getByRole('button', { name: '关闭预览' }).click();
  await press('就照这个做');
  let walked = 0, used = 0;
  const go = async () => { for (let i = 0; i < 14 && await page.locator('.flow').count(); i++) {
    if (await card('先操作一遍').count()) { if (!walked++) { note('确认步骤之前没有操作', await page.getByText(/按步骤操作一遍|操作过一遍/).count() === 0); await shot('steps'); console.log(await card('先操作一遍').innerText()); } await press('开始操作'); }
    else if (await card('请你试一试').count()) { if (!used++) { await shot('try'); console.log(await card('请你试一试').innerText()); await say('把主要按钮改成橙色'); used++; continue; } await press('可以，用上'); }
    else { console.log((await page.locator('.item').allInnerTexts()).join('\n').slice(-1200)); break; }
  } };
  await go(); console.log('    ' + await titles()); await shot('done');
  note('全部做完，流程消失，操作过一遍', await page.locator('.flow').count() === 0 && walked > 0 && /都通过/.test(await titles()) && sh(path, 'status', '--porcelain') === '', secs(began));
  const before = Number(sh(path, 'rev-list', '--count', 'HEAD')); await say('把页面标题改成“我的书架”'); await say('标题的字再大一点');
  note('做完后再改两次，都是小改', Number(sh(path, 'rev-list', '--count', 'HEAD')) === before + 2 && await page.locator('.flow').count() === 0);
  console.log(sh(path, 'log', '--format=%h %s', '--stat'));
} catch (e) { note('运行', false, e.message.slice(0, 600)); await page?.screenshot({ path: join(root, 'error.png') }).catch(() => {}); console.log((await page?.locator('.item').allInnerTexts().catch(() => []))?.join('\n').slice(-2500)); }
finally { await app.close(); console.log(`总用时 ${secs(began)}，测试目录：${root}`); }
