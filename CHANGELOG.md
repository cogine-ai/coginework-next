# Changelog · 版本记录

## 0.2.1

**Dependency fix** · [ICNS advisory](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr) · [JXL and HEIF advisory](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq)

- PptxGenJS 4.0.1 now shares the host’s `image-size` 2.4.0. This removes the affected 1.2.1 copy from the runtime dependency tree. Run `npm ci --ignore-scripts` and `npm run build` after updating the source.

**依赖修复**

- PptxGenJS 4.0.1 与主机共用 `image-size` 2.4.0，移除了受上述两条公告影响的 1.2.1 副本。更新源码后请重新执行 `npm ci --ignore-scripts` 和 `npm run build`。

## 0.2.0

**English and Simplified Chinese** · [Choose a language](docs/guide.md#choose-a-language) · [切换语言](docs/start.md#切换语言)

- The desktop app follows the operating system. The web app and paired phones follow the browser. Override the language in **Settings → Language** or before pairing. The Web Clipper follows Chrome.
- Switch languages while editing a document or reviewing a tool request. Drafts, file contents, model replies and the parameters awaiting approval stay intact.
- Use English or Chinese local commands in either interface. Try **Analyze a table** to generate a workbook from the [English sample](examples/materials/orders.en.csv) without connecting a model.

桌面端默认跟随系统语言，网页和手机端默认跟随浏览器。可在「设置 → 语言」或配对前单独切换，网页剪藏扩展跟随 Chrome。

- 编辑文档或核对工具请求时可以直接切换语言。草稿、文件内容、模型回复和待确认的参数保持原样。
- 两套本地命令可在任一界面使用。选择「分析表格」或英文界面的 **Analyze a table**，无需连接模型即可试算示例订单。

## 0.1.0

**First source release.** [Quick start](README.md#run-from-source) · [English guide](docs/guide.md) · [简体中文](README.zh-CN.md#从源码开始)

- Deliver editable documents, workbooks and single-file web pages. [Test a button](docs/guide.md#build-a-page-and-test-it) and check whether the result persists after reopening.
- Review the source material, compare file versions and apply or undo individual edits.
- Save a method with its inputs and checks. [Run it again](docs/guide.md#check-the-workbook) when the columns change.
- Continue the same task in a paired browser. Connect tools through the CLI, MCP, ACP, Feishu or Telegram.

Run one host per personal workspace. Keep the host online for remote work. This release uses a Simplified Chinese interface. Mobile access uses the web or PWA. This release includes source and examples. Bring your own model for conversational tasks.

### 简体中文

首个源码版本，面向在自己电脑或服务器上使用 Agent 的个人用户。[启动](README.zh-CN.md#从源码开始) · [Run from source](README.md#run-from-source)

- **交付可打开的文件**　让助手生成文档、工作簿或交互网页。可以[重现夜读会的签到操作](docs/demo.md)，查看试用记录和交付版本。
- **保留工作的依据**　从结果回到资料和原件，逐份审阅、应用或撤回改稿。需要补件时，可以在[原任务](docs/agent-delivery.md)中继续。
- **复用方法**　把做法、公开样例和检查条件存为目录，换一份材料[重新核算](docs/methods.md)。在采用修订前可以拿同一份新材料比较两版。
- **离开电脑后继续**　通过[配对的浏览器](docs/connect.md)查看工作或答复。可选自建转发。主机需要在线。
- **接入其他工具**　[CLI、MCP、ACP 和消息渠道](docs/integrations.md)使用同一台主机。可接入模型、技能和[扩展](docs/extensions.md)。

每个工作空间只运行一个写入主机。移动端通过 Web 或 PWA 使用。本版交付源码，未附签名安装包、模型权重或托管服务。旧版用户请先阅读[迁移与备份](docs/migration.md)。

[Apache-2.0](LICENSE) · [NOTICE](NOTICE) · [Third-party sources](docs/sources.md) · [Contributing](CONTRIBUTING.md)
