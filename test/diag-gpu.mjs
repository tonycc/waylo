// 每种设置单独启动一个窗口，看到“可以用”为止，再等 4 秒。记录用时和期间 MTLCompilerService 等的 CPU
import { execFileSync } from 'node:child_process'; import { mkdtempSync, cpSync, readdirSync, existsSync } from 'node:fs'; import { join } from 'node:path'; import { tmpdir } from 'node:os';
import electron from 'electron'; import { _electron } from 'playwright-core';
const cpu = () => { const all = {}; for (const l of execFileSync('ps', ['-Axo', 'time=,command='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n')) { const m = /^\s*(\S+)\s+(.*)$/.exec(l); if (!m) continue; const s = m[1].split(':').reduce((a, x) => a * 60 + Number(x), 0), k = m[2].includes('MTLCompilerService') ? 'mtl' : /type=gpu-process/.test(m[2]) ? 'gpu' : /type=renderer/.test(m[2]) ? 'ren' : m[2].includes('WindowServer') ? 'ws' : ''; if (k) all[k] = (all[k] ?? 0) + s; } return all; };
async function one(name, { args = [], data = mkdtempSync(join(tmpdir(), 'g-')), blank } = {}) {
  const a = cpu(), t = Date.now(), dir = join(import.meta.dirname, '..');
  const app = await _electron.launch({ executablePath: electron, args: [...args, blank ? join(dir, 'test/blank') : dir], env: { ...process.env, WAYLO_DATA: data, BLANK_DATA: data, WAYLO_TEST_AGENT: join(dir, 'test/mock-agent.mjs') } });
  const page = await app.firstWindow(); if (!blank) await page.locator('.side .foot').getByText('可以用').waitFor(); else await page.getByText('空白').waitFor(); const up = Date.now() - t;
  const px = page.screenshot().then(() => Date.now() - t); const drawn = await px; await new Promise((r) => setTimeout(r, 4000)); const b = cpu(), d = (k) => Math.max(0, (b[k] ?? 0) - (a[k] ?? 0)).toFixed(1); const gpu = (b.gpu ?? 0).toFixed(1);
  const s = await app.evaluate(({ app }) => app.getGPUFeatureStatus()); await app.close();
  console.log(`${name.padEnd(26)} 可用 ${up} 画出 ${drawn} 毫秒 着色器编译 ${d('mtl')} 秒 gpu ${gpu} ren ${(b.ren ?? 0).toFixed(1)} ws ${d('ws')} 缓存 ${readdirSync(data).filter((x) => /Cache/.test(x)).join(',')} ${name.startsWith('A1') ? JSON.stringify(s) : s.skia_graphite ?? ''}`); return data;
}
const off = (f) => ({ args: [`--disable-features=${f}`] });
await one('预热'); 
for (const i of [1, 2]) {
  const d = await one(`A${i} 全新数据`); await one(`B${i} 同一份数据再开`, { data: d });
  await one(`C${i} 关预编译`, off('SkiaGraphitePrecompilation')); await one(`D${i} 关 Graphite`, off('SkiaGraphite')); await one(`E${i} 不用显卡`, { args: ['--disable-gpu'] }); await one(`F${i} 空白页`, { blank: true }); await one(`G${i} 空白页关预编译`, { blank: true, ...off('SkiaGraphitePrecompilation') });
}
