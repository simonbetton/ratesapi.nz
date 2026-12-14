import { expect, test } from "bun:test";
import process from "node:process";
import { fileURLToPath } from "node:url";

const executable = fileURLToPath(
  new URL("../bin/ratesapi.js", import.meta.url)
);

async function runCli(
  args: string[],
  respond = () => Response.json({ data: ["fixture"] })
) {
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      requests.push(pathname + search);
      return respond();
    },
  });

  try {
    const program = Bun.spawn(["node", executable, ...args], {
      env: { ...process.env, RATES_API_BASE_URL: server.url.origin },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      program.exited,
      program.stdout.text(),
      program.stderr.text(),
    ]);
    return { exitCode, stdout, stderr, requests };
  } finally {
    await server.stop(true);
  }
}

test.each([
  {
    args: ["mortgage-rates", "--term-in-months", "12"],
    path: "/mortgage-rates?termInMonths=12",
  },
  {
    args: ["personal-loan-rates", "--id", "institution:asb"],
    path: "/personal-loan-rates/institution%3Aasb",
  },
  {
    args: ["car-loan-rates", "--history"],
    path: "/car-loan-rates/time-series",
  },
  {
    args: [
      "credit-card-rates",
      "--id",
      "issuer:amex",
      "--history",
      "--date",
      "2026-04-30",
    ],
    path: "/credit-card-rates/time-series?date=2026-04-30&issuerId=issuer%3Aamex",
  },
  {
    args: [
      "mortgage-rates",
      "--history",
      "--start-date",
      "2026-04-01",
      "--end-date",
      "2026-04-30",
    ],
    path: "/mortgage-rates/time-series?startDate=2026-04-01&endDate=2026-04-30",
  },
  { args: ["health"], path: "/health" },
])("serves JSON from $path", async ({ args, path }) => {
  expect(await runCli(args)).toEqual({
    exitCode: 0,
    stdout: '{"data":["fixture"]}\n',
    stderr: "",
    requests: [`/api/v1${path}`],
  });
});

test.each([
  { args: ["toString"], message: "Choose one command" },
  {
    args: ["mortgage-rates", "--date", "2026-04-30"],
    message: "Use --history",
  },
  {
    args: ["mortgage-rates", "--history", "--start-date", "2026-04-30"],
    message: "Use --date or the --start-date and --end-date pair",
  },
  {
    args: ["credit-card-rates", "--id", "institution:anz"],
    message: "Use an ID beginning with issuer:",
  },
  {
    args: ["health", "--history"],
    message: "The health command takes no filters",
  },
  {
    args: ["car-loan-rates", "--term-in-months", "12"],
    message: "applies to mortgage-rates",
  },
])("rejects invalid arguments with $message", async ({ args, message }) => {
  const result = await runCli(args);

  expect(result).toMatchObject({ exitCode: 2, stdout: "", requests: [] });
  expect(result.stderr).toContain(message);
});

test("offers help and version without calling the API", async () => {
  const help = await runCli(["--help"]);
  const version = await runCli(["--version"]);

  expect(help).toMatchObject({ exitCode: 0, stderr: "", requests: [] });
  expect(help.stdout).toContain("Usage: ratesapi");
  expect(version).toMatchObject({ exitCode: 0, stderr: "", requests: [] });
  expect(version.stdout).toMatch(/^\d+\.\d+\.\d+\n$/u);
});

test("reports a typed rate-limit error and retry delay on stderr", async () => {
  const result = await runCli(["health"], () =>
    Response.json(
      { code: 429, error: "rate_limited" },
      { status: 429, headers: { "retry-after": "60" } }
    )
  );

  expect(result).toMatchObject({ exitCode: 1, stdout: "" });
  expect(result.stderr).toContain("HTTP 429\nRetry-After: 60");
  expect(result.stderr).toContain('"error":"rate_limited"');
});
