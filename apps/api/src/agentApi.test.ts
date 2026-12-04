import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import test from "node:test";

for (const legacy of [false, true]) {
  test(`retired Dev endpoints are unavailable and agent API works with ${legacy ? "legacy" : "dedicated"} authentication`, { timeout: 20_000 }, async () => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), "homeos-agent-test-"));
    const port = await new Promise<number>((resolve, reject) => {
      const socket = net.createServer(); socket.on("error", reject);
      socket.listen(0, "127.0.0.1", () => { const address = socket.address() as net.AddressInfo; socket.close(() => resolve(address.port)); });
    });
    const token = legacy ? "fixture-legacy-token" : "fixture-agent-token";
    const environment = {
      PATH: process.env.PATH, TMPDIR: scratch, NODE_ENV: "production", API_PORT: String(port), API_HOST: "127.0.0.1",
      DATABASE_PATH: path.join(scratch, "test.db"), UPLOADS_PATH: path.join(scratch, "uploads"),
      AUTH_ALLOWED_EMAILS: "developer@example.com", DEV_PANEL_EMAIL: "developer@example.com", AUTH_SESSION_SECRET: "fixture-session-secret",
      CODEX_WORKER_TOKEN: "fixture-legacy-token", ...(legacy ? {} : { HOMEOS_AGENT_TOKEN: token })
    };
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("./server.ts", import.meta.url))], { cwd: scratch, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    let output = ""; child.stdout.on("data", data => { output += data; }); child.stderr.on("data", data => { output += data; });
    const base = `http://127.0.0.1:${port}/api`;
    try {
      let ready = false;
      for (let i = 0; i < 100; i++) {
        if (child.exitCode !== null) break;
        try { if ((await fetch(`${base}/health`)).ok) { ready = true; break; } } catch { /* API starting. */ }
        await delay(50);
      }
      assert.ok(ready, output);
      assert.equal((await fetch(`${base}/internal/modules`)).status, 404);
      assert.equal((await fetch(`${base}/internal/modules`, { headers: { Authorization: "Bearer invalid" } })).status, 404);
      const catalog = await fetch(`${base}/internal/modules`, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(catalog.status, 200);
      if (!legacy) assert.equal((await fetch(`${base}/internal/modules`, { headers: { Authorization: "Bearer fixture-legacy-token" } })).status, 404);
      const payload = Buffer.from(JSON.stringify({ email: "developer@example.com", name: "Developer", exp: Date.now() / 1000 + 3600 })).toString("base64url");
      const cookie = `homeos_session=${payload}.${createHmac("sha256", "fixture-session-secret").update(payload).digest("base64url")}`;
      for (const [endpoint, method] of [
        ["/dev/codex-requests", "GET"], ["/dev/codex-requests", "POST"], ["/dev/deploy", "POST"], ["/dev/push", "POST"],
        ["/internal/codex/claim", "POST"], ["/internal/codex/old-job/finish", "POST"], ["/internal/codex/old-job/retry", "POST"]
      ]) {
        const response = await fetch(`${base}${endpoint}`, { method, headers: { Cookie: cookie, Authorization: `Bearer ${token}` } });
        assert.equal(response.status, 404, `${method} ${endpoint} must be retired`);
      }
      const helper = await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../../../scripts/homeos-action.mjs", import.meta.url)), "modules"], {
        cwd: scratch,
        env: { PATH: process.env.PATH, TMPDIR: scratch, HOMEOS_API_URL: base, ...(legacy ? { CODEX_WORKER_TOKEN: token } : { HOMEOS_AGENT_TOKEN: token }) }
      });
      assert.ok(JSON.parse(helper.stdout).modules.some((module: { id: string }) => module.id === "shopping"));
    } finally {
      if (child.exitCode === null) { const exited = new Promise(resolve => child.once("exit", resolve)); child.kill("SIGKILL"); await exited; }
      await rm(scratch, { recursive: true, force: true });
    }
  });
}
