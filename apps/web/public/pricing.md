# Pricing and Limits — Rates API

Rates API (`https://www.ratesapi.nz`) is a free, open-source JSON API and MCP server for New Zealand lending interest rates.

## Free (All Users)

- **Price:** $0/month (free for personal, research, and commercial use)
- **Authentication:** None — no account, no API key, no credit card required
- **Source license:** MIT (`https://github.com/simonbetton/ratesapi.nz`)
- **Datasets included:**
  - Mortgage rates (`GET /api/v1/mortgage-rates`) — fixed terms from 6 months to 5 years, plus floating rates
  - Personal loan rates (`GET /api/v1/personal-loan-rates`)
  - Car loan rates (`GET /api/v1/car-loan-rates`)
  - Credit card rates (`GET /api/v1/credit-card-rates`)
- **Historical data:** Daily snapshots when rates change, with history since 8 March 2025 (`GET /api/v1/<dataset>/time-series`)
- **Update schedule:** Collection from New Zealand institution websites is scheduled every four hours; actual freshness varies by lender
- **Access methods:**
  - REST JSON API (`https://www.ratesapi.nz/api/v1/*`)
  - OpenAPI specification (`https://www.ratesapi.nz/openapi.json`)
  - Model Context Protocol (MCP) server (`POST https://www.ratesapi.nz/api/v1/mcp`)
  - Command-line interface (`ratesapi`)
- **Rate limits & fair use:** No per-key quota. Standard Cloudflare edge protection applies against abusive traffic. Because data is collected on a four-hour schedule, cache responses rather than polling on every request.

## Scope and Limitations

- **Coverage:** New Zealand retail lending rates only. Does not include savings accounts, term deposits, exchange rates, or non-NZ lenders.
- **Independence:** Independent project, not affiliated with any bank or lender.
- **Accuracy:** Rates are collected automatically from public institution websites and can be late or incorrect. Verify rates with the lender before making financial decisions. Not financial advice.
- **SLA:** Best-effort community service; no commercial SLA.

## Links

- Documentation: https://www.ratesapi.nz/docs
- AI & MCP integration: https://www.ratesapi.nz/docs/api-reference/ai-integration
- LLM index: https://www.ratesapi.nz/llms.txt
- OpenAPI JSON: https://www.ratesapi.nz/openapi.json
- Health status: https://www.ratesapi.nz/api/v1/health
