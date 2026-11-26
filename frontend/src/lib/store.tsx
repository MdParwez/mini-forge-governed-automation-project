import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { api, type RunStatus, type Summary, type Upload } from "./api";

type Store = {
  summary: Summary | null;
  loadError: string | null;
  reload: () => Promise<void>;
  runStatus: RunStatus;
  running: boolean;
  startRun: () => Promise<void>;
  uploads: Upload[];
  refreshUploads: () => Promise<void>;
};

const Ctx = createContext<Store | null>(null);

/** Latest run + evaluation, background batch status and uploads, shared by every page. */
export function StoreProvider({ children }: { children: ReactNode }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<RunStatus>({ state: "idle" });
  const [uploads, setUploads] = useState<Upload[]>([]);
  const timer = useRef<number>();
  const prevState = useRef<RunStatus["state"]>("idle");

  const reload = useCallback(async () => {
    try {
      setSummary(await api<Summary>("/api/summary"));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, []);

  const poll = useCallback(async () => {
    window.clearTimeout(timer.current);
    const s = await api<RunStatus>("/api/run/status").catch(() => null);
    if (!s) return;
    if ((prevState.current === "running" || prevState.current === "starting") && s.state === "done") {
      await reload();
      toast.success(`Batch finished in ${s.seconds}s`, { description: "Scorecard and letters are updated." });
    }
    if (s.state === "error" && prevState.current !== "error") toast.error("Batch failed", { description: s.error });
    prevState.current = s.state;
    setRunStatus(s);
    if (s.state === "running" || s.state === "starting") timer.current = window.setTimeout(poll, 1500);
  }, [reload]);

  const startRun = useCallback(async () => {
    try {
      await api("/api/run", { method: "POST" });
      prevState.current = "starting";
      setRunStatus({ state: "starting" });
      toast("Batch started", { description: "All 12 letters are processed unattended. You can keep browsing." });
      window.setTimeout(poll, 400);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [poll]);

  const refreshUploads = useCallback(async () => {
    const u = await api<Upload[]>("/api/uploads").catch(() => [] as Upload[]);
    setUploads(u);
    if (u.some((x) => x.status === "queued" || x.status === "processing")) window.setTimeout(refreshUploads, 1500);
  }, []);

  useEffect(() => {
    reload();
    poll();
    refreshUploads();
    return () => window.clearTimeout(timer.current);
  }, [reload, poll, refreshUploads]);

  const running = runStatus.state === "running" || runStatus.state === "starting";
  return <Ctx.Provider value={{ summary, loadError, reload, runStatus, running, startRun, uploads, refreshUploads }}>{children}</Ctx.Provider>;
}

export function useStore() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useStore outside StoreProvider");
  return c;
}
