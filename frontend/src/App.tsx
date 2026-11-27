import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { Toaster } from "sonner";
import { CircleNotch, WarningCircle } from "@phosphor-icons/react";
import { AppHeader } from "@/components/app-header";
import { MobileNav, Sidebar } from "@/components/sidebar";
import { StoreProvider, useStore } from "@/lib/store";
import { SignIn } from "@/components/sign-in";
import Dashboard from "@/pages/dashboard";
import Letters from "@/pages/letters";
import LetterDetail from "@/pages/letter-detail";
import Playground from "@/pages/playground";
import Security from "@/pages/security";
import Policy from "@/pages/policy";
import Audit from "@/pages/audit";
import Review from "@/pages/review";

/** Thin progress strip under the header while a batch runs (letters appear as they finish). */
function RunProgress() {
  const { runStatus, running } = useStore();
  if (!running) return null;
  const done = runStatus.done ?? 0;
  const total = runStatus.total ?? 12;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-border bg-card px-4 py-2.5 text-sm sm:px-6">
      <CircleNotch className="size-4 animate-spin text-primary" />
      <span className="font-medium">Processing {runStatus.current ?? "…"}</span>
      <span className="text-muted-foreground">{done} of {total} letters · tokenize → safety check → agent → policy → work queue</span>
      <span className="h-1.5 min-w-40 flex-1 overflow-hidden rounded-full bg-muted">
        <i className="block h-full rounded-full bg-primary transition-[width] duration-500 ease-spring" style={{ width: `${Math.max(4, (100 * done) / total)}%` }} />
      </span>
    </div>
  );
}

function Shell() {
  const { loadError, auth, authChecked } = useStore();
  if (!authChecked) return <div className="grid min-h-screen place-items-center"><CircleNotch className="size-6 animate-spin text-primary" /></div>;
  if (!auth) return <SignIn />;
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-muted/40">
      <AppHeader />
      <MobileNav />
      <RunProgress />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="min-w-0 flex-1 overflow-y-auto px-3 pt-4 pb-16 sm:px-6 sm:pt-5">
          <div className="mx-auto max-w-[1400px] animate-fade-up">
            {loadError && (
              <div className="mb-4 flex items-center gap-2 rounded-xl bg-rose-500/10 px-4 py-3 text-sm ring-1 ring-rose-600/20">
                <WarningCircle weight="fill" className="size-5 text-rose-600" /> Cannot reach the backend ({loadError}). Is <code className="font-mono">uvicorn api:app --port 8765</code> running?
              </div>
            )}
            <Routes>
              <Route path="/" element={<Navigate to="/dashboard" replace />} />
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/letters" element={<Letters />} />
              <Route path="/letters/:key" element={<LetterDetail />} />
              <Route path="/review" element={<Review />} />
              <Route path="/playground" element={<Playground />} />
              <Route path="/security" element={<Security />} />
              <Route path="/policy" element={<Policy />} />
              <Route path="/audit" element={<Audit />} />
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Routes>
          </div>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <HashRouter>
      <StoreProvider>
        <Shell />
        <Toaster position="bottom-right" richColors closeButton />
      </StoreProvider>
    </HashRouter>
  );
}
