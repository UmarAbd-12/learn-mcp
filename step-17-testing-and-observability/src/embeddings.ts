export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;
export const DEFAULT_SIMILARITY_THRESHOLD = 0.55;

const SEMANTIC_CONCEPTS: Array<{ terms: string[]; bucket: number; weight: number }> = [
  {
    terms: ["discount", "discounts", "introductory", "promo", "rebate"],
    bucket: 0,
    weight: 2.0,
  },
  {
    terms: ["return", "returns", "returned", "refund", "refunds", "exchange", "restocking"],
    bucket: 16,
    weight: 2.0,
  },
  {
    terms: ["credit", "net-30", "net-15", "invoice", "invoices", "po", "pos", "overdue"],
    bucket: 32,
    weight: 2.5,
  },
  {
    terms: ["cold", "cold-chain", "vaccine", "vaccines", "insulated", "cooler", "chilled", "refrigerated"],
    bucket: 48,
    weight: 3.5,
  },
  {
    terms: ["rice", "basmati", "grain", "pantry"],
    bucket: 64,
    weight: 3.0,
  },
  {
    terms: ["shipping", "delivery", "freight", "express", "overnight", "courier"],
    bucket: 80,
    weight: 3.0,
  },
  {
    terms: ["manager", "approval", "approve", "sign-off", "director", "authorize"],
    bucket: 96,
    weight: 3.5,
  },
  {
    terms: ["wholesale", "bulk", "volume", "pallet", "carton", "cartons"],
    bucket: 112,
    weight: 3.5,
  },
  {
    terms: ["unopened", "original", "packaging", "days"],
    bucket: 120,
    weight: 3.0,
  },
  {
    terms: ["opened", "broken", "seal", "defective", "damaged"],
    bucket: 128,
    weight: 3.0,
  },
];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function normalizeVector(vec: number[]): number[] {
  let sumSq = 0;
  for (const v of vec) {
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) {
    return vec;
  }
  return vec.map((v) => v / norm);
}

/**
 * Deterministic 1,024-dimension test embedder for unit tests and CI (no network required).
 */
export function embedWithTestModel(texts: string[]): number[][] {
  return texts.map((raw) => {
    const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    const normalized = raw.toLowerCase().replace(/[^a-z0-9\s%.-]/g, " ");
    const tokens = normalized.split(/\s+/).filter(Boolean);

    for (const concept of SEMANTIC_CONCEPTS) {
      let hits = 0;
      for (const token of tokens) {
        if (concept.terms.includes(token)) {
          hits += 1;
        }
      }
      if (hits > 0) {
        for (let offset = 0; offset < 8; offset++) {
          vec[(concept.bucket + offset) % EMBEDDING_DIMENSIONS] +=
            concept.weight * Math.min(hits, 3);
        }
      }
    }

    // Character 3-gram hashing into dimensions 160..1023 for lexical specificity
    for (const token of tokens) {
      const padded = `_${token}_`;
      for (let i = 0; i <= padded.length - 3; i++) {
        const gram = padded.slice(i, i + 3);
        const h = hashString(gram);
        const idx = 160 + (h % (EMBEDDING_DIMENSIONS - 160));
        const sign = (h & 1) === 0 ? 1 : -1;
        vec[idx] += sign * 0.5;
      }
    }

    return normalizeVector(vec);
  });
}

/**
 * Validates that every returned vector has exactly 1,024 finite numbers.
 */
export function assertEmbeddingDimensions(vectors: number[][]): number[][] {
  for (let i = 0; i < vectors.length; i++) {
    const vec = vectors[i];
    if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Embedding vector ${i} has ${Array.isArray(vec) ? vec.length : "non-array"} dimensions; expected ${EMBEDDING_DIMENSIONS}.`,
      );
    }
    for (let j = 0; j < vec.length; j++) {
      if (typeof vec[j] !== "number" || !Number.isFinite(vec[j])) {
        throw new Error(`Embedding vector ${i}[${j}] is not a finite number.`);
      }
    }
  }
  return vectors;
}

/**
 * Generates 1,024-dimension embeddings using Workers AI (@cf/baai/bge-m3),
 * or the deterministic test embedder when USE_TEST_EMBEDDER=true.
 */
export async function embed(env: Env, texts: string[]): Promise<number[][]> {
  if (texts.length === 0) {
    return [];
  }

  const envRecord = env as unknown as {
    USE_TEST_EMBEDDER?: string;
    AI?: {
      run: (
        model: string,
        input: { text: string[] },
      ) => Promise<{ data?: number[][] }>;
    };
  };

  if (envRecord.USE_TEST_EMBEDDER === "true") {
    return assertEmbeddingDimensions(embedWithTestModel(texts));
  }

  if (!envRecord.AI) {
    throw new Error(
      "Workers AI binding (AI) is not configured, and USE_TEST_EMBEDDER is not 'true'.",
    );
  }

  const response = await envRecord.AI.run(EMBEDDING_MODEL, { text: texts });
  const vectors = response?.data;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error(
      `Workers AI ${EMBEDDING_MODEL} returned ${Array.isArray(vectors) ? vectors.length : 0} vectors for ${texts.length} inputs.`,
    );
  }

  return assertEmbeddingDimensions(vectors);
}

/**
 * Formats a 1,024-dim vector as a pgvector literal (`[0.1,0.2,...]`).
 */
export function formatVectorLiteral(vec: number[]): string {
  assertEmbeddingDimensions([vec]);
  return `[${vec.join(",")}]`;
}

/**
 * Splits a policy document into one passage per non-empty line, keeping 1-based line numbers.
 */
export function splitPolicyIntoPassages(
  text: string,
): Array<{ line: number; content: string }> {
  const lines = text.split(/\r?\n/);
  const passages: Array<{ line: number; content: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      continue;
    }
    passages.push({
      line: i + 1,
      content: trimmed,
    });
  }
  return passages;
}
