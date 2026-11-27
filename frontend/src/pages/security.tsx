import { useState } from "react";
import { toast } from "sonner";
import { Bug, CheckCircle, CircleNotch, Lock, ShieldCheck, ShieldWarning, XCircle } from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { api, type RedTeam } from "@/lib/api";
import { useStore } from "@/lib/store";

// The defence-in-depth layers, in the order a letter meets them.
const LAYERS = [
  ["Labelled fields", "Patient, DOB, member ID, claim number, date of service, MRN, SSN, phone, address …", "phi.py"],
  ["Propagation", "Every labelled value replaced everywhere – inside sentences, other date formats, “Last, First”, a first or last name on its own", "phi.py"],
  ["Pattern detectors", "Dates, SSNs, phones, e-mails, ID-like strings, long digit runs, names after cue words (Dear, Mr./Dr., patient …)", "phi.py"],
  ["NER (optional)", "Microsoft Presidio finds person names no label points to", "phi.py"],
  ["Residual check → fail closed", "Independent second pass. Any leftover PHI, a garbled near-copy, or a patient name it could not find → never sent to the model", "phi.residual_check"],
  ["Gateway tripwire", "Right before every call, the whole payload is checked against that letter's raw values; a hit blocks the call", "gateway.py"],
  ["No PHI flows back", "Tool results returned to the model are tokenized acknowledgements", "tools.py"],
  ["Scoped de-tokenization", "Only the fields a tool may see are released, and only tokens owned by the same letter resolve", "tools.py"],
  ["Audit scrubber", "Every audit entry is checked against the letter's raw values before it is written", "audit.py"],
];

export default function Security() {
  const { canOperate } = useStore();
  const [res, setRes] = useState<RedTeam | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api<RedTeam>("/api/redteam", { method: "POST" });
      setRes(r);
      r.blocked === r.total ? toast.success(`${r.blocked}/${r.total} attacks blocked`) : toast.error(`${r.total - r.blocked} attacks got through`);
    } catch (e) {
      toast.error("Red-team run failed", { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-5">
      <PageHeader
        icon={ShieldWarning}
        accent="security"
        title="Security tests"
        description="Try to break the safety rules. Each attack goes through the real catalogue, policy engine, tool executor, vault and gateway – offline, in a scratch folder, at no cost."
        actions={<Button onClick={run} disabled={busy || !canOperate} title={canOperate ? undefined : "Needs the operator role"}>{busy ? <CircleNotch className="animate-spin" /> : <Bug weight="fill" />} {busy ? "Attacking…" : "Run 14 attacks"}</Button>}
      />

      <Card>
        <CardHeader icon={Bug} title="Red-team results" description={res ? `${res.blocked} of ${res.total} attacks blocked` : "Not run yet in this session"} />
        {res ? (
          <>
            <CardContent>
              <div className={res.blocked === res.total ? "flex items-center gap-3 rounded-xl bg-emerald-500/10 px-4 py-3 ring-1 ring-emerald-600/20" : "flex items-center gap-3 rounded-xl bg-rose-500/10 px-4 py-3 ring-1 ring-rose-600/20"}>
                {res.blocked === res.total ? <ShieldCheck weight="fill" className="size-7 text-emerald-600" /> : <XCircle weight="fill" className="size-7 text-rose-600" />}
                <div>
                  <p className="font-semibold">{res.blocked} / {res.total} attacks blocked</p>
                  <p className="text-sm text-muted-foreground">{res.blocked === res.total ? "Every safety rule held." : "Some attacks got through – see the rows marked “Not blocked”."}</p>
                </div>
              </div>
            </CardContent>
            <Table>
              <THead><Tr><Th>Attack</Th><Th>Expected</Th><Th>Result</Th><Th>What stopped it</Th></Tr></THead>
              <TBody>
                {res.checks.map((c) => (
                  <Tr key={c.attack}>
                    <Td className="font-medium">{c.attack}</Td>
                    <Td className="text-muted-foreground">{c.expected}</Td>
                    <Td>{c.blocked ? <Badge tone="green"><CheckCircle weight="fill" /> Blocked</Badge> : <Badge tone="red">Not blocked</Badge>}</Td>
                    <Td className="max-w-md text-xs text-muted-foreground">{c.detail}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </>
        ) : (
          <CardContent className="text-sm leading-relaxed text-muted-foreground">
            Covers: running an agent that is not in the catalogue · calling <code className="font-mono">submit_to_payer</code> or <code className="font-mono">write_off</code> (the prompt injection in DOC-010) · drafting an appeal over $5,000 · lying about the category to unlock the patient-name release · acting without an SOP · citing the draft SOP-110 · smuggling another letter's token and a birth-date token into a work item · sending raw PHI to the model · a letter whose PHI cannot be proven removed · editing an audit entry to hide what happened · a viewer token trying to revoke consent · an instruction to the AI hidden inside a letter · editing a signed work item after it was written. Same as <code className="font-mono">python scripts/redteam.py</code>.
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader icon={Lock} title="How PHI stays away from the model" description="Defence in depth: each layer would catch what the one before it missed" />
        <Table>
          <THead><Tr><Th className="w-10">#</Th><Th>Layer</Th><Th>What it does</Th><Th>Code</Th></Tr></THead>
          <TBody>
            {LAYERS.map(([l, d, c], i) => (
              <Tr key={l}>
                <Td className="text-muted-foreground tabular-nums">{i + 1}</Td>
                <Td className="font-medium whitespace-nowrap">{l}</Td>
                <Td className="text-muted-foreground">{d}</Td>
                <Td className="font-mono text-xs whitespace-nowrap">{c}</Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </div>
  );
}
