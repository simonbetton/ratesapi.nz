import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { collectDirectDataset } from "../bin/direct/collect";
import { publishDirectDataset } from "../bin/direct/run";
import { directSources, institutions } from "../bin/direct/sources";
import { localSeedSql } from "../bin/seed-local-d1";
import { fromSavableJson, toSavableJson } from "../src/lib/data-loader";
import { parseSchema } from "../src/lib/schema";
import { CarLoanRates } from "../src/models/car-loan-rates";
import responses from "./fixtures/direct/responses.json";

const seedTime = "2026-04-30T00:00:00.000Z";
const legacySample: CarLoanRates = {
  type: "CarLoanRates",
  lastUpdated: seedTime,
  data: [
    {
      id: "institution:asb",
      name: "ASB",
      products: [
        {
          id: "product:asb:car-loan",
          name: "Car Loan",
          rates: [
            {
              id: "rate:asb:car-loan:secured",
              rate: 13.95,
              plan: "Secured",
              condition: "$5,000 plus",
            },
          ],
        },
      ],
    },
  ],
};
const legacyData = toSavableJson(legacySample);

function openDatabase() {
  const db = new Database(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf-8"));
  return db;
}

function latest(db: Database) {
  const row = db
    .query<
      { data: string; last_updated: string; last_checked: string | null },
      []
    >(
      "SELECT data, last_updated, last_checked FROM latest_data WHERE data_type = 'car-loan-rates'"
    )
    .get();
  if (!row) {
    throw new Error("Missing seeded vehicle loans");
  }
  return row;
}

test("the fresh ASB vehicle sample reconciles with the captured direct collection", async () => {
  using db = openDatabase();
  db.exec(localSeedSql());
  const seeded = parseSchema(CarLoanRates, fromSavableJson(latest(db).data));
  expect(seeded.data[0]?.products[0]).toMatchObject({
    name: "Personal Loan",
    id: "product:asb:personal-loan",
    rates: [{ id: "rate:asb:personal-loan:secured" }],
  });
  const registry = institutions.filter((item) => item.id === "asb");
  const pages = new Map(Object.entries(responses));
  const result = await collectDirectDataset(
    "car-loan-rates",
    registry,
    directSources.filter((item) => item.id === "asb-car"),
    async (url) => pages.get(url) ?? ""
  );
  expect(result.blockers).toEqual([]);
  const verified = result.model;
  if (verified?.type !== "CarLoanRates") {
    throw new Error("Expected captured ASB vehicle rates");
  }
  await expect(
    publishDirectDataset({
      collect: async () => result,
      load: async () => seeded,
      registry,
      save: async (model, { complete }) => {
        expect(complete).toBe(true);
        expect(model.data).toEqual(verified.data);
        return true;
      },
      markChecked: async () => {
        throw new Error("Expected updated ASB rates");
      },
    })
  ).resolves.toBe("saved");
});

test("setup repairs only the synthetic latest row and preserves its original history", () => {
  using db = openDatabase();
  db.run(
    "INSERT INTO latest_data (data_type, data, last_updated) VALUES ('car-loan-rates', ?, ?)",
    [legacyData, seedTime]
  );
  db.run(
    "INSERT INTO historical_data (data_type, date, data) VALUES ('car-loan-rates', '2026-04-30', ?)",
    [legacyData]
  );
  db.exec(localSeedSql());
  const repaired = latest(db);
  expect(repaired.last_updated).toBe(seedTime);
  expect(repaired.last_checked).toBeNull();
  expect(
    parseSchema(CarLoanRates, fromSavableJson(repaired.data)).data[0]
      ?.products[0]?.name
  ).toBe("Personal Loan");
  db.exec(localSeedSql());
  expect(latest(db)).toEqual(repaired);
  expect(
    db
      .query(
        "SELECT date, data FROM historical_data WHERE data_type = 'car-loan-rates'"
      )
      .all()
  ).toEqual([{ date: "2026-04-30", data: legacyData }]);
});

test.each([
  {
    label: "edited payload",
    data: toSavableJson({ ...legacySample, data: [] }),
    updated: seedTime,
    checked: null,
    published: false,
  },
  {
    label: "updated timestamp",
    data: legacyData,
    updated: "2026-05-02T00:00:00Z",
    checked: null,
    published: false,
  },
  {
    label: "complete check",
    data: legacyData,
    updated: seedTime,
    checked: "2026-05-02 00:00:00",
    published: false,
  },
  {
    label: "publication revision",
    data: legacyData,
    updated: seedTime,
    checked: null,
    published: true,
  },
])(
  "setup preserves a row with an existing $label",
  ({ data, updated, checked, published }) => {
    using db = openDatabase();
    db.run(
      "INSERT INTO latest_data (data_type, data, last_updated, last_checked) VALUES ('car-loan-rates', ?, ?, ?)",
      [data, updated, checked]
    );
    if (published) {
      db.run(
        "INSERT INTO publication_state (data_type, revision, collected_at) VALUES ('car-loan-rates', 'collected', ?)",
        [seedTime]
      );
    }
    const before = latest(db);
    db.exec(localSeedSql());
    expect(latest(db)).toEqual(before);
  }
);
