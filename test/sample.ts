/** 真实测试用的小项目：Vite 和 React，三门课，带一个测试 */
export const files: Record<string, string> = {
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
