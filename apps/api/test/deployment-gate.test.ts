import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const script = path.join(
  import.meta.dir,
  "../../../.github/scripts/wait-for-deployment.sh"
);
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Exercise the production shell script without GitHub access or real waits.
function runGate(
  statuses: string[],
  ref = "refs/heads/main",
  mainSha = "new-commit"
) {
  const directory = mkdtempSync(path.join(tmpdir(), "deployment-gate-"));
  directories.push(directory);
  writeFileSync(path.join(directory, "responses"), statuses.join("\n"));
  writeFileSync(path.join(directory, "calls"), "");
  writeFileSync(
    path.join(directory, "curl"),
    `#!/usr/bin/env bash
set -eu
echo "$*" >> "$GATE_TEST_DIR/calls"
if [[ "$(cat)" != "Authorization: Bearer test-token" ]]; then exit 22; fi
if [[ "$*" == *"/commits/main" ]]; then
  if [[ -z "$GATE_TEST_MAIN_SHA" ]]; then exit 22; fi
  echo "{\\"sha\\":\\"$GATE_TEST_MAIN_SHA\\"}"
  exit 0
fi
response=$(head -n 1 "$GATE_TEST_DIR/responses")
tail -n +2 "$GATE_TEST_DIR/responses" > "$GATE_TEST_DIR/remaining"
mv "$GATE_TEST_DIR/remaining" "$GATE_TEST_DIR/responses"
case "$response" in
  api-error) exit 22 ;;
  missing) echo '{"workflow_runs":[]}' ;;
  queued|in_progress) echo "{\\"workflow_runs\\":[{\\"status\\":\\"$response\\",\\"conclusion\\":null}]}" ;;
  *) echo "{\\"workflow_runs\\":[{\\"status\\":\\"completed\\",\\"conclusion\\":\\"$response\\"}]}" ;;
esac
`,
    { mode: 0o755 }
  );
  writeFileSync(
    path.join(directory, "sleep"),
    "#!/usr/bin/env bash\nexit 0\n",
    {
      mode: 0o755,
    }
  );
  const result = Bun.spawnSync(["bash", script], {
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      GATE_TEST_DIR: directory,
      GATE_TEST_MAIN_SHA: mainSha,
      GITHUB_REPOSITORY: "test/rates",
      GITHUB_SHA: "new-commit",
      GITHUB_REF: ref,
      GH_TOKEN: "test-token",
    },
  });
  const requests = readFileSync(path.join(directory, "calls"), "utf-8");
  return {
    exitCode: result.exitCode,
    output: result.stdout.toString(),
    requests,
    calls: requests.split("\n").filter((call) => call.includes("/runs?")),
  };
}

describe("production deployment gate", () => {
  test("a successful old deployment cannot admit a rerun after main advances", () => {
    const result = runGate(["success"], "refs/heads/main", "newer-commit");
    expect(result.exitCode).toBe(1);
    expect(result.output).not.toContain("publication may proceed");
  });
  test("blocks publication when the current main commit cannot be read", () => {
    const result = runGate(["success"], "refs/heads/main", "");
    expect(result.exitCode).not.toBe(0);
    expect(result.output).not.toContain("publication may proceed");
  });
  test("waits for the matching commit to finish deploying", () => {
    const result = runGate(["missing", "queued", "in_progress", "success"]);
    expect(result.exitCode).toBe(0);
    expect(result.calls).toHaveLength(4);
    for (const call of result.calls) {
      expect(call).toContain(
        "/repos/test/rates/actions/workflows/deploy.yml/runs?branch=main&head_sha=new-commit&per_page=1"
      );
    }
    expect(result.requests).not.toContain("test-token");
    expect(result.output).toContain("publication may proceed");
  });

  test.each(["failure", "cancelled", "timed_out", "skipped", "", "api-error"])(
    "blocks publication when deployment status is %s",
    (status) => {
      const result = runGate([status]);
      expect(result.exitCode).not.toBe(0);
      expect(result.output).not.toContain("publication may proceed");
    }
  );

  test("stops waiting when a deployment never appears", () => {
    const result = runGate(Array.from({ length: 30 }, () => "missing"));
    expect(result.exitCode).toBe(1);
    expect(result.calls).toHaveLength(30);
    expect(result.output).toContain("Timed out waiting for deployment");
  });

  test("refuses production writes from another branch", () => {
    const result = runGate(["success"], "refs/heads/feature");
    expect(result.exitCode).toBe(1);
    expect(result.calls).toHaveLength(0);
  });
});
