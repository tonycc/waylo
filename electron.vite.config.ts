import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        // engine 和 agent 启动脚本是独立进程，各自打包成一个文件
        input: {
          index: resolve('src/main/index.ts'),
          engine: resolve('src/engine/process.ts'),
          'agent-boot': resolve('src/engine/agent-boot.ts'),
        },
      },
    },
  },
  preload: { build: { rollupOptions: { input: resolve('src/preload/index.ts'), output: { format: 'cjs', entryFileNames: 'index.cjs' } } } },
  renderer: {
    plugins: [react(), {
      // 开发时的热更新需要内联脚本，正式构建不需要
      name: 'strict-csp', apply: 'build',
      transformIndexHtml: (html) => html.replace("script-src 'self' 'unsafe-inline'", "script-src 'self'").replace(' ws://localhost:*', ''),
    }],
  },
});
