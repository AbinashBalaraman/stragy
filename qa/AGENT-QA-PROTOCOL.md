# Agent QA protocol (research-backed)

This protocol exists because agent QA fails in two directions: it **passes
broken work** (false positive) and it **reports polished fiction** as a finding.
It is applied to every visual QA subagent on this project.

## Evidence contract

Every claim in a subagent report must carry all four:

1. **Repro** — numbered user actions from a clean page load.
2. **Artifact** — screenshot path captured by the subagent, plus the viewport
   and device-pixel-ratio used.
3. **Measurement** — the DOM fact that makes the claim checkable: selector,
   computed style, bounding box, scrollWidth/clientWidth, text content, or the
   exact console/network message.
4. **Verdict** — `confirmed` (reproduced twice), `observed-once`, or `unverified`.

A finding without an artifact and a measurement is not accepted. "Looks good"
without a screenshot is not accepted either.

## Orchestrator duties

- Give each subagent a **disjoint surface and a write boundary**. QA subagents
  do not edit source, shared screenshots, build output, or test baselines.
- **Re-derive every reported defect before fixing it**: run the repro yourself
  or read the artifact plus a fresh measurement. Model-reported findings are
  advisory, not ground truth (single-judge agreement is moderate at best;
  outcome-only judges miss silent faults and flag correct work).
- Prefer **deterministic gates** over prose: typecheck, lint, unit/component
  tests, build, the UI quality gate, DOM geometry assertions. A judge verdict
  never overrides a failed deterministic check.
- Verify the **final integrated result**, not each intermediate claim: defect
  propagation survives stages, so a turn that "passed" QA can still regress on
  merge.
- Track the **false-pass rate**: a check that cannot fail a broken build is not
  a check. When evidence is missing, mark `unverified`; never upgrade it to pass.
- Bounded retries: two attempts per defect; if still failing, report the block
  with the failing command output.

## Visual-QA specifics

- Pin viewport, DPR (2x for hairline detail), font state, and freeze animations
  before capture. Compare like with like.
- Use screenshots for qualitative judgement only; use DOM geometry and computed
  styles for anything numeric (overflow, contrast, clipped text, tap targets).
- Capture the **states**, not just the happy path: empty, loading, streaming,
  long content, error, stopped, offline, mobile keyboard.
- A screenshot must show the defect. If the defect is transient, record the
  console/network log and the DOM snapshot at that moment.

## Research notes

- Error propagation across multi-agent stages is real: hallucination detection
  fell from 72% to 51% across four stages, with 23.7% surviving undetected.
  Verify at the final gate. (arXiv 2608.14588)
- Evidence-bound execution with machine-checkable gates eliminates false
  "complete" claims; the judge should be an advisor, not an oracle. (arXiv
  2511.05524, 2609.02246)
- Outcome-only judging catches 84% of loud faults but 45% of silent ones while
  flagging 33% of correct trajectories; step rubrics help. (arXiv 2609.00038)
- A judge without a rubric, ground truth, calibration run, and disagreement
  review is not a measurement. (Label Studio, 2026)
- Visual testing needs deterministic measurements (geometry, pixel diff,
  tokens) plus vision for qualitative critique. Screenshot-only review misses
  most issues at 1x; 2x captures hairline defects. (qa-skills visual-testing;
  two-tier visual QA protocol)
