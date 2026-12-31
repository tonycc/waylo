# Waylo

**随心说，按步做。**

Waylo 是面向新手开发者的多 agent 协作平台，用来开发各类应用。你照常聊天，它安排 Claude Code、Codex 等 AI agent 分工完成：先说清楚要做什么，再开发，再由另一个 agent 检查，最后请你试用。

> *Waylo helps new developers build with AI agents, one clear step at a time.*

**当前状态：正在开发第一版。** 目前可以从代码运行，在已有的网页项目里提问、做小改动、修小问题，走完整的流程加新功能，也可以从一个想法开始做新项目；还没有安装包。其他内容仍是计划。

可以操作的产品原型在 [prototype/index.html](prototype/index.html)：下载后双击就能打开，不需要安装。里面的内容都是示例，没有接真实的 AI。

## 要解决的问题

| 直接使用 AI agent 时的问题 | Waylo 的做法 |
|---|---|
| 不知道怎么提需求 | 先帮你理清要做什么、不做什么 |
| 需求越聊越散，分支越开越多 | 一个任务只做一件事，新想法另外记下 |
| 不知道 AI 改了什么 | 用白话说明，超出范围的改动不采用 |
| 不会判断做得对不对 | 让另一个 agent 检查，再带你试用 |
| 不知道该用哪个 agent | 按步骤自动安排，你也可以自己选 |

## 第一版计划

- **项目**：可以打开已有的项目，也可以从一个想法开始做新项目，不限应用类型。网页类应用可以在 Waylo 里直接预览；手机和桌面应用由 Waylo 启动，在模拟器或应用自己的窗口里试用。
- **对话和小改动**：提问和讨论只看不改。小改动和修小问题直接完成，可以撤销，不走流程。
- **开发流程**：“加新功能”和“做新项目”先跟你说清楚方案，你确认后才动手。一个功能或项目的流程只启动一次，之后的对话都接着当前这一步。
- **agent**：先支持 Claude Code 和 Codex，再加入 Antigravity。使用你自己的账号，只有一个 agent 也能完成全部流程。
- **系统**：macOS 和 Windows。
- **代码**：保存在你自己的电脑上。

## 从代码运行

需要 Node.js 22.13 以上，以及已经登录的 Claude Code 或 Codex。目前只在 macOS 和 Linux 上开发，Windows 还没有测试。

```bash
npm install
npm run dev        # 启动 Waylo，第一次会下载 Electron，需要等一会儿
npm test           # 引擎测试
npm run e2e        # 启动真实窗口，用模拟的 agent 走一遍
```

| 目录 | 内容 |
|---|---|
| `src/engine` | 流程引擎，在单独的进程里运行：安排步骤、启动 agent、检查、合并和撤销 |
| `src/main` | Electron 主进程：窗口、预览的安全限制、打开页面做检查 |
| `src/renderer` | 界面 |
| `prototype` | 产品原型 |

agent 只在任务的独立副本里工作，检查通过后才合并到你的项目。任务副本、聊天记录和进度保存在 Waylo 自己的数据文件夹里。

流程可以按项目调整。在项目里新建 `.waylo/flows/feature.json`（“做新项目”是 `new.json`），没写的部分用默认值；流程开始后再改，不影响正在做的：

```json
{
  "prototype": true,
  "build": { "who": "Claude", "note": "开发时的特别要求" },
  "check": { "who": "Codex", "note": "检查时的特别要求", "max": 2, "review": true, "walk": true }
}
```

`max` 是发现问题后自动退回修改的次数（1 到 3），`review` 设为 `false` 时只做自动检查，`walk` 设为 `false` 时试用前不先操作一遍。`prototype` 决定要不要先做能点开看的原型，不写时由 AI 按界面变化的大小决定。

试用前，负责检查的 agent 会写出几条操作步骤。你同意后，Waylo 才在后台窗口里用测试内容操作一遍，不通过就退回修改。会真实付款或向外发消息的步骤不操作，留给你自己试。

## 说明

Waylo 是独立项目，与 Anthropic、OpenAI 和 Google 没有关联。文中提到的产品名称归各自所有者所有。

## 许可证

[MIT](LICENSE)
