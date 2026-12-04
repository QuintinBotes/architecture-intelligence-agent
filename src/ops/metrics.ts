// Process-local operational metrics and structured logs (feature 016). Label values come from fixed
// sets only (operation, gate, error class code, fallback reason): never item, subject, tenant or
// request text (docs/operations.md). `metricsText()` is the Prometheus text exposition an HTTP
// endpoint serves; this module opens no port itself.
import { AUDIT_FIELDS, type AuditEvent } from '../policy/audit.ts';
import { PublicError } from '../util.ts';

export type Operation = 'review' | 'query';
export type FallbackReason = 'authz_changed';
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
// Error classes are PublicError codes (POLICY_BLOCK, ...); anything else, such as an ID-shaped or
// lower-case code, becomes OTHER so it cannot carry an identifier into a label.
const ERROR_CLASS = /^[A-Z][A-Z_]{1,39}$/;

const counters = new Map<string, number>(); // `name{labels}` → value
const hists = new Map<Operation, { buckets: number[]; sum: number; count: number }>();

const inc = (key: string) => counters.set(key, (counters.get(key) ?? 0) + 1);

/** Run one request, counting its gate result, error class and latency. Rethrows any error. An async request is counted when it settles. */
export function timed<T>(operation: Operation, fn: () => T): T {
  const started = performance.now();
  let out: T;
  try {
    out = fn();
  } catch (e) {
    count(operation, started, classOf(e));
    throw e;
  }
  if (out instanceof Promise) return out.then((v) => { count(operation, started, null); return v; }, (e) => { count(operation, started, classOf(e)); throw e; }) as T;
  count(operation, started, null);
  return out;
}

const classOf = (e: unknown) => (e instanceof PublicError ? (ERROR_CLASS.test(e.code) ? e.code : 'OTHER') : 'INTERNAL');

function count(operation: Operation, started: number, errorClass: string | null) {
  const s = (performance.now() - started) / 1000;
  inc(`archintel_requests_total{operation="${operation}",gate="${errorClass ? 'fail' : 'pass'}"}`);
  if (errorClass) inc(`archintel_errors_total{operation="${operation}",error_class="${errorClass}"}`);
  const h = hists.get(operation) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
  BUCKETS.forEach((le, i) => { if (s <= le) h.buckets[i]++; });
  h.sum += s;
  h.count++;
  hists.set(operation, h);
}

export const countFallback = (reason: FallbackReason) => inc(`archintel_fallback_total{reason="${reason}"}`);

export function resetMetrics() { counters.clear(); hists.clear(); }

const HELP: Record<string, string> = {
  archintel_requests_total: 'Requests by operation and gate result.',
  archintel_errors_total: 'Failed requests by operation and public error class.',
  archintel_fallback_total: 'Results recomputed or templated instead of the primary path, by reason.',
};

/** Prometheus text exposition format 0.0.4, sorted for stable output. */
export function metricsText(): string {
  const out: string[] = [];
  for (const name of Object.keys(HELP)) {
    out.push(`# HELP ${name} ${HELP[name]}`, `# TYPE ${name} counter`);
    for (const k of [...counters.keys()].filter((k) => k.startsWith(name + '{')).sort()) out.push(`${k} ${counters.get(k)}`);
  }
  out.push('# HELP archintel_request_duration_seconds Request latency by operation.', '# TYPE archintel_request_duration_seconds histogram');
  for (const [op, h] of [...hists].sort(([a], [b]) => a.localeCompare(b))) {
    BUCKETS.forEach((le, i) => out.push(`archintel_request_duration_seconds_bucket{operation="${op}",le="${le}"} ${h.buckets[i]}`));
    out.push(`archintel_request_duration_seconds_bucket{operation="${op}",le="+Inf"} ${h.count}`,
      `archintel_request_duration_seconds_sum{operation="${op}"} ${h.sum}`, `archintel_request_duration_seconds_count{operation="${op}"} ${h.count}`);
  }
  return out.join('\n') + '\n';
}

/** One structured log line (JSON + newline) holding only the audit allowlist's fields. */
export const logLine = (e: AuditEvent): string =>
  JSON.stringify(Object.fromEntries(AUDIT_FIELDS.map((f) => [f, e[f]]))) + '\n';
