# Responsible-design note – human review boundaries

## What the platform must not do (problem statement §3, §15) – and how that is enforced

| Must not | Enforcement |
|---|---|
| Prove illegal use / theft | No theft model exists. `illegal_connection_review` work orders add no risk and are labelled "review category only – not a finding". |
| Change billing or service automatically | No write path to billing/CIS exists. Billing artifacts lead only to a desk-review recommendation. |
| Control physical valves | No actuator interfaces. Recommendations are text plus a crew *suggestion*. |
| Show high confidence on stale or missing data | Per-DMA degraded mode caps confidence at 0.55 (stale/offline/estimated), 0.60 (role down), 0.65 (model down), 0.30 (fallback ranker); banners and caveats name the stale source and its last live time. |
| Treat a viral post as truth | Report floods collapse into incidents; reposts are down-weighted; reports alone cannot push a DMA into the leak lane when SCADA is flat (policy P1 → verification-first). |

## Human-in-the-loop boundaries

1. **No auto-dispatch.** The allocator only *suggests* a crew. Assignment is an explicit operator action.
2. **Review gate.** Items with `review_required` cannot be assigned unless the operator ticks
   "I have reviewed the evidence" (`reviewed_evidence=true`); the confirmation is stored in the audit entry.
3. **Capacity override.** Assigning a busy or full crew needs an explicit override *and* a note; both are audited.
4. **Verify before excavation.** Leak lanes recommend acoustic verification first; repair crews are never suggested first.
5. **Closure needs a reason.** Resolve requires a resolution code; dismissal needs a note documenting the false
   positive (for the NRW analyst). Closed cases are not re-detected until new data arrives.
6. **Ownership.** Every case shows its owner, assigned crew, status and next step; actor names come from
   the operator settings (synthetic identities in demos).
7. **Audit.** Append-only `audit_log` with actor, role, from → to status, note, wall time and data clock;
   kept across baseline resets (epoch column); CSV export.

## Wording

The UI and API use "suspected loss", "needs verification", "unusual pattern", "report-driven suspicion",
"data artifact". No output says "confirmed leak" unless a human resolves a case with `leak_repaired`.

## Explanations

Explanations are templates filled only from stored evidence fields (EN card and Bangla alert); each evidence
line carries its source (table/record). No generative model is used, so no readings can be invented. Each
item also lists the alternatives that were considered and the decisions that stay with humans.

## Privacy and security hygiene

* Synthetic identities only. Report free text is never written to logs; logs redact phone numbers, e-mail
  addresses and long digit sequences; the rejection log stores raw rows with free text removed.
* No secrets in the repository. The optional `ADMIN_TOKEN` (mutating endpoints) is read from the environment.
* Input validation on every ingest path (schema + semantic rules), upload size limit 5 MB, bounded query limits.
* The container runs as a non-root user.
