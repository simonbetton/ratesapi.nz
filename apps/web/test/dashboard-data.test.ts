import { afterEach, expect, spyOn, test } from "bun:test";

import {
  forgetDashboardCategory,
  healthForCategory,
  loadDashboardHistory,
  loadHealth,
} from "../src/lib/dashboard-data";

const dates = ["2026-10-09", "2026-11-10"];

const network: {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
} = globalThis;
let fetchSpy: ReturnType<typeof spyOn<typeof network, "fetch">> | undefined;
afterEach(() => {
  fetchSpy?.mockRestore();
  forgetDashboardCategory("mortgage");
});

function respond(url: string | URL | Request, availableDates = dates) {
  const date = new URL(String(url)).searchParams.get("date");
  return Response.json({
    availableDates,
    timeSeries: date
      ? {
          [date]: {
            type: "MortgageRates",
            lastUpdated: "2026-10-09T08:00:00Z",
            data: [],
          },
        }
      : {},
  });
}

test("dashboard history samples each stored month and keeps the recent snapshots", async () => {
  fetchSpy = spyOn(network, "fetch").mockImplementation(async (url) =>
    respond(url)
  );
  const result = await loadDashboardHistory("mortgage");
  if (result.status !== "success") {
    throw new Error(result.message);
  }
  expect(result.value.storedDays).toBe(2);
  expect(result.value.snapshots.map((sample) => sample.snapshotDate)).toEqual(
    dates
  );
  expect(result.value.recent.map((sample) => sample.date)).toEqual(dates);
});

test("a history shorter than the recent window keeps every stored day as recent", async () => {
  const storedDays = ["2026-11-07", "2026-11-08", "2026-11-09", "2026-11-10"];
  fetchSpy = spyOn(network, "fetch").mockImplementation(async (url) =>
    respond(url, storedDays)
  );
  const result = await loadDashboardHistory("mortgage");
  if (result.status !== "success") {
    throw new Error(result.message);
  }
  expect(result.value.recent.map((sample) => sample.date)).toEqual(storedDays);
});

test("a failed snapshot request fails dashboard history instead of silently dropping a month", async () => {
  fetchSpy = spyOn(network, "fetch").mockImplementation(async (url) =>
    new URL(String(url)).searchParams.get("date") === "2026-10-09"
      ? new Response("Temporary failure", { status: 503 })
      : respond(url)
  );
  const result = await loadDashboardHistory("mortgage");
  expect(result.status).toBe("error");
});

test("health keeps every dataset when the API has no collection record for one", async () => {
  fetchSpy = spyOn(network, "fetch").mockResolvedValue(
    Response.json({
      status: "ok",
      timestamp: "2026-12-17T00:00:00.000Z",
      dataSets: [
        {
          dataType: "mortgage-rates",
          lastUpdated: "2026-12-16 21:11:20",
          lastChecked: null,
          stale: null,
        },
        {
          dataType: "car-loan-rates",
          lastUpdated: "2026-12-10 01:00:00",
          lastChecked: "2026-12-10 01:00:00",
          stale: true,
        },
      ],
    })
  );
  const result = await loadHealth();
  if (result.status !== "success") {
    throw new Error(result.message);
  }
  expect(healthForCategory(result.value, "mortgage")?.lastChecked).toBeNull();
  expect(healthForCategory(result.value, "car-loan")?.stale).toBe(true);
});
