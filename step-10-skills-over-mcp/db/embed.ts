import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "@neondatabase/serverless";
import {
  assertEmbeddingDimensions,
  EMBEDDING_MODEL,
  embedWithTestModel,
  formatVectorLiteral,
  splitPolicyIntoPassages,
} from "../src/embeddings.ts";

function readDevVars(): Record<string, string> {
  const vars: Record<string, string> = {};
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (!existsSync(devVarsPath)) {
    return vars;
  }
  for (const line of readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    vars[trimmed.slice(0, eqIdx).trim()] = trimmed
      .slice(eqIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
  return vars;
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  const vars = readDevVars();
  const useTest =
    (process.env.USE_TEST_EMBEDDER || vars.USE_TEST_EMBEDDER) === "true";
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || vars.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN || vars.CLOUDFLARE_API_TOKEN;

  if (!useTest && accountId && apiToken) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: texts }),
      },
    );
    if (!res.ok) {
      throw new Error(`Workers AI REST error ${res.status}: ${await res.text()}`);
    }
    const json = (await res.json()) as { result?: { data?: number[][] } };
    if (!json.result?.data) {
      throw new Error("Workers AI REST response missing result.data");
    }
    return assertEmbeddingDimensions(json.result.data);
  }

  return assertEmbeddingDimensions(embedWithTestModel(texts));
}

export const COMPANY_POLICIES: Array<{
  orgId: string;
  documentId: string;
  title: string;
  content: string;
}> = [
  {
    orgId: "demo-org",
    documentId: "discount-policy.md",
    title: "Demo Org Discount Policy",
    content: [
      "1. New customers may receive up to a 10% introductory discount on their first order.",
      "2. Bulk wholesale orders of 20 or more cartons qualify for a 15% volume discount.",
      "3. Any discount above 10% for a new account requires manager sign-off before invoicing.",
    ].join("\n"),
  },
  {
    orgId: "demo-org",
    documentId: "returns-policy.md",
    title: "Demo Org Returns Policy",
    content: [
      "1. Unopened items may be returned within 30 days of delivery for a full refund.",
      "2. Opened non-defective items incur a 15% restocking fee if returned within 14 days.",
      "3. Cold-chain and refrigerated storage products are non-returnable once the seal is broken.",
    ].join("\n"),
  },
  {
    orgId: "demo-org",
    documentId: "credit-terms.md",
    title: "Demo Org Credit & Payment Terms",
    content: [
      "1. Approved business accounts receive Net-30 invoice payment terms on purchase orders.",
      "2. Accounts with invoices overdue by more than 15 days are paused until settled.",
    ].join("\n"),
  },
  {
    orgId: "beta-org",
    documentId: "discount-policy.md",
    title: "Beta Org Discount Policy",
    content: [
      "1. New customers may receive up to a 5% introductory discount on their first order.",
      "2. Full-pallet wholesale orders qualify for a 12% bulk discount.",
      "3. Any discount above 5% requires regional director approval.",
    ].join("\n"),
  },
  {
    orgId: "beta-org",
    documentId: "returns-policy.md",
    title: "Beta Org Returns Policy",
    content: [
      "1. Unopened items may be returned within 14 days of delivery with original packaging.",
      "2. Opened items are not eligible for return or refund unless damaged in transit.",
    ].join("\n"),
  },
  {
    orgId: "beta-org",
    documentId: "credit-terms.md",
    title: "Beta Org Credit & Payment Terms",
    content: [
      "1. Standard business accounts operate on Net-15 invoice terms after two prepaid orders.",
      "2. Late payments incur a 2% monthly finance charge after the due date.",
    ].join("\n"),
  },
];

const PRODUCT_DESCRIPTIONS: Array<{
  orgId: string;
  productId: string;
  name: string;
  categoryId: string;
  priceCents: number;
  description: string;
}> = [
  {
    orgId: "demo-org",
    productId: "prod-basmati-rice-5kg",
    name: "Basmati Rice 5kg",
    categoryId: "cat-grains",
    priceCents: 1850,
    description:
      "Long-grain aged basmati rice in a 5kg bulk pantry bag for restaurants and grocery retail.",
  },
  {
    orgId: "demo-org",
    productId: "prod-cold-chain-box",
    name: "Insulated Cold-Chain Shipper 24L",
    categoryId: "cat-cold-storage",
    priceCents: 12900,
    description:
      "Insulated cooler box for keeping vaccines and temperature-sensitive medical supplies chilled at 2 to 8 degrees Celsius during delivery.",
  },
];

async function main() {
  const vars = readDevVars();
  const neonUrl = process.env.NEON_URL || vars.NEON_URL;
  if (!neonUrl) {
    throw new Error("NEON_URL is not set.");
  }

  const pool = new Pool({ connectionString: neonUrl });
  const client = await pool.connect();

  try {
    for (const doc of COMPANY_POLICIES) {
      const passages = splitPolicyIntoPassages(doc.content);
      const vectors = await embedTexts(passages.map((p) => p.content));

      await client.query("BEGIN");
      await client.query(
        `INSERT INTO policy_documents (org_id, document_id, title, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (org_id, document_id) DO UPDATE SET
           title = EXCLUDED.title,
           updated_at = NOW()`,
        [doc.orgId, doc.documentId, doc.title],
      );
      await client.query(
        `DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`,
        [doc.orgId, doc.documentId],
      );
      for (let i = 0; i < passages.length; i++) {
        await client.query(
          `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
           VALUES ($1, $2, $3, $4, $5::vector)`,
          [
            doc.orgId,
            doc.documentId,
            passages[i].line,
            passages[i].content,
            formatVectorLiteral(vectors[i]),
          ],
        );
      }
      await client.query("COMMIT");
      console.log(`Embedded ${passages.length} passages for ${doc.orgId}/${doc.documentId}`);
    }

    const prodVectors = await embedTexts(
      PRODUCT_DESCRIPTIONS.map((p) => `${p.name}: ${p.description}`),
    );
    for (let i = 0; i < PRODUCT_DESCRIPTIONS.length; i++) {
      const p = PRODUCT_DESCRIPTIONS[i];
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO categories (org_id, category_id, name)
         VALUES ($1, $2, $3)
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        [p.orgId, p.categoryId, p.categoryId === "cat-cold-storage" ? "Cold Storage" : "Grains"],
      );
      await client.query(
        `INSERT INTO products (org_id, product_id, category_id, name, catalog_price_cents, description, description_embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7::vector)
         ON CONFLICT (org_id, product_id) DO UPDATE SET
           description = EXCLUDED.description,
           description_embedding = EXCLUDED.description_embedding`,
        [
          p.orgId,
          p.productId,
          p.categoryId,
          p.name,
          p.priceCents,
          p.description,
          formatVectorLiteral(prodVectors[i]),
        ],
      );
      await client.query("COMMIT");
    }
    console.log(`Embedded ${PRODUCT_DESCRIPTIONS.length} product descriptions.`);
  } finally {
    client.release();
    await pool.end();
  }
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
