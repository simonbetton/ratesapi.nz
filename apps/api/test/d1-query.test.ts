import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { openRemoteD1Query } from "../bin/direct/d1-query";
import { createPublicationStore } from "../bin/direct/publication-store";
import { MissingLastCheckedColumnError } from "../bin/utils";
import { fromSavableJson } from "../src/lib/data-loader";
import type { MortgageRates } from "../src/models/mortgage-rates";

const accountId = "a".repeat(32);
const dbId = "00000000-0000-4000-8000-000000000001";
const databaseName = "collection-fixture";
const fakeEnv = {
  CLOUDFLARE_API_TOKEN: "fixture-only",
  CLOUDFLARE_ACCOUNT_ID: accountId,
};
const databasePath = `/client/v4/accounts/${accountId}/d1/database`;
const queryPath = `${databasePath}/${dbId}/query`;
let directory = "";
let configPath = "";

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), "ratesapi-query-"));
  configPath = path.join(directory, "wrangler.toml");
  writeFileSync(
    configPath,
    `name = "query-fixture"
compatibility_date = "2026-01-01"
account_id = "${accountId}"
[[d1_databases]]
binding = "FIXTURE_DB"
database_name = "${databaseName}"
database_id = "${dbId}"
`
  );
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

function sample(name: string): MortgageRates {
  return {
    type: "MortgageRates",
    lastUpdated: "2026-11-10T08:00:00Z",
    data: [{ id: "institution:anz", name, products: [] }],
  };
}

function tables(db: Database) {
  return ["publication_state", "historical_data", "latest_data"].map((table) =>
    db.query(`SELECT * FROM ${table}`).all()
  );
}

test("remote publication sends one guarded query batch and preserves a committed snapshot on a tail failure", async () => {
  const db = new Database(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf-8"));
  const mutations: string[][] = [];
  let loseAcknowledgement = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      expect(url.pathname).toBe(queryPath);
      expect(request.method).toBe("POST");
      expect(request.headers.get("Authorization")).toBe("Bearer fixture-only");
      expect(request.headers.get("Content-Type")).toBe("application/json");
      const body = (await request.json()) as { sql: string };
      expect(Object.keys(body)).toEqual(["sql"]);
      const statements = body.sql.split(";").map((sql) => sql.trim());
      if (
        loseAcknowledgement &&
        statements[0]?.startsWith("SELECT revision FROM publication_state")
      ) {
        loseAcknowledgement = false;
        return new Response("unavailable", { status: 503 });
      }
      if (statements[0]?.startsWith("INSERT INTO publication_state")) {
        mutations.push(statements);
      }
      try {
        const result = db.transaction(() =>
          statements.map((sql) => ({
            success: true,
            results: db.query(sql).all(),
          }))
        )();
        return Response.json({ result, success: true, errors: [] });
      } catch {
        return Response.json(
          {
            success: false,
            errors: [{ code: 7500, message: "fixture tail failed" }],
          },
          { status: 400 }
        );
      }
    },
  });
  const io = {
    target: { databaseName, flags: ["--remote"], configPath },
    now: () => new Date("2026-11-11T00:00:00Z"),
    run: () => {
      throw new Error("Remote publication used Wrangler");
    },
    remote: {
      env: fakeEnv,
      fetch(url: string, init: RequestInit) {
        const cloudflare = new URL(url);
        expect(cloudflare.origin).toBe("https://api.cloudflare.com");
        return fetch(
          new URL(cloudflare.pathname + cloudflare.search, server.url),
          init
        );
      },
    },
  };
  try {
    const store = createPublicationStore(
      "mortgage-rates",
      "2026-11-10T08:00:00Z",
      io
    );
    expect(await store.read()).toBeNull();
    const large = sample("Kāinga 🏠".repeat(20_000));
    await store.save(large, true);
    expect(mutations).toHaveLength(1);
    const [batch] = mutations;
    if (!batch) {
      throw new Error("Missing mutation");
    }
    expect(batch.length).toBeGreaterThan(3);
    expect(batch.every((sql) => Buffer.byteLength(sql) < 100_000)).toBe(true);
    expect(batch.at(-1)).toStartWith("INSERT INTO latest_data");
    const latest = db
      .query<{ data: string }, []>("SELECT data FROM latest_data")
      .get();
    expect(fromSavableJson(latest?.data ?? "")).toEqual(large);
    expect(db.query("SELECT date, data FROM historical_data").get()).toEqual({
      date: "2026-11-11",
      data: latest?.data,
    });
    const before = tables(db);
    const next = createPublicationStore(
      "mortgage-rates",
      "2026-11-10T09:00:00Z",
      io
    );
    expect(await next.read()).toEqual(large);
    db.exec(
      "CREATE TRIGGER fail_latest BEFORE INSERT ON latest_data BEGIN SELECT RAISE(ABORT, 'tail'); END"
    );
    await expect(next.save(sample("new"), false)).rejects.toThrow();
    expect(mutations).toHaveLength(2);
    expect(tables(db)).toEqual(before);
    db.exec("DROP TRIGGER fail_latest");
    loseAcknowledgement = true;
    await expect(next.save(sample("new"), false)).rejects.toThrow("HTTP 503");
    expect(mutations).toHaveLength(3);
    const committed = tables(db);
    const replay = createPublicationStore(
      "mortgage-rates",
      "2026-11-10T09:00:00Z",
      io
    );
    expect(await replay.read()).toEqual(sample("new"));
    await expect(replay.markChecked()).rejects.toThrow("collect again");
    expect(tables(db)).toEqual(committed);
  } finally {
    await server.stop(true);
    db.close();
  }
});

function target(name = databaseName) {
  return { databaseName: name, flags: ["--remote"], configPath };
}

function success(result: unknown) {
  return Response.json({ success: true, errors: [], result });
}

function failure(status: number, message: string) {
  return Response.json(
    { success: false, errors: [{ code: 7500, message }] },
    { status }
  );
}

const privateDetail = "private provider detail";
const missingError =
  "table latest_data has no column named last_checked: SQLITE_ERROR";

test.each([
  {
    name: "denied",
    reply: () => failure(403, privateDetail),
    expected: "Remote D1 request failed (HTTP 403)",
  },
  {
    name: "server rejection",
    reply: () => failure(500, missingError),
    expected: "Remote D1 request failed (HTTP 500)",
  },
  {
    name: "application rejection",
    reply: () => failure(200, privateDetail),
    expected: "Remote D1 request failed (HTTP 200)",
  },
  {
    name: "invalid JSON",
    reply: () => new Response(privateDetail),
    expected: "Remote D1 returned invalid JSON (HTTP 200)",
  },
  {
    name: "contradictory envelope",
    reply: () =>
      Response.json({
        success: true,
        errors: [{ message: privateDetail }],
        result: [],
      }),
    expected: "Remote D1 returned an invalid result",
  },
  {
    name: "missing statement",
    reply: () => success([]),
    expected: "Remote D1 did not acknowledge every statement",
  },
  {
    name: "failed statement",
    reply: () => success([{ success: false, error: privateDetail }]),
    expected: "Remote D1 did not confirm statement success",
  },
  {
    name: "invalid rows",
    reply: () => success([{ success: true, results: [null] }]),
    expected: "Remote D1 returned invalid statement rows",
  },
])(
  "remote query rejects $name with sanitized diagnostics",
  async ({ reply, expected }) => {
    const query = await openRemoteD1Query(target("FIXTURE_DB"), {
      env: fakeEnv,
      fetch: () => Promise.resolve(reply()),
    });
    await expect(query(["SELECT 'private query payload'"])).rejects.toEqual(
      new Error(expected)
    );
  }
);

test("only a confirmed SQLite missing-column response gets the typed legacy outcome", async () => {
  const query = await openRemoteD1Query(target(), {
    env: fakeEnv,
    fetch: () => Promise.resolve(failure(400, missingError)),
  });
  await expect(
    query(["UPDATE latest_data SET last_checked=CURRENT_TIMESTAMP"])
  ).rejects.toBeInstanceOf(MissingLastCheckedColumnError);
});

test("a remote query times out without replaying the request", async () => {
  let calls = 0;
  const query = await openRemoteD1Query(target(), {
    env: fakeEnv,
    timeoutMs: 5,
    fetch: async (_url, { signal }) => {
      calls += 1;
      await delay(2000, undefined, { signal: signal ?? undefined });
      return success([]);
    },
  });
  await expect(query(["SELECT 1"])).rejects.toEqual(
    new Error("Remote D1 request timed out")
  );
  expect(calls).toBe(1);
});

test("an unbound name resolves only one exact database and pins its UUID", async () => {
  const name = "outside-config";
  const paths: string[] = [];
  const query = await openRemoteD1Query(target(name), {
    env: fakeEnv,
    fetch: (url, { method }) => {
      const endpoint = new URL(url);
      paths.push(endpoint.pathname);
      if (method === "GET") {
        expect(endpoint.searchParams.get("name")).toBe(name);
        return Promise.resolve(
          success([
            { name: `${name}-similar`, uuid: "invalid" },
            { name, uuid: dbId },
          ])
        );
      }
      return Promise.resolve(
        success([{ success: true, results: [{ value: 1 }] }])
      );
    },
  });
  expect(await query(["SELECT 1 AS value"])).toEqual([{ value: 1 }]);
  await query(["SELECT 2"]);
  expect(paths).toEqual([databasePath, queryPath, queryPath]);
  for (const candidates of [
    [],
    [
      { name, uuid: dbId },
      { name, uuid: dbId },
    ],
  ]) {
    const resolution = openRemoteD1Query(target(name), {
      env: fakeEnv,
      fetch: (_url, { method }) => {
        expect(method).toBe("GET");
        return Promise.resolve(success(candidates));
      },
    });
    // oxlint-disable-next-line no-await-in-loop -- Each case observes its rejection before the next.
    await expect(resolution).rejects.toThrow("Remote D1");
  }
});

function unexpectedRequest(): never {
  throw new Error("Unexpected network request");
}

test("missing credentials and contradictory target settings fail before the first request", async () => {
  await expect(
    openRemoteD1Query(target(), { env: {}, fetch: unexpectedRequest })
  ).rejects.toThrow("requires a Cloudflare account ID and API token");
  await expect(
    openRemoteD1Query(target(), {
      env: { ...fakeEnv, CLOUDFLARE_ACCOUNT_ID: "b".repeat(32) },
      fetch: unexpectedRequest,
    })
  ).rejects.toThrow("account does not match");
  const store = createPublicationStore(
    "mortgage-rates",
    "2026-11-10T09:00:00Z",
    {
      target: { ...target(), flags: ["--local", "--remote"] },
      remote: { env: fakeEnv, fetch: unexpectedRequest },
    }
  );
  await expect(store.read()).rejects.toThrow("both local and remote");
});
