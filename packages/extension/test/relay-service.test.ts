import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/relay-service.mjs", import.meta.url));
const running: ChildProcess[] = [];

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = createServer().listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

/** Starts the service with stdin closed, as a login service runs it; collects its log. */
function start(port: number) {
  const child = spawn(process.execPath, [script, "--port", String(port)], { stdio: ["ignore", "ignore", "pipe"] });
  running.push(child);
  let log = "";
  child.stderr!.on("data", (d) => (log += d));
  return { child, log: () => log };
}

afterEach(() => {
  for (const c of running.splice(0)) c.kill();
});

it("runs with no agent attached, and a second relay joins it and takes over when it stops", async () => {
  const port = await freePort();
  const first = start(port);
  await expect.poll(first.log, { timeout: 5000 }).toContain("server mode");

  const second = start(port);
  await expect.poll(second.log, { timeout: 5000 }).toContain("client mode");
  expect(first.child.exitCode).toBeNull();

  first.child.kill("SIGTERM");
  await expect.poll(second.log, { timeout: 20000 }).toContain("promoted from client to server mode");
}, 30000);
