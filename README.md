# ![CogineWork Next](docs/assets/coginework.svg)

<p align="center">
  English　·　<a href="README.zh-CN.md">简体中文</a>　·　<a href="#run-from-source">Quick start</a>　·　<a href="docs/guide.md">Guide</a>　·　<a href="docs/architecture.en.md">Architecture</a>　·　<a href="CONTRIBUTING.md">Contribute</a>　·　<a href="LICENSE">Apache-2.0</a>
</p>

**CogineWork Next is an AI workspace you run on your own computer or server.** Ask an agent to read files, make edits and deliver something you can open. Answer a question from your phone, review the result and reuse the same method when new material arrives.

![A local model delivers an interactive check-in page for a reading night. The task shows the test record beside the working page.](docs/assets/reading-night-en.png)

[Try the English prompt](docs/guide.md#build-a-page-and-test-it) · [See the paired phone view](docs/assets/reading-night-en-mobile.png) · [Try a workbook without a model](#try-two-different-inputs)

## Run from source

Download and extract the [v0.2.1 source release](https://github.com/cogine-ai/coginework-next/releases/tag/v0.2.1) or clone the repository. We recommend [Node.js](https://nodejs.org/) **24.24.0** with its bundled npm. The first install needs network access. The workbook example runs locally without a model, API key or cloud account.

To clone the repository, run these commands.

```sh
git clone https://github.com/cogine-ai/coginework-next.git
cd coginework-next
```

From the directory containing `package.json`, run the following commands.

```sh
npm ci --ignore-scripts
npm run build
npm start
```

Open [127.0.0.1:4747](http://127.0.0.1:4747/). If the port is busy, run `npm start -- --port 0` and use the printed address. Stop with Ctrl+C. To try a separate workspace, set `CW_HOME` to an empty directory before starting. The default is `~/.coginework-next`.

The app follows your system or browser language. Chinese locales use Simplified Chinese. Other locales use English. Choose **Settings → Language** to override it on this device. You can also choose a language before pairing a phone. [View the English workspace](docs/assets/workspace-en.png) · [Language and local commands](docs/guide.md#choose-a-language)

For a first result in English, choose **Analyze a table** and click **Send**. Open the Excel file in the reply. The four East orders total **¥2,350** after refunds, including a fully refunded order. [Try a note or poster](docs/guide.md#your-first-file)

### Try two different inputs

This example uses Chinese source data. Names, column headings and status values stay as written in the files.

1. Open **Methods → Import method folder**, select the entire [examples/dispatch](examples/dispatch) folder and click **Add to methods**. Leave the optional lookup unassigned.
2. Click **Try it → Try the public example**. Open the workbook. Expect **21 boxes** in total, including a row for 溪口 with zero boxes.
3. Return to **Methods** and click **Try it** next to 分拣交接. Click **Choose new material**, select [dispatch-next.csv](examples/dispatch-next.csv) and choose **Try in a new task**.
4. The columns have moved. Check that 槐屋 has 38 boxes and 新池 has 19, for **57 boxes**. The pending row of 54 boxes is excluded. The original workbook should still open.

[How the totals work](docs/guide.md#check-the-workbook) · [Desktop result](docs/assets/dispatch.png) · [Command line](docs/guide.md#check-the-workbook) · [Original on a narrow screen](docs/assets/dispatch-mobile.png)

## Give the agent a task

Select a model with tool calling. The host can discover a running local Ollama service. You can also configure a compatible provider in **Settings → Model providers**. External providers receive the inputs sent to them. Keep `models.json` in the host data directory private if you save credentials. [Model setup](docs/guide.md#connect-a-model)

> Read both documents. Flag disagreements that need my input. While you wait, draft the sections both sides agree on. Once I answer, deliver a handoff note and keep the originals.

- **Review the work.** Follow a finding to the source, compare versions and apply or undo individual edits. [Review and delivery](docs/agent-delivery.md) · [Office, PDF and tables](docs/office.md)
- **Switch devices.** A desktop client and paired browsers connect to one running host. The reading night demo shares a file version, with separate progress for each reader. [Pair a device](docs/guide.md#pair-a-browser) · [Self-host a relay](docs/relay.md)
- **Keep the method.** Export instructions, examples and checks as a readable directory. Compare a suggested revision with the original on new material before adopting it. [Methods and triggers](docs/methods.md)

## Connect other tools

Start with the [English integration examples](docs/guide.md#use-the-same-host-from-other-apps). The reference guides below are in Chinese.

| Goal | Guides |
| --- | --- |
| Automate tasks or work from an editor | [CLI](docs/integrations.md#命令行与自动化) · [MCP](docs/integrations.md#对外-mcp) · [ACP](docs/integrations.md#acp-编辑器) |
| Start tasks and receive results in chat | [Feishu](docs/integrations.md#飞书私聊和群聊) · [Telegram](docs/integrations.md#telegram-文字渠道) |
| Add tools, skills or browser access | [Extensions](docs/extensions.md) · [Examples](examples/) |
| Self-host, migrate or restore | [Deployment](docs/connect.md#在自有服务器部署) · [Migration and backups](docs/migration.md) |

## Development

TypeScript, React, Node.js, SQLite and Pi Durable / pi-ai power the workspace. Electron provides the desktop shell. Each workspace has one host that writes its data. This first source edition targets personal use. Mobile access is via the web or PWA. Signed installers and native mobile apps are outside this release.

After building, run `npm run test:source` to exercise first use and restart in a temporary workspace. [Contributing](CONTRIBUTING.md) · [Desktop development](docs/guide.md#desktop-and-data) · [Architecture](docs/architecture.en.md) · [Changelog](CHANGELOG.md) · [Verification](.agents/skills/verify-coginework/SKILL.md) · [Report a security issue privately](SECURITY.md)

## License

Original project material is licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses. [Notice](NOTICE) · [Sources and attribution](docs/sources.md)
