import express from "express";
import path from "node:path";
import { z } from "zod";
import { getAuthenticatedUser } from "../auth.js";
import { appendExchangeChunk, completeExchangeUpload, createExchangeEntry, deleteExchangeEntry, downloadExchangeFile, ExchangeError, getExchangeUpload, listExchange } from "../fileExchange.js";

export const filesRouter = express.Router();
const owner = (req: express.Request) => getAuthenticatedUser(req)!.email;
const id = z.string().uuid();
const name = z.string().min(1).max(240).refine(value => value.trim().length > 0 && value !== "." && value !== ".." && !/[\/\\\x00-\x1f\x7f]/.test(value) && Buffer.byteLength(value) <= 240, "Invalid file or folder name");
const parentId = id.nullable().default(null);
const safeSize = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

filesRouter.use("/files", (_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
filesRouter.get("/files", (req, res) => res.json(listExchange(owner(req), parentId.parse(req.query.parentId ?? null))));
filesRouter.post("/files/folders", (req, res) => {
  const input = z.object({ name, parentId }).parse(req.body);
  res.status(201).json({ entry: createExchangeEntry(owner(req), { ...input, kind: "folder" }) });
});
filesRouter.post("/files/uploads", (req, res) => {
  const input = z.object({ name, parentId, size: safeSize, lastModified: safeSize }).parse(req.body);
  res.status(201).json({ entry: createExchangeEntry(owner(req), { ...input, kind: "file" }) });
});
filesRouter.get("/files/uploads/:id", (req, res) => res.json({ entry: getExchangeUpload(owner(req), id.parse(req.params.id)) }));
filesRouter.put("/files/uploads/:id", async (req, res) => {
  const offset = z.string().regex(/^\d+$/).transform(Number).pipe(safeSize).parse(req.header("X-Upload-Offset"));
  res.json(await appendExchangeChunk(owner(req), id.parse(req.params.id), offset, req));
});
filesRouter.post("/files/uploads/:id/complete", (req, res) => res.json({ entry: completeExchangeUpload(owner(req), id.parse(req.params.id)) }));
filesRouter.get("/files/:id/download", (req, res, next) => {
  const file = downloadExchangeFile(owner(req), id.parse(req.params.id));
  res.set("X-Content-Type-Options", "nosniff");
  res.download(path.basename(file.path), file.name, {
    root: path.dirname(file.path),
    headers: { "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store", "X-Accel-Buffering": "no" }
  }, error => {
    if (!error || res.headersSent) return;
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as { status?: number }).status === 404) {
      res.status(404).json({ error: "File not found" });
    } else next(error);
  });
});
filesRouter.delete("/files/:id", (req, res) => {
  deleteExchangeEntry(owner(req), id.parse(req.params.id));
  res.status(204).end();
});
filesRouter.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(error);
  if (error instanceof ExchangeError) return res.status(error.status).json({ error: error.message });
  if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") return res.status(507).json({ error: "The server has run out of storage. Delete files before retrying." });
  next(error);
});
