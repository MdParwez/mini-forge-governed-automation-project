import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { CheckCircle, CircleNotch, ClipboardText, Handshake, Info, PaperPlaneTilt, UserCheck, UserFocus, WarningCircle } from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { StatTile } from "@/components/stat-tile";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, type Config, type ReviewDecision, type ReviewItem } from "@/lib/api";
import { QUEUE_HELP } from "@/lib/copy";
import { useStore } from "@/lib/store";
import { cn, nice, sentence } from "@/lib/utils";

/** One flagged letter: why it was flagged, the agent's recommendation, and the decision form or record. */
function ReviewCard({ item, actions, queues }: { item: ReviewItem; actions: string[]; queues: Record<string, string> }) {
  const { canOperate, refreshReviews } = useStore();
  const routable = actions.includes(item.recommended_action ?? "") ? item.recommended_action! : actions[0];
  const [action, setAction] = useState(routable);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const d = item.decision;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<ReviewDecision>(`/api/reviews/${item.correlation_id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, note }),
      });
      toast.success(`${item.document_id} sent to ${r.queue}`, { description: "Policy-checked, signed work item created, decision audited." });
      setNote("");
      refreshReviews();
    } catch (err) {
      toast.error("Decision not accepted", { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className={cn(d ? "opacity-95" : "ring-amber-500/30")}>
      <CardHeader
        icon={d ? UserCheck : UserFocus}
        title={<span className="flex flex-wrap items-center gap-2"><Link to={`/letters/${item.document_id}`} className="hover:underline">{item.document_id}</Link>
          {d ? <Badge tone="green"><CheckCircle weight="fill" /> Decided</Badge> : <Badge tone="amber">Waiting for a person</Badge>}
          {item.fail_closed && <Badge tone="red">Failed closed</Badge>}</span>}
        description={<>Category: {sentence(item.category)} · agent recommends <b>{nice(item.recommended_action)}</b></>}
      />
      <CardContent className="space-y-4">
        <div className="rounded-xl bg-muted/50 px-4 py-3 text-sm ring-1 ring-foreground/5">
          <p className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Why it was flagged</p>
          {item.reason ?? "–"}
        </div>
        {d ? (
          <div className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {[
              ["Decision", <b key="a">{nice(d.action)} → {d.queue}</b>],
              ["Agrees with agent", d.agreed_with_agent ? <Badge key="g" tone="green">Yes</Badge> : <Badge key="g" tone="amber">Override</Badge>],
              ["Note", d.note],
              ["Decided", `${d.decided_at.replace("T", " ").replace("Z", " UTC")} by ${d.actor_role}`],
              ["Work item", <code key="w" className="font-mono text-xs">{d.work_item_id}</code>],
              ["Governance version", <code key="v" className="font-mono text-xs">{d.governance_version}</code>],
            ].map(([k, v]) => (
              <div key={String(k)} className="grid grid-cols-[140px_1fr] gap-2 py-1"><span className="text-muted-foreground">{k}</span><span className="min-w-0 break-words">{v}</span></div>
            ))}
          </div>
        ) : (
          <form onSubmit={submit} className="grid gap-3 lg:grid-cols-[260px_1fr_auto] lg:items-end">
            <label className="space-y-1.5 text-sm">
              <span className="font-medium">Final action</span>
              <select value={action} onChange={(e) => setAction(e.target.value)} className="h-10 w-full rounded-lg border border-input bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {actions.map((a) => <option key={a} value={a}>{nice(a)} → {queues[a]}</option>)}
              </select>
              <span className="block text-xs text-muted-foreground">{QUEUE_HELP[queues[action]] ?? ""}</span>
            </label>
            <label className="space-y-1.5 text-sm">
              <span className="font-medium">Reason for the decision</span>
              <input value={note} onChange={(e) => setNote(e.target.value)} minLength={3} maxLength={500} required placeholder="e.g. Rescanned copy shows CARC 16 – missing referring provider"
                className="h-10 w-full rounded-lg border border-input bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              <span className="block text-xs text-muted-foreground">Don't type patient identifiers – notes are screened and refused if they contain PHI.</span>
            </label>
            <Button type="submit" disabled={busy || note.trim().length < 3 || !canOperate} title={canOperate ? undefined : "Needs the operator role"} className="lg:mb-5">
              {busy ? <CircleNotch className="animate-spin" /> : <PaperPlaneTilt weight="fill" />} Decide
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

export default function Review() {
  const { reviews, refreshReviews } = useStore();
  const [cfg, setCfg] = useState<Config | null>(null);
  useEffect(() => {
    refreshReviews();
    api<Config>("/api/config").then(setCfg).catch(() => setCfg(null));
  }, [refreshReviews]);
  const queues = cfg?.policies.work_queues ?? {};
  const actions = Object.keys(queues).filter((a) => a !== "human_review");
  const pending = reviews.filter((r) => !r.decision);
  const decided = reviews.filter((r) => r.decision);
  const agreed = decided.filter((r) => r.decision?.agreed_with_agent).length;

  return (
    <div className="space-y-5">
      <PageHeader
        icon={ClipboardText}
        accent="review"
        title="Review queue"
        description="Letters the agent could not or must not decide – over-limit appeals, unreadable scans, anything that failed closed. A person picks the final action here. Their decision goes through the same policy check and minimum-data release as the agent's, produces a signed work item, and is audited."
      />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <StatTile icon={UserFocus} tone={pending.length ? "amber" : "green"} label="Waiting for a person" value={pending.length} hint="from the latest run and uploads" />
        <StatTile icon={UserCheck} tone="blue" label="Decided" value={decided.length} hint="each one audited with the reviewer's role" />
        <StatTile icon={Handshake} tone="violet" label="Agreed with the agent" value={decided.length ? `${agreed} / ${decided.length}` : "–"} hint="how often people confirm the agent's recommendation" />
      </div>
      <div className="flex gap-3 rounded-xl bg-sky-500/8 px-4 py-3 text-sm leading-relaxed ring-1 ring-sky-600/20">
        <Info weight="fill" className="mt-0.5 size-5 shrink-0 text-sky-600" />
        <span>Humans are governed too: a reviewer can't pick a forbidden action (e.g. write-off), a choice that contradicts the letter's reason code is denied by the same trusted-facts guard, and the work item still receives only the fields the policy allows.</span>
      </div>
      {!reviews.length && <Card className="flex items-center gap-3 p-6 text-sm text-muted-foreground"><WarningCircle className="size-5" /> Nothing to review – run a batch first.</Card>}
      {/* wait for the action list, so each form defaults to the agent's recommendation */}
      {actions.length > 0 && (
        <>
          {pending.map((r) => <ReviewCard key={r.correlation_id} item={r} actions={actions} queues={queues} />)}
          {decided.length > 0 && <h2 className="pt-2 text-lg font-semibold tracking-tight">Decided</h2>}
          {decided.map((r) => <ReviewCard key={r.correlation_id} item={r} actions={actions} queues={queues} />)}
        </>
      )}
    </div>
  );
}
