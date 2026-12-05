# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.agent-run.workers.dev/mcp

## What this server does

A minimal remote MCP server for Cloudflare Workers, served over Streamable HTTP at `/mcp`.

- `greet` — takes a required `name` and returns a friendly greeting.
- `get_time` — takes an optional IANA `timezone` (defaults to UTC) and returns the current time.

The Worker is created once at module level, but the `McpServer` is built fresh for every request by the factory, so no request data lives between calls.

## Run, test, deploy

```bash
npm install
npm run dev        # local server at http://localhost:8787/mcp
npm test           # runs the stateless concurrency test in the Workers runtime
npm run typecheck  # wrangler types && tsc
npm run deploy     # needs `npx wrangler login` first
```

Inspect locally with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
```

Point it at `http://localhost:8787/mcp`, list the tools and call each one.

## Connect the clients

- **Claude:** add the deployed `/mcp` URL once under **Customize → Connectors**. It then works in claude.ai, Claude Desktop and the mobile apps. The Free plan allows one custom connector, so remove the previous step's first.
- **ChatGPT:** add the same URL as a custom MCP server in **ChatGPT Plugins** (formerly developer mode).

Test prompt for both: `Greet Ada and tell me the time in Asia/Karachi.`

## Practice questions

Practice: _fill in your ten answers here before opening the answers in README.md._

 1: B       
 2: D       
 3: A       
 4: B       
 5: A       
 6:C        
 7:B        
 8: A       
 9:C        
 10:A       
## Reflection

_Replace these three lines, in your own words:_

- What I learned: 
- What was hard and how I got past it: i coulndt as for now install claude as i mentioned before i am using Data .. once i have setting then i will install chatgpt desktop . 
- What I will learn next on my own: 

## Reflection

- What I learned: I learned how a remote MCP server works over Streamable HTTP on Cloudflare Workers, what it can do by exposing typed tools (`greet` and `get_time`) to AI clients, and why a stateless design (creating a fresh `McpServer` per request without keeping session state in memory) prevents user data from mixing across concurrent calls.
- What was hard and how I got past it: Understanding how remote `/mcp` endpoints, MCP Inspector testing, and client connectors fit together—and dealing with client setup and screenshot saving issues—took careful step-by-step verification, which I resolved by testing tools directly before connecting them to Claude.
- What I will learn next on my own: How to design clearer tool descriptions, input schemas, and error responses so models reliably choose the right tool and handle edge cases.