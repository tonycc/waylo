import { pathToFileURL } from 'node:url';

// 用 Electron 自带的 Node 运行 ACP 适配器。启动后马上去掉这个变量，避免传给 agent 执行的命令。
delete process.env.ELECTRON_RUN_AS_NODE;
const entry = process.argv[2]!;
process.argv.splice(1, 2, entry);
await import(pathToFileURL(entry).href);
