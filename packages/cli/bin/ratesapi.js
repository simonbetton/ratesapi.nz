#!/usr/bin/env node

import process from "node:process";
import { parseArgs } from "node:util";

import packageInfo from "../package.json" with { type: "json" };

const datasets = {
  "mortgage-rates": "institution",
  "personal-loan-rates": "institution",
  "car-loan-rates": "institution",
  "credit-card-rates": "issuer",
};

const help = `Usage: ratesapi <command> [options]

Commands:
  mortgage-rates       Fixed and floating mortgage rates
  personal-loan-rates  Personal loan rates
  car-loan-rates       Vehicle finance rates
  credit-card-rates    Credit card rates and fees
  health              API status and dataset freshness

Options:
  --id <id>              Institution or issuer ID from a list response
  --term-in-months <n>   Fixed term in months (mortgages only)
  --history              Historical snapshots; without dates, list available dates
  --date <YYYY-MM-DD>    One UTC snapshot with --history
  --start-date <date>    First UTC date with --history and --end-date
  --end-date <date>      Last UTC date, inclusive
  -h, --help             Show help
  -v, --version          Show the package version

Successful responses are written as JSON to stdout.
Set RATES_API_BASE_URL to use another API origin.
`;

function validateDates(history, date, startDate, endDate) {
  const hasRange = startDate !== undefined || endDate !== undefined;
  if ((date !== undefined || hasRange) && !history) {
    throw new Error("Use --history with date filters");
  }
  if (hasRange && (date !== undefined || !startDate || !endDate)) {
    throw new Error("Use --date or the --start-date and --end-date pair");
  }
}

function requestUrl(command, flags) {
  const url = new URL(
    `/api/v1/${command}`,
    process.env.RATES_API_BASE_URL ?? "https://www.ratesapi.nz"
  );
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("RATES_API_BASE_URL must use HTTP or HTTPS");
  }
  if (command === "health") {
    return url;
  }

  const {
    id,
    history,
    date,
    "start-date": startDate,
    "end-date": endDate,
    "term-in-months": termInMonths,
  } = flags;
  validateDates(history, date, startDate, endDate);
  if (termInMonths !== undefined) {
    if (command !== "mortgage-rates" || !/^\d+$/u.test(termInMonths)) {
      throw new Error(
        "--term-in-months takes digits and applies to mortgage-rates"
      );
    }
    url.searchParams.set("termInMonths", termInMonths);
  }

  const entity = datasets[command];
  if (id !== undefined) {
    const prefix = `${entity}:`;
    if (!id.toLowerCase().startsWith(prefix) || id.length === prefix.length) {
      throw new Error(
        `Use an ID beginning with ${prefix} from the list response`
      );
    }
  }

  if (history) {
    url.pathname += "/time-series";
    for (const [key, value] of [
      ["date", date],
      ["startDate", startDate],
      ["endDate", endDate],
      [`${entity}Id`, id],
    ]) {
      if (value !== undefined) {
        url.searchParams.set(key, value);
      }
    }
  } else if (id !== undefined) {
    url.pathname += `/${encodeURIComponent(id)}`;
  }

  return url;
}

function parseCommand() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      id: { type: "string" },
      "term-in-months": { type: "string" },
      history: { type: "boolean" },
      date: { type: "string" },
      "start-date": { type: "string" },
      "end-date": { type: "string" },
    },
  });
  if (values.version) {
    process.stdout.write(`${packageInfo.version}\n`);
    return null;
  }
  const [command] = positionals;
  if (values.help || (process.argv.length === 2 && command === undefined)) {
    process.stdout.write(help);
    return null;
  }
  if (
    positionals.length !== 1 ||
    (command !== "health" && !Object.hasOwn(datasets, command))
  ) {
    throw new Error("Choose one command from ratesapi --help");
  }
  if (command === "health" && Object.keys(values).length > 0) {
    throw new Error("The health command takes no filters");
  }

  return requestUrl(command, values);
}

async function run() {
  let url;
  try {
    url = parseCommand();
  } catch (error) {
    process.stderr.write(`ratesapi: ${error.message}\n`);
    return 2;
  }
  if (url === null) {
    return 0;
  }

  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.text();
    if (!response.ok) {
      const retryAfter = response.headers.get("retry-after");
      process.stderr.write(`ratesapi: HTTP ${response.status}\n`);
      if (retryAfter) {
        process.stderr.write(`Retry-After: ${retryAfter}\n`);
      }
      if (body) {
        process.stderr.write(body.endsWith("\n") ? body : `${body}\n`);
      }
      return 1;
    }
    JSON.parse(body);
    process.stdout.write(body.endsWith("\n") ? body : `${body}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`ratesapi: ${error.message}\n`);
    return 1;
  }
}

process.exitCode = await run();
