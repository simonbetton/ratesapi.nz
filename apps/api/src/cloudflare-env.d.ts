declare namespace Cloudflare {
  interface Env {
    ENVIRONMENT: string;
    RATESAPI_DB: D1Database;
    REST_RATE_LIMITER: RateLimit;
  }
}
