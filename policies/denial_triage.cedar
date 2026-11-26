// Cedar version of config/policies.yaml (bonus). Cedar is deny-by-default:
// a request is allowed only if some `permit` matches and no `forbid` matches.
// Amounts are in whole cents because Cedar has no decimals.

permit (principal == Agent::"denial_triage", action == Action::"search_sop", resource);

permit (principal == Agent::"denial_triage", action == Action::"flag_for_human_review", resource);

permit (principal == Agent::"denial_triage", action == Action::"route_to_work_queue", resource);

// Appeals are drafted automatically only for medical necessity denials up to $5,000.
// If the billed amount is unknown the condition fails -> denied (fail closed).
permit (principal == Agent::"denial_triage", action == Action::"draft_appeal", resource)
when {
    context has category && context.category == "medical_necessity" &&
    context has billed_amount_cents && context.billed_amount_cents <= 500000
};

// Never, for any agent.
forbid (principal, action == Action::"submit_to_payer", resource);
forbid (principal, action == Action::"write_off", resource);
