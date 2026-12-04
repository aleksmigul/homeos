import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Plus, RefreshCw, SquareTerminal, Trash2, Send, Loader2, Maximize2, Minimize2, Keyboard } from "lucide-react";
import type { Terminal } from "@xterm/xterm";
import { listCodexTerminalSessions, createCodexTerminalSession, endCodexTerminalSession, type CodexTerminalSession } from "./api";
import "@xterm/xterm/css/xterm.css";

const selectionKey = "homeos-codex-terminal-session";
export function CodexTerminalModule() {
  const [sessions, setSessions] = useState<CodexTerminalSession[]>([]);
  const [selected, setSelected] = useState(() => localStorage.getItem(selectionKey) ?? "");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [connection, setConnection] = useState("Disconnected");
  const [retry, setRetry] = useState(0);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(() => window.visualViewport?.height ?? window.innerHeight);
  const [view, setView] = useState({ browsing: false, position: 0 });
  const host = useRef<HTMLDivElement>(null);
  const socket = useRef<WebSocket | null>(null);
  const terminal = useRef<Terminal | null>(null);
  const scroll = useRef<(lines: number) => void>(() => {});
  const returnLive = useRef<() => void>(() => {});
  const submitTimer = useRef<number | undefined>(undefined);
  const current = sessions.find(session => session.id === selected);
  const connected = connection === "Connected" && !!selected;

  async function refresh() {
    try {
      const { sessions: items } = await listCodexTerminalSessions();
      setSessions(items);
      setSelected(value => items.some(item => item.id === value) ? value : items[0]?.id ?? "");
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load sessions"); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (selected) localStorage.setItem(selectionKey, selected);
    else localStorage.removeItem(selectionKey);
  }, [selected]);
  useEffect(() => {
    const resize = () => setViewportHeight(window.visualViewport?.height ?? window.innerHeight);
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", resize);
    };
  }, []);

  useEffect(() => {
    setView({ browsing: false, position: 0 });
    setSending(false);
    if (!selected || !host.current) { setConnection("Disconnected"); return; }
    let disposed = false;
    let cleanup = () => {};
    setConnection("Connecting…");
    void Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]).then(([{ Terminal }, { FitAddon }]) => {
      if (disposed || !host.current) return;
      const element = host.current;
      const term = new Terminal({
        cursorBlink: true, fontSize: 14, lineHeight: 1.2, scrollback: 20000,
        fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
        theme: { background: "#101923", foreground: "#dce6f1", cursor: "#8ab9eb", selectionBackground: "#31577b" },
        allowProposedApi: false, screenReaderMode: true, disableStdin: true
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(element);
      fit.fit();
      terminal.current = term;
      const endpoint = new URL(`/api/dev/terminal/sessions/${selected}/socket`, window.location.href);
      endpoint.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(endpoint);
      ws.binaryType = "arraybuffer";
      socket.current = ws;
      const send = (message: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
      const size = () => {
        fit.fit();
        send({ type: "resize", cols: Math.max(20, Math.min(400, term.cols)), rows: Math.max(5, Math.min(200, term.rows)) });
      };
      // tmux renders an alternate screen. Its history must be scrolled on the server;
      // xterm's default wheel behavior would send arrow keys to the running CLI.
      let pendingLines = 0;
      let scrollTimer: number | undefined;
      const flushScroll = () => {
        window.clearTimeout(scrollTimer); scrollTimer = undefined;
        if (pendingLines) send({ type: "scroll", lines: pendingLines });
        pendingLines = 0;
      };
      const scrollLines = (lines: number) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        pendingLines = Math.max(-20000, Math.min(20000, pendingLines + lines));
        if (scrollTimer === undefined) scrollTimer = window.setTimeout(flushScroll, 40);
      };
      scroll.current = scrollLines;
      const showLive = () => {
        window.clearTimeout(scrollTimer); scrollTimer = undefined; pendingLines = 0;
        send({ type: "live" }); term.scrollToBottom();
      };
      returnLive.current = showLive;
      term.attachCustomWheelEventHandler(event => {
        if (event.ctrlKey) return false; // Preserve browser pinch-to-zoom.
        event.preventDefault();
        const pixels = event.deltaY * (event.deltaMode === 1 ? 17 : event.deltaMode === 2 ? element.clientHeight : 1);
        if (pixels) scrollLines(Math.sign(pixels) * Math.max(1, Math.round(Math.abs(pixels) / 17)));
        return false;
      });
      term.attachCustomKeyEventHandler(event => {
        if (event.shiftKey && ["PageUp", "PageDown", "End"].includes(event.key)) {
          if (event.type === "keydown") {
            event.preventDefault();
            if (event.key === "End") showLive();
            else scrollLines((event.key === "PageUp" ? -1 : 1) * Math.max(1, term.rows - 2));
          }
          return false;
        }
        return true;
      });
      let touchY: number | null = null;
      const touchStart = (event: TouchEvent) => {
        event.stopPropagation();
        touchY = event.touches.length === 1 ? event.touches[0].clientY : null;
      };
      const touchMove = (event: TouchEvent) => {
        if (touchY === null || event.touches.length !== 1) return;
        event.preventDefault(); event.stopPropagation();
        const next = event.touches[0].clientY;
        const lines = Math.trunc((touchY - next) / 17);
        if (lines) { scrollLines(lines); touchY -= lines * 17; }
      };
      const touchEnd = () => { touchY = null; };
      element.addEventListener("touchstart", touchStart, { capture: true });
      element.addEventListener("touchmove", touchMove, { passive: false, capture: true });
      element.addEventListener("touchend", touchEnd, { capture: true });
      element.addEventListener("touchcancel", touchEnd, { capture: true });
      ws.onopen = () => {
        if (disposed) return;
        setConnection("Connected"); term.options.disableStdin = false;
        size(); showLive();
      };
      ws.onmessage = event => {
        if (disposed) return;
        if (event.data instanceof ArrayBuffer) term.write(new Uint8Array(event.data));
        else {
          try {
            const state = JSON.parse(event.data);
            if (state.type === "viewport") { setView({ browsing: !!state.browsing, position: state.position ?? 0 }); return; }
          } catch { /* Older bridges and test peers may send terminal text frames. */ }
          term.write(event.data);
        }
      };
      ws.onclose = event => {
        if (disposed) return;
        term.options.disableStdin = true;
        window.clearTimeout(submitTimer.current); setSending(false);
        setConnection("Disconnected");
        if (event.code !== 1000) setError("Connection lost. Reconnect to the same session to continue.");
        void refresh();
      };
      ws.onerror = () => { if (!disposed) setError("Could not connect to the terminal. Reconnect or check the bridge service."); };
      const input = term.onData(data => { flushScroll(); send({ type: "input", data }); });
      const binary = term.onBinary(data => { flushScroll(); send({ type: "input", data }); });
      const observer = new ResizeObserver(size);
      observer.observe(element);
      cleanup = () => {
        observer.disconnect(); input.dispose(); binary.dispose();
        window.clearTimeout(scrollTimer); window.clearTimeout(submitTimer.current);
        scroll.current = () => {}; returnLive.current = () => {};
        element.removeEventListener("touchstart", touchStart, true);
        element.removeEventListener("touchmove", touchMove, true);
        element.removeEventListener("touchend", touchEnd, true);
        element.removeEventListener("touchcancel", touchEnd, true);
        ws.onclose = null; ws.onerror = null; ws.onopen = null; ws.onmessage = null;
        ws.close(); term.dispose();
        if (socket.current === ws) socket.current = null;
        if (terminal.current === term) terminal.current = null;
      };
    }).catch(() => { if (!disposed) { setConnection("Disconnected"); setError("Could not load the terminal. Refresh to retry."); } });
    return () => { disposed = true; cleanup(); };
  }, [selected, retry]);

  async function create() {
    setBusy(true); setError("");
    try {
      const { session } = await createCodexTerminalSession();
      setSessions(items => [session, ...items]);
      setSelected(session.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not start session"); }
    finally { setBusy(false); }
  }
  async function end() {
    if (!current || !window.confirm("End this Codex session? Any running work in this terminal will stop.")) return;
    setBusy(true); setError("");
    try { await endCodexTerminalSession(current.id); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not end session"); }
    finally { setBusy(false); }
  }
  function live() {
    returnLive.current();
  }
  function key(data: string) {
    live();
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify({ type: "input", data }));
  }
  function sendPrompt(event: FormEvent) {
    event.preventDefault();
    const ws = socket.current, term = terminal.current, message = draft;
    if (!message.trim() || !connected || sending || !ws || !term) return;
    live();
    setSending(true);
    term.paste(message);
    // Codex distinguishes a paste burst from Enter. Sending both in the same
    // browser task can insert a newline instead of submitting the reply.
    submitTimer.current = window.setTimeout(() => {
      if (socket.current === ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data: "\r" }));
        setDraft(value => value === message ? "" : value);
      }
      setSending(false);
    }, 150);
  }

  return <section className={`workspace codex-terminal-workspace${expanded ? " codex-terminal-expanded" : ""}${selected && viewportHeight < 600 ? " codex-terminal-compact" : ""}`} style={{ "--terminal-viewport-height": `${viewportHeight}px` } as CSSProperties}>
    <header className="topbar codex-terminal-topbar">
      <div><p className="eyebrow">Interactive developer tools</p><h1>Codex Terminal</h1></div>
      <div className="codex-terminal-actions">
        <button className="terminal-icon" type="button" aria-label={expanded ? "Exit expanded terminal" : "Expand terminal"} title={expanded ? "Exit expanded terminal" : "Expand terminal"} onClick={() => setExpanded(value => !value)}>{expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>
        <button className="secondary-button add-action" type="button" aria-label="New session" title="New Codex session" disabled={busy || loading} onClick={() => void create()}>{busy ? <Loader2 className="spin" size={17} /> : <Plus size={17} />}<span>New session</span></button>
      </div>
    </header>
    <div className="codex-terminal-layout">
      <div className="codex-session-bar">
        <label>Session<select aria-label="Codex session" value={selected} disabled={!sessions.length || busy} onChange={event => { setSelected(event.target.value); setDraft(""); }}>
          {!sessions.length && <option value="">No sessions</option>}
          {sessions.map(item => <option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString()} · {item.id.slice(3, 9)}{item.ended ? " · Ended" : ""}</option>)}
        </select></label>
        <span className={`codex-connection ${connection === "Connected" ? "connected" : ""}`} role="status">{current ? current.ended ? "Ended" : connection : loading ? "Loading…" : "No active session"}</span>
        <button className="terminal-icon" type="button" aria-label="Reconnect session" title="Reconnect to this session" disabled={!selected || busy} onClick={() => { setError(""); setRetry(value => value + 1); }}><RefreshCw size={17} /></button>
        <button className="terminal-icon" type="button" aria-label="End session" title="End this session" disabled={!selected || busy} onClick={() => void end()}><Trash2 size={17} /></button>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="codex-terminal-scroll-controls" aria-label="Terminal history">
        <span aria-live="polite">{view.browsing ? `History · ${view.position} lines above live` : "Live terminal"}</span>
        <button type="button" disabled={!connected} onClick={() => scroll.current(-Math.max(1, (terminal.current?.rows ?? 20) - 2))} aria-label="Scroll terminal up">Page up</button>
        <button type="button" disabled={!connected || !view.browsing} onClick={() => scroll.current(Math.max(1, (terminal.current?.rows ?? 20) - 2))} aria-label="Scroll terminal down">Page down</button>
        <button type="button" disabled={!connected} onClick={live}>Back to live</button>
      </div>
      <div className="codex-terminal-frame">
        <div className="codex-terminal-host" ref={host} aria-label="Interactive Codex terminal" />
        {!selected && <div className="codex-terminal-empty"><SquareTerminal size={36} /><h2>{loading ? "Loading sessions…" : "Start a Codex session"}</h2><p>Use the real Codex CLI with live output, approvals and slash commands.</p></div>}
      </div>
      <div className="codex-terminal-keys" aria-label="Terminal keys">
        {[['Esc', '\x1b'], ['Tab', '\t'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'], ['Space', ' '], ['Enter', '\r'], ['Ctrl+C', '\x03']].map(([label, value]) => <button key={label} type="button" disabled={!connected || sending} onPointerDown={event => event.preventDefault()} onClick={() => key(value)}>{label}</button>)}
        <button type="button" disabled={!connected} onClick={() => { live(); terminal.current?.focus(); }}><Keyboard size={14} />Keyboard</button>
      </div>
      {selected && <form className="codex-terminal-composer" onSubmit={sendPrompt}>
        <label htmlFor="terminal-prompt">Message to this session</label>
        <textarea id="terminal-prompt" value={draft} onChange={event => setDraft(event.target.value)} placeholder="Type a message or reply to a question…" aria-describedby="terminal-input-help" onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
        <button className="primary-button" type="submit" disabled={!connected || !draft.trim() || sending} onPointerDown={event => event.preventDefault()}>{sending ? <Loader2 className="spin" size={16} /> : <Send size={16} />}Send</button>
      </form>}
      <p className="codex-session-help" id="terminal-input-help">Scroll or swipe to read history. For questions, use ↑ ↓ to choose, ← → or Tab to move, and Enter to confirm. Type written replies above.</p>
    </div>
  </section>;
}
