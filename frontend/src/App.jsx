import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, I, nice } from "./lib.jsx";
import Overview from "./Overview.jsx";
import Letters from "./Letters.jsx";
import TryIt from "./TryIt.jsx";
import Rules from "./Rules.jsx";

const TABS = [["overview", "Overview"], ["letters", "Letters"], ["try", "Try it yourself"], ["rules", "Rules & config"]];

function RunBar({ status }) {
  const running = ["running", "starting"].includes(status?.state);
  if (!running && status?.state !== "error") return null;
  const done = status.done || 0;
  const total = status.total || 12;
  return (
    <div className="runbar fade-in">
      <div className="runbar-inner">
        {status.state === "error" ? (
          <span style={{ color: "var(--bad)" }}><I.alert size={14} /> Run failed: {status.error}</span>
        ) : (
          <>
            <span className="strong"><span className="dot ok pulse" /> Processing {status.current || "..."}</span>
            <span className="muted small">{done} of {total} letters &middot; each one: tokenize &rarr; safety check &rarr; agent &rarr; policy &rarr; work queue</span>
            <div className="progress"><i style={{ width: `${Math.max(3, (100 * done) / total)}%` }} /></div>
            <span style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              {(status.finished || []).slice(-4).map((f) => (
                <span key={f.document_id} className={`badge ${f.human_review ? "b-warn" : "b-ok"}`} title={`${nice(f.category)} -> ${nice(f.action)}`}>{f.document_id}</span>
              ))}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState(() => (location.hash.slice(1) || "overview"));
  const [summary, setSummary] = useState(null);
  const [runStatus, setRunStatus] = useState({ state: "idle" });
  const [uploads, setUploads] = useState([]);
  const [selected, setSelected] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);
  const [loadErr, setLoadErr] = useState(null);
  const pollRef = useRef(null);

  const toast = useCallback((m) => { setToastMsg(m); setTimeout(() => setToastMsg(null), 4500); }, []);
  const goto = useCallback((t) => { setTab(t); history.replaceState(null, "", `#${t}`); window.scrollTo({ top: 0 }); }, []);
  const openLetter = useCallback((key) => { setSelected(key); goto("letters"); }, [goto]);

  const loadSummary = useCallback(() => api("/api/summary").then((s) => { setSummary(s); setLoadErr(null); }).catch((e) => setLoadErr(e.message)), []);
  const refreshUploads = useCallback(async () => {
    const u = await api("/api/uploads");
    setUploads(u);
    if (u.some((x) => x.status === "queued" || x.status === "processing")) setTimeout(refreshUploads, 1500);
  }, []);

  const pollRun = useCallback(async () => {
    clearTimeout(pollRef.current);
    const s = await api("/api/run/status").catch(() => null);
    if (!s) return;
    setRunStatus((prev) => {
      if (["running", "starting"].includes(prev.state) && s.state === "done") {
        loadSummary();
        toast(`Run finished in ${s.seconds}s - scorecard updated.`);
      }
      return s;
    });
    if (["running", "starting"].includes(s.state)) pollRef.current = setTimeout(pollRun, 1500);
  }, [loadSummary, toast]);

  const onRun = useCallback(async () => {
    try {
      await api("/api/run", { method: "POST" });
      setRunStatus({ state: "starting" });
      toast("Batch started - all 12 letters will be processed unattended.");
      setTimeout(pollRun, 500);
    } catch (e) { toast(e.message); }
  }, [pollRun, toast]);

  useEffect(() => { loadSummary(); pollRun(); refreshUploads(); }, [loadSummary, pollRun, refreshUploads]);
  useEffect(() => { const h = () => setTab(location.hash.slice(1) || "overview"); window.addEventListener("hashchange", h); return () => window.removeEventListener("hashchange", h); }, []);

  const st = summary?.settings;
  const running = ["running", "starting"].includes(runStatus.state);
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark"><I.shield size={18} /></div>
            <div><div className="brand-name">Mini-Forge</div><div className="brand-sub">PHI-safe denial triage</div></div>
          </div>
          <nav className="nav" aria-label="Sections">
            {TABS.map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => goto(k)}>{l}</button>)}
          </nav>
          <div className="topbar-right">
            {st && <span className="chip" title="The model the next run will use"><span className={`dot ${st.provider === "mock" ? "warn" : "ok"}`} />model <b>{st.model}</b></span>}
            <button className="btn primary" onClick={onRun} disabled={running}>
              {running ? <><span className="spin" /> Running...</> : <><I.play size={14} /> Run batch</>}
            </button>
          </div>
        </div>
      </header>
      <RunBar status={runStatus} />
      <main className="page">
        {loadErr && <div className="callout bad" style={{ marginBottom: 16 }}><I.alert /> Cannot reach the backend: {loadErr}. Is <code>uvicorn api:app --port 8765</code> running?</div>}
        {tab === "overview" && <Overview summary={summary} runStatus={runStatus} onRun={onRun} goto={goto} openLetter={openLetter} />}
        {tab === "letters" && <Letters summary={summary} uploads={uploads} selected={selected} setSelected={setSelected} />}
        {tab === "try" && <TryIt uploads={uploads} refreshUploads={refreshUploads} openLetter={openLetter} toast={toast} />}
        {tab === "rules" && <Rules />}
      </main>
      {toastMsg && <div className="toast fade-in" role="status">{toastMsg}</div>}
    </>
  );
}
