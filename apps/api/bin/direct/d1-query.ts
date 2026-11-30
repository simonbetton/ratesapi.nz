import type { D1Target } from "../utils";
import { MissingLastCheckedColumnError, wranglerConfigPath } from "../utils";

export interface RemoteQueryOptions {
  env?: { CLOUDFLARE_ACCOUNT_ID?: string; CLOUDFLARE_API_TOKEN?: string };
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function missingColumn(error: unknown): boolean {
  return (
    record(error) &&
    typeof error.message === "string" &&
    /\b(?:no such column: last_checked|table latest_data has no column named last_checked)\b/u.test(
      error.message
    )
  );
}

/** Resolve the database once. Each subsequent call sends its entire batch in one POST. */
export async function openRemoteD1Query(
  target: D1Target,
  options: RemoteQueryOptions = {}
) {
  const { unstable_readConfig } = await import("wrangler");
  let config;
  try {
    config = unstable_readConfig(
      { config: target.configPath ?? wranglerConfigPath, env: "" },
      { hideWarnings: true }
    );
  } catch {
    throw new Error(
      "Could not read the Wrangler configuration for remote D1 publication"
    );
  }
  const env = options.env ?? process.env;
  const account = env.CLOUDFLARE_ACCOUNT_ID ?? config.account_id;
  const token = env.CLOUDFLARE_API_TOKEN?.trim();
  if (!account || !/^[\da-f]{32}$/iu.test(account) || !token) {
    throw new Error(
      "Remote D1 publication requires a Cloudflare account ID and API token"
    );
  }
  if (config.account_id && config.account_id !== account) {
    throw new Error(
      "Remote D1 account does not match the Wrangler configuration"
    );
  }
  const root = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database`;
  const http = options.fetch ?? fetch;
  async function request(url: string, sql?: string) {
    const signal = AbortSignal.timeout(options.timeoutMs ?? 30_000);
    let response: Response | undefined;
    let body: unknown;
    try {
      response = await http(url, {
        method: sql === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        redirect: "error",
        signal,
        ...(sql === undefined ? {} : { body: JSON.stringify({ sql }) }),
      });
      body = await response.json();
    } catch {
      if (signal.aborted) {
        throw new Error("Remote D1 request timed out");
      }
      if (response) {
        throw new Error(
          `Remote D1 returned invalid JSON (HTTP ${response.status})`
        );
      }
      throw new Error("Remote D1 request failed");
    }
    return parseResult(response, body, sql);
  }

  const name = target.databaseName;
  const matches = config.d1_databases.filter(
    (db) =>
      db.database_name === name ||
      db.binding === name ||
      db.database_id === name
  );
  if (matches.length > 1) {
    throw new Error("Remote D1 target matches multiple Wrangler bindings");
  }
  const [match] = matches;
  const id =
    match?.database_id ??
    (await findDatabase(root, match?.database_name ?? name, request));
  if (typeof id !== "string" || !uuid.test(id)) {
    throw new Error("Remote D1 target has no matching database UUID");
  }
  const endpoint = `${root}/${id}/query`;
  return async (
    statements: readonly string[]
  ): Promise<Record<string, unknown>[]> => {
    const result = await request(endpoint, statements.join("; "));
    if (result.length !== statements.length) {
      throw new Error("Remote D1 did not acknowledge every statement");
    }
    return result.flatMap((item) => {
      if (!record(item) || item.success !== true) {
        throw new Error("Remote D1 did not confirm statement success");
      }
      const rows: unknown = item.results ?? [];
      if (!Array.isArray(rows) || !rows.every(record)) {
        throw new Error("Remote D1 returned invalid statement rows");
      }
      return rows;
    });
  };
}

function parseResult(
  response: Response,
  body: unknown,
  sql?: string
): unknown[] {
  if (!response.ok || !record(body) || body.success !== true) {
    if (
      sql !== undefined &&
      (response.ok || response.status === 400) &&
      record(body) &&
      body.success === false &&
      Array.isArray(body.errors) &&
      body.errors.length > 0 &&
      body.errors.every(missingColumn)
    ) {
      throw new MissingLastCheckedColumnError();
    }
    // Diagnostics must not contain SQL, credentials, or raw provider messages.
    throw new Error(`Remote D1 request failed (HTTP ${response.status})`);
  }
  if (
    !Array.isArray(body.errors) ||
    body.errors.length > 0 ||
    !Array.isArray(body.result)
  ) {
    throw new Error("Remote D1 returned an invalid result");
  }
  return body.result as unknown[];
}

async function findDatabase(
  root: string,
  requestedName: string,
  request: (url: string) => Promise<unknown[]>
) {
  let id: string | undefined;
  // Wrangler also accepts database names outside its bindings. Only an exact,
  // unique name across the account's search results may choose the write target.
  for (let page = 1; ; page += 1) {
    const params = new URLSearchParams({
      name: requestedName,
      per_page: "100",
      page: String(page),
    });
    // oxlint-disable-next-line no-await-in-loop -- D1 metadata pages are read in sequence.
    const candidates = await request(`${root}?${params}`);
    for (const candidate of candidates) {
      if (!record(candidate) || typeof candidate.name !== "string") {
        throw new Error("Remote D1 returned invalid database metadata");
      }
      if (candidate.name === requestedName) {
        if (
          id ||
          typeof candidate.uuid !== "string" ||
          !uuid.test(candidate.uuid)
        ) {
          throw new Error("Remote D1 database lookup was ambiguous or invalid");
        }
        id = candidate.uuid;
      }
    }
    if (candidates.length < 100) {
      break;
    }
  }
  return id;
}
