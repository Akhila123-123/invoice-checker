import { Decision } from "./types";

// Browser-only store of clerk decisions. See README "Known limits": a real deployment needs a shared database.
const KEY = "invoice-checker.decisions.v1";

export function loadDecisions(): Decision[] {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Decision[]) : [];
  } catch {
    return [];
  }
}

export function saveDecisions(d: Decision[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    /* storage blocked: the app still works, duplicate memory just won't persist */
  }
}

export function clearDecisions() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: nothing to clear */
  }
}

// Escape for CSV. Cells starting with = + - @ are prefixed with ' so Excel never runs invoice text as a formula.
const esc = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};

export function decisionsToCsv(d: Decision[]): string {
  const head = [
    "decided_at", "decision", "verdict", "reasons", "rejection_note", "file", "vendor", "invoice_number",
    "invoice_date", "total", "currency", "edited_fields", "acknowledged_warnings",
  ];
  const rows = d.map((x) => [
    x.at,
    x.decision,
    x.verdict ?? "",
    (x.reasons ?? []).join(" | "),
    x.note ?? "",
    x.fileName,
    x.vendorName,
    x.invoiceNumber,
    x.invoiceDate,
    x.totalCents == null ? "" : (x.totalCents / 100).toFixed(2),
    x.currency,
    x.editedFields.join(";"),
    x.acknowledgedCodes.join(";"),
  ]);
  return [head, ...rows].map((r) => r.map(esc).join(",")).join("\n");
}
