import type { ExchangeEntry, ExchangeListing } from "@homeos/shared";

class TransferError extends Error {
  constructor(message: string, public status = 0) { super(message); }
}
async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new TransferError(body.error ?? `Request failed (${response.status})`, response.status);
  }
  return response.status === 204 ? undefined as T : response.json();
}
function retryable(error: unknown) {
  return !(error instanceof TransferError) || [408, 409, 425, 429, 500, 502, 503, 504].includes(error.status);
}
const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const listExchangeFiles = (parentId: string | null, signal?: AbortSignal) => request<ExchangeListing>(`/api/files${parentId ? `?parentId=${encodeURIComponent(parentId)}` : ""}`, { signal });
export const createExchangeFolder = (name: string, parentId: string | null) => request<{ entry: ExchangeEntry }>("/api/files/folders", json({ name, parentId }));
export const removeExchangeEntry = (id: string) => request<void>(`/api/files/${id}`, { method: "DELETE" });

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}
export async function uploadExchangeFile(file: File, parentId: string | null, chunkSize: number, progress: (offset: number) => void, signal: AbortSignal) {
  const { entry } = await request<{ entry: ExchangeEntry }>("/api/files/uploads", {
    ...json({ name: file.name, size: file.size, lastModified: file.lastModified, parentId }), signal
  });
  let offset = entry.uploadedBytes;
  let failures = 0;
  progress(offset);
  while (offset < file.size) {
    signal.throwIfAborted();
    try {
      const result = await request<{ offset: number }>(`/api/files/uploads/${entry.id}`, {
        method: "PUT", headers: { "Content-Type": "application/octet-stream", "X-Upload-Offset": String(offset) },
        body: file.slice(offset, Math.min(offset + chunkSize, file.size)),
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
      });
      offset = result.offset;
      failures = 0;
      progress(offset);
    } catch (error) {
      signal.throwIfAborted();
      if (!retryable(error)) throw error;
      if (++failures > 5) throw error;
      await delay(Math.min(1000 * 2 ** (failures - 1), 8000), signal);
      // The server may have committed a chunk whose response was lost.
      try {
        const saved = await request<{ entry: ExchangeEntry }>(`/api/files/uploads/${entry.id}`, { signal });
        offset = saved.entry.uploadedBytes;
        progress(offset);
      } catch (recoveryError) {
        signal.throwIfAborted();
        if (!retryable(recoveryError)) throw recoveryError;
      }
    }
  }
  // Completion is idempotent, including when its first response is lost.
  for (let attempt = 0; ; attempt++) {
    try { await request(`/api/files/uploads/${entry.id}/complete`, { method: "POST", signal }); return; }
    catch (error) {
      signal.throwIfAborted();
      if (!retryable(error) || attempt >= 5) throw error;
      await delay(Math.min(1000 * 2 ** attempt, 8000), signal);
    }
  }
}
export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const unit = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** unit).toFixed(1)} ${["B", "KiB", "MiB", "GiB", "TiB"][unit]}`;
}
