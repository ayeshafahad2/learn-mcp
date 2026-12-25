import { env } from "cloudflare:workers";
import type { TenantContext } from "./tenant";

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EXPECTED_DIMENSIONS = 1024;

type Embedder = (text: string) => Promise<number[]>;

let embedder: Embedder | undefined;

export function getEmbedder(): Embedder {
  if (embedder) return embedder;

  // Production: Workers AI through the AI binding
  if (!env.AI) {
    throw new Error("AI binding is not configured. Add it to wrangler.jsonc.");
  }
  embedder = async (text: string) => {
    const response = await env.AI.run(EMBEDDING_MODEL, { text });
    const data = response as { data?: number[][]; vector?: number[] };
    const vector = data.data?.[0] ?? data.vector;
    if (!vector || vector.length !== EXPECTED_DIMENSIONS) {
      throw new Error(
        `Embedding returned ${vector ? vector.length : 0} dimensions, expected ${EXPECTED_DIMENSIONS}. ` +
          "Check that the model is @cf/baai/bge-m3 (1,024 dimensions).",
      );
    }
    return vector;
  };
  return embedder;
}

export async function embed(text: string): Promise<number[]> {
  return getEmbedder()(text);
}

export async function embedMany(texts: string[]): Promise<number[][]> {
  const embedder = getEmbedder();
  const results: number[][] = [];
  for (const text of texts) {
    results.push(await embedder(text));
  }
  return results;
}

export function assertEmbeddingDimensions(vector: unknown[], context: string): void {
  if (!Array.isArray(vector) || vector.length !== EXPECTED_DIMENSIONS) {
    throw new Error(
      `${context}: expected ${EXPECTED_DIMENSIONS} dimensions, got ${
        Array.isArray(vector) ? vector.length : typeof vector
      }`,
    );
  }
}

export { EXPECTED_DIMENSIONS, EMBEDDING_MODEL };
