# Get started with CogineWork Next

[Home](../README.md) · [Architecture](architecture.en.md) · [简体中文](start.md)

A host keeps your workspace on one computer. The desktop window, web app, command line and paired browsers talk to that host. The steps below use the English interface in the current source tree.

## Choose a language

The desktop app follows the operating system. The web app, including a paired phone, follows the browser. Chinese locales display Simplified Chinese and all others display English. Choose **Settings → Language** (**设置 → 语言**) to switch at any time. Choose **Use system language** (**跟随系统**) to go back to automatic selection.

- You can choose a language on the pairing screen. A phone and computer can show the same task in different languages. Tabs at the same web address share a preference. The Web Clipper follows Chrome’s interface language.
- A language switch keeps your drafts and edits open. Your files, messages, assistant instructions and model replies stay as written. To request replies in English, ask in the message or edit the assistant’s instructions.
- Both sets of local commands work in either language. Try `/report East` with [orders.en.csv](../examples/materials/orders.en.csv), or `/表格 华东` with [orders.csv](../examples/materials/orders.csv). The command determines the workbook language. Filters match the actual values in the source file.

![The English workspace with local examples for a table, notes and a poster.](assets/workspace-en.png)

## Your first file

Follow [Run from source](../README.md#run-from-source). Leave the host running. Open a second terminal in the same directory. If you set `CW_HOME`, use the same value in both terminals.

```sh
node dist/host/main.js status
node dist/host/main.js send "/poster Reading by the Sea" --model workbench --require design --wait
```

Open the host address in a browser. Look under **Recent tasks** and open the new task. Select the file in the reply to open an editable poster. This command selects the built-in tools explicitly. It works without an account or model. Open the same task after refreshing the browser to see the saved file.

To start from the UI, choose **New task**, select **Local tools** in the model picker and paste the following two lines as one message.

```text
/note Bookshop handoff
Open the doors at 7 PM. Keep two seats near the front available.
```

Use **Send**, then open the file card. The first line names your note. The second line becomes its body.

## Check the workbook

Try [the two inputs](../README.md#try-two-different-inputs) in the UI or use the command line. Import the method once and copy the returned `entityId`. Substitute it for `METHOD_ID` in both later commands.

```sh
node dist/host/main.js method-import examples/dispatch
node dist/host/main.js method-example METHOD_ID --wait
node dist/host/main.js send --method METHOD_ID --file examples/dispatch-next.csv --model workbench --require workbook --wait
```

The last command deliberately omits a message. That tells the host to apply the saved calculation to the new file. Find columns by name, keep rows with the exact status **确认** (confirmed), subtract **破损** (damaged) from **箱数** (boxes), then add the results by **取货点** (pickup site). A site with a zero balance stays in the report.

| Input | Expected rows | Total |
| --- | --- | ---: |
| [Sample](../examples/dispatch/example/crates.csv) | 松桥 14, 溪口 0, 东坡 7 | 21 |
| [New shift](../examples/dispatch-next.csv) | 槐屋 38, 新池 19 | 57 |

In the second file, one row has 54 boxes marked **确认中** (pending). A substring match would give the wrong answer. Open the download to check the workbook itself. Both tasks remain available.

## Connect a model

Choose a model that supports tool calls. The host can discover a running local Ollama service. Install your model separately. Select it in the composer before submitting a natural language task.

For a compatible API, open **Settings → Model providers** on the host and supply its base URL, credentials and model. You can also set `CW_BASE_URL`, `CW_MODEL` and, when required, `CW_API_KEY` in the host environment before starting. `CW_MODEL` accepts a comma-separated list. Run `node dist/host/main.js status` to see the available IDs.

External providers receive the material sent to them. Saved credentials are stored in plain text in `models.json` under the host data directory. Keep that directory private. Set `CW_OFFLINE=1` before launch to skip model discovery and use local tools. This setting applies to models only.

## Build a page and test it

Open a new task, select a tool-capable model and keep the workspace open while the agent runs. Try this prompt.

> Build a single self-contained HTML check-in page for a seaside bookshop. Call it “Reading by the Sea”, Saturday at 7:30 PM, with 24 seats. Draw a warm setting sun and waves against midnight blue. Show the seats as dots. Start at “0 checked in”. Add one with “Check in” and subtract one with “Undo”. Remember the count after reopening. Make it fit a phone. Before handing it over, click “Check in”, verify “1 checked in” and reopen to confirm it persists. Please use English for the page and your reply.

1. Open the delivered HTML. Look for the test result above the file. A passing check means the specified action worked on a temporary copy at wide and narrow widths. The check should leave your own counter at zero. If the host was running without an open workspace, use **Try on a copy**.
2. Click **Check in** nine times. Nine dots should light up. Close and reopen the file to verify the count. If an action fails, give the agent the actual observation and check its next version.
3. [Pair another browser](#pair-a-browser) to view this task. Open the same file version. The second reader should start at zero. Check in five people, click **Undo** once, wait for **已保存个人进度** (Personal progress saved), reload and reopen the file. You should now see four people in that browser and nine in the first.

<img src="assets/reading-night-en-mobile.png" width="320" alt="The second browser, reopened after five check-ins and one undo, showing four people">

The [desktop capture](assets/reading-night-en.png) and this paired view come from one run with `qwen3.8:latest` on local Ollama. We used two independent Chromium browser contexts, including a simulated 390 × 844 phone viewport. The host recorded a successful wide and narrow check on the file before we tried it ourselves. The second browser reopened at four, the first still showed nine, and revoking the pairing ended access.

The file version is shared. Progress is separate for each reader. Use a single check-in device for one event. A shared attendance register would need a shared data source. Downloading the HTML exports the page alone. Model output and layout will vary.

## Pair a browser

Keep the host online. Pair only your own trusted devices. The task link opens a particular task, while the pairing grants access to the workspace.

1. On the host, open **Settings → Connect device**. On a trusted test network, select the correct interface and click **Enable local network access**. Temporary LAN access uses plain HTTP. For ongoing remote use, configure HTTPS or your own [relay](relay.md).
2. Select **View only** or **Control**. To open the same task automatically, choose **Open current task after pairing**. Click **Create pairing code**.
3. Scan the QR code with the other device or enter the displayed address and one-time code. Name the device and request access. Compare the six digits on both devices. Confirm the match on the host.
4. A control device can answer questions and continue work. Some actions require separate permission or confirmation on the host. Return to **Connect device** to pause remote access or revoke a device. Revoked devices must pair again.

On a narrow screen, open **Show navigation** to find Settings. With a stable HTTPS endpoint, supported browsers can add the workspace to the home screen. [Connection reference in Chinese](connect.md)

## Use the same host from other apps

The CLI and protocol clients require a running host. For CLI automation, keep the task and turn IDs returned by `send`. Use `show TASK_ID` to inspect results. A waiting command exits with 0 on completion, 1 on failure or stop, 2 for an uncertain external result and 3 for pending interaction or a queued turn. Check an uncertain result with the external service before trying again.

For an MCP client that accepts a `mcpServers` object, replace the executable and script paths below with absolute paths on the host. Each client needs its own stable name. For a custom workspace, supply `--home` and its path as two more arguments.

```json
{
  "mcpServers": {
    "coginework": {
      "command": "/opt/node/bin/node",
      "args": ["/opt/coginework-next/dist/host/main.js", "mcp", "--client", "planner"]
    }
  }
}
```

Start with `list_agents`. Use `start_task` with a unique request ID, then `get_task` to follow progress. For an ACP editor, set the executable to Node and use the script path followed by `acp --client studio`. More examples are in the [protocol and messaging reference](integrations.md).

## Desktop and data

After the source build, you can launch the Electron shell from the repository root. The first command downloads the runtime for your platform.

```sh
node node_modules/electron/install.js
npm run desktop
```

By default, tasks and settings live in `~/.coginework-next`. Run just one writer per data directory. To test another version, set `CW_HOME` to a different empty directory and use `npm start -- --port 0`. Stop the host with Ctrl+C. If long-running tasks need to continue when the desktop app closes, keep a standalone host running.

Use the [migration and backup guide](migration.md) before importing previous work. A restored workspace has a new host identity. Pair devices again and review paused schedules before enabling them.
