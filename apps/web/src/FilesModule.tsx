import { ChevronRight, Download, File, Folder, FolderPlus, HardDrive, Loader2, Pause, Play, RefreshCw, Trash2, Upload, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { ExchangeEntry, ExchangeListing } from "@homeos/shared";
import { createExchangeFolder, formatFileSize, listExchangeFiles, removeExchangeEntry, uploadExchangeFile } from "./fileExchange";
import { currentNavigation, pushNavigation } from "./navigation";

type Transfer = { id: string; file: globalThis.File; parentId: string | null; destination: string; state: "queued" | "uploading" | "paused" | "done" | "failed"; uploaded: number; error?: string };
const message = (error: unknown) => error instanceof Error ? error.message : "The file operation failed. Try again.";
export function FilesModule() {
  const [folderId, setFolderId] = useState<string | null>(() => currentNavigation().fileFolderId ?? null);
  const [listing, setListing] = useState<ExchangeListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [newFolder, setNewFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const resumeEntry = useRef<ExchangeEntry | null>(null);
  const active = useRef<{ id: string; controller: AbortController } | null>(null);
  const requestNumber = useRef(0);
  const latestFolder = useRef(folderId);
  latestFolder.current = folderId;

  async function refresh() {
    const number = ++requestNumber.current;
    try {
      const result = await listExchangeFiles(latestFolder.current);
      if (number === requestNumber.current) { setListing(result); setError(""); }
    } catch (cause) { if (number === requestNumber.current) setError(message(cause)); }
    finally { if (number === requestNumber.current) setLoading(false); }
  }
  useEffect(() => { setLoading(true); setListing(null); setNewFolder(false); void refresh(); }, [folderId]);
  useEffect(() => {
    const pop = () => setFolderId(currentNavigation().fileFolderId ?? null);
    window.addEventListener("popstate", pop);
    return () => { window.removeEventListener("popstate", pop); active.current?.controller.abort(); requestNumber.current++; };
  }, []);
  useEffect(() => {
    if (active.current) return;
    const next = transfers.find(item => item.state === "queued");
    if (!next) return;
    const controller = new AbortController();
    active.current = { id: next.id, controller };
    const update = (patch: Partial<Transfer>) => setTransfers(items => items.map(item => item.id === next.id ? { ...item, ...patch } : item));
    update({ state: "uploading", error: undefined });
    void uploadExchangeFile(next.file, next.parentId, listing?.chunkSize ?? 512 * 1024,
      uploaded => update({ uploaded }), controller.signal)
      .then(() => { update({ state: "done", uploaded: next.file.size }); setNotice(`Uploaded “${next.file.name}”.`); })
      .catch(cause => update({ state: controller.signal.aborted ? "paused" : "failed", error: controller.signal.aborted ? undefined : message(cause) }))
      .finally(() => { active.current = null; setTransfers(items => [...items]); void refresh(); });
  }, [transfers]);
  useEffect(() => {
    if (!transfers.some(item => item.state === "uploading" || item.state === "queued")) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [transfers]);

  function openFolder(id: string | null) {
    pushNavigation({ module: "files", fileFolderId: id ?? undefined });
    setFolderId(id); setNotice("");
  }
  function enqueue(files: globalThis.File[]) {
    if (!listing) return;
    setError(""); setNotice("");
    const expected = resumeEntry.current;
    resumeEntry.current = null;
    if (expected && (files.length !== 1 || files[0].name !== expected.name || files[0].size !== expected.size || files[0].lastModified !== expected.lastModified)) {
      setError(`Select the original, unchanged “${expected.name}” to resume.`); return;
    }
    const destination = listing.breadcrumbs.at(-1)?.name ?? "All files";
    setTransfers(items => {
      const updated = [...items];
      const added: Transfer[] = [];
      for (const file of files) {
        const matches = (item: Transfer) => item.parentId === folderId && item.file.name === file.name && item.state !== "done";
        const existing = updated.findIndex(matches);
        if (existing >= 0) {
          if (["paused", "failed"].includes(updated[existing].state)) updated[existing] = { ...updated[existing], file, state: "queued", error: undefined };
          continue;
        }
        if (added.some(matches)) continue;
        added.push({ id: crypto.randomUUID(), file, parentId: folderId, destination, state: "queued", uploaded: 0 });
      }
      return [...updated, ...added];
    });
  }
  function pickFiles(entry?: ExchangeEntry) { resumeEntry.current = entry ?? null; if (input.current) { input.current.multiple = !entry; input.current.click(); } }
  async function addFolder(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try { await createExchangeFolder(folderName.trim(), folderId); setNewFolder(false); setFolderName(""); await refresh(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  async function remove(entry: ExchangeEntry) {
    if (!window.confirm(entry.kind === "folder" ? `Delete “${entry.name}” and everything inside it? This cannot be undone.` : `Delete “${entry.name}”? This cannot be undone.`)) return;
    setBusy(true); setError("");
    try {
      await removeExchangeEntry(entry.id);
      setTransfers(items => items.filter(item => !(item.file.name === entry.name && item.parentId === folderId)));
      await refresh(); setNotice(`Deleted “${entry.name}”.`);
    } catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  function pause(item: Transfer) {
    if (active.current?.id === item.id) active.current.controller.abort();
    setTransfers(items => items.map(value => value.id === item.id ? { ...value, state: "paused" } : value));
  }
  const uploading = transfers.filter(item => item.state !== "done");
  return <section className="workspace files-workspace">
    <header className="topbar files-topbar"><div><p className="eyebrow">File exchange</p><h1>Files</h1></div><div className="topbar-actions">
      <button className="secondary-button" type="button" disabled={loading || busy || !listing} onClick={() => { setNewFolder(value => !value); setFolderName(""); }}><FolderPlus size={18} /><span>New folder</span></button>
      <button className="primary-button" type="button" disabled={loading || !listing} onClick={() => pickFiles()}><Upload size={18} /><span>Upload files</span></button>
    </div></header>
    <input ref={input} type="file" multiple hidden aria-label="Choose files to upload" onChange={event => { enqueue(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
    <div className="files-content">
      {listing ? <section className="files-storage" aria-label="VPS storage"><HardDrive size={22} /><div><strong>{formatFileSize(listing.storage.freeBytes)} free</strong><span>of {formatFileSize(listing.storage.totalBytes)} on the VPS · 1 GiB kept free for HomeOS</span></div><progress aria-label="Server storage used" value={listing.storage.totalBytes - listing.storage.freeBytes} max={listing.storage.totalBytes} /></section> : null}
      {error ? <div className="files-error" role="alert"><span>{error}</span><button type="button" onClick={() => void refresh()}>Retry</button></div> : null}
      {notice ? <p className="files-notice" role="status">{notice}</p> : null}
      {newFolder ? <form className="files-new-folder" onSubmit={event => void addFolder(event)}><label htmlFor="exchange-folder-name">Folder name</label><input id="exchange-folder-name" autoFocus required maxLength={240} value={folderName} onChange={event => setFolderName(event.target.value)} onKeyDown={event => { if (event.key === "Escape") setNewFolder(false); }} /><button className="primary-button" disabled={busy || !folderName.trim()}>Create folder</button><button className="secondary-button" type="button" onClick={() => setNewFolder(false)}>Cancel</button></form> : null}
      {uploading.length ? <section className="files-transfers" aria-label="Uploads"><h2>Uploads</h2>{uploading.map(item => <article className="files-transfer" key={item.id}><div className="files-transfer-head"><strong>{item.file.name}</strong><span>{item.state === "uploading" ? "Uploading" : item.state === "queued" ? "Waiting" : item.state === "paused" ? "Paused" : "Upload failed"}</span></div><progress aria-label={`Upload progress for ${item.file.name}`} max={Math.max(1, item.file.size)} value={item.uploaded} /><div className="files-transfer-foot"><span>{formatFileSize(item.uploaded)} / {formatFileSize(item.file.size)} · {item.destination}</span>{item.state === "uploading" || item.state === "queued" ? <button type="button" onClick={() => pause(item)}><Pause size={15} />Pause</button> : <><button type="button" onClick={() => setTransfers(items => items.map(value => value.id === item.id ? { ...value, state: "queued", error: undefined } : value))}><Play size={15} />Resume</button><button type="button" aria-label={`Dismiss ${item.file.name}`} onClick={() => setTransfers(items => items.filter(value => value.id !== item.id))}><X size={15} /></button></>}</div>{item.error ? <p role="alert">{item.error}</p> : null}</article>)}<p className="files-hint">Keep this page open during transfers. After leaving, select the same file again to resume.</p></section> : null}
      <nav className="files-breadcrumbs" aria-label="Folder path"><button type="button" onClick={() => openFolder(null)} disabled={!folderId}>All files</button>{listing?.breadcrumbs.map(crumb => <span key={crumb.id}><ChevronRight size={15} /><button type="button" disabled={crumb.id === folderId} onClick={() => openFolder(crumb.id)}>{crumb.name}</button></span>)}<button className="files-refresh" type="button" aria-label="Refresh files" disabled={loading} onClick={() => void refresh()}><RefreshCw size={17} /></button></nav>
      <div className={`files-dropzone${dragging ? " dragging" : ""}`} onDragOver={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); enqueue(Array.from(event.dataTransfer.files)); }}>
        {loading ? <div className="files-empty" role="status"><Loader2 className="spin" size={28} /><p>Loading files…</p></div> : listing && listing.entries.length ? <><div className="files-table-head"><span>Name</span><span>Size</span><span>Added</span><span /></div>{listing.entries.map(entry => {
          const transferring = transfers.some(item => item.parentId === entry.parentId && item.file.name === entry.name && (item.state === "uploading" || item.state === "queued"));
          return <article className="files-row" key={entry.id}><div className="files-name"><span className={`files-icon ${entry.kind}`}>{entry.kind === "folder" ? <Folder size={22} /> : <File size={21} />}</span><div>{entry.kind === "folder" ? <button type="button" onClick={() => openFolder(entry.id)}>{entry.name}</button> : entry.complete ? <a href={`/api/files/${entry.id}/download`} download>{entry.name}</a> : <strong>{entry.name}</strong>}{!entry.complete ? <small>Interrupted upload · {formatFileSize(entry.uploadedBytes)} saved</small> : null}</div></div><span className="files-size">{entry.kind === "folder" ? "—" : formatFileSize(entry.size)}</span><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</time><div className="files-row-actions">{entry.kind === "file" ? entry.complete ? <a href={`/api/files/${entry.id}/download`} download aria-label={`Download ${entry.name}`} title="Download"><Download size={18} /></a> : <button type="button" disabled={transferring} onClick={() => pickFiles(entry)} aria-label={`Resume ${entry.name}`} title="Select original file to resume"><Play size={18} /></button> : null}<button type="button" disabled={busy || transferring} className="files-delete" aria-label={`Delete ${entry.name}`} title="Delete" onClick={() => void remove(entry)}><Trash2 size={18} /></button></div></article>;
        })}</> : listing ? <div className="files-empty"><div className="files-empty-icon"><Upload size={30} /></div><h2>{folderId ? "This folder is empty" : "Your files, within reach"}</h2><p>Drop files here or choose them from your device.<br />Big archives, videos, documents — all welcome.</p><button className="secondary-button" type="button" onClick={() => pickFiles()}>Choose files</button></div> : <div className="files-empty"><HardDrive size={30} /><p>Files could not be loaded.</p></div>}
      </div>
      <p className="files-hint">Shared with signed-in HomeOS accounts. Large files welcome; available server space is the limit.</p>
    </div>
  </section>;
}
