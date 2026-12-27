import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

import { listen, listenOnBlockedPort } from "./testing/stubServer";

/** Run the health check beside a .env that sets the port. */
function exitCode(address: string): Promise<number | null> {
  const dir = mkdtempSync(join(tmpdir(), "animetarr-health-"));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, ".env"), `API_PORT="${new URL(address).port}"\r\n`);
  const args = ["--import", import.meta.resolve("tsx"), join(import.meta.dirname, "healthcheck.ts")];
  return new Promise((resolve) => {
    const env = { ...process.env, API_PORT: undefined };
    const child = execFile(process.execPath, args, { cwd: dir, env }, () =>
      resolve(child.exitCode)
    );
  });
}

it("succeeds on a port that fetch refuses", async () => {
  const address = await listenOnBlockedPort((req, res) => {
    res.writeHead(req.url === "/version" ? 200 : 404).end();
  });
  await expect(exitCode(address)).resolves.toBe(0);
});

it("fails when the server answers with an error", async () => {
  await expect(exitCode(await listen((_req, res) => res.writeHead(500).end()))).resolves.toBe(1);
});
