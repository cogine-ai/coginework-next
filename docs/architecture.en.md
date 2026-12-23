# How CogineWork Next runs a task

[Quick start](../README.md#run-from-source) · [First task](guide.md) · [Detailed design and roadmap in Chinese](architecture.md)

One Node.js host owns a personal workspace. A task, its turns and the files it produced survive the browser that started it. Closing a standalone host's browser leaves the host running. A second client can resume the task using the same IDs.

```mermaid
flowchart TD
    desktop["Electron"] --> web["React workspace"]
    browser["Browser / PWA"] --> web
    web -->|Local| api["Commands, queries, files and events"]
    web -->|Paired| connect["Connect · LAN, HTTPS or a self-hosted relay"]
    connect --> api
    other["CLI, MCP and ACP"] --> api
    api --> work["Work · tasks, turns and decisions"]
    channel["Feishu and Telegram"] --> work
    clock["Schedules and file changes"] --> work
    work --> state[("work.sqlite")]
    work --> local["Local tools"]
    work --> pi["Pi Durable"]
    pi --> runtime[("runtime.sqlite")]
    pi --> model["pi-ai and model providers"]
    pi --> tools["Skills, MCP tools and extensions"]
    tools --> files["Read, edit and verify files"]
    local --> files
    files --> content[("File content and revisions")]
    files --> state
    state -->|Committed changes| api
```

## Follow a request

1. **Accept the work.** The [protocol](../src/protocol/) carries a command from a client to the [host](../src/host/). A caller can reuse a request ID with the same payload to recover an accepted submission after losing the reply.
2. **Choose the execution path.** A [local shortcut or table recipe](../src/host/runtime/local.ts) works without an LLM. A conversational task uses [Pi Durable](../src/host/runtime/pi.ts) and pi-ai. The runtime can invoke a tool, request a decision and resume with the answer.
3. **Keep execution and user decisions consistent.** [Work](../src/host/work.ts) records state, versions and receipts. Pi keeps its own execution state. The databases use separate transactions. On restart, the host reconciles attempts with runtime requests. When a write may already have taken effect, its receipt remains unresolved until it can be checked.
4. **Verify delivery.** The [file verifier](../src/host/files/verify.ts) checks requested output against the current attempt and file revision. For an interactive page, the client can run an action on a copy and reopen it to check persistence. Personal progress is stored separately from the delivered file.
5. **Resume on another device.** [Connect](../src/host/connect.ts) grants a paired client access to the same host. [Queries](../src/host/queries.ts) recover current state and [streaming](../src/host/stream.ts) follows the active answer. A relay can transport the connection while the workspace stays on the original host.

## Where to make a change

| Change | Start here | Check |
| --- | --- | --- |
| Shared task or file state | [Protocol](../src/protocol/) and [host](../src/host/) | Submit once, reconnect and read the resulting file |
| Agent behavior | [Runtime](../src/host/runtime/) and [extensions](../src/host/extensions/) | Exercise both successful and interrupted turns |
| Interface | [Web](../web/) and [desktop shell](../src/desktop/) | Check wide and narrow screens in [Playwright](../e2e/) |
| Reusable method | [Method directory](../src/host/files/method-directory.ts) and [example](../examples/dispatch/) | Run the sample, then change the input and check the second workbook |

The [contribution guide](../CONTRIBUTING.md) lists the verification commands. The [full design](architecture.md) covers runtime ownership, failure recovery, the module map and migration decisions.
