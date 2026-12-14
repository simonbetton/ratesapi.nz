import type { toOpenAPISchema } from "@elysia/openapi";

import {
  HealthErrorResponse,
  InstitutionNotFoundError,
  InvalidRequestError,
  InvalidTimeSeriesRequestError,
  IssuerNotFoundError,
  IssuerTimeSeriesNotFoundError,
  RateLimitError,
  ServerError,
  TimeSeriesNotFoundError,
} from "../models/api";
import {
  isV1RestPath,
  rateLimitExhausted,
  rateLimitPolicy,
  retryAfter,
  versionPolicyLink,
  versionPolicyUrl,
} from "./rest-policy";

// Text in this file and in route `detail` blocks follows ASD-STE100
// Simplified Technical English: approved words, active voice, short sentences.

type OpenApiPaths = ReturnType<typeof toOpenAPISchema>["paths"];
type OpenApiOperation = NonNullable<NonNullable<OpenApiPaths[string]>["get"]>;
type OpenApiParameter = NonNullable<OpenApiOperation["parameters"]>[number];
type OpenApiResponses = NonNullable<OpenApiOperation["responses"]>;
type OpenApiResponse = OpenApiResponses[string];

const restErrors = {
  HealthErrorResponse,
  InstitutionNotFoundError,
  InvalidRequestError,
  InvalidTimeSeriesRequestError,
  IssuerNotFoundError,
  IssuerTimeSeriesNotFoundError,
  RateLimitError,
  ServerError,
  TimeSeriesNotFoundError,
};

const restHeaders = {
  "RateLimit-Policy": {
    description: "REST request quota and window in seconds.",
    schema: { type: "string" },
    example: rateLimitPolicy,
  },
  Link: {
    description: "Link to the REST versioning and deprecation policy.",
    schema: { type: "string" },
    example: versionPolicyLink,
  },
  RateLimit: {
    description: "Available quota when the rate limiter rejects a request.",
    schema: { type: "string" },
    example: rateLimitExhausted,
  },
  "Retry-After": {
    description: "Wait this number of seconds before retrying.",
    schema: { type: "integer", minimum: 0 },
    example: Number(retryAfter),
  },
};

const policyHeaders = {
  "RateLimit-Policy": { $ref: "#/components/headers/RateLimit-Policy" },
  Link: { $ref: "#/components/headers/Link" },
};

export interface OpenApiServer {
  url: string;
  description: string;
}

export const openApiDocumentation = {
  info: {
    version: "1.0.0",
    title: "Rates API",
    description: [
      "Rates API gives the interest rates of New Zealand financial institutions for mortgages, personal loans, car loans, and credit cards.",
      "",
      "- The collectors are scheduled to read institution websites every four hours; actual freshness varies. Direct records include `sourceUrl`; older snapshots may predate the migration.",
      "- The API keeps one snapshot of each dataset for each day on which the data changes. Use the time-series endpoints to get these snapshots.",
      "- You do not need an API key.",
      "- All responses are JSON.",
      "- A REST error response contains `code` (the HTTP status), `error` (a code that does not change), `message`, `hint` (how to correct the error), and `documentationUrl`.",
      "- REST responses advertise the request quota in `RateLimit-Policy`. If you receive HTTP 429, wait for the number of seconds in `Retry-After`.",
      `- REST endpoints use \`/api/v1/\`. See the [versioning and deprecation policy](${versionPolicyUrl}).`,
      "- AI agents can get the same data through the MCP endpoint.",
      "",
      "The data can be incorrect. For correct rates, refer to the financial institution.",
    ].join("\n"),
    contact: {
      name: "Rates API on GitHub",
      url: "https://github.com/simonbetton/ratesapi.nz/issues",
    },
  },
  externalDocs: {
    description: "Guides, concepts, and AI integration",
    url: "https://www.ratesapi.nz/docs/api-reference",
  },
  tags: [
    {
      name: "Mortgage Rates",
      description:
        "Interest rates for mortgages (home loans). Each rate has a fixed term from 6 months to 5 years, or it is a variable floating rate.",
    },
    {
      name: "Personal Loan Rates",
      description:
        "Interest rates for personal loans. A rate can have a plan, for example, `Secured`, and a condition, for example, a loan amount.",
    },
    {
      name: "Car Loan Rates",
      description:
        "Interest rates for car loans. A rate can have a plan, for example, `Secured`, and a condition, for example, a loan amount.",
    },
    {
      name: "Credit Card Rates",
      description:
        "Credit card issuers and their plans, with interest rates and card fees.",
    },
    {
      name: "Health",
      description:
        "The status of the API, and the time of the last change and the last data collection for each dataset.",
    },
    {
      name: "MCP",
      description:
        "The Model Context Protocol (MCP) endpoint. AI agents and MCP clients use it to find and call tools that get Rates API data.",
    },
  ],
  // The API has no authentication.
  security: [],
};

export function timeSeriesDescription(options: {
  rates: string;
  filters: string[];
}): string {
  return [
    `This endpoint gets historical snapshots of ${options.rates}. The API keeps one snapshot for each day (UTC) on which the data changed. Some dates do not have a snapshot.`,
    "",
    "Use one of these options:",
    "",
    "- To get one snapshot, send `date`.",
    "- To get all snapshots in a range, send `startDate` and `endDate`. The range contains the two dates.",
    "- To get the list of dates that have a snapshot, send no dates. The `availableDates` field contains the list.",
    "",
    "Do not send `date` together with `startDate` or `endDate`.",
    "",
    ...options.filters,
  ].join("\n");
}

export function toOpenApiDocument(
  generated: ReturnType<typeof toOpenAPISchema>,
  servers: OpenApiServer[]
) {
  return {
    openapi: "3.1.0",
    ...openApiDocumentation,
    servers,
    paths: withRestContracts(generated.paths),
    components: {
      ...generated.components,
      schemas: { ...generated.components?.schemas, ...restErrors },
      headers: restHeaders,
    },
  };
}

// The generator puts each parameter description in the parameter schema.
// Most OpenAPI tools only show the description of the parameter object.
function withRestContracts(paths: OpenApiPaths): OpenApiPaths {
  return Object.fromEntries(
    Object.entries(paths).map(([path, pathItem]) => [
      path,
      pathItem?.get && isV1RestPath(path)
        ? {
            ...pathItem,
            get: {
              ...pathItem.get,
              parameters: pathItem.get.parameters?.map(
                withParameterDescription
              ),
              responses: withRestResponses(pathItem.get.responses),
            },
          }
        : pathItem,
    ])
  );
}

function withRestResponses(
  responses: OpenApiOperation["responses"]
): OpenApiResponses {
  return {
    ...Object.fromEntries(
      Object.entries(responses ?? {}).map(([status, response]) => [
        status,
        withRestResponse(response),
      ])
    ),
    429: {
      description: RateLimitError.description ?? "Too many requests.",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/RateLimitError" },
        },
      },
      headers: {
        ...policyHeaders,
        RateLimit: { $ref: "#/components/headers/RateLimit" },
        "Retry-After": { $ref: "#/components/headers/Retry-After" },
      },
    },
  };
}

function withRestResponse(response: OpenApiResponse): OpenApiResponse {
  if ("$ref" in response) {
    return response;
  }

  const json = response.content?.["application/json"];
  const schema = json?.schema;
  const title = schema && !("$ref" in schema) ? schema.title : undefined;
  const content =
    title && Object.hasOwn(restErrors, title)
      ? {
          ...response.content,
          "application/json": {
            ...json,
            schema: { $ref: `#/components/schemas/${title}` },
          },
        }
      : response.content;

  return {
    ...response,
    content,
    headers: { ...response.headers, ...policyHeaders },
  };
}

function withParameterDescription(
  parameter: OpenApiParameter
): OpenApiParameter {
  if ("$ref" in parameter || !parameter.schema || "$ref" in parameter.schema) {
    return parameter;
  }

  const { description, ...schema } = parameter.schema;

  return {
    ...parameter,
    description: parameter.description ?? description,
    schema,
  };
}
