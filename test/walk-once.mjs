// 给真实 AI 的测试用：在真实窗口里按步骤操作一次。用法：electron test/walk-once.mjs 要求.json 结果.json
import { readFileSync, writeFileSync } from 'node:fs';
import { app } from 'electron';
import { walkPage } from '../src/main/walk.ts';
const [check, result] = process.argv.slice(-2);
app.on('window-all-closed', () => {});
void app.whenReady().then(async () => { writeFileSync(result, JSON.stringify(await walkPage(JSON.parse(readFileSync(check, 'utf8'))))); app.exit(0); }).catch((e) => { console.error(e); app.exit(1); });
