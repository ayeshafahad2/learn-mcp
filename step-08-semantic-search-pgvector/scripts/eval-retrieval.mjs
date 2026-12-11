import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";

function loadDevVars() {
  try {
    for (const line of readFileSync(resolve(".dev.vars"), "utf8").split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
    }
  } catch {
    // A deployment environment supplies DATABASE_URL directly.
  }
}

loadDevVars();

const connectionString = process.env.DATABASE_URL;
const workersAiToken = process.env.WORKERS_AI_API_TOKEN;
const useTestEmbedder = process.env.WORKERS_AI_TEST === "true";

if (!connectionString) {
  throw new Error("Set DATABASE_URL in .dev.vars or the environment before running eval.");
}

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EXPECTED_DIMENSIONS = 1024;

async function embedText(text) {
  if (useTestEmbedder) {
    // Deterministic test embedder - no network needed.
    const bytes = new TextEncoder().encode(text);
    const vector = [];
    for (let i = 0; i < EXPECTED_DIMENSIONS; i++) {
      let sum = 0;
      for (let j = 0; j < bytes.length; j++) {
        sum += bytes[j] * ((i + j) % 251);
      }
      vector.push((sum % 1000) / 1000 - 0.5);
    }
    return vector;
  }

  if (!workersAiToken) {
    throw new Error("Set WORKERS_AI_API_TOKEN for real model eval, or WORKERS_AI_TEST=true for test embedder.");
  }

  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) {
    throw new Error("Set CLOUDFLARE_ACCOUNT_ID for real model eval.");
  }

  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${workersAiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
    },
  );
  const data = await response.json();
  if (!data.success) {
    throw new Error(`Workers AI error: ${JSON.stringify(data.errors)}`);
  }
  const vector = data.result?.data?.[0] ?? data.result?.vector;
  if (!vector || vector.length !== EXPECTED_DIMENSIONS) {
    throw new Error(
      `Embedding returned ${vector ? vector.length : 0} dimensions, expected ${EXPECTED_DIMENSIONS}`,
    );
  }
  return vector;
}

const evalData = JSON.parse(readFileSync(resolve("evals/retrieval.json"), "utf8"));
const threshold = evalData.threshold ?? 0.3;

async function main() {
  const client = new Client({ connectionString });
  client.on("error", (error) => console.error("Postgres client error:", error.message));

  try {
    await client.connect();

    let foundInTopThree = 0;
    let answerableCount = 0;
    let correctAbstain = 0;
    let abstainCount = 0;
    const results = [];

    for (const q of evalData.questions) {
      const vector = await embedText(q.question);
      const vectorJson = JSON.stringify(vector);

      const rows = await client.query(
        `select document_id, line, content, (1 - (embedding <=> $2))::text as similarity
         from policy_passages
         where org_id = $1 and embedding is not null
         order by embedding <=> $2
         limit 3`,
        [q.orgId, vectorJson],
      );

      const topThree = rows.rows.map((r) => ({
        document: r.document_id,
        line: r.line,
        similarity: Number(r.similarity ?? 0),
      }));

      if (q.abstain) {
        abstainCount++;
        const bestSimilarity = topThree.length > 0 ? topThree[0].similarity : 0;
        const passed = bestSimilarity < threshold;
        results.push({
          id: q.id,
          orgId: q.orgId,
          question: q.question,
          expected: "abstain",
          result: `best similarity ${bestSimilarity.toFixed(3)} ${passed ? "<" : ">="} threshold ${threshold}`,
          pass: passed,
        });
        if (passed) correctAbstain++;
      } else {
        answerableCount++;
        const found = topThree.some(
          (p) => p.document === q.expectedDocument && p.line === q.expectedLine,
        );
        results.push({
          id: q.id,
          orgId: q.orgId,
          question: q.question,
          expected: `${q.expectedDocument}:${q.expectedLine}`,
          result: topThree.map((p) => `${p.document}:${p.line} (${(p.similarity * 100).toFixed(1)}%)`).join(", "),
          pass: found,
        });
        if (found) foundInTopThree++;
      }
    }

    console.log("=== Retrieval Eval Results ===");
    console.log(`Model: ${EMBEDDING_MODEL} (${EXPECTED_DIMENSIONS} dimensions)`);
    console.log(`Threshold: ${threshold}`);
    console.log(`Test embedder: ${useTestEmbedder}`);
    console.log("");
    console.log(`Found in top three: ${foundInTopThree}/${answerableCount} (${((foundInTopThree / answerableCount) * 100).toFixed(1)}%)`);
    console.log(`Correct abstentions: ${correctAbstain}/${abstainCount} (${abstainCount > 0 ? ((correctAbstain / abstainCount) * 100).toFixed(1) : 0}%)`);
    console.log("");

    let allPass = true;
    for (const r of results) {
      const status = r.pass ? "PASS" : "FAIL";
      if (!r.pass) allPass = false;
      console.log(`${status} ${r.id} (${r.orgId}): ${r.question}`);
      console.log(`  expected: ${r.expected}`);
      console.log(`  result:   ${r.result}`);
    }

    console.log("");
    if (allPass) {
      console.log("All retrieval checks passed.");
      process.exit(0);
    } else {
      console.log("Some retrieval checks failed.");
      process.exit(1);
    }
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
