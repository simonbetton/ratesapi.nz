import { randomUUID } from "node:crypto";

import { fromSavableJson, toSavableJson } from "../../src/lib/data-loader";
import type { DataType, SupportedModels } from "../../src/lib/data-loader";
import { parseSchema } from "../../src/lib/schema";
import {
  extractWranglerRows,
  getD1Target,
  isMissingLastCheckedError,
  runWranglerD1,
} from "../utils";
import type { D1SaveDeps } from "../utils";
import { schemas } from "./collect";
import { openRemoteD1Query } from "./d1-query";
import type { RemoteQueryOptions } from "./d1-query";

export interface PublicationDependencies extends D1SaveDeps {
  remote?: RemoteQueryOptions;
}

/** A revision covers data AND complete-check freshness, including unchanged checks. */
const publicationSchema = `CREATE TABLE IF NOT EXISTS publication_state (
  data_type TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  collected_at TEXT NOT NULL
)`;

/**
 * One store per collection. Read the baseline and its revision together, then
 * claim that revision in the same atomic D1 batch as every publication write.
 * Conflicts require a fresh collection; re-merging old observations is unsafe.
 */
export function createPublicationStore(
  dataset: DataType,
  checkedAt: string,
  deps: PublicationDependencies = {}
) {
  const collectedAt = new Date(checkedAt).toISOString();
  const target = deps.target === undefined ? getD1Target() : deps.target;
  let remoteQuery: ReturnType<typeof openRemoteD1Query> | undefined;
  let baseline: { revision: string | null } | undefined;

  async function execute(statements: string[], json = false) {
    if (!target) {
      throw new Error("Cannot publish without a configured D1 target");
    }
    if (target.flags.includes("--remote")) {
      if (target.flags.includes("--local")) {
        throw new Error(
          "D1 publication cannot target both local and remote databases"
        );
      }
      remoteQuery ??= openRemoteD1Query(target, deps.remote);
      return (await remoteQuery)(statements);
    }
    const output = (deps.run ?? runWranglerD1)(target, statements.join("; "), {
      json,
    });
    return json ? extractWranglerRows(output, true) : [];
  }

  async function read(): Promise<SupportedModels | null> {
    // Safe for existing deployments too: this additive table needs no optional
    // last_checked migration, and CREATE IF NOT EXISTS tolerates competing runs.
    await execute([publicationSchema]);
    const [row] = await execute(
      [
        `SELECT l.data, p.revision FROM (SELECT '${dataset}' AS data_type) AS d LEFT JOIN latest_data AS l ON l.data_type=d.data_type LEFT JOIN publication_state AS p ON p.data_type=d.data_type`,
      ],
      true
    );
    if (!row || !(row.revision === null || typeof row.revision === "string")) {
      throw new Error(`Invalid publication baseline for ${dataset}`);
    }
    const model =
      row.data === null && row.revision === null
        ? null
        : parseSchema(schemas[dataset], fromSavableJson(requireData(row.data)));
    baseline = { revision: row.revision };
    return model;
  }

  async function commit(model: SupportedModels | null, complete: boolean) {
    if (!baseline) {
      throw new Error("Read the publication baseline before writing");
    }
    const revision = randomUUID();
    const expected =
      baseline.revision === null
        ? "0"
        : `publication_state.revision='${sqlString(baseline.revision)}'`;
    const claim = `INSERT INTO publication_state (data_type, revision, collected_at) VALUES ('${dataset}', '${revision}', '${collectedAt}') ON CONFLICT(data_type) DO UPDATE SET revision=excluded.revision, collected_at=excluded.collected_at WHERE ${expected} AND publication_state.collected_at < excluded.collected_at`;
    const guard = `EXISTS (SELECT 1 FROM publication_state WHERE data_type='${dataset}' AND revision='${revision}')`;
    const statements = [claim];
    let legacyLatest: string | undefined;
    if (model) {
      const date = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
      const encoded = toSavableJson(model);
      // Keep each SQL statement below D1's 100 KB limit even for large snapshots.
      const chunkSize = 32_768;
      statements.push(
        `INSERT OR REPLACE INTO historical_data (data_type, date, data) SELECT '${dataset}', '${date}', '${encoded.slice(0, chunkSize)}' WHERE ${guard}`
      );
      for (
        let offset = chunkSize;
        offset < encoded.length;
        offset += chunkSize
      ) {
        statements.push(
          `UPDATE historical_data SET data=data || '${encoded.slice(offset, offset + chunkSize)}' WHERE data_type='${dataset}' AND date='${date}' AND ${guard}`
        );
      }
      const snapshot = `(SELECT data FROM historical_data WHERE data_type='${dataset}' AND date='${date}')`;
      const checkColumn = complete ? ", last_checked" : "";
      const checkValue = complete ? ", CURRENT_TIMESTAMP" : "";
      const checkUpdate = complete
        ? ", last_checked=excluded.last_checked"
        : "";
      legacyLatest = `INSERT INTO latest_data (data_type, data, last_updated) SELECT '${dataset}', ${snapshot}, CURRENT_TIMESTAMP WHERE ${guard} ON CONFLICT(data_type) DO UPDATE SET data=excluded.data, last_updated=excluded.last_updated`;
      statements.push(
        `INSERT INTO latest_data (data_type, data, last_updated${checkColumn}) SELECT '${dataset}', ${snapshot}, CURRENT_TIMESTAMP${checkValue} WHERE ${guard} ON CONFLICT(data_type) DO UPDATE SET data=excluded.data, last_updated=excluded.last_updated${checkUpdate}`
      );
    } else {
      statements.push(
        `UPDATE latest_data SET last_checked=CURRENT_TIMESTAMP WHERE data_type='${dataset}' AND ${guard}`
      );
    }
    try {
      await execute(statements);
    } catch (error) {
      if (!complete || !isMissingLastCheckedError(error)) {
        throw error;
      }
      // The failed batch rolled back its claim too. An unchanged check has
      // nothing to persist when this database predates last_checked.
      if (!legacyLatest) {
        const columns = await execute(["PRAGMA table_info(latest_data)"], true);
        const names = new Set(columns.map((column) => column.name));
        if (!names.has("last_updated") || names.has("last_checked")) {
          // A failing trigger can mention a similar column on a current schema.
          throw error;
        }
        console.warn(
          "latest_data has no last_checked column. The complete check was not recorded. Run bun run db:migrate."
        );
        return;
      }
      console.warn(
        "latest_data has no last_checked column; run bun run db:migrate"
      );
      await execute([...statements.slice(0, -1), legacyLatest]);
    }
    // A later writer racing this acknowledgement yields a safe reported conflict.
    const [saved] = await execute(
      [`SELECT revision FROM publication_state WHERE data_type='${dataset}'`],
      true
    );
    if (saved?.revision !== revision) {
      throw new Error(
        `Rejected concurrent or newer publication of ${dataset}; collect again before retrying`
      );
    }
  }

  return { read, save: commit, markChecked: () => commit(null, true) };
}

function requireData(value: unknown): string {
  if (typeof value !== "string") {
    throw new TypeError("Publication baseline has no stored data");
  }
  return value;
}

function sqlString(value: string) {
  return value.replaceAll("'", "''");
}
