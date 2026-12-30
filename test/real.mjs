// 用电脑上真实的 Claude Code 或 Codex 走一遍界面小改，会消耗少量额度。用法：node test/real.mjs Claude [测试目录]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { sh } from './fixture.ts';

const [agent = 'Claude', base = tmpdir()] = process.argv.slice(2);
const root = realpathSync(mkdtempSync(join(base, `waylo-real-${agent}-`))), path = join(root, 'booking');
const files = {
  '.gitignore': 'node_modules\ndist\n', 'CLAUDE.md': '# 项目约定\n\n- 颜色一律写成十六进制。\n',
  'package.json': JSON.stringify({ name: 'booking', private: true, type: 'module', scripts: { dev: 'vite', test: 'vitest run' }, dependencies: { react: '19.3.1', 'react-dom': '19.3.1' }, devDependencies: { '@vitejs/plugin-react': '^6.0.0', vite: '8.4.6', vitest: '5.1.2' } }, null, 2),
  'vite.config.js': "import react from '@vitejs/plugin-react';\nexport default { plugins: [react()] };\n",
  'index.html': '<!doctype html>\n<html lang="zh">\n<head><meta name="viewport" content="width=device-width"><title>约课</title></head>\n<body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body>\n</html>\n',
  'src/main.jsx': "import { createRoot } from 'react-dom/client';\nimport App from './App.jsx';\nimport './app.css';\ncreateRoot(document.getElementById('root')).render(<App />);\n",
  'src/App.jsx': "import { courses } from './courses.js';\n\nexport default function App() {\n  return (\n    <main>\n      <h1>约课</h1>\n      <p>选好课，填个名字就能报名</p>\n      <ul>\n        {courses.map((c) => (\n          <li key={c.name}><span>{c.name}</span><button className=\"signup\">报名</button></li>\n        ))}\n      </ul>\n    </main>\n  );\n}\n",
  'src/app.css': 'body {\n  margin: 0;\n  padding: 32px;\n  font: 16px sans-serif;\n}\n\nul {\n  padding: 0;\n}\n\nli {\n  display: flex;\n  justify-content: space-between;\n  padding: 16px 0;\n}\n\n.signup {\n  padding: 8px 18px;\n  border: 0;\n  border-radius: 8px;\n  background: #1f3c93;\n  color: #ffffff;\n}\n',
  'src/courses.js': "export const courses = [{ name: '拉坯入门' }, { name: '手捏杯子' }, { name: '釉下彩盘' }];\n",
  'src/courses.test.js': "import { expect, test } from 'vitest';\nimport { courses } from './courses.js';\ntest('有三门课', () => expect(courses).toHaveLength(3));\n",
};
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
  const fresh = () => page.getByRole('button', { name: '新任务' }).click();
  await page.getByText('这台电脑上的 AI').waitFor(); await page.getByText('正在查看').first().waitFor({ state: 'detached' });
  console.log('电脑上的 AI：' + (await page.locator('.gr').allInnerTexts()).slice(-2).join('，').replace(/\n+/g, ' '));
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path);
  await page.getByText('选择文件夹').click();
  let t = Date.now(); await page.getByLabel('想做什么、改什么').waitFor(); note('直接进入对话，预览默认关闭', await page.locator('.view').count() === 0, secs(t));
  await page.locator('.tools .tb').first().click(); await page.getByRole('button', { name: `只用 ${agent}` }).click();
  // 只聊天时：不存档、不装组件，也不动项目
  const files0 = () => readdirSync(path).sort().join(); const was = files0();
  let used = await say('现在有几门课？'); note('还没准备时提问，只有回答', files0() === was && /3|三/.test(await log()) && await page.locator('.item').count() === 2, used + '；' + (await log()).slice(-200));
  await fresh(); t = Date.now(); await page.getByRole('button', { name: '打开预览' }).click(); await page.getByText('正在使用').waitFor(); note('安装组件并启动预览', true, secs(t));

  used = await say('把报名按钮改成绿色，再大一点');
  const done = await page.getByText('改好了，已经用上').count(); note('界面小改', done === 1 && !css().includes('#1f3c93') && sh(path, 'status', '--porcelain') === '', used); console.log(await log());
  await page.screenshot({ path: join(root, 'done.png') });
  if (done) { await page.getByRole('button', { name: '撤销这次改动' }).click(); await page.getByText('这次改动现在没有在用').waitFor(); note('撤销', css() === files['src/app.css']); }

  const head = sh(path, 'rev-parse', 'HEAD');
  await fresh(); used = await say('现在有几门课？'); note('提问', sh(path, 'rev-parse', 'HEAD') === head && /3|三/.test(await log()), used + '；' + (await log()).slice(-200));
  await fresh(); used = await say('标题有点小，不太显眼'); note('说得含糊的小改', await page.getByText('改好了，已经用上').count() === 1, used + '；' + (await log()).slice(-300));
  const head2 = sh(path, 'rev-parse', 'HEAD');
  await fresh(); used = await say('课程报满后，让客人可以排候补'); note('新功能只记下来，不动代码', sh(path, 'rev-parse', 'HEAD') === head2 && await page.locator('.lat').count() === 1, used + '；' + (await log()).slice(-300));

  await fresh(); await page.getByLabel('想做什么、改什么').fill('把标题改成“青石巷约课”'); await page.keyboard.press('Enter');
  await page.locator('.log .spin').first().waitFor(); await page.waitForTimeout(3000); t = Date.now(); await page.getByRole('button', { name: '先停下' }).click(); await page.getByText('已经停下，应用没有受影响').waitFor(); note('中途停下', sh(path, 'rev-parse', 'HEAD') === head2 && sh(path, 'status', '--porcelain') === '', secs(t));
  assert.equal(sh(path, 'branch', '--format=%(refname:short)'), 'main');
} catch (e) { note('运行', false, e.message.slice(0, 500)); } finally { await app.close(); console.log('测试目录：' + root); }
