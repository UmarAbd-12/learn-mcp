import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "@neondatabase/serverless";
import {
  DEFAULT_SIMILARITY_THRESHOLD,
  formatVectorLiteral,
} from "../src/embeddings.ts";
import { embedTexts } from "../db/embed.ts";

interface EvalCase {
  orgId: string;
  question: string;
  expectedDocument?: string;
  expectedLine?: number;
  abstain?: boolean;
}

function getConnectorUrl(): string {
  if (process.env.NEON_CONNECTOR_URL) {
    return process.env.NEON_CONNECTOR_URL;
  }
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (existsSync(devVarsPath)) {
    for (const line of readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^NEON_CONNECTOR_URL=(.+)$/);
      if (m) {
        return m[1].trim().replace(/^["']|["']$/g, "");
      }
    }
  }
  throw new Error("NEON_CONNECTOR_URL is not set.");
}

async function main() {
  const cases = JSON.parse(
    readFileSync(path.resolve(process.cwd(), "evals/retrieval.json"), "utf8"),
  ) as EvalCase[];

  const pool = new Pool({ connectionString: getConnectorUrl() });
  const client = await pool.connect();

  let answerableTotal = 0;
  let answerableFound = 0;
  let abstainTotal = 0;
  let abstainCorrect = 0;

  try {
    const vectors = await embedTexts(cases.map((c) => c.question));

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const vecLiteral = formatVectorLiteral(vectors[i]);

      await client.query("BEGIN");
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [c.orgId]);
      const res = await client.query<{
        document_id: string;
        line: number;
        similarity: number;
      }>(
        `SELECT document_id,
                line,
                (1 - (embedding <=> $1::vector))::FLOAT8 AS similarity
         FROM policy_passages
         WHERE org_id = $2
         ORDER BY embedding <=> $1::vector ASC
         LIMIT 3`,
        [vecLiteral, c.orgId],
      );
      await client.query("COMMIT");

      const above = res.rows.filter(
        (r) => r.similarity >= DEFAULT_SIMILARITY_THRESHOLD,
      );

      if (c.abstain) {
        abstainTotal += 1;
        const ok = above.length === 0;
        if (ok) abstainCorrect += 1;
        const topSim = res.rows[0]?.similarity?.toFixed(3) ?? "n/a";
        console.log(
          `${ok ? "PASS" : "FAIL"} [abstain] (${c.orgId}) "${c.question}" (topSim=${topSim})`,
        );
      } else {
        answerableTotal += 1;
        const ok = above.some(
          (r) =>
            r.document_id === c.expectedDocument &&
            Number(r.line) === c.expectedLine,
        );
        if (ok) answerableFound += 1;
        const top = above[0]
          ? `${above[0].document_id}:${above[0].line} (${above[0].similarity.toFixed(3)})`
          : "ABSTAINED";
        console.log(
          `${ok ? "PASS" : "FAIL"} [top3]    (${c.orgId}) "${c.question}" -> expected ${c.expectedDocument}:${c.expectedLine}, top=${top}`,
        );
      }
    }
  } finally {
    client.release();
    await pool.end();
  }

  console.log(
    `\nSummary: found-in-top-3 = ${answerableFound}/${answerableTotal}, abstentions = ${abstainCorrect}/${abstainTotal} (threshold=${DEFAULT_SIMILARITY_THRESHOLD})`,
  );

  if (answerableFound < answerableTotal || abstainCorrect < abstainTotal) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
