import { apiError, entityNotFoundError, timeSeriesErrors } from "../models/api";
import type { ApiErrorBody } from "../models/api";
import { MortgageRates } from "../models/mortgage-rates";
import {
  getAvailableDates,
  loadHistoricalData,
  loadTimeSeriesData,
} from "./data-loader";
import {
  filterDataByEntityId,
  filterTimeSeriesByEntityId,
} from "./entity-time-series";
import type { Database } from "./environment";
import { termsOfUse } from "./terms-of-use";
import { getCurrentTimestamp } from "./transforms";

// The list endpoint, which gives the IDs of the institutions.
const listPath = "/api/v1/mortgage-rates";

export interface MortgageTimeSeriesOptions {
  date?: string;
  startDate?: string;
  endDate?: string;
  institutionId?: string;
  termInMonths?: string;
  db: Database;
}

type MortgageFilters = Pick<
  MortgageTimeSeriesOptions,
  "institutionId" | "termInMonths"
>;

export interface MortgageTimeSeriesBody {
  type: "MortgageRatesTimeSeries";
  timeSeries: Record<string, MortgageRates>;
  availableDates: string[];
  termsOfUse: ReturnType<typeof termsOfUse>;
  timestamp: string;
  message?: string;
}

export type MortgageTimeSeriesResult =
  | { ok: true; body: MortgageTimeSeriesBody }
  | {
      ok: false;
      status: ApiErrorBody["code"];
      body: ApiErrorBody;
    };

export async function getMortgageTimeSeries(
  options: MortgageTimeSeriesOptions
): Promise<MortgageTimeSeriesResult> {
  const availableDates = await getAvailableDates("mortgage-rates", options.db);

  if (availableDates.length === 0) {
    return errorResult(timeSeriesErrors.noSnapshots(listPath));
  }

  if (options.date) {
    return getSingleDateTimeSeries(options, availableDates, options.date);
  }

  if (options.startDate && options.endDate) {
    return getDateRangeTimeSeries(
      options,
      availableDates,
      options.startDate,
      options.endDate
    );
  }

  return successResult({}, availableDates, {
    message: "Please specify a date or date range to retrieve time series data",
  });
}

async function getSingleDateTimeSeries(
  options: MortgageTimeSeriesOptions,
  availableDates: string[],
  date: string
): Promise<MortgageTimeSeriesResult> {
  const historicalData = await loadHistoricalData(
    "mortgage-rates",
    date,
    options.db,
    MortgageRates
  );

  if (!historicalData) {
    return errorResult(timeSeriesErrors.noSnapshotForDate(date));
  }

  const filteredData = filterByTerm(
    filterDataByEntityId(historicalData, options.institutionId),
    options.termInMonths
  );
  const filterError = getSingleDateFilterError(filteredData, options, date);

  if (filterError) {
    return filterError;
  }

  return successResult({ [date]: filteredData }, availableDates);
}

async function getDateRangeTimeSeries(
  options: MortgageTimeSeriesOptions,
  availableDates: string[],
  startDate: string,
  endDate: string
): Promise<MortgageTimeSeriesResult> {
  const timeSeriesData = await loadTimeSeriesData(
    "mortgage-rates",
    startDate,
    endDate,
    options.db,
    MortgageRates
  );

  if (Object.keys(timeSeriesData).length === 0) {
    return errorResult(timeSeriesErrors.noSnapshotInRange(startDate, endDate));
  }

  const byInstitution = filterTimeSeriesByEntityId(
    timeSeriesData,
    options.institutionId
  );
  if (options.institutionId && Object.keys(byInstitution).length === 0) {
    return errorResult(
      entityNotFoundError(
        "institution",
        listPath,
        "No data found matching the specified institution"
      )
    );
  }

  if (!options.termInMonths) {
    return successResult(byInstitution, availableDates);
  }

  const timeSeries: Record<string, MortgageRates> = {};
  for (const [date, data] of Object.entries(byInstitution)) {
    const filtered = filterByTerm(data, options.termInMonths);
    if (hasMortgageRates(filtered)) {
      timeSeries[date] = filtered;
    }
  }

  if (Object.keys(timeSeries).length === 0) {
    return errorResult(
      apiError(
        "no_data",
        "No data found matching the specified filters",
        `Remove a filter, or change it. For the institution ids, send GET ${listPath}. The data contains terms of 6, 12, 18, 24, 36, 48, and 60 months.`
      )
    );
  }

  return successResult(timeSeries, availableDates);
}

function filterByTerm(
  data: MortgageRates,
  termInMonths?: string
): MortgageRates {
  const parsedTermInMonths = parseTermInMonths(termInMonths);

  if (parsedTermInMonths === undefined) {
    return data;
  }

  const filteredData = structuredClone(data);

  for (const institution of filteredData.data) {
    for (const product of institution.products) {
      const matchingRates = product.rates.filter(
        (rate) => rate.termInMonths === parsedTermInMonths
      );

      product.rates.length = 0;
      product.rates.push(...matchingRates);
    }

    const matchingProducts = institution.products.filter(
      (product) => product.rates.length > 0
    );

    institution.products.length = 0;
    institution.products.push(...matchingProducts);
  }

  return filteredData;
}

function getSingleDateFilterError(
  data: MortgageRates,
  filters: MortgageFilters,
  date: string
): MortgageTimeSeriesResult | null {
  if (filters.institutionId && data.data.length === 0) {
    return errorResult(
      entityNotFoundError(
        "institution",
        `${listPath}/time-series?date=${date}`,
        `Institution not found for date: ${date}`
      )
    );
  }

  if (filters.termInMonths && !hasMortgageRates(data)) {
    return errorResult(
      apiError(
        "no_data",
        `No rates found with term ${filters.termInMonths} months for date: ${date}`,
        "Send a different termInMonths. The data contains terms of 6, 12, 18, 24, 36, 48, and 60 months."
      )
    );
  }

  return null;
}

function hasMortgageRates(data: MortgageRates): boolean {
  return data.data.some((institution) => institution.products.length > 0);
}

function parseTermInMonths(termInMonths?: string): number | undefined {
  return termInMonths ? Number.parseInt(termInMonths, 10) : undefined;
}

function successResult(
  timeSeries: Record<string, MortgageRates>,
  availableDates: string[],
  options: { message?: string } = {}
): MortgageTimeSeriesResult {
  return {
    ok: true,
    body: {
      type: "MortgageRatesTimeSeries",
      timeSeries,
      availableDates,
      termsOfUse: termsOfUse(),
      timestamp: getCurrentTimestamp(),
      ...options,
    },
  };
}

function errorResult(body: ApiErrorBody): MortgageTimeSeriesResult {
  return { ok: false, status: body.code, body };
}
