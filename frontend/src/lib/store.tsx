import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { api, getToken, setToken, type ReviewItem, type RunStatus, type Summary, type Upload, type WhoAmI } from "./api";

type Store = {
  auth: WhoAmI | null;
  authChecked: boolean;
  canOperate: boolean;
  signIn: (token: string) => Promise<boolean>;
  signOut: () => void;
  summary: Summary | null;
  loadError: string | null;
  reload: () => Promise<void>;
  runStatus: RunStatus;
  running: boolean;
  startRun: () => Promise<void>;
  uploads: Upload[];
  refreshUploads: () => Promise<void>;
  reviews: ReviewItem[];
  refreshReviews: () => Promise<void>;
};

const Ctx = createContext<Store | null>(null);

/** Who is signed in, the latest run + evaluation, background batch status and uploads – shared by every page. */
export function StoreProvider({ children }: { children: ReactNode }) {
  const [auth, setAuth] = useState<WhoAmI | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<RunStatus>({ state: "idle" });
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const timer = useRef<number>();
  const prevState = useRef<RunStatus["state"]>("idle");

  const refreshReviews = useCallback(async () => {
    setReviews(await api<ReviewItem[]>("/api/reviews").catch(() => [] as ReviewItem[]));
  }, []);

  const reload = useCallback(async () => {
    try {
      refreshReviews();
      setSummary(await api<Summary>("/api/summary"));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [refreshReviews]);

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

  const refreshUploads = useCallback(async () => {
    const u = await api<Upload[]>("/api/uploads").catch(() => [] as Upload[]);
    setUploads(u);
    if (u.some((x) => x.status === "queued" || x.status === "processing")) window.setTimeout(refreshUploads, 1500);
    else refreshReviews(); // a finished upload may have joined the review queue
  }, [refreshReviews]);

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

  // Local mode (default): the server trusts this machine, so whoami succeeds with no token and the app opens
  // directly. Strict mode (MF_REQUIRE_TOKEN=1): whoami needs a token, and only then is the sign-in page shown.
  const checkAuth = useCallback(async () => {
    try {
      setAuth(await api<WhoAmI>("/api/whoami"));
      return true;
    } catch {
      if (getToken()) setToken(null);
      setAuth(null);
      return false;
    } finally {
      setAuthChecked(true);
    }
  }, []);

  const signIn = useCallback(
    async (token: string) => {
      setToken(token.trim());
      const ok = await checkAuth();
      if (!ok) toast.error("That access token was not accepted");
      return ok;
    },
    [checkAuth],
  );

  const signOut = useCallback(() => {
    setToken(null);
    setAuth(null);
    setSummary(null);
    setUploads([]);
    window.clearTimeout(timer.current);
  }, []);

  // first load + react to any 401 (token removed or rotated on the server)
  useEffect(() => {
    checkAuth();
    const onExpired = () => {
      setToken(null);
      setAuth(null);
    };
    window.addEventListener("mf:signin-required", onExpired);
    return () => window.removeEventListener("mf:signin-required", onExpired);
  }, [checkAuth]);

  useEffect(() => {
    if (!auth) return;
    reload();
    poll();
    refreshUploads();
    return () => window.clearTimeout(timer.current);
  }, [auth, reload, poll, refreshUploads]);

  const running = runStatus.state === "running" || runStatus.state === "starting";
  return (
    <Ctx.Provider
      value={{ auth, authChecked, canOperate: !!auth?.can_operate, signIn, signOut, summary, loadError, reload, runStatus, running, startRun, uploads, refreshUploads, reviews, refreshReviews }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useStore() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useStore outside StoreProvider");
  return c;
}
