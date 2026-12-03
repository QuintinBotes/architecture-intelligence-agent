# Provider degradation or excess spend

**Trigger:** model latency, timeout or fallback rate over target in two 100-query windows, provider errors, or daily burn at 80% of the approved cap.

**Current state:** no model egress exists (ADR-007, constitution IV). Every packet is rendered from deterministic templates and records `"model": "none"`. Model cost is zero; this runbook is ready for feature 014.

1. **Disable egress.** Turn off the provider egress flag (feature 014 defines it). The pilot network is `internal: true` in `compose.yaml`, so the containers cannot reach any provider without an operator change.
2. **Switch to templates.** The deterministic path is the default and needs no action. Confirm with a packet: `manifest.json` shows `"model": "none"`.
3. **Watch the fallback counter.** `archintel_fallback_total{reason}` counts results that left the primary path (today `authz_changed`: a packet recomputed because authorization changed mid-request). Feature 014 adds model reasons.
4. **Return partial status** to callers rather than slow answers: never relax final authorization to save latency.
5. **Re-enable** only after the synthetic correctness and cost regression suite passes (`npm test`, feature 013 evaluation) and the finance owner approves the budget.

**Owner:** platform lead; finance owner for spend.
