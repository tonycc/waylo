// 安装包的设置。npm run dist 生成这台电脑用的安装包，放在 dist/
// 签名：macOS 用环境变量 CSC_LINK、CSC_KEY_PASSWORD 和 APPLE_API_KEY、APPLE_API_KEY_ID、APPLE_API_ISSUER；
// Windows 用 WIN_CSC_LINK、WIN_CSC_KEY_PASSWORD。没有时也能生成，但用户第一次打开会看到系统的提醒，macOS 上不能自己更新。
import { addParts } from './parts.mjs';

const mac = !!(process.env.CSC_LINK || process.env.CSC_NAME);
/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'io.github.tonycc.waylo', productName: 'Waylo', copyright: 'MIT License',
  directories: { output: 'dist', buildResources: 'build' },
  electronLanguages: ['zh-CN', 'zh_CN', 'en', 'en-US'],
  files: [
    'out/**', 'package.json', '!**/*.map', '!**/*.d.ts', '!**/*.d.mts', '!**/{test,tests,__tests__,example,examples}/**',
    // Claude Code 由用户自己安装，不放进安装包
    '!node_modules/@anthropic-ai/claude-agent-sdk-*/**',
    // 每个系统的程序文件不同，由 addParts 按安装包的系统放进去
    '!node_modules/@openai/codex-*/**', '!node_modules/dugite/git/**',
  ],
  // AI 和 Git 在单独的进程里运行，读不了压缩在一起的文件
  asarUnpack: ['node_modules/**', 'out/main/agent-boot.js'],
  npmRebuild: false,
  afterPack: addParts,
  artifactName: 'Waylo-${version}-${os}-${arch}.${ext}',
  publish: { provider: 'github', owner: 'tonycc', repo: 'waylo' },
  mac: {
    category: 'public.app-category.developer-tools', minimumSystemVersion: '13.0', target: ['dmg', 'zip'],
    // 没有证书时用 ad-hoc 签名，Apple 芯片的 Mac 才肯打开
    ...(mac ? {} : { identity: '-' }), hardenedRuntime: true, gatekeeperAssess: false, notarize: !!process.env.APPLE_API_KEY,
    entitlements: mac ? 'build/entitlements.plist' : 'build/entitlements.adhoc.plist', entitlementsInherit: mac ? 'build/entitlements.plist' : 'build/entitlements.adhoc.plist',
    // Codex 保留 OpenAI 自己的签名
    signIgnore: ['/@openai/codex-darwin-[^/]+/'],
  },
  // 只签 Waylo 自己的程序，自带的 Codex 保留 OpenAI 原来的签名
  win: { target: ['nsis'], signExts: ['!codex.exe', '!codex-command-runner.exe', '!codex-windows-sandbox-setup.exe', '!codex-voice-host.exe', '!codex-code-mode-host.exe', '!rg.exe'] },
  // 只装给当前用户，不需要管理员密码
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, artifactName: 'Waylo-${version}-win-${arch}-setup.${ext}', shortcutName: 'Waylo' },
  linux: { target: ['dir'] },
};
