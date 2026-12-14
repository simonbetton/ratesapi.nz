import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Include the whole API so that moving a helper doesn't drop it from the
// check. Each oracle's owns list selects the functions to judge.
const sources = globSync("apps/api/src/**/*.ts", {
  exclude: ["**/*.d.ts"],
}).toSorted();
const out = mkdtempSync(path.join(tmpdir(), "ratesapi-oracles-"));
const run = spawnSync(
  "oracle-gaps",
  [
    "--package",
    ".",
    "--tsconfig",
    "apps/api/tsconfig.json",
    "--source",
    sources.join(","),
    "--seed",
    "1729",
    "--out",
    out,
    ...process.argv.slice(2),
  ],
  { stdio: "inherit" }
);

if (run.error) {
  throw run.error;
}
if (run.status === 0) {
  // oracle-gaps exits zero even when the unmodified code fails a law.
  // Keep coverage gaps visible while making test failures fail CI.
  const report = JSON.parse(
    readFileSync(path.join(out, "results.json"), "utf-8")
  );
  if (report.provisional || report.baseline.some((file) => file.failed > 0)) {
    throw new Error(`Oracle tests failed. See ${path.join(out, "summary.md")}`);
  }
} else {
  process.exitCode = run.status ?? 1;
}
