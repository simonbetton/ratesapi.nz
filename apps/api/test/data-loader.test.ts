import { Database as SQLite } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import {
  fromSavableJson,
  loadTimeSeriesData,
  productionLatestDataFallbackUrl,
  toSavableJson,
} from "../src/lib/data-loader";
import type { Database } from "../src/lib/environment";
import { getMortgageTimeSeries } from "../src/lib/mortgage-time-series";
import { MortgageRates } from "../src/models/mortgage-rates";

function unsupported(): never {
  throw new Error("Unexpected statement operation");
}

// Run the bounded query with SQLite's actual comparison, ordering and LIMIT.
function rangeDatabase(
  sqlite: SQLite,
  onPage: (size: number) => void
): Database {
  const unused = {
    first: unsupported,
    run: unsupported,
    bind: unsupported,
    all: unsupported,
  };
  return {
    prepare(sql) {
      const query = sqlite.query<Record<string, unknown>, (string | number)[]>(
        sql
      );
      return {
        ...unused,
        bind(...values) {
          if (
            !values.every((v) => typeof v === "number" || typeof v === "string")
          ) {
            throw new Error("Unexpected range query binding");
          }
          return {
            ...unused,
            async all() {
              const results = query.all(...values);
              onPage(results.length);
              return { results };
            },
          };
        },
      };
    },
  };
}

test("projects each range page before reading the next and propagates a later D1 error", async () => {
  const sqlite = new SQLite(":memory:");
  try {
    sqlite.exec(
      await Bun.file(new URL("../schema.sql", import.meta.url)).text()
    );
    const insert = sqlite.prepare(
      "INSERT INTO historical_data (data_type, date, data) VALUES ('mortgage-rates', ?, ?)"
    );
    const dates = Array.from(
      { length: 24 },
      (_, i) => `2026-04-${String(i + 1).padStart(2, "0")}`
    );
    for (const date of dates.toReversed()) {
      insert.run(
        date,
        toSavableJson({
          type: "MortgageRates",
          lastUpdated: date,
          data: [],
        })
      );
    }
    const pages: number[] = [];
    const projected: string[] = [];
    const db = rangeDatabase(sqlite, (size) => {
      expect(projected.length).toBe(pages.reduce((total, n) => total + n, 0));
      pages.push(size);
    });
    const result = await loadTimeSeriesData(
      "mortgage-rates",
      "2026-04-02",
      "2026-04-23",
      db,
      MortgageRates,
      dates,
      (snapshot) => {
        projected.push(snapshot.lastUpdated);
        return snapshot.lastUpdated === "2026-04-02" ? snapshot : null;
      }
    );
    expect(projected).toEqual(dates.slice(1, -1));
    expect(pages).toEqual([16, 6]);
    expect(Object.keys(result.timeSeries)).toEqual(["2026-04-02"]);
    expect(result.hasSnapshots).toBe(true);

    let reads = 0;
    const failingDb = rangeDatabase(sqlite, () => {
      reads += 1;
      if (reads === 2) {
        throw new Error("D1 second page unavailable");
      }
    });
    await expect(
      loadTimeSeriesData(
        "mortgage-rates",
        "2026-04-02",
        "2026-04-23",
        failingDb,
        MortgageRates,
        dates
      )
    ).rejects.toThrow("D1 second page unavailable");
  } finally {
    sqlite.close();
  }
});

test("sizes long sparse ranges from the requested dates within the D1 query budget", async () => {
  const sqlite = new SQLite(":memory:");
  try {
    sqlite.exec(
      await Bun.file(new URL("../schema.sql", import.meta.url)).text()
    );
    const insert = sqlite.prepare(
      "INSERT INTO historical_data (data_type, date, data) VALUES ('mortgage-rates', ?, ?)"
    );
    const encoded = toSavableJson({
      type: "MortgageRates",
      lastUpdated: "2020-01-01",
      data: [],
    });
    const dates = Array.from({ length: 1600 }, (_, i) =>
      new Date(Date.UTC(2000, 0, 1 + 3 * i)).toISOString().slice(0, 10)
    );
    for (const date of dates) {
      insert.run(date, encoded);
    }
    const pages: number[] = [];
    const requested = dates.slice(100, 900);
    const result = await getMortgageTimeSeries({
      db: rangeDatabase(sqlite, (size) => pages.push(size)),
      startDate: requested[0],
      endDate: requested.at(-1),
    });
    if (!result.ok) {
      throw new Error(result.body.message);
    }
    expect(Object.keys(result.body.timeSeries)).toEqual(requested);
    expect(result.body.availableDates).toEqual(dates);
    // The first query reads the complete date index.
    expect(pages[0]).toBe(dates.length);
    expect(pages.slice(1)).toEqual(Array.from({ length: 40 }, () => 20));
  } finally {
    sqlite.close();
  }
});

describe("data-loader serialization", () => {
  test("round-trips savable JSON without changing the object shape", () => {
    const value = {
      type: "MortgageRates",
      data: [
        {
          id: "institution:anz",
          products: [{ id: "product:anz:standard", rates: [] }],
        },
      ],
      lastUpdated: "2026-04-30T00:00:00.000Z",
    };

    expect(fromSavableJson(toSavableJson(value))).toEqual(value);
  });

  test("round-trips Unicode characters like macrons, curly punctuation, and emoji", () => {
    const value = {
      type: "MortgageRates",
      data: [
        {
          id: "institution:kiwibank",
          name: "Kāinga Ora — “preferred” rate 🏠",
          products: [{ id: "product:kiwibank:standard", rates: [] }],
        },
      ],
      lastUpdated: "2026-04-30T00:00:00.000Z",
    };

    expect(fromSavableJson(toSavableJson(value))).toEqual(value);

    const decoded = atob(toSavableJson(value));

    expect(decoded).toContain("\\u0101");
    expect(/[\u0080-\u{10FFFF}]/u.test(decoded)).toBe(false);
  });

  test("still decodes legacy base64 blobs produced by the old btoa(JSON.stringify(value)) formula", () => {
    const value = {
      type: "MortgageRates",
      data: [
        {
          id: "institution:anz",
          name: "Café ANZ",
          products: [{ id: "product:anz:standard", rates: [] }],
        },
      ],
      lastUpdated: "2026-04-30T00:00:00.000Z",
    };

    const legacyBlob = btoa(JSON.stringify(value));

    expect(fromSavableJson(legacyBlob)).toEqual(value);
  });

  test("only enables production latest-data fallback for development", () => {
    expect(
      productionLatestDataFallbackUrl("personal-loan-rates", "development")
    ).toBe("https://www.ratesapi.nz/api/v1/personal-loan-rates");
    expect(
      productionLatestDataFallbackUrl("personal-loan-rates", "production")
    ).toBeUndefined();
  });
});
