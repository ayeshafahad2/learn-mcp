# Step 00 Bootcamp Notes

- **Route:** Free (I will run scheduled/connected exercises manually and label them "simulated".)

## Tools installed

- **Wrangler:** 4.171.0
- **Node.js:** v24.19.0 (24 or later, but below the 24.22.1 that check 2 requires)
- **npm:** 11.17.0
- **Git:** 2.55.0.windows.4
- **ChatGPT:** installed (for cross-client testing in step 18; not a step 00 requirement)

## Readiness checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Passed | Step 00 check 1 test: fork, clone, diff, commit, tag and push in GitHub Desktop |
| 2. The terminal | Passed* | Step 00 check 2 test: version commands and the environment-variable round trip |
| 3. Reading TypeScript | Passed | Step 00 check 3 test: `checkStock` schema, `await` and the 404 answer |
| 4. HTTP, JSON and APIs | Passed | Step 00 check 4 test: `curl.exe -i` on the GitHub API (status, content-type, `default_branch`) |
| 5. SQL basics | Passed | Step 00 check 5 test: `WHERE`, `JOIN` and `GROUP BY` query prediction |
| 6. Keeping secrets safe | Passed | Step 00 check 6 test: `.gitignore`, `.dev.vars`, `wrangler secret put`, rotate first |
| 7. Working with Claude in a Claude project | Passed | Step 00 check 7 test: project folder and fork, "never commit", plan, permissions and the `build-mcp-server` skill |

\* Node v24.19.0 is 24 or later but below the 24.22.1 that check 2 requires, because the MCP Inspector refuses older 24.x releases. Upgrade Node before step 01.

## Reflection

1. **What I learned:** I installed and opened Claude on my laptop for the first time and learned how to use it for my bootcamp workflow.
2. **What was hard and how I got past it:** I did not know what Wrangler was at first, and installing it over a shared, limited data connection with network resets was challenging; sticking with targeted troubleshooting and a reliable registry got it installed.
3. **What I will learn next on my own:** Re-reading the same command repeatedly did not fix the issue—understanding the underlying requirement did, and next I will focus on building and deploying my first MCP server while pacing myself steadily.
