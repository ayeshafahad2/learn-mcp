# Step 02 notes

**Live MCP URL:** https://learn-mcp-step-02.agent-run.workers.dev/mcp

## What this step does

Stockroom's notes toolset, built on the step 1 server. Four tools replace the `greet` and `get_time` demos:

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Lists short note previews, newest first, with a cursor for the next page | `readOnlyHint: true`, `destructiveHint: false` |
| `get_note` | Reads one note in full by UUID; uses short summaries where previews are not enough | `readOnlyHint: true`, `destructiveHint: false` |
| `create_note` | Saves a note with tight text/category inputs and returns the new UUID | `readOnlyHint: false`, `destructiveHint: false` |
| `delete_note` | Deletes one note by UUID after it is found | `readOnlyHint: false`, `destructiveHint: true` |

Every tool has a title, a description that says what it does and when to use it, a `z.object(...)` input schema, a `z.object(...)` output schema, and a short text summary beside `structuredContent`. Missing or invalid notes return `isError: true` with a next step ("call `list_notes` to find a valid ID") instead of throwing.

Notes live in Workers KV (`env.NOTES` from `cloudflare:workers`), never in Worker memory, so any copy of the Worker can answer the next call. Keys use an inverted timestamp (`note:<descending-time>:<uuid>`) so KV's lexicographic listing returns newest notes first without a `reverse` option. An `id:<uuid>` key maps a note ID to its KV key for direct reads and deletes.

## KV namespace

Created on the learner's Cloudflare account:

```bash
npx wrangler kv namespace create learn-mcp-step-02-notes
```

The binding in `wrangler.jsonc` is `NOTES`, with the ID returned by that command. For a fresh fork, create your own namespace and replace the ID.

## Run, test, deploy

```bash
npm install
npm run dev        # local server at http://localhost:8787/mcp
npm test           # 6 tool tests in the Workers runtime
npm run typecheck  # wrangler types && tsc
npm run deploy     # needs `npx wrangler login` first
```

`npm test` covers the four tools over the MCP endpoint: the tool list and its annotations/schemas, create/get round trip, paged summaries with a cursor, a recoverable not-found error, delete plus the already-deleted error, and 12 concurrent create/get calls to prove notes are not held in Worker memory.

Verified live: `tools/list` returns all four tools; a `create_note` → `get_note` → `delete_note` round trip succeeded against the deployed URL.

## Five prompts to try in Claude and ChatGPT

None of these name a tool, so they test whether the model picks the right one:

1. "Called Ali at Karachi Foods, wants a price list on Friday. Save that."
2. "What notes have I saved about customers?"
3. "Find the note where I mentioned Karachi Foods and read it back to me word for word."
4. "I misclicked earlier — please remove the note about sending the price list on Friday."
5. "Keep it short: just the most recent few notes, and tell me if there are more."

If a tool is never picked, add the words from these prompts to the start of its name or description. For example, if `list_notes` is ignored when the user says "what have I saved", put "list and show saved notes" at the start of its description.

## Screenshots

- `claude.png` and `chatgpt.png` — prompt 1: the model picks `create_note` and saves the Karachi Foods note in each client.
- `claude-2.png` — prompt 3: `get_note` reads the note back word for word in Claude.
- `chatgpt-2.png` — prompts 3 to 5 in ChatGPT: read back, delete, then list with no notes left.
- `claude-3.png` — prompts 4 and 5 in Claude: `delete_note` removes the note and `list_notes` confirms none remain.

## Bad design vs good design

`src/bad-tool.ts` holds a deliberately bad version of a note-writing tool for comparison only; it is not registered by the server.

| | Bad version (`data`) | Good version (`create_note`) |
| --- | --- | --- |
| Name | `data` — no action, no note word, so claude.ai's on-demand tool search may never match a request about notes | `create_note` — the user's own words ("save", "note") and the action both appear |
| Description | Missing, so the model has no idea when to call it or what comes back | Says what it saves, when to use it, and that the result includes the UUID |
| Input schema | One optional `value` string, so empty or oversized notes are accepted | Required `text` with 1–2000 characters, plus a `category` enum with a default |
| Output | Bare text, so code and widgets have to parse prose | `structuredContent` matching an output schema, plus a short text summary |
| Annotations | None, so a host cannot distinguish a read from a delete | `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint` set |

The good version is called correctly more often because the model sees the name, description and schema before it sees any code. The bad version gives it no signal about when to use it and no guardrails on what it accepts.

## Practice questions

Practice: 1 B, 2 A, 3 C, 4 B, 5 D, 6 A, 7 C, 8 A, 9 C, 10 D


## Reflection

- What I learned: I learned how the model decides when to call a tool and chooses the right one based on its name and description, how important input schemas and guardrails are for validating arguments and preventing bad calls, and how structured outputs, annotations (`readOnlyHint`, `destructiveHint`), and Workers KV keep a stateless MCP server reliable and safe.

- What was hard and how I got past it: Designing clear tool descriptions that didn't overlap—and verifying end-to-end tool selection and error recovery across clients—required careful testing, which I got past by running the five realistic user prompts in order and inspecting each tool call.

- What I will learn next on my own: How to expose MCP resources and prompts alongside tools, and how to handle richer pagination and validation patterns in real client workflows.