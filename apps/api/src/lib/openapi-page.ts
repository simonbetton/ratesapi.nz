import { ScalarRender } from "@elysia/openapi/scalar";

import { openApiDocumentation } from "./openapi";

// The Scalar API Reference bundle that GET /openapi loads. The version and the
// hash must change together. To update them:
//
//   1. Set `version` to the new release of @scalar/api-reference.
//   2. Set `integrity` to the output of:
//      curl -sL https://cdn.jsdelivr.net/npm/@scalar/api-reference@<version>/dist/browser/standalone.js \
//        | openssl dgst -sha384 -binary | openssl base64 -A
//      and put "sha384-" before it.
//   3. Run `bun test apps/api` and open /openapi in a browser.
//
// The file is the published `standalone.js`, not `standalone.min.js`:
// jsDelivr makes the .min.js file itself, so its bytes (and hash) can change.
export const scalarBundle = {
  version: "1.72.1",
  integrity:
    "sha384-U11tb2XnKvmwt8RlTvnwUnYgrN+ur4Xyh9htLhjajWNR/Oyl5AX5DEz00qRmlrmK",
} as const;

const scalarBundleUrl = `https://cdn.jsdelivr.net/npm/@scalar/api-reference@${scalarBundle.version}/dist/browser/standalone.js`;

const canonicalUrl = "https://www.ratesapi.nz/openapi";
const pageTitle = "NZ Interest Rates API Reference (OpenAPI) | Rates API";
const pageDescription =
  "Interactive OpenAPI reference for the free New Zealand interest rates API: every endpoint, parameter and response field.";

const pageHead = `
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${pageTitle}</title>
    <meta name="description" content="${pageDescription}" />
    <link rel="canonical" href="${canonicalUrl}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Rates API" />
    <meta property="og:title" content="${pageTitle}" />
    <meta property="og:description" content="${pageDescription}" />
    <meta property="og:url" content="${canonicalUrl}" />
    <meta property="og:image" content="https://www.ratesapi.nz/images/og-card.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="Rates API: free New Zealand interest rates API" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="theme-color" content="#1a2035" />
    <link rel="icon" href="/favicon.ico" sizes="48x48" />
    <link rel="icon" href="/ratesapi-terminal-light.svg" type="image/svg+xml" media="(prefers-color-scheme: light)" />
    <link rel="icon" href="/ratesapi-terminal-dark.svg" type="image/svg+xml" media="(prefers-color-scheme: dark)" />
    <style>
      .reference-header {
        display: flex;
        justify-content: flex-end;
        padding: 0.5rem 1rem;
      }
      .reference-support {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
        min-height: 2.75rem;
        padding: 0 0.75rem;
        border-radius: 0.4rem;
        background: #24614f;
        color: white;
        font: 600 0.8125rem system-ui, sans-serif;
        text-decoration: none;
      }
      .reference-support:hover {
        background: #194b3c;
      }
      .reference-summary {
        max-width: 48rem;
        margin: 0 auto;
        padding: 2rem 1rem;
        font: 1rem/1.5 system-ui, sans-serif;
      }
      body:has(.scalar-api-reference h1) .reference-summary {
        display: none;
      }
    </style>
    `;

const referenceHeader = `<header class="reference-header">
      <a class="reference-support" href="https://github.com/sponsors/simonbetton" target="_blank" rel="noopener noreferrer">
        Support this project <span aria-hidden="true">↗</span>
      </a>
    </header>`;

// Keep the summary available until the interactive reference has rendered.
const referenceSummary = `<main class="reference-summary">
        <h1>NZ Interest Rates API Reference (OpenAPI)</h1>
        <p>Rates API is a free JSON API for the interest rates of New Zealand banks and lenders. It covers mortgages, personal loans, car loans, and credit cards. Requests need no API key.</p>
        <h2>Endpoints</h2>
        <ul>
          <li><code>GET /api/v1/mortgage-rates</code> returns current mortgage rates. Use <code>termInMonths=12</code> to get one-year fixed rates.</li>
          <li><code>GET /api/v1/personal-loan-rates</code> returns current personal loan rates.</li>
          <li><code>GET /api/v1/car-loan-rates</code> returns current vehicle finance rates.</li>
          <li><code>GET /api/v1/credit-card-rates</code> returns current credit card rates and fees.</li>
          <li><code>GET /api/v1/mortgage-rates/time-series</code> returns historical snapshots. Each dataset has a <code>/time-series</code> endpoint. Use <code>date</code> for one day or <code>startDate</code> and <code>endDate</code> for a range.</li>
          <li><code>GET /api/v1/health</code> reports API status and when each dataset last changed and was last checked.</li>
          <li><code>POST /api/v1/mcp</code> lets MCP clients discover and call tools for the same data.</li>
        </ul>
        <h2>More documentation</h2>
        <ul>
          <li><a href="https://www.ratesapi.nz/docs/api-reference/quickstart">Quickstart: your first API call</a></li>
          <li><a href="https://www.ratesapi.nz/docs/api-reference">API reference guides</a></li>
          <li><a href="/openapi.json">OpenAPI document (JSON)</a></li>
        </ul>
      </main>`;

let page: string | undefined;

// The page does not change while the Worker runs, so it is built once for
// each isolate, on the first request.
export function openApiPage(): string {
  page ??= buildOpenApiPage();
  return page;
}

// ScalarRender gives the same page (and Elysia theme) as the openapi()
// plugin. Its <head> only has a title and the full API description, so this
// function replaces the head tags before the first <style>, adds the HTML
// summary, and loads the pinned bundle with defer and integrity.
function buildOpenApiPage(): string {
  const html = ScalarRender(
    {
      title: pageTitle,
      description: pageDescription,
      version: openApiDocumentation.info.version,
    },
    {
      // Both /openapi and /openapi/ resolve the document from the site root.
      url: "/openapi.json",
      version: scalarBundle.version,
      cdn: scalarBundleUrl,
      _integration: "elysiajs",
    }
  );
  const headStart = requireIndex(html, "<head>") + "<head>".length;
  const firstStyle = requireIndex(html, "<style>", headStart);
  const configurationScript = '<script\n      id="api-reference"';
  const replacements: [search: string, replacement: string][] = [
    ["<html>", '<html lang="en">'],
    [
      configurationScript,
      `${referenceHeader}\n    ${referenceSummary}\n    ${configurationScript}`,
    ],
    [
      `<script src="${scalarBundleUrl}" crossorigin></script>`,
      `<script src="${scalarBundleUrl}" integrity="${scalarBundle.integrity}" crossorigin defer></script>`,
    ],
  ];

  let result = `${html.slice(0, headStart)}${pageHead}${html.slice(firstStyle)}`;
  for (const [search, replacement] of replacements) {
    result = replaceOnce(result, search, replacement);
  }

  return result;
}

function requireIndex(html: string, search: string, fromIndex = 0): number {
  const index = html.indexOf(search, fromIndex);

  if (index === -1) {
    throw new Error(`Scalar page template changed: "${search}" not found`);
  }

  return index;
}

function replaceOnce(html: string, search: string, replacement: string) {
  const index = requireIndex(html, search);

  return `${html.slice(0, index)}${replacement}${html.slice(index + search.length)}`;
}
