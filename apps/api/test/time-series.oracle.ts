/**
 * This oracle owns the four GET /api/v1/*-rates/time-series handlers. At
 * each response it checks validation, storage errors, the date index and
 * the dated records. Some histories call the same handlers directly, as
 * MCP does, so HTTP validation and error recovery cannot mask defects.
 *
 * GET /api/v1/mortgage-rates/time-series
 *   ?startDate=2024-03-01&endDate=2024-02-29  // → 400 even during a D1 outage
 *   ?date=0001-01-01                          // → 404 when no snapshot exists
 *   ?date=2024-02-29&institutionId=INSTITUTION:ANZ // → only ANZ, when present
 *   ?startDate=2024-02-29&endDate=2024-02-29&institutionId=institution:nope
 *                                             // → institution_not_found on a stored day
 *   ?date=2024-02-29&termInMonths=12          // → matching one-year rates
 *
 * A date and the range from that date to itself describe the same day.
 * If a snapshot exists but a lender is absent, a client needs to correct
 * the ID. Moving the date will not correct a misspelled ID.
 *
 * For every invalid date or date combination, return 400 invalid_request.
 * For every real calendar date in years 0001–9999, accept its format.
 * For every valid query, return JSON without throwing and distinguish
 * missing data (404) from failed reads (500). A selected row with an
 * empty or malformed payload fails the entire read. A valid snapshot
 * with no lenders is still readable. Discovery reads only the date index.
 * For every success, give the complete ascending index and just the matching
 * snapshots within the inclusive selection. Discovery has no snapshots.
 * For every nonempty ID, match regardless of case and report the missing
 * institution or issuer when no selected snapshot contains that ID.
 * For every matching mortgage term, return only that fixed term.
 *
 * The model selects records by their storage keys, which may be newer than
 * lastUpdated. The driver inserts snapshots in arbitrary order and runs
 * the real SQL. The check compares the JSON, ignoring the clock reading,
 * request IDs and error wording. Error text must have no missing values.
 * The database is stable during a request. Each dataset has up to four
 * days with up to two providers per day. Blank IDs, year zero, duplicate query
 * parameters and the response to a term with no matches are unspecified.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import { CloudflareAdapter } from "elysia/adapter/cloudflare-worker";
import * as fc from "fast-check";

import type { DataType } from "../src/lib/data-loader";
import type { Database, DatabaseStatement } from "../src/lib/environment";

const mortgage = "mortgage-rates";
const personal = "personal-loan-rates";
const car = "car-loan-rates";
const cards = "credit-card-rates";
const before = "2024-02-28";
const leap = "2024-02-29";
const after = "2024-03-02";
const missing = "2024-03-01";
const last = "2026-04-30";
const oldest = "0001-01-01";
const newest = "9999-12-31";
const typeNames = {
  [mortgage]: "MortgageRates",
  [personal]: "PersonalLoanRates",
  [car]: "CarLoanRates",
  [cards]: "CreditCardRates",
};
const terms = {
  6: "6 months",
  12: "1 year",
  18: "18 months",
  24: "2 years",
  36: "3 years",
  48: "4 years",
  60: "5 years",
};
const choices = ["6", "12", "18", "24", "36", "48", "60", "012"] as const;

// Each history supplies both the request and the database it encounters.
// Mixing independently drawn days with likely query dates produces hits
// and holes. Dates remain strings so shrinking can replay them exactly.
const isoDateCodec = [
  (date: Date) => date.toISOString().slice(0, 10),
  (text: unknown) => {
    if (typeof text !== "string" || !realDate(text)) {
      throw new Error("Invalid calendar date");
    }
    return new Date(text);
  },
] as const;
const calendar = fc
  .date({
    min: new Date(oldest),
    max: new Date(newest),
    noInvalidDate: true,
  })
  .map(...isoDateCodec);
const day = fc.oneof(
  fc.constantFrom(before, leap, after, missing, last),
  calendar
);
const storedFields = {
  date: day,
  banks: fc.shuffledSubarray(["anz", "asb"], { minLength: 1 }),
  points: fc.integer({ min: 0, max: 9900 }),
};
const badPayloads = { empty: "", malformed: "!" };
interface Day {
  date: string;
  banks: string[];
  points: number;
  floatingOnly?: boolean;
  fault?: keyof typeof badPayloads | { encoded: string };
}
interface Query {
  date?: string;
  startDate?: string;
  endDate?: string;
}
interface History {
  dataset: DataType;
  rows: Day[];
  outage: boolean;
  direct: boolean;
  query: Query;
  id?: string;
  term?: string;
}

const dataset = fc.constantFrom(mortgage, personal, car, cards);
const distinctDays = { selector: (r: Day) => r.date, maxLength: 4 };
const rows = fc.uniqueArray(fc.record(storedFields), distinctDays);
const single = fc.record({ date: day });
const range = fc.record({ startDate: day, endDate: day });
const dated = fc.oneof(single, range);
const selection = fc.oneof(fc.record({}), dated);
const base = {
  dataset,
  rows,
  query: selection,
  outage: fc.constant(false),
  direct: fc.boolean(),
};
const sample: Day[] = [
  { date: after, banks: ["anz"], points: 495 },
  { date: before, banks: ["anz", "asb"], points: 510 },
  { date: leap, banks: ["asb"], points: 520 },
  { date: last, banks: ["asb", "anz"], points: 0 },
];

function example(query: Query, options: Partial<History> = {}): History {
  return {
    dataset: mortgage,
    rows: sample,
    outage: false,
    direct: false,
    query,
    ...options,
  };
}

const invalid = fc.constantFrom(
  "",
  "no",
  "2024-2-29",
  "2024-00-01",
  "2024-01-00",
  "2024-13-01",
  "2024-02-30",
  "2026-04-31",
  "1900-02-29",
  "2100-02-29",
  "2024-02-29T00:00:00Z",
  "２０２４-０２-２９"
);
const invalidDates = fc.oneof(
  fc.record({ date: invalid }),
  fc.record({ startDate: day }),
  fc.record({ endDate: day }),
  fc.record({ date: day, startDate: day }),
  fc.record({ date: day, endDate: day }),
  fc.record({ date: day, startDate: day, endDate: day }),
  fc.record({ startDate: invalid, endDate: day }),
  fc.record({ startDate: day, endDate: invalid }),
  range.filter(({ startDate, endDate }) => startDate > endDate)
);

function identifier(group: DataType, bank: string) {
  return (group === cards ? "issuer:" : "institution:") + bank;
}

// These are the inputs, shared by the SQLite fixture and the model. A
// floating-only product and a variable rate beside the fixed offers make
// filtering observable at both product and rate level.
function provider(
  datasetName: DataType,
  bank: string,
  row: Day,
  termInMonths?: string
) {
  const id = identifier(datasetName, bank);
  const name = bank.toUpperCase();
  const rate = (row.points + (bank === "anz" ? 0 : 1)) / 100;
  const sourceUrl = `https://${bank}.example/rates`;
  // Keep both recent offers with optional details and older ones without.
  const conditions = bank === "anz" ? { condition: "New customers" } : {};
  if (datasetName === cards) {
    return {
      id,
      name,
      plans: [
        {
          id: `plan:${bank}:air`,
          name: "Air",
          purchaseRate: rate,
          balanceTransferRate: null,
          balanceTransferPeriod: null,
          cashAdvanceRate: null,
          interestFreePeriodInMonths: 55,
          primaryFeeNZD: 0,
          sourceUrl,
          ...conditions,
        },
      ],
    };
  }
  const product = { id: `product:${bank}:standard`, name: "Standard" };
  const common = {
    id: `rate:${bank}`,
    rate,
    sourceUrl,
    ...(bank === "anz" ? { rateType: "range", rateMaximum: rate + 0.5 } : {}),
  };
  if (datasetName !== mortgage) {
    return {
      id,
      name,
      products: [
        {
          ...product,
          rates: [{ ...common, plan: "Secured", condition: null }],
        },
      ],
    };
  }
  const floating = {
    ...common,
    ...conditions,
    term: "Variable floating",
    termInMonths: null,
  };
  const fixed = Object.entries(terms).map(([months, term]) => ({
    ...common,
    ...conditions,
    id: `${common.id}:${months}`,
    term,
    termInMonths: Number(months),
  }));
  if (termInMonths !== undefined) {
    const rates = fixed.filter(
      (offer) => offer.termInMonths === Number(termInMonths)
    );
    return { id, name, products: [{ ...product, rates }] };
  }
  return {
    id,
    name,
    products: [
      {
        ...product,
        rates: row.floatingOnly ? [floating] : [...fixed, floating],
      },
      {
        id: `product:${bank}:flex`,
        name: "Flex",
        rates: [{ ...floating, id: `${common.id}:flex` }],
      },
    ],
  };
}

function snapshot(h: History, row: Day, term?: string) {
  return {
    type: typeNames[h.dataset],
    lastUpdated: `${row.date === leap ? before : row.date}T00:00:00.000Z`,
    data: row.banks.map((bank) => provider(h.dataset, bank, row, term)),
  };
}

// Independent calendar arithmetic avoids the special treatment of two-digit
// years in JavaScript's numeric date constructor.
function realDate(text: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(text)) {
    return false;
  }
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(5, 7));
  const d = Number(text.slice(8));
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const length =
    [0, 31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
      month
    ] ?? 0;
  return year > 0 && d > 0 && d <= length;
}

function selectionOf({ date, startDate, endDate }: Query) {
  if (
    date !== undefined &&
    startDate === undefined &&
    endDate === undefined &&
    realDate(date)
  ) {
    return { first: date, last: date };
  }
  if (
    date === undefined &&
    startDate !== undefined &&
    endDate !== undefined &&
    realDate(startDate) &&
    realDate(endDate)
  ) {
    return { first: startDate, last: endDate };
  }
  if (date === undefined && startDate === undefined && endDate === undefined) {
    return "index";
  }
  return "invalid";
}

function failure(status: number, error: string) {
  return { status, error, code: status, details: true };
}

// Select the days and providers before projecting the rates. This makes
// the reason for an empty selection independent of how the query was spelt.
function model(h: History) {
  const span = selectionOf(h.query);
  if (span === "invalid" || (span !== "index" && span.first > span.last)) {
    return failure(400, "invalid_request");
  }
  if (h.outage) {
    return failure(500, "server_error");
  }
  const availableDates = h.rows.map((row) => row.date).toSorted();
  const selected =
    span === "index"
      ? []
      : h.rows.filter((row) => row.date >= span.first && row.date <= span.last);
  if (!availableDates.length || (span !== "index" && !selected.length)) {
    return failure(404, "no_data");
  }

  if (selected.some((row) => row.fault)) {
    return failure(500, "server_error");
  }

  const id = h.id?.toLowerCase();
  const matches =
    id === undefined
      ? selected
      : selected
          .map((row) => ({
            ...row,
            banks: row.banks.filter((bank) => bank === id),
          }))
          .filter((row) => row.banks.length);
  if (selected.length && !matches.length) {
    return failure(
      404,
      h.dataset === cards ? "issuer_not_found" : "institution_not_found"
    );
  }
  const days = h.term
    ? matches.filter((row) => row.banks.length && !row.floatingOnly)
    : matches;
  const timeSeries = Object.fromEntries(
    days.map((row) => [row.date, snapshot(h, row, h.term)])
  );
  return {
    status: 200,
    type: `${typeNames[h.dataset]}TimeSeries`,
    availableDates,
    timeSeries,
    details: true,
    discovery: span === "index",
  };
}

// Each HTTP request gets a private in-memory database. The SQL and its
// bound values come from the real reader, including the date predicates.
const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf-8");
const databases = new AsyncLocalStorage<Database>();
// Loading the API inside the driver makes a failure to initialise visible
// to the check. Reuse the compiled app, never a request's database.
async function loadApi() {
  const [
    { createApp },
    { getMortgageRatesTimeSeries },
    { getPersonalLoanRatesTimeSeries },
    { getCarLoanRatesTimeSeries },
    { getCreditCardRatesTimeSeries },
  ] = await Promise.all([
    import("../src/app"),
    import("../src/routes/mortgage-rates"),
    import("../src/routes/personal-loan-rates"),
    import("../src/routes/car-loan-rates"),
    import("../src/routes/credit-card-rates"),
  ]);
  const app = createApp(
    () => {
      const db = databases.getStore();
      if (!db) {
        throw new Error("No database for this request");
      }
      return { ENVIRONMENT: "test", RATESAPI_DB: db };
    },
    { adapter: CloudflareAdapter }
  ).compile();
  return {
    app,
    [mortgage]: getMortgageRatesTimeSeries,
    [personal]: getPersonalLoanRatesTimeSeries,
    [car]: getCarLoanRatesTimeSeries,
    [cards]: getCreditCardRatesTimeSeries,
  };
}
let loaded: ReturnType<typeof loadApi> | undefined;

function database(db: DatabaseSync, outage: boolean): Database {
  return {
    prepare(sql) {
      if (outage) {
        throw new Error("D1_ERROR: database unavailable");
      }
      const statement = db.prepare(sql);
      function bind(...args: unknown[]): DatabaseStatement {
        const values = args.map(String);
        return {
          bind,
          first: () => Promise.resolve(statement.get(...values) ?? null),
          all: () => Promise.resolve({ results: statement.all(...values) }),
          run() {
            throw new Error("Read-only request");
          },
        };
      }
      return bind();
    },
  };
}

function requestFor(h: History) {
  const url = new URL(`http://localhost/api/v1/${h.dataset}/time-series`);
  for (const [key, value] of Object.entries(h.query)) {
    url.searchParams.set(key, value);
  }
  if (h.id !== undefined) {
    const id = identifier(h.dataset, h.id);
    url.searchParams.set(
      h.dataset === cards ? "issuerId" : "institutionId",
      h.id === h.id.toUpperCase() ? id.toUpperCase() : id
    );
  }
  if (h.term !== undefined) {
    url.searchParams.set("termInMonths", h.term);
  }
  return new Request(url);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

// Record the public fields. Only the structure of variable text and the
// response timestamp matters. The data and its stored timestamps are exact.
function observeResponse(
  status: number,
  body: Record<string, unknown>,
  json: boolean
) {
  if (status !== 200) {
    const { code, error, message, hint, documentationUrl } = body;
    return {
      status,
      code,
      error,
      details:
        json &&
        [message, hint, documentationUrl].every(
          (field) => nonempty(field) && !field.includes("undefined")
        ),
    };
  }
  const { type, availableDates, timeSeries, termsOfUse, timestamp, message } =
    body;
  return {
    status,
    type,
    availableDates,
    timeSeries,
    discovery: nonempty(message),
    details:
      json &&
      nonempty(termsOfUse) &&
      typeof timestamp === "string" &&
      Number.isFinite(Date.parse(timestamp)),
  };
}

async function read(h: History, db: Database) {
  loaded ??= loadApi();
  const api = await loaded;
  const request = requestFor(h);
  if (h.direct) {
    const query = Object.fromEntries(new URL(request.url).searchParams);
    const result = await api[h.dataset](
      { ENVIRONMENT: "test", RATESAPI_DB: db },
      query
    );
    return observeResponse(
      result.status,
      result.body as Record<string, unknown>,
      true
    );
  }
  const response = await databases.run(db, () => api.app.handle(request));
  const body = (await response.json()) as Record<string, unknown>;
  return observeResponse(
    response.status,
    body,
    response.headers.get("content-type")?.includes("application/json") === true
  );
}

async function driver(
  h: History,
  observe: (name: string, value: unknown) => void
) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(schema);
    const insert = db.prepare(
      "INSERT INTO historical_data (data_type,date,data) VALUES (?,?,?)"
    );
    for (const row of h.rows) {
      // All fixture fields are ASCII. The storage encoding is independent of the API reader.
      const data = storedPayload(h, row);
      insert.run(h.dataset, row.date, data);
    }
    // Another dataset must never change the index or supply a missing day.
    const other: History = { ...h, dataset: h.dataset === car ? cards : car };
    for (const row of sample) {
      insert.run(
        other.dataset,
        row.date,
        btoa(JSON.stringify(snapshot(other, row)))
      );
    }
    try {
      observe("response", await read(h, database(db, h.outage)));
    } catch (error) {
      observe("response", { threw: String(error) });
    }
  } finally {
    db.close();
  }
}

function storedPayload(h: History, row: Day) {
  if (row.fault) {
    return typeof row.fault === "string"
      ? badPayloads[row.fault]
      : row.fault.encoded;
  }
  return btoa(JSON.stringify(snapshot(h, row)));
}

function storageState(h: History) {
  if (h.outage) {
    return "outage";
  }
  return h.rows.length ? "stored" : "empty";
}

// State names describe inputs to the request, never inferred execution paths.
function states(h: History) {
  const span = selectionOf(h.query);
  const tags: string[] = [
    h.dataset,
    storageState(h),
    h.direct ? "handler" : "HTTP",
  ];
  if (span === "invalid" || span === "index") {
    tags.push(span);
  } else {
    if (span.first > span.last) {
      tags.push("reversed");
    }
    if (span.first === span.last) {
      tags.push(h.query.date ? "day" : "one-day range");
    }
    if (span.first < span.last) {
      tags.push("range");
    }
    if (span.first < "0100-01-01") {
      tags.push("early year");
    }
    if (span.first === leap || span.last === leap) {
      tags.push("leap day");
    }
    const selected = h.rows.filter(
      (r) => r.date >= span.first && r.date <= span.last
    );
    tags.push(...selectionStates(h, selected));
  }
  return tags;
}

function selectionStates(h: History, selected: Day[]) {
  const tags: string[] = [];
  if (!selected.length) {
    tags.push("no snapshot");
  }
  if (h.id) {
    const id = h.id.toLowerCase();
    const hits = selected.filter((r) => r.banks.includes(id)).length;
    if (!hits && selected.length) {
      tags.push("absent ID");
    }
    if (hits && hits < selected.length) {
      tags.push("partial ID match");
    }
    if (hits && h.id !== id) {
      tags.push("case match");
    }
  }
  if (selected.some((r) => r.fault === "malformed")) {
    tags.push("unreadable snapshot");
  }
  if (selected.some((r) => r.fault === "empty")) {
    tags.push("empty payload");
  }
  if (selected.some((r) => typeof r.fault === "object")) {
    tags.push("invalid snapshot field");
  }
  if (selected.some((r) => !r.banks.length)) {
    tags.push("no lenders");
  }
  if (h.term) {
    tags.push("term");
    if (selected.some((r) => r.floatingOnly)) {
      tags.push("partial term match");
    }
  }
  return tags;
}

// Declare coverage independently of the examples so losing the last witness
// for a required state fails registration.
const commonStates = [mortgage, personal, car, cards, "HTTP", "stored"];
const allStates = [
  ...commonStates,
  "handler",
  "unreadable snapshot",
  "empty payload",
  "invalid snapshot field",
  "empty",
  "outage",
  "invalid",
  "index",
  "reversed",
  "day",
  "one-day range",
  "range",
  "early year",
  "leap day",
  "no snapshot",
  "absent ID",
  "partial ID match",
  "case match",
  "term",
  "partial term match",
  "no lenders",
];

interface Law {
  id: string;
  statement: string;
  authority: string;
  arbitrary: fc.Arbitrary<History>;
  required: string[];
  examples: Record<string, History>;
  control: string;
  corrupt: (reply: Record<string, unknown>) => Record<string, unknown>;
}

// Each law has its own generator and a calibration that plants one wrong
// response into a known clean request. Only the check decides a verdict.
function register(law: Law) {
  const constructed = Object.entries(law.examples).map(([name, history]) => ({
    name,
    enters: states(history),
    build: () => history,
  }));
  const { required } = law;
  oracleProperty({
    id: law.id,
    owns: [
      "apps/api/src/routes/mortgage-rates/index.ts#getMortgageRatesTimeSeries",
      "apps/api/src/routes/personal-loan-rates/index.ts#getPersonalLoanRatesTimeSeries",
      "apps/api/src/routes/car-loan-rates/index.ts#getCarLoanRatesTimeSeries",
      "apps/api/src/routes/credit-card-rates/index.ts#getCreditCardRatesTimeSeries",
    ],
    law: {
      statement: law.statement,
      authority: law.authority,
      limits:
        "One request over stable SQLite data, up to four days and two providers. Excludes year zero, repeated parameters, blank IDs and unmatched terms.",
    },
    histories: {
      arbitrary: law.arbitrary,
      constructed,
      states: required,
      measured: allStates.filter((s) => !required.includes(s)),
      runs: 40,
      fixedSeeds: [20_240_229],
      bases: 1,
    },
    reached: states,
    model,
    driver,
    check(h, trace, expected) {
      return (
        differs(
          "response",
          law.id,
          trace,
          [{ checkpoint: "response", value: expected }],
          requestFor(h).url
        ) ?? pass
      );
    },
    calibrations: [
      {
        name: `wrong ${law.id}`,
        law: law.id,
        history: { constructed: law.control },
        corrupt(trace: readonly Observation[]) {
          return trace.map((entry) => ({
            ...entry,
            value: law.corrupt(entry.value as Record<string, unknown>),
          }));
        },
      },
    ],
  });
}

const concepts = "apps/docs/content/docs/api-reference/concepts.mdx";
const reference = "apps/docs/content/docs/api-reference/index.mdx";
const decision = "Decision by Simon Betton (GitHub simonbetton), 2026-12-14. ";
const reversed = { startDate: after, endDate: leap };
const windowDates = { startDate: before, endDate: after };
const oneDay = { startDate: leap, endDate: leap };
const absent = { id: "nope" };
// This range always has a fixed offer somewhere. A wholly unmatched term
// still needs a decision. A stored day with no lenders is still a snapshot.
const sparseRows: Day[] = [
  { date: before, banks: ["anz"], points: 510 },
  { date: leap, banks: ["anz"], points: 485, floatingOnly: true },
  { date: after, banks: [], points: 0 },
];
const sparse = {
  ...base,
  dataset: fc.constant(mortgage),
  query: fc.constant(windowDates),
  rows: fc.constant(sparseRows),
};

register({
  id: "invalid-dates",
  required: [
    ...commonStates,
    "handler",
    "invalid",
    "leap day",
    "no snapshot",
    "reversed",
    "empty",
    "outage",
  ],
  statement:
    "For every invalid date or date combination, return 400 invalid_request regardless of storage state.",
  authority: `${concepts} lines 62–88, Date Filters. ${
    decision
  }A reversed range is invalid even with no history or a database failure.`,
  arbitrary: fc.record({ ...base, query: invalidDates, outage: fc.boolean() }),
  examples: {
    "bad spelling": example({ date: "2024-2-29" }, { direct: true }),
    "invalid lower bound spelling": example(
      { startDate: "no", endDate: after },
      { direct: true }
    ),
    "impossible day": example({ date: "2024-02-30" }),
    "non-leap century": example({ date: "1900-02-29" }),
    "bad month": example({ date: "2024-13-01" }),
    "missing day": example({ date: "2024-01-00" }),
    "invalid start": example({ startDate: "2024-02-30", endDate: after }),
    "invalid end": example({ startDate: before, endDate: "2024-02-30" }),
    "start alone": example({ startDate: before }),
    "end alone": example({ endDate: after }),
    "date with start": example({ date: leap, startDate: before }),
    "date with end": example({ date: leap, endDate: after }),
    "date with range": example({ ...windowDates, date: leap }),
    "reversed with data": example(reversed),
    "reversed empty": example(reversed, { rows: [] }),
    "reversed offline": example(reversed, { outage: true }),
    "reversed car": example(reversed, { dataset: car, rows: [] }),
    "reversed loan": example(reversed, { dataset: personal, outage: true }),
    "reversed card": example(reversed, { dataset: cards, rows: [] }),
  },
  control: "impossible day",
  corrupt: (r) => ({ ...r, status: 404 }),
});

register({
  id: "calendar",
  required: [
    ...commonStates,
    "day",
    "early year",
    "no snapshot",
    "range",
    "leap day",
  ],
  statement:
    "For every calendar date from 0001 to 9999, accept its format, including valid leap days.",
  authority: `${concepts} line 62, UTC calendar dates. ${
    decision
  }Four-digit years include 0001–0099.`,
  arbitrary: fc.record({
    ...base,
    query: fc.oneof(single, fc.record({ date: calendar }), range),
  }),
  examples: {
    "first year": example({ date: oldest }),
    "last two-digit year": example({ date: "0099-12-31" }, { dataset: car }),
    "early leap year": example({ date: "0004-02-29" }, { dataset: cards }),
    "first three-digit year": example({ date: "0100-01-01" }),
    "leap century": example({ date: "2000-02-29" }),
    "leap day hit": example({ date: leap }),
    "last year": example({ date: newest }),
    "full calendar": example(
      { startDate: oldest, endDate: newest },
      { dataset: personal }
    ),
  },
  control: "leap century",
  corrupt: (r) => ({ ...r, status: 400, error: "invalid_request" }),
});

// A failure can affect an individual stored date even when the database
// is online and all other days are readable.
const storageRows = fc.uniqueArray(
  fc.record(
    {
      ...storedFields,
      fault: fc.constantFrom("empty" as const, "malformed" as const),
    },
    { requiredKeys: ["date", "banks", "points"] }
  ),
  distinctDays
);
const malformed: Day[] = sample.map((row) => ({ ...row, fault: "malformed" }));
const emptyOnLeap: Day[] = sample.map((row) =>
  row.date === leap ? { ...row, fault: "empty" } : row
);

// Damage one field of an otherwise readable row. A decoder that accepts any
// well-formed JSON must still fail the storage law.
function invalidSnapshots() {
  const cases: Record<string, History> = {};
  const row = { date: leap, banks: ["anz"], points: 520 };
  for (const group of [mortgage, personal, car, cards] as const) {
    const h = example({ date: leap }, { dataset: group, direct: true });
    const value = snapshot(h, row);
    const [bank] = value.data;
    if (!bank) {
      throw new Error("Missing fixture provider");
    }
    const damage = (name: string, target: object, change: object) => {
      const json = JSON.stringify(value, (_, item: unknown) =>
        item === target ? { ...target, ...change } : item
      );
      cases[`${group} invalid ${name}`] = {
        ...h,
        rows: [{ ...row, fault: { encoded: btoa(json) } }],
      };
    };
    damage("provider ID", bank, { id: "wrong:anz" });
    const product = bank.products?.[0];
    const offer = product?.rates[0] ?? bank.plans?.[0];
    if (!offer) {
      throw new Error("Missing fixture offer");
    }
    if (product) {
      damage("product ID", product, { id: "wrong:standard" });
      damage("negative maximum", offer, { rateMaximum: -1 });
      damage("excessive maximum", offer, { rateMaximum: 101 });
    }
    damage("offer ID", offer, { id: "wrong:air" });
    damage("source URL", offer, { sourceUrl: "not a URL" });
  }
  return cases;
}
const invalidFields = invalidSnapshots();

register({
  id: "storage",
  required: [
    ...commonStates,
    "empty",
    "index",
    "day",
    "no snapshot",
    "one-day range",
    "leap day",
    "outage",
    "range",
    "unreadable snapshot",
    "empty payload",
    "invalid snapshot field",
    "handler",
  ],
  statement:
    "For every valid request, return structured JSON without throwing. Missing data returns 404. A failed read, including any selected empty or malformed payload, returns 500 server_error.",
  authority: `${
    reference
  } lines 74–106, Responses, and docs/state-machines.md lines 157–167. ${decision}An empty stored payload is a failed read for a date or range that includes it.`,
  arbitrary: fc.oneof(
    fc.record({
      ...base,
      rows: storageRows,
      outage: fc.boolean(),
    }),
    fc.constantFrom(...Object.values(invalidFields))
  ),
  examples: {
    ...invalidFields,
    "empty index": example({}, { rows: [] }),
    "empty cards": example({ date: last }, { dataset: cards, rows: [] }),
    "missing day": example({ date: missing }),
    "missing interval": example(
      { startDate: missing, endDate: missing },
      { dataset: car }
    ),
    outage: example({ date: leap }, { outage: true }),
    "loan outage": example(windowDates, { dataset: personal, outage: true }),
    "car outage": example({}, { dataset: car, outage: true }),
    "card outage": example({ date: before }, { dataset: cards, outage: true }),
    "empty payload on requested day": example(
      { date: leap },
      { rows: emptyOnLeap }
    ),
    "empty payload in one-day range": example(oneDay, {
      dataset: car,
      rows: emptyOnLeap,
    }),
    "empty payload between good days": example(windowDates, {
      dataset: personal,
      rows: emptyOnLeap,
    }),
    "empty payload outside range": example(
      { startDate: after, endDate: last },
      { dataset: cards, rows: emptyOnLeap }
    ),
    "empty payload outside day": example(
      { date: before },
      { rows: emptyOnLeap }
    ),
    "empty payload still indexed": example({}, { rows: emptyOnLeap }),
    "bad payload": example({ date: leap }, { rows: malformed }),
    "range read fails": example(windowDates, {
      dataset: personal,
      rows: malformed,
    }),
    "index still readable": example({}, { rows: malformed }),
    "mortgage read failure": example(
      { date: before },
      { direct: true, rows: malformed }
    ),
    "loan read failure": example(windowDates, {
      dataset: personal,
      direct: true,
      rows: malformed,
    }),
    "card read failure": example(
      { date: before },
      { dataset: cards, direct: true, outage: true }
    ),
    "car read failure": example(windowDates, {
      dataset: car,
      direct: true,
      outage: true,
    }),
  },
  control: "outage",
  corrupt: () => ({ threw: "database unavailable" }),
});

register({
  id: "snapshots",
  required: [
    ...commonStates,
    "index",
    "no lenders",
    "range",
    "handler",
    "leap day",
    "one-day range",
    "day",
    "no snapshot",
  ],
  statement:
    "For every successful query, list all snapshot dates oldest first and return exactly the matching snapshots in the inclusive selection.",
  authority: `${concepts} lines 56–70 and apps/api/src/models/responses.ts lines 63–90.`,
  arbitrary: fc.oneof(fc.record(base), fc.record(sparse)),
  examples: {
    discovery: example({}),
    "empty stored snapshot": example(windowDates, { rows: sparseRows }),
    "shared mortgage handler": example(oneDay, { direct: true }),
    "shared loan handler": example(
      { date: before },
      { dataset: personal, direct: true }
    ),
    "different lastUpdated": example({ date: leap }),
    "one-day interval": example(oneDay, { dataset: personal }),
    "both ends and a hole": example(windowDates),
    "car range": example(windowDates, { dataset: car }),
    "issuer index": example({}, { dataset: cards }),
    "missing range": example({ startDate: missing, endDate: missing }),
    "outside history": example({ date: newest }, { dataset: cards }),
  },
  control: "both ends and a hole",
  corrupt: (r) => ({ ...r, availableDates: [] }),
});

const bankIds = fc.constantFrom(
  "anz",
  "asb",
  "ANZ",
  "AsB",
  "nope",
  "constructor"
);
register({
  id: "providers",
  required: [
    ...commonStates,
    "case match",
    "day",
    "absent ID",
    "leap day",
    "one-day range",
    "range",
    "partial ID match",
    "no snapshot",
  ],
  statement:
    "For every nonempty ID, match case-insensitively and report the missing institution or issuer when snapshots exist but none contain that ID.",
  authority: `${concepts} line 42 and ${reference} lines 99–101. ${
    decision
  }Mortgage ranges use institution_not_found for an absent lender.`,
  arbitrary: fc.record({ ...base, query: dated, id: bankIds }),
  examples: {
    "mixed case": example({ date: before }, { id: "AsB" }),
    "lender missing that day": example({ date: leap }, { id: "anz" }),
    "one-day absent": example(oneDay, absent),
    "missing throughout": example(windowDates, absent),
    "some days": example(windowDates, { id: "ANZ" }),
    "car lender": example(windowDates, { dataset: car, id: "AsB" }),
    "car lender absent": example(windowDates, { dataset: car, ...absent }),
    "car lender absent on day": example(
      { date: leap },
      { dataset: car, id: "anz" }
    ),
    "loan absent": example(windowDates, { dataset: personal, ...absent }),
    "issuer absent": example({ date: after }, { dataset: cards, ...absent }),
    "issuer missing throughout": example(windowDates, {
      dataset: cards,
      ...absent,
    }),
    "loan absent on day": example(
      { date: before },
      { dataset: personal, ...absent }
    ),
    "issuer range": example(windowDates, { dataset: cards, id: "ANZ" }),
    "no snapshot for ID": example({ date: missing }, { id: "anz" }),
  },
  control: "issuer absent",
  corrupt: (r) => ({ ...r, error: "no_data" }),
});

register({
  id: "fixed-term",
  required: [
    "HTTP",
    "no lenders",
    mortgage,
    "partial term match",
    "range",
    "stored",
    "term",
    "day",
    "case match",
    "partial ID match",
    "absent ID",
    "leap day",
    "one-day range",
  ],
  statement:
    "For every mortgage term filter with matching rates, return only that fixed term, excluding floating rates.",
  authority: `${
    reference
  } lines 65–69 and apps/api/test/api-contract.test.ts lines 331–359.`,
  arbitrary: fc.oneof(
    fc.record({ ...sparse, term: fc.constantFrom(...choices) }),
    fc.record(
      {
        ...base,
        dataset: fc.constant(mortgage),
        query: dated,
        term: fc.constantFrom(...choices),
        id: bankIds,
      },
      { requiredKeys: ["dataset", "rows", "query", "outage", "direct", "term"] }
    )
  ),
  examples: {
    "fixed offers on one day only": example(windowDates, {
      rows: sparseRows,
      term: "36",
    }),
    "all lenders": example({ date: before }, { term: "12" }),
    "term and lender": example({ date: last }, { id: "anz", term: "12" }),
    "term range": example(windowDates, { term: "6" }),
    "term with some days": example(windowDates, { id: "ANZ", term: "18" }),
    "absent before term": example(oneDay, { ...absent, term: "12" }),
    "leading zero": example(oneDay, { term: "012" }),
  },
  control: "all lenders",
  corrupt: (r) => ({ ...r, timeSeries: {} }),
});
