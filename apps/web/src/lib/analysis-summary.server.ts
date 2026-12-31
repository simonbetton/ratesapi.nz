import { env } from "cloudflare:workers";

import { fetchAnalysisSummary } from "./analysis-summary";
import type { AnalysisSummary } from "./analysis-summary";

const cacheSeconds = 60 * 60;
const retrySeconds = 60;
const cacheKey = "https://www.ratesapi.nz/__cache/analysis-summary";

interface Cached {
  summary: AnalysisSummary | null;
  expires: number;
}

let memory: Cached | undefined;
let pending: Promise<AnalysisSummary | null> | undefined;

function defaultCache() {
  try {
    return (caches as CacheStorage & { default?: Cache }).default ?? null;
  } catch {
    return null;
  }
}

async function readCache(cache: Cache) {
  try {
    const response = await cache.match(cacheKey);
    return response ? ((await response.json()) as AnalysisSummary) : null;
  } catch {
    return null;
  }
}

async function writeCache(cache: Cache, summary: AnalysisSummary) {
  try {
    await cache.put(
      cacheKey,
      Response.json(summary, {
        headers: { "Cache-Control": `max-age=${cacheSeconds}` },
      })
    );
  } catch {
    // A cold cache only costs the next request a lookup.
  }
}

export function loadAnalysisSummary(): Promise<AnalysisSummary | null> {
  const now = Date.now();
  if (memory && memory.expires > now) {
    return Promise.resolve(memory.summary);
  }
  pending ??= refreshAnalysisSummary(now).finally(() => {
    pending = undefined;
  });
  return pending;
}

async function refreshAnalysisSummary(
  now: number
): Promise<AnalysisSummary | null> {
  const cache = defaultCache();
  const cached = cache ? await readCache(cache) : null;
  if (cached) {
    memory = { summary: cached, expires: now + retrySeconds * 1000 };
    return cached;
  }

  const api = env.RATES_API;
  const summary = api ? await fetchAnalysisSummary(api) : null;
  memory = {
    summary,
    expires: now + (summary ? cacheSeconds : retrySeconds) * 1000,
  };
  if (summary && cache) {
    await writeCache(cache, summary);
  }
  return summary;
}
