// Plain-language descriptions shown across the app, so a first-time user knows what they are looking at.
import { Article, Detective, Gavel, Key, Robot, ShieldCheck, Tray, type Icon } from "@phosphor-icons/react";

export type Stage = { id: string; icon: Icon; title: string; what: string; why: string; where: string };

export const STAGES: Stage[] = [
  { id: "intake", icon: Article, title: "Letter arrives",
    what: "A payer denial letter (plain text) is picked up by the batch runner and given a correlation ID that ties every later step together.",
    why: "Work is processed unattended – no chat, no human in the loop – and everything about one letter can be traced by one ID.",
    where: "run.py · miniforge/pipeline.py" },
  { id: "tokenize", icon: Detective, title: "PHI swapped for tokens",
    what: "Patient name, birth date, member ID, claim number and dates are found – in the header and inside sentences – and replaced by tokens like [PATIENT_NAME_3fa9c1]. Real values go to an encrypted local vault.",
    why: "The model must never see raw patient data. It only ever works with tokens.",
    where: "miniforge/phi.py · miniforge/vault.py" },
  { id: "check", icon: ShieldCheck, title: "Safety check (fail closed)",
    what: "A second, independent scan looks for anything that still resembles PHI – or for a patient name it could not locate at all.",
    why: "If PHI might remain, the letter is never sent to the model. It goes straight to a person. Safe by default.",
    where: "phi.residual_check()" },
  { id: "agent", icon: Robot, title: "Agent reads and decides",
    what: "The catalogue-approved denial_triage agent reads the tokenized letter, searches the SOP library and picks an action. Every model call goes through one gateway that enforces step, token and cost limits.",
    why: "Only approved agents run, decisions must cite an approved SOP, and spend is capped per letter.",
    where: "agent.py · gateway.py · sop_index.py" },
  { id: "policy", icon: Gavel, title: "Policy check",
    what: "Before any tool runs, a deny-by-default policy decides if it is allowed – e.g. appeals only for medical necessity up to $5,000. Facts such as the billed amount come from code, not from the model.",
    why: "The model cannot talk its way into a forbidden action like submitting to a payer or writing off a claim.",
    where: "policy.py · policies.yaml / denial_triage.cedar" },
  { id: "release", icon: Key, title: "Minimum fields released",
    what: "When a tool is allowed, only the fields that tool may see are turned back into real values – routing gets claim number and date of service, never the name.",
    why: "Least privilege: each downstream team receives the minimum PHI it needs.",
    where: "tools.py (scoped de-tokenization)" },
  { id: "output", icon: Tray, title: "Work queue and audit",
    what: "The result is written as a JSON work item to the right queue, and every step is recorded in an audit log keyed by correlation ID – with no raw PHI in it.",
    why: "Outputs go to systems, not to a person in a chat, and every action is accountable.",
    where: "outbox/ · logs/audit.jsonl" },
];

export const QUEUE_HELP: Record<string, string> = {
  "Billing Corrections": "Fix the claim and resubmit, or confirm a duplicate was paid",
  Authorization: "Check for an existing authorization or request a retro-authorization",
  "Timely Filing Review": "Look for proof of timely submission",
  Appeals: "Send the drafted appeal with clinical records",
  Eligibility: "Check for other coverage or bill the right payer",
  "Human Review": "A person decides – the agent could not or must not",
};
