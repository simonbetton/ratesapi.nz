import type { TSchema } from "elysia";

import type { CarLoanRates } from "../models/car-loan-rates";
import type { CreditCardRates } from "../models/credit-card-rates";
import type { MortgageRates } from "../models/mortgage-rates";
import type { PersonalLoanRates } from "../models/personal-loan-rates";
import type { Database } from "./environment";
import { createLogger } from "./logging";
import { parseSchema } from "./schema";

export type SupportedModels =
  | MortgageRates
  | PersonalLoanRates
  | CarLoanRates
  | CreditCardRates;

export type DataType =
  | "mortgage-rates"
  | "car-loan-rates"
  | "credit-card-rates"
  | "personal-loan-rates";

export interface LoadLatestDataOptions {
  fallbackUrl?: string;
}

const log = createLogger("data-loader");

/**
 * Loads the latest data from D1 database
 */
export async function loadLatestData<Schema extends TSchema>(
  dataType: DataType,
  db: Database,
  schema: Schema,
  options: LoadLatestDataOptions = {}
): Promise<Schema["static"]> {
  try {
    const stmt = db.prepare("SELECT data FROM latest_data WHERE data_type = ?");
    const result = await stmt.bind(dataType).first();
    const data = readStringField(result, "data");

    if (!data) {
      throw new Error(`No data found for ${dataType}`);
    }

    log.info({ dataType }, "Loaded latest data");

    return parseSchema(schema, fromSavableJson(data));
  } catch (error) {
    if (options.fallbackUrl) {
      log.warn(
        { dataType, error, fallbackUrl: options.fallbackUrl },
        "Falling back to production API data"
      );
      return loadLatestDataFromApi(dataType, options.fallbackUrl, schema);
    }

    throw new Error(`Failed to load ${dataType} data: ${error}`, {
      cause: error,
    });
  }
}

export function productionLatestDataFallbackUrl(
  dataType: DataType,
  environment: string | undefined
): string | undefined {
  if (environment !== "development") {
    return undefined;
  }

  return `https://www.ratesapi.nz/api/v1/${dataType}`;
}

/**
 * Loads data for a specific date from the D1 database
 */
export async function loadHistoricalData<Schema extends TSchema>(
  dataType: DataType,
  date: string,
  db: Database,
  schema: Schema
): Promise<Schema["static"] | null> {
  try {
    const stmt = db.prepare(
      "SELECT data FROM historical_data WHERE data_type = ? AND date = ?"
    );
    const result = await stmt.bind(dataType, date).first();
    const data = readStringField(result, "data");

    // An empty string is a stored payload. Let the decoder reject it.
    if (data === undefined) {
      return null;
    }

    log.info({ dataType, date }, "Loaded historical data");

    return parseSchema(schema, fromSavableJson(data));
  } catch (error) {
    throw new Error(
      `Failed to load historical ${dataType} data for ${date}: ${error}`,
      { cause: error }
    );
  }
}

export function toSavableJson(json: unknown) {
  // Match UTF-16 code units (no `u` flag) so astral characters are escaped as
  // surrogate pairs, which is what JSON's `\uXXXX` escapes require.
  const escaped = JSON.stringify(json).replaceAll(
    // oxlint-disable-next-line require-unicode-regexp
    /[\u0080-\uFFFF]/g,
    // oxlint-disable-next-line unicorn/prefer-code-point
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
  );

  return btoa(escaped);
}

export function fromSavableJson(json: string): unknown {
  return JSON.parse(atob(json));
}

/**
 * Gets all available dates for which we have historical data
 */
export async function getAvailableDates(
  dataType: DataType,
  db: Database
): Promise<string[]> {
  try {
    const stmt = db.prepare(
      "SELECT date FROM historical_data WHERE data_type = ? ORDER BY date ASC"
    );
    const results = await stmt.bind(dataType).all();

    return results.results
      .map((row) => readStringField(row, "date"))
      .filter((date): date is string => date !== undefined);
  } catch (error) {
    log.error({ dataType, error }, "Failed to get available dates");
    throw new Error(`Failed to get available dates for ${dataType}: ${error}`, {
      cause: error,
    });
  }
}

// A captured mortgage snapshot is around 160 KB encoded. Sixteen days keep
// the input for each read around 2.5 MB at that size.
const minimumHistoryPageSize = 16;
// Leave headroom within the Workers Free 50-query budget for the date index,
// concurrent publications and the final read if the requested end has no row.
const targetHistoryPages = 40;

export async function loadTimeSeriesData<Schema extends TSchema>(
  dataType: DataType,
  startDate: string,
  endDate: string,
  db: Database,
  schema: Schema,
  availableDates: readonly string[],
  select: (snapshot: Schema["static"]) => Schema["static"] | null = (
    snapshot
  ) => snapshot
) {
  try {
    const storedDays = availableDates.filter(
      (date) => date >= startDate && date <= endDate
    ).length;
    const pageSize = Math.max(
      minimumHistoryPageSize,
      Math.ceil(storedDays / targetHistoryPages)
    );
    const timeSeries: Record<string, Schema["static"]> = {};
    let hasSnapshots = false;
    let cursor: string | undefined;
    for (;;) {
      const comparison = cursor === undefined ? ">=" : ">";
      // oxlint-disable-next-line no-await-in-loop -- the next read starts after this page's final date.
      const page = await db
        .prepare(
          `SELECT date, data FROM historical_data WHERE data_type = ? AND date ${comparison} ? AND date <= ? ORDER BY date ASC LIMIT ?`
        )
        .bind(dataType, cursor ?? startDate, endDate, pageSize)
        .all();
      for (const row of page.results) {
        const date = readStringField(row, "date");
        const data = readStringField(row, "data");
        if (!date || data === undefined) {
          continue;
        }
        hasSnapshots = true;
        const selected = select(parseSchema(schema, fromSavableJson(data)));
        if (selected !== null) {
          timeSeries[date] = selected;
        }
      }

      const lastDate = readStringField(page.results.at(-1) ?? null, "date");
      if (page.results.length < pageSize || lastDate === endDate) {
        return { timeSeries, hasSnapshots };
      }
      if (!lastDate || (cursor !== undefined && lastDate <= cursor)) {
        throw new Error(
          "Historical range query did not advance its date cursor"
        );
      }
      cursor = lastDate;
    }
  } catch (error) {
    log.error({ dataType, error }, "Failed to load time series data");
    throw new Error(
      `Failed to load time series data for ${dataType}: ${error}`,
      { cause: error }
    );
  }
}

function readStringField(
  row: Record<string, unknown> | null,
  field: string
): string | undefined {
  const value = row?.[field];
  return typeof value === "string" ? value : undefined;
}

async function loadLatestDataFromApi<Schema extends TSchema>(
  dataType: DataType,
  url: string,
  schema: Schema
): Promise<Schema["static"]> {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(
      `Fallback request for ${dataType} failed with status ${response.status}`
    );
  }

  const body = await response.json();
  log.info({ dataType, url }, "Loaded fallback latest data");

  return parseSchema(schema, stripApiOnlyFields(body));
}

function stripApiOnlyFields(value: unknown): unknown {
  if (!isRecord(value)) {
    return value;
  }

  const model: Record<string, unknown> = {};

  for (const [key, field] of Object.entries(value)) {
    if (key !== "termsOfUse" && key !== "timestamp") {
      model[key] = field;
    }
  }

  return model;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
