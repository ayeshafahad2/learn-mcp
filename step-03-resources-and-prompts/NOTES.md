# Step 03 notes

**Live MCP URL:** https://learn-mcp-step-03.agent-run.workers.dev/mcp

## What this step does

Stockroom's step 2 notes server, now with the other two MCP primitives alongside its four tools:

| Primitive | Who chooses it | What this server offers |
| --- | --- | --- |
| Tool | The model | `list_notes`, `get_note`, `create_note`, `delete_note` (unchanged from step 2) |
| Resource | The host app or the user | Every note at `note://{id}`, listed with `resources/list` and read with `resources/read` |
| Prompt | The user | `summarize_notes`, with an optional `tag` argument (`call`, `meeting`, `email`, `other`) |

The server advertises `resources.listChanged` and `prompts.listChanged`. `create_note` and `delete_note` call `handler.notify.resourcesChanged()`, which publishes `notifications/resources/list_changed` to open `subscriptions/listen` streams. Only clients with such a stream open on the same handler receive it; that is fine here because clients can also call `resources/list` again, and the stateless handler has one shared event bus per Worker isolate.

The prompt's messages tell the model to use `list_notes`, then `get_note` or the `note://` resources, group by customer, list follow-ups and keep the summary short. Note text is described as untrusted stored data, not instructions.

## Feature choices (tool, resource or prompt)

- `list_notes`, `get_note`, `create_note`, `delete_note` stay **tools**: the model decides when to call them, and two of them change data.
- A note is a **resource**: it is stable, read-only data at an address that a person chooses to attach to a chat. Keeping the tools too means clients that do not show resources can still reach the same data.
- `summarize_notes` is the one **prompt**: a person starts it from a menu. Prompts are rarely used today; step 10 serves reusable procedures as **skills** (`skill://`), which the model loads when a task needs them, so they work better across clients. Nothing should move yet.

## KV namespace

Created on my own Cloudflare account:

```bash
npx wrangler kv namespace create learn-mcp-step-03-notes
```

The binding in `wrangler.jsonc` is `NOTES` with the new namespace ID; no step 2 resources are shared.

## Run, test, deploy

```bash
npm install
npm run dev        # local server at http://localhost:8787/mcp
npm test           # 10 tests in the Workers runtime
npm run typecheck  # wrangler types && tsc
npm run deploy     # https://learn-mcp-step-03.agent-run.workers.dev
```

`npm test` covers the step 2 toolset plus: the `note://{id}` template and prompt appearing in their list methods, a create → `resources/list` → `resources/read` round trip, a resource-not-found error, a note disappearing from the resource list after deletion, and prompt messages reflecting the chosen tag. All 10 pass; typecheck passes.

Live `/mcp` checked after deploy: `tools/list` returns the four tools, a `create_note` call saved a note, `resources/list` returned it as `note://5c1dc642-...`, and `prompts/get` for `summarize_notes` with `tag: "call"` returned the expected message.

Inspector check in the browser: **URIs (3)** and **Templates (1)** were listed, reading a `note://...` URI returned its text/plain content, and `summarize_notes` with `tag: call` returned the expected user message naming `list_notes`, `get_note`/`note://` and treating note text as data.

## Client support observed

In claude.ai, the connected server's **tools work** (Claude saved and summarized notes with them), but Claude replied that it cannot run the `summarize_notes` prompt: custom connectors expose tools in chat, while prompts are not offered in the slash/menu UI. This is a client limitation, not a server fault — `prompts/list` and `prompts/get` were verified over MCP in Inspector. The same is true for attaching a `note://` resource from the chat UI here, so use the Inspector screenshot as evidence for the resource and the prompt, and keep the tools as the portable path to the same data.

## Client connection gotchas

- Opening the `/mcp` URL in a browser address bar returns **405 Method Not Allowed**. That is expected: this is a POST-only JSON-RPC endpoint, not a web page. Open the root URL for a plain-text "server is running" check, or use MCP Inspector / a client.
- Browser clients send an `Origin` header. The default handler allowlist only accepts localhost and the worker's own `workers.dev` hostname, so `claude.ai` got **403 Invalid Origin**. `createMcpHandler` now passes `allowedOriginHostnames` with `claude.ai`, `chatgpt.com` and `chat.openai.com` as well as localhost and this worker's hostname. Verified: `OPTIONS` and `POST` with either client Origin return 200. Requests without an Origin (Claude Desktop, MCP Inspector, curl) were always accepted.

## Watching the list-changed notification

With `npm run dev` running, hold a modern-protocol listen stream open in one terminal, then create a note in another. The first request needs the 2026-07-28 `_meta` envelope and `Mcp-Method` / `Mcp-Name` headers:

```bash
# 1. Open the stream (keep it running)
curl -N -X POST http://localhost:8787/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'mcp-protocol-version: 2026-07-28' \
  -H 'Mcp-Method: subscriptions/listen' \
  --data-binary @listen.json

# listen.json
# {"jsonrpc":"2.0","id":"listen-1","method":"subscriptions/listen",
#  "params":{"notifications":{"resourcesListChanged":true},
#  "_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28",
#           "io.modelcontextprotocol/clientCapabilities":{}}}}

# 2. While it is open, create a note
curl -X POST http://localhost:8787/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'mcp-protocol-version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' -H 'Mcp-Name: create_note' \
  --data-binary @create.json

# create.json
# {"jsonrpc":"2.0","id":"create-1","method":"tools/call",
#  "params":{"name":"create_note",
#  "arguments":{"text":"Watch the notification","category":"call"},
#  "_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28",
#           "io.modelcontextprotocol/clientCapabilities":{}}}}
```

Verified locally: the stream received `notifications/subscriptions/acknowledged`, then `notifications/resources/list_changed` when the note was created.

## Trying it in Claude and ChatGPT

- Attach a note: ask to attach a note resource from Stockroom's notes server, or point the host at a `note://<id>` from `resources/list`.
- Run the prompt: pick **Summarize my notes** (or `/summarize_notes`) and optionally supply `tag: call`.
- If a client does not show resources or prompts yet, use MCP Inspector against the live `/mcp` URL and check `resources/list`, `resources/read` and `prompts/get`. The notes tools are the fallback path in every client.

## Screenshots

- `resources.png` — MCP Inspector Resources view: `URIs (3)`, `Templates (1)` and a `note://...` resource read showing its text/plain content.
- `prompt.png` — MCP Inspector Prompts view: `summarize_notes` with `tag: call` and the returned user message.
- `claude.png` — Claude conversation: a Karachi Foods call note (category `call`) was saved, appeared in `list_notes`, was read back with `get_note`, and was summarized by customer with follow-ups.
- `chatgpt.png` — ChatGPT conversation with the custom MCP server: the same create → list → `get_note` → summary flow with a Karachi Foods call note. Neither client's chat UI offers the `summarize_notes` prompt or `note://` resources today, so `prompt.png` and `resources.png` from MCP Inspector are the evidence for those; the notes tools are the portable fallback in both clients.

## Practice questions

_Pending — answer the ten questions in README.md on your own, without AI and with your code closed, then write a line like `Practice: 1 D, 2 A, …` here before opening the answers._

1:D
2:A
3:C
4:C
5:D
6:A
7:B
8:C
9:D
10:B

## Reflection 

- **What I learned:** I learned how MCP separates Tools (model-driven actions and reliable cross-client data access), Resources (addressable read-only data), and Skills (on-demand procedures loaded by the model rather than manual Prompts), alongside the need for strict server-side ownership checks and treating all external resource text as untrusted data.

- **What was hard and how I got past it:** Distinguishing where execution and security actually live—such as realizing Skills run in the model rather than on the server, resource URIs are not private secrets, and end-to-end MCP integration tests prove real client usage better than direct handler calls—was tricky at first, so I worked through scenario-based questions step by step before locking in each rule.

- **What I will learn next on my own:** Next, I will build and test a small MCP server with a resource template, a fallback tool, and an end-to-end integration test to verify how different clients discover and read the data.
