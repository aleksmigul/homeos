import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

test("malformed compressed JSON does not terminate the API before authentication", { timeout: 20000 }, async () => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), "homeos-parser-test-"));
  const port = await new Promise<number>((resolve, reject) => {
    const socket = net.createServer();
    socket.on("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const port = (socket.address() as net.AddressInfo).port;
      socket.close(() => resolve(port));
    });
  });
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("./server.ts", import.meta.url))], {
    cwd: scratch,
    env: { PATH: process.env.PATH, TMPDIR: scratch, NODE_ENV: "production", API_HOST: "127.0.0.1", API_PORT: String(port), DATABASE_PATH: path.join(scratch, "test.db"), UPLOADS_PATH: path.join(scratch, "uploads") },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null) break;
      try {
        const result = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(300) });
        if (result.ok) { ready = true; break; }
      } catch { /* Wait for the isolated API to listen. */ }
      await delay(50);
    }
    assert.ok(ready, output);
    const body = Buffer.concat([gzipSync("{}"), Buffer.from("invalid trailing gzip data")]);
    const response = await fetch(`${base}/api/unknown`, {
      method: "POST", headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" }, body
    });
    await response.arrayBuffer();
    assert.ok(response.status >= 400, "Malformed input must be rejected");
    const followup = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) });
    assert.deepEqual(await followup.json(), { ok: true });
    assert.equal(child.exitCode, null, output);
  } finally {
    if (child.exitCode === null) {
      const stopped = new Promise(resolve => child.once("exit", resolve));
      child.kill("SIGKILL");
      await stopped;
    }
    await rm(scratch, { recursive: true, force: true });
  }
});
