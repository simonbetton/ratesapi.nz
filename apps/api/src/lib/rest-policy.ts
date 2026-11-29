import { apiError } from "../models/api";
import { createLogger } from "./logging";
import type { GetEnv } from "./routing";

const log = createLogger("rest-rate-limit");
const requestsPerWindow = 600;
const windowSeconds = 60;
const policyName = "rest";

export const rateLimitPolicy = `"${policyName}";q=${requestsPerWindow};w=${windowSeconds}`;
export const rateLimitExhausted = `"${policyName}";a=0`;
export const retryAfter = String(windowSeconds);
export const versionPolicyUrl =
  "https://www.ratesapi.nz/docs/api-reference/versioning";
export const versionPolicyLink = `<${versionPolicyUrl}>; rel="deprecation"; type="text/html"`;

export function isV1RestPath(path: string): boolean {
  return path.startsWith("/api/v1/") && !/^\/api\/v1\/mcp(?:\/|$)/u.test(path);
}

export async function limitRestRequest(
  getEnv: GetEnv,
  request: Request,
  headers: Record<string, string | number | string[] | undefined>
): Promise<Response | undefined> {
  if (
    request.method === "OPTIONS" ||
    !isV1RestPath(new URL(request.url).pathname)
  ) {
    return;
  }

  headers.link = versionPolicyLink;
  headers["ratelimit-policy"] = rateLimitPolicy;

  // Public requests get this header from Cloudflare. Service-binding calls
  // can reach the Worker directly for internal reads.
  const clientIp = request.headers.get("cf-connecting-ip");
  const limiter = clientIp ? getEnv().REST_RATE_LIMITER : undefined;
  if (!clientIp || !limiter) {
    return;
  }

  try {
    const { success } = await limiter.limit({ key: clientIp });
    if (success) {
      return;
    }
  } catch (error) {
    log.error({ error }, "REST rate limiter unavailable");
    return;
  }

  headers["cache-control"] = "no-store";
  headers.ratelimit = rateLimitExhausted;
  headers["retry-after"] = retryAfter;
  return Response.json(apiError("rate_limited", "Too many requests"), {
    status: 429,
  });
}
