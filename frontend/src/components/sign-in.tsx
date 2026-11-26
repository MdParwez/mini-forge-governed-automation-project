import { useState } from "react";
import { CircleNotch, Eye, Key, ShieldCheck, UserGear } from "@phosphor-icons/react";
import { useStore } from "@/lib/store";

/** Access-token sign-in. Tokens are printed in the server terminal at startup (or set in .env). */
export function SignIn() {
  const { signIn } = useStore();
  const [token, setTokenValue] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    await signIn(token);
    setBusy(false);
  };
  return (
    <div className="grid min-h-screen place-items-center px-4 py-10" style={{ background: "linear-gradient(160deg, oklch(0.21 0.055 264) 0%, oklch(0.17 0.03 262) 60%)" }}>
      <div className="w-full max-w-md animate-fade-up">
        <div className="mb-6 flex items-center gap-3 text-white">
          <span className="grid size-11 place-items-center rounded-xl bg-white/15 ring-1 ring-white/20"><ShieldCheck weight="duotone" className="size-7" /></span>
          <div>
            <p className="text-2xl leading-tight font-semibold">Mini-Forge</p>
            <p className="text-sm text-white/75">PHI-safe denial triage</p>
          </div>
        </div>
        <form onSubmit={submit} className="space-y-5 rounded-2xl bg-card p-6 shadow-ambient-lg ring-1 ring-foreground/10">
          <div>
            <h1 className="text-lg font-semibold">Sign in with an access token</h1>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              The dashboard shows work items that contain PHI, so it needs a token. Two were printed in the terminal where the server started
              (<code className="font-mono text-xs">uvicorn api:app --port 8765</code>), or set them in <code className="font-mono text-xs">.env</code>.
            </p>
          </div>
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Access token</span>
            <span className="relative block">
              <Key className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="password"
                autoComplete="off"
                autoFocus
                value={token}
                onChange={(e) => setTokenValue(e.target.value)}
                placeholder="mf_op_… or mf_vi_…"
                className="h-11 w-full rounded-lg border border-input bg-card pr-3 pl-9 font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </span>
          </label>
          <button type="submit" disabled={busy || !token.trim()} className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary text-sm font-semibold text-primary-foreground shadow-ambient-sm transition-all hover:bg-primary/90 disabled:opacity-60">
            {busy && <CircleNotch className="size-4 animate-spin" />} Sign in
          </button>
          <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
            <div className="flex gap-2 rounded-lg bg-muted/60 p-3"><UserGear weight="duotone" className="size-5 shrink-0 text-primary" /><span><b className="text-foreground">Operator</b> – run batches, send letters, revoke consent, run attacks.</span></div>
            <div className="flex gap-2 rounded-lg bg-muted/60 p-3"><Eye weight="duotone" className="size-5 shrink-0 text-primary" /><span><b className="text-foreground">Viewer</b> – read-only: scorecard, letters, policy, audit log.</span></div>
          </div>
        </form>
        <p className="mt-4 text-center text-xs text-white/60">The token is kept only for this browser tab. Failed attempts are rate-limited and audited.</p>
      </div>
    </div>
  );
}
