import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createPublicationStore } from "../bin/direct/publication-store";
import { migrateD1 } from "../bin/migrate-d1";
import type { D1RunOptions, D1Target } from "../bin/utils";
import { extractWranglerRows } from "../bin/utils";
import { toSavableJson } from "../src/lib/data-loader";
import type { MortgageRates } from "../src/models/mortgage-rates";

// Like d1-persistence.integration.test.ts, this suite spawns the real
// Wrangler binary against throwaway local D1 databases (--local
// --persist-to <temp dir>). It never passes --remote, and it only runs when
// RUN_D1_LOCAL_TESTS=1.
const RUN_INTEGRATION = process.env.RUN_D1_LOCAL_TESTS === "1";

const TEST_TIMEOUT_MS = 60_000;

const apiDir = fileURLToPath(new URL("..", import.meta.url));
const schemaPath = fileURLToPath(new URL("../schema.sql", import.meta.url));

// latest_data as schema.sql created it before last_checked existed.
const oldSchema = `
CREATE TABLE IF NOT EXISTS historical_data (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  data_type TEXT NOT NULL,
  date TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(data_type, date)
);
CREATE TABLE IF NOT EXISTS latest_data (
  data_type TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  last_updated DATETIME DEFAULT CURRENT_TIMESTAMP
);
`;

const d1Timestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u;

function sampleData(name: string): MortgageRates {
  return {
    type: "MortgageRates",
    data: [
      {
        id: "institution:anz",
        name,
        products: [{ id: "product:anz:standard", name: "Standard", rates: [] }],
      },
    ],
    lastUpdated: "2026-01-01T00:00:00.000Z",
  };
}

describe.skipIf(!RUN_INTEGRATION)("migrateD1 local D1 integration", () => {
  const databaseName = "d1-migration-integration-test";
  const databaseId = "00000000-0000-0000-0000-000000000002";
  const target: D1Target = { databaseName, flags: [] };

  let tempDir: string;
  let configPath: string;

  function execLocal(persistDir: string, args: string[]): string {
    // Strip any credentials/remote-targeting env vars so this can never
    // accidentally resolve to a real or remote D1 database.
    const sanitizedEnv = { ...process.env };
    delete sanitizedEnv.D1_REMOTE;
    delete sanitizedEnv.D1_DATABASE_NAME;
    delete sanitizedEnv.CLOUDFLARE_API_TOKEN;
    delete sanitizedEnv.CLOUDFLARE_ACCOUNT_ID;

    return execFileSync(
      "npx",
      [
        "wrangler",
        "d1",
        "execute",
        databaseName,
        "--config",
        configPath,
        "--local",
        "--persist-to",
        persistDir,
        ...args,
      ],
      {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
        env: sanitizedEnv,
        cwd: apiDir,
      }
    );
  }

  function database(name: string, schemaFile: string) {
    const persistDir = path.join(tempDir, name);
    execLocal(persistDir, ["--file", schemaFile]);

    return {
      run(_target: D1Target, command: string, options: D1RunOptions = {}) {
        return execLocal(persistDir, [
          "--command",
          command,
          ...(options.json ? ["--json"] : []),
        ]);
      },
      query(sql: string) {
        return extractWranglerRows(
          execLocal(persistDir, ["--command", sql, "--json"])
        );
      },
    };
  }

  beforeAll(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "ratesapi-d1-migration-test-"));
    configPath = path.join(tempDir, "wrangler.toml");

    writeFileSync(
      configPath,
      [
        `name = "${databaseName}"`,
        'compatibility_date = "2025-06-01"',
        "",
        "[[d1_databases]]",
        'binding = "DATABASE"',
        `database_name = "${databaseName}"`,
        `database_id = "${databaseId}"`,
        "",
      ].join("\n")
    );
    writeFileSync(path.join(tempDir, "old-schema.sql"), oldSchema);
  });

  afterAll(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("guards publication and preserves freshness across the last_checked migration", async () => {
    const db = database("old", path.join(tempDir, "old-schema.sql"));
    const publication = (at: string) =>
      createPublicationStore("mortgage-rates", at, {
        target,
        run: db.run,
        now: () => new Date("2026-01-01T12:00:00Z"),
      });
    function state() {
      const rows = db.query(
        "SELECT * FROM latest_data; SELECT * FROM historical_data; SELECT * FROM publication_state"
      );
      expect(rows).toHaveLength(3);
      const [latest, history, guard] = rows;
      return { latest, history, guard };
    }

    const first = publication("2026-01-01T01:00:00Z");
    const original = sampleData("ANZ v1");
    expect(await first.read()).toBeNull();
    await first.save(original, true);
    const before = state();
    expect(before.latest?.data).toBe(toSavableJson(original));
    expect(before.history?.data).toBe(before.latest?.data);
    expect(before.guard?.collected_at).toBe("2026-01-01T01:00:00.000Z");

    const legacyCheck = publication("2026-01-01T02:00:00Z");
    expect(await legacyCheck.read()).toEqual(original);
    await legacyCheck.markChecked();
    expect(state()).toEqual(before);

    expect(migrateD1({ target, run: db.run })).toBe("added");
    expect(migrateD1({ target, run: db.run })).toBe("already-present");
    expect(state()).toEqual({
      ...before,
      latest: { ...before.latest, last_checked: null },
    });

    const currentCheck = publication("2026-01-01T03:00:00Z");
    expect(await currentCheck.read()).toEqual(original);
    await currentCheck.markChecked();
    const checked = state();
    expect(checked.latest).toEqual({
      ...before.latest,
      last_checked: expect.stringMatching(d1Timestamp),
    });
    expect(checked.history).toEqual(before.history);
    expect(checked.guard?.collected_at).toBe("2026-01-01T03:00:00.000Z");
    expect(checked.guard?.revision).not.toBe(before.guard?.revision);

    const older = publication("2026-01-01T02:30:00Z");
    expect(await older.read()).toEqual(original);
    await expect(older.markChecked()).rejects.toThrow("newer publication");
    expect(state()).toEqual(checked);

    const changed = publication("2026-01-01T04:00:00Z");
    expect(await changed.read()).toEqual(original);
    const replacement = sampleData("ANZ v2");
    await changed.save(replacement, true);
    const saved = state();
    expect(saved.latest?.data).toBe(toSavableJson(replacement));
    expect(saved.history?.data).toBe(saved.latest?.data);
    expect(saved.latest?.last_checked).toMatch(d1Timestamp);
    expect(saved.latest?.last_checked).toBe(saved.latest?.last_updated);
  }, 180_000);

  test(
    "changes nothing in a database made from the current schema.sql",
    () => {
      const db = database("current", schemaPath);

      expect(migrateD1({ target, run: db.run })).toBe("already-present");
    },
    TEST_TIMEOUT_MS
  );
});
