import type { ExchangeEntry, ExchangeListing } from "@homeos/shared";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, truncate } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const chunkSize = 512 * 1024;
const secret = "isolated-file-exchange-test-secret";
function cookie(email = "alice@example.com") {
  const payload = Buffer.from(JSON.stringify({ email, name: email, exp: Date.now() / 1000 + 3600 })).toString("base64url");
  return `homeos_session=${payload}.${crypto.createHmac("sha256", secret).update(payload).digest("base64url")}`;
}

test("file exchange streams, resumes, isolates unfinished uploads, and serves large downloads", { timeout: 240_000 }, async t => {
  const testRoot = fileURLToPath(new URL("../../../.release/", import.meta.url));
  await mkdir(testRoot, { recursive: true });
  const scratch = await mkdtemp(path.join(testRoot, "files-test-"));
  const files = path.join(scratch, "files");
  let child: ChildProcess;
  let base = "";
  let output = "";
  async function start() {
    const port = await new Promise<number>((resolve, reject) => {
      const server = net.createServer(); server.on("error", reject);
      server.listen(0, "127.0.0.1", () => { const address = server.address() as net.AddressInfo; server.close(() => resolve(address.port)); });
    });
    child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("./server.ts", import.meta.url))], {
      cwd: scratch,
      env: { PATH: process.env.PATH, TMPDIR: scratch, NODE_ENV: "production", API_HOST: "127.0.0.1", API_PORT: String(port), DATABASE_PATH: path.join(scratch, "test.db"), UPLOADS_PATH: path.join(scratch, "uploads"), FILE_EXCHANGE_PATH: files, AUTH_SESSION_SECRET: secret },
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout?.on("data", data => { output += data; }); child.stderr?.on("data", data => { output += data; });
    base = `http://127.0.0.1:${port}/api/files`;
    for (let i = 0; i < 150; i++) {
      if (child.exitCode !== null) throw new Error(output);
      try { if ((await fetch(base, { headers: { Cookie: cookie() } })).ok) return; } catch { /* Starting. */ }
      await delay(50);
    }
    throw new Error(`API did not start: ${output}`);
  }
  async function stop() {
    if (child && child.exitCode === null) {
      const stopped = new Promise(resolve => child.once("exit", resolve)); child.kill("SIGKILL"); await stopped;
    }
  }
  const request = (suffix = "", options: RequestInit = {}, user = "alice@example.com") => fetch(`${base}${suffix}`, { ...options, headers: { Cookie: cookie(user), ...options.headers } });
  const post = (suffix: string, body: unknown) => request(suffix, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  async function upload(name: string, size: number, parentId: string | null = null) {
    const result = await post("/uploads", { name, size, parentId, lastModified: 1234 });
    assert.equal(result.status, 201, await result.clone().text());
    return (await result.json() as { entry: ExchangeEntry }).entry;
  }
  const append = (id: string, offset: number, body: Buffer) => request(`/uploads/${id}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream", "X-Upload-Offset": String(offset) }, body });
  try {
    await start();
    await t.test("requires sign-in for every file operation", async () => {
      for (const [suffix, method] of [["", "GET"], ["/folders", "POST"], ["/uploads", "POST"], ["/uploads/not-an-id", "PUT"], ["/not-an-id/download", "GET"], ["/not-an-id", "DELETE"]]) {
        assert.equal((await fetch(`${base}${suffix}`, { method })).status, 401);
      }
    });
    await t.test("validates names, size, parent folders, capacity, and duplicate names", async () => {
      for (const name of ["../escape", "..", "a/b", "a\\b", "   ", "a\u0000b"]) assert.equal((await post("/folders", { name })).status, 400);
      assert.equal((await post("/uploads", { name: "bad", size: -1, lastModified: 0 })).status, 400);
      assert.equal((await post("/uploads", { name: "too-big", size: Number.MAX_SAFE_INTEGER, lastModified: 0 })).status, 507);
      assert.equal((await post("/folders", { name: "missing parent", parentId: crypto.randomUUID() })).status, 404);
      const first = await post("/folders", { name: "same name" }); assert.equal(first.status, 201);
      assert.equal((await post("/folders", { name: "same name" })).status, 409);
      await request(`/${(await first.json() as { entry: ExchangeEntry }).entry.id}`, { method: "DELETE" });
    });
    await t.test("nested folders, exact bytes, chunk retries, ranges, and shared completed files", async () => {
      const folder = (await (await post("/folders", { name: "Exchange" })).json() as { entry: ExchangeEntry }).entry;
      const nested = (await (await post("/folders", { name: "Nested", parentId: folder.id })).json() as { entry: ExchangeEntry }).entry;
      const listing = await (await request(`?parentId=${nested.id}`)).json() as ExchangeListing;
      assert.deepEqual(listing.breadcrumbs.map((entry: { name: string }) => entry.name), ["Exchange", "Nested"]);
      assert.equal(listing.chunkSize, chunkSize); assert.ok(listing.storage.freeBytes > 1024 ** 3);
      const bytes = crypto.randomBytes(chunkSize * 2 + 39);
      const entry = await upload("résumé archive.html", bytes.length, nested.id);
      assert.equal((await request(`/uploads/${entry.id}`, {}, "bob@example.com")).status, 404);
      assert.equal((await request(`/${entry.id}/download`)).status, 404);
      assert.equal((await request(`/uploads/${entry.id}/complete`, { method: "POST" })).status, 409);
      assert.equal((await append(entry.id, 0, bytes.subarray(0, chunkSize + 1))).status, 413);
      assert.equal((await append(entry.id, 0, bytes.subarray(0, chunkSize))).status, 200);
      assert.equal((await append(entry.id, 0, bytes.subarray(0, chunkSize))).status, 409);
      assert.equal((await upload("résumé archive.html", bytes.length, nested.id)).uploadedBytes, chunkSize);
      assert.equal((await post("/uploads", { name: "résumé archive.html", size: bytes.length, parentId: nested.id, lastModified: 9999 })).status, 409);
      await append(entry.id, chunkSize, bytes.subarray(chunkSize, 2 * chunkSize));
      await append(entry.id, 2 * chunkSize, bytes.subarray(2 * chunkSize));
      assert.equal((await request(`/uploads/${entry.id}/complete`, { method: "POST" })).status, 200);
      assert.equal((await request(`/uploads/${entry.id}/complete`, { method: "POST" })).status, 200);
      const response = await request(`/${entry.id}/download`, {}, "bob@example.com");
      assert.equal(response.status, 200); assert.equal(response.headers.get("content-length"), String(bytes.length));
      assert.match(response.headers.get("content-disposition")!, /^attachment;/);
      assert.match(response.headers.get("cache-control")!, /no-store/);
      assert.equal(response.headers.get("content-type"), "application/octet-stream");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
      const range = await request(`/${entry.id}/download`, { headers: { Range: "bytes=19-61" } });
      assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(19, 62));
      assert.equal((await request(`/${folder.id}`, { method: "DELETE" })).status, 204);
      assert.equal((await request(`/${entry.id}/download`)).status, 404);
      await assert.rejects(stat(path.join(files, entry.id)));
    });
    await t.test("aborted chunks roll back and active uploads block deletion", async () => {
      const entry = await upload("interrupted.bin", chunkSize * 2);
      await append(entry.id, 0, Buffer.alloc(chunkSize, 7));
      const req = http.request(`${base}/uploads/${entry.id}`, { method: "PUT", headers: { Cookie: cookie(), "Content-Type": "application/octet-stream", "X-Upload-Offset": chunkSize, "Content-Length": chunkSize } });
      req.on("error", () => undefined); req.flushHeaders(); req.write(Buffer.alloc(4096, 9));
      for (let i = 0; i < 100 && (await stat(path.join(files, entry.id))).size === chunkSize; i++) await delay(10);
      assert.ok((await stat(path.join(files, entry.id))).size > chunkSize);
      assert.equal((await request(`/${entry.id}`, { method: "DELETE" })).status, 409);
      req.destroy();
      for (let i = 0; i < 100 && (await stat(path.join(files, entry.id))).size !== chunkSize; i++) await delay(10);
      assert.equal((await stat(path.join(files, entry.id))).size, chunkSize);
      assert.deepEqual(await readFile(path.join(files, entry.id)), Buffer.alloc(chunkSize, 7));
      // Truncation becomes visible before fsync/close releases the active-write lock.
      let deleted = await request(`/${entry.id}`, { method: "DELETE" });
      for (let i = 0; i < 100 && deleted.status === 409; i++) {
        await delay(10); deleted = await request(`/${entry.id}`, { method: "DELETE" });
      }
      assert.equal(deleted.status, 204);
    });
    await t.test("uploads and folder metadata survive API restart, including empty files", async () => {
      const entry = await upload("restart.bin", 10);
      await append(entry.id, 0, Buffer.from("first"));
      await stop(); await start();
      assert.equal((await upload("restart.bin", 10)).uploadedBytes, 5);
      await append(entry.id, 5, Buffer.from(" last"));
      await request(`/uploads/${entry.id}/complete`, { method: "POST" });
      assert.equal(await (await request(`/${entry.id}/download`)).text(), "first last");
      await request(`/${entry.id}`, { method: "DELETE" });
      const empty = await upload("empty.txt", 0);
      assert.equal((await request(`/uploads/${empty.id}/complete`, { method: "POST" })).status, 200);
      assert.equal((await request(`/${empty.id}/download`)).headers.get("content-length"), "0");
      await request(`/${empty.id}`, { method: "DELETE" });
    });
    await t.test("supports offsets and range downloads past 4 GiB using a sparse fixture", async () => {
      const size = 5 * 1024 ** 3 + 13;
      const entry = await upload("large.bin", size);
      // Exercises real 64-bit offsets and HTTP lengths without allocating 5 GiB.
      await truncate(path.join(files, entry.id), size - 13);
      const suffix = Buffer.from("last 13 bytes"); assert.equal(suffix.length, 13);
      assert.equal((await append(entry.id, size - 13, suffix)).status, 200);
      assert.equal((await request(`/uploads/${entry.id}/complete`, { method: "POST" })).status, 200);
      const response = await request(`/${entry.id}/download`, { headers: { Range: `bytes=${size - 13}-` } });
      assert.equal(response.headers.get("content-range"), `bytes ${size - 13}-${size - 1}/${size}`);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), suffix);
      await request(`/${entry.id}`, { method: "DELETE" });
    });
    await t.test("streams a real 1 GiB upload with bounded API memory", { skip: process.env.HOMEOS_TEST_LARGE_FILES !== "1" }, async () => {
      const size = 1024 ** 3 + 11;
      const entry = await upload("one-gib.bin", size);
      const block = Buffer.alloc(chunkSize, 42);
      let peakRss = 0;
      for (let offset = 0; offset < size; offset += chunkSize) {
        const response = await append(entry.id, offset, block.subarray(0, Math.min(chunkSize, size - offset)));
        assert.equal(response.status, 200, await response.text());
        if (offset % (64 * 1024 ** 2) === 0) {
          const status = await readFile(`/proc/${child.pid}/status`, "utf8");
          peakRss = Math.max(peakRss, Number(status.match(/VmRSS:\s+(\d+)/)?.[1] ?? 0) * 1024);
        }
      }
      assert.ok(peakRss > 0 && peakRss < 256 * 1024 ** 2, `Peak API RSS was ${peakRss} bytes`);
      assert.equal((await request(`/uploads/${entry.id}/complete`, { method: "POST" })).status, 200);
      const response = await request(`/${entry.id}/download`);
      assert.equal(response.headers.get("content-length"), String(size));
      let downloaded = 0;
      for await (const block of response.body!) { downloaded += block.length; assert.ok(block.every((byte: number) => byte === 42)); }
      assert.equal(downloaded, size);
      t.diagnostic(`1 GiB round trip passed; peak API RSS ${(peakRss / 1024 ** 2).toFixed(1)} MiB`);
      await request(`/${entry.id}`, { method: "DELETE" });
    });
  } finally { await stop(); await rm(scratch, { recursive: true, force: true }); }
});
