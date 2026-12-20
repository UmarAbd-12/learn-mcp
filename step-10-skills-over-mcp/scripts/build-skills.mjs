import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const skillMd = readFileSync(
  path.resolve(process.cwd(), "skills/monthly-sales-review/SKILL.md"),
  "utf8",
);

const outDir = path.resolve(process.cwd(), "src/skills/dist");
mkdirSync(outDir, { recursive: true });
writeFileSync(
  path.join(outDir, "index.ts"),
  `export const monthlySalesReviewSkillMd = ${JSON.stringify(skillMd)};\n`,
  "utf8",
);
console.log("Built src/skills/dist/index.ts");
