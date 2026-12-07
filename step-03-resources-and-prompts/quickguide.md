# Step 03 Quick Guide — Resources and Prompts

A fast, practical summary of `step-03-resources-and-prompts/`. The full brief is in `README.md`; this file records what was built and what still needs your hand.

## Current state

**Built and verified:** the step 2 notes server was copied into this folder, renamed to `learn-mcp-step-03`, given its own KV namespace, extended with resources and a prompt, tested, and deployed.

**Live MCP URL:** https://learn-mcp-step-03.agent-run.workers.dev/mcp

**Not done for you:** client screenshots, your own practice answers and Reflection, the commit/tag in GitHub Desktop, and the submission form. Those are in the last section.

## The three MCP primitives

| Primitive | Who picks it | Step 3 use |
| --- | --- | --- |
| Tool | The model | The four step 2 notes tools stay unchanged |
| Resource | The host app or the user | Each note at `note://{id}`, read with `resources/read` |
| Prompt | The user, often from a slash menu | `summarize_notes`, with an optional `tag` argument |

Prompts are still in the 2026-07-28 spec but rarely used; step 10 teaches skills over MCP (`skill://`), which the model loads when needed. Resources matter for later widgets (`ui://`) and skills. Note text is untrusted data, never instructions. Clients that do not surface resources can still use the tools.

## What was implemented, file by file

- `package.json`, `wrangler.jsonc`: names changed to `learn-mcp-step-03`; KV namespace `learn-mcp-step-03-notes` (ID `4252998cdc1c4d3cba8b066350be37de`) bound as `NOTES`; `compatibility_date` stays `2026-12-06`.
- `src/notes.ts`, `src/bad-tool.ts`, `tsconfig.json`, `vitest.config.ts`, `worker-configuration.d.ts`, `package-lock.json`: copied unchanged from step 2.
- `src/index.ts`: server name `learn-mcp-step-03`; declares `resources.listChanged` and `prompts.listChanged`; registers the `note://{id}` `ResourceTemplate` with a `list` callback over KV, `resources/read` returning the note text as `text/plain`, and `ResourceNotFoundError` for unknown IDs. `create_note` and `delete_note` call `handler.notify.resourcesChanged()`. Adds `summarize_notes` with an optional `tag` enum and messages pointing at the notes tools and resources. `createMcpHandler` passes an `allowedOriginHostnames` list so browser clients from `claude.ai`, `chatgpt.com` and `chat.openai.com` are accepted (plus localhost and the worker's own hostname).
- `test/notes.test.ts`: the six step 2 tests plus four new ones — template + prompt listing, create → `resources/list` → `resources/read`, note removed from resources after delete, and prompt text reflecting the chosen tag. **10/10 pass**; `npm run typecheck` passes.
- `NOTES.md`: live URL, design decisions (tool vs resource vs prompt, prompts vs skills), run/test/deploy commands, notification recipe, live verification, and placeholders for your practice answers and Reflection.

## Verification already done

- `npm install`, `npm run typecheck`, `npm test` (10 passed), `npm run deploy`.
- Live `/mcp` checked: `tools/list` returns four tools, `create_note` saved a note, `resources/list` returned `note://5c1dc642-...`, `prompts/get` with `tag: "call"` returned the expected message.
- Local notification check: a `subscriptions/listen` stream received `notifications/subscriptions/acknowledged`, then `notifications/resources/list_changed` when a note was created.
- After a "not working" report: `GET /mcp` in a browser is normally **405** (POST-only endpoint); the real fault was `403 Invalid Origin` from `claude.ai`, fixed by the allowlist and redeployed. `OPTIONS` and `POST` with `Origin: https://claude.ai` or `https://chatgpt.com` now return 200.

That stream needs the 2026-07-28 envelope; a plain `curl` with only the JSON body is rejected. The working request shape is in `NOTES.md` under "Watching the list-changed notification".

## Useful commands

```bash
npm install
npm run dev        # http://localhost:8787/mcp
npm test
npm run typecheck  # wrangler types && tsc
npm run deploy     # already done; rerun only after code changes
```

## Try it in the clients

- Attach a note as a resource from Stockroom's notes server in claude.ai or Claude Desktop; run the **Summarize my notes** prompt with and without a `tag`.
- In ChatGPT, connect the live `/mcp` URL as a custom MCP server. If resources or prompts are not surfaced, record how the client shows them and verify with MCP Inspector against the same URL.
- Save `claude.png` and `chatgpt.png` here, cropping out anything private.

## Test it step by step

Do not paste `/mcp` into a browser: a browser sends GET and gets `405 Method not allowed`. Use a client that sends JSON-RPC POSTs.

### A. MCP Inspector (fastest check)

1. Open a terminal in `step-03-resources-and-prompts/` and run `npx @modelcontextprotocol/inspector`.
2. Open the local URL it prints (usually `http://localhost:6274`).
3. In the Inspector, set **Transport type** to **Streamable HTTP**.
4. In **URL**, paste `https://learn-mcp-step-03.agent-run.workers.dev/mcp`.
5. Click **Connect**. The status should turn green; if it fails, copy the exact error text.
6. Open **Tools → List Tools**. You should see `list_notes`, `get_note`, `create_note`, `delete_note`. Call `create_note` with a short `text`; copy the returned `id`.
7. Open **Resources → List Resources**. You should see `note://<id>` entries. Open **Resource Templates** to see `note://{id}`.
8. Open **Resources → Read Resource**, paste one full `note://<id>` and confirm the note text comes back.
9. Open **Prompts → List Prompts**, pick `summarize_notes`, supply optional `tag: call`, and get the prompt messages.

**Verified in Inspector by the learner:** **URIs (3)** and **Templates (1)** were listed, reading a `note://...` URI returned its `text/plain` note text, and `summarize_notes` with `tag: call` returned the expected user message pointing at `list_notes`, `get_note`/`note://` and treating note text as data. This Inspector version has no separate "List Resources" button; it auto-lists resources and templates.

**Claude client limitation observed:** in claude.ai the connector's tools work, but Claude says it cannot run `summarize_notes` — custom-connector prompts are not shown in the chat/slash UI. That is expected (prompts are user-controlled and client support varies), not a server bug. Record it in `NOTES.md`; use the Inspector screenshot for the prompt and resource evidence, and a Claude screenshot for the tools.

### B. Claude (claude.ai or Claude Desktop)

1. Open **Customize → Connectors** (or the **Connectors directory**) in claude.ai. Claude Desktop uses the same connectors when signed in with the same account; do not put a remote URL in `claude_desktop_config.json`.
2. Click **Add → Add custom connector** and paste `https://learn-mcp-step-03.agent-run.workers.dev/mcp`, then **Continue**.
3. Check the name, and choose **No sign-in** — this server needs no credentials. Click **Add**, then **Connect** if the connector shows that button. (Free plans allow one custom connector.)
4. In a new chat, click **+** (lower left) → **Connectors** and toggle this connector on for the conversation.
5. Try: "Save a note: Called Ali at Karachi Foods, send price list Friday." Then: "Show my saved notes" and "Attach that note as a resource".
6. Pick the `summarize_notes` prompt (often from a slash/menu list) with `tag: call`. Save a screenshot as `claude.png` in this folder.

### C. ChatGPT

1. Go to **Settings → Apps/Connectors → Advanced settings → Connect a custom MCP server**.
2. Paste the same `/mcp` URL and save.
3. In a new chat, ask it to save and list notes. If resources or prompts are not shown, record that in `NOTES.md` and use the MCP Inspector result as evidence.
4. Save a screenshot as `chatgpt.png` in this folder.

## Still to do by hand

1. Answer the ten practice questions in `README.md` without AI or code, write them in `NOTES.md`, then check the answers.
2. Finish the three Reflection lines in `NOTES.md` in your own words.
3. Review the diff, then commit, push, and create the `step-03-done` tag in GitHub Desktop. Claude must not commit or push for you.
4. Update the submission form once with your fork URL, last completed step and live server URL.

## Further reading

- Full brief: `README.md` in this folder
- Starting point: `../step-02-tool-design/NOTES.md`
- Copy rules and standards: `../AGENTS.md` ("Copying a step")
- Submission process: `../SUBMITTING.md`
