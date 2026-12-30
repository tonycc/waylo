# Waylo

**随心说，按步做。**

Waylo 是面向新手开发者的多 agent 协作平台，用来开发各类应用。你照常聊天，它安排 Claude Code、Codex 等 AI agent 分工完成：先说清楚要做什么，再开发，再由另一个 agent 检查，最后请你试用。

> *Waylo helps new developers build with AI agents, one clear step at a time.*

**当前状态：方案和原型阶段，还没有可以使用的版本。** 下面写的是计划，不是已有功能。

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

- **项目**：从你已有的应用项目开始，不限类型。网页类应用可以在 Waylo 里直接预览；手机和桌面应用由 Waylo 启动，在模拟器或应用自己的窗口里试用。
- **任务**：先支持“界面小改”和“新功能”。小改直接完成，可以撤销；新功能先跟你说清楚再动手。
- **agent**：先支持 Claude Code 和 Codex，再加入 Antigravity。使用你自己的账号，只有一个 agent 也能完成全部流程。
- **系统**：macOS 和 Windows。
- **代码**：保存在你自己的电脑上。

## 说明

Waylo 是独立项目，与 Anthropic、OpenAI 和 Google 没有关联。文中提到的产品名称归各自所有者所有。

## 许可证

[MIT](LICENSE)
