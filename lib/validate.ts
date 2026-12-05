import { numberKey, toCents, vendorKey } from "./normalize";
import { CONFIDENCE_KEYS, Extraction, Issue, KnownInvoice, Status, ValidationResult } from "./types";

export interface ValidateContext {
  known: KnownInvoice[];
  fileHash?: string;
  now?: Date;
  expectedCurrency?: string;
}

/** Below this the model's own confidence is treated as "look at it". Models are over-confident, so this is a hint. */
export const LOW_CONFIDENCE = 0.85;
export const STALE_DAYS = 365;

const fmt = (cents: number) => (cents / 100).toFixed(2);

function parseISO(s: string | null): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  // reject 2026-02-30 style dates that JS silently rolls over
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return d;
}

/**
 * Deterministic checks on top of the model's reading. The model never decides what is safe:
 * these rules do. Errors block approval, warnings require the clerk to confirm they checked, info is FYI.
 */
export function validate(x: Extraction, ctx: ValidateContext): ValidationResult {
  const issues: Issue[] = [];
  const add = (severity: Issue["severity"], code: string, field: string, message: string) =>
    issues.push({ severity, code, field, message });
  const now = ctx.now ?? new Date();

  // --- document type -------------------------------------------------------
  if (x.document_type === "credit_note") {
    add("error", "credit_note", "document", "This is a credit note, not an invoice. It must not go through payment approval.");
  } else if (x.document_type !== "invoice") {
    add("error", "not_invoice", "document", `This does not look like an invoice (read as "${x.document_type}").`);
  }

  // --- required fields -----------------------------------------------------
  if (!x.vendor_name) add("error", "missing_vendor", "vendor_name", "Vendor name not found.");
  if (!x.invoice_number) add("error", "missing_number", "invoice_number", "Invoice number not found.");
  if (!x.invoice_date) add("error", "missing_date", "invoice_date", "Invoice date missing or unreadable.");
  if (x.total == null) add("error", "missing_total", "total", "Total amount not found.");
  if (x.total != null && x.total <= 0 && x.document_type === "invoice") {
    add("error", "non_positive_total", "total", `Total is ${x.total}. An invoice for payment should be positive.`);
  }
  if (x.line_items.length === 0) add("warn", "no_lines", "line_items", "No line items were found.");
  if (!x.currency) {
    add("warn", "missing_currency", "currency", "No currency found on the invoice. Do not assume one.");
  } else if (ctx.expectedCurrency && x.currency !== ctx.expectedCurrency.toUpperCase()) {
    add("warn", "unexpected_currency", "currency", `Currency is ${x.currency}, expected ${ctx.expectedCurrency.toUpperCase()}.`);
  }

  // --- arithmetic ----------------------------------------------------------
  const lines = x.line_items;
  lines.forEach((li, i) => {
    if (li.quantity != null && li.unit_price != null && li.amount != null) {
      const expected = Math.round(li.quantity * li.unit_price * 100);
      const actual = Math.round(li.amount * 100);
      const tol = Math.max(2, Math.round(Math.abs(actual) * 0.005));
      if (Math.abs(expected - actual) > tol) {
        add("warn", "line_math", `line_items[${i}]`, `Line ${i + 1}: ${li.quantity} × ${li.unit_price} = ${fmt(expected)}, but the line says ${fmt(actual)}.`);
      }
    } else if (li.amount == null) {
      add("warn", "line_no_amount", `line_items[${i}]`, `Line ${i + 1} has no amount.`);
    }
  });

  const amounts = lines.map((l) => toCents(l.amount)).filter((c): c is number => c != null);
  const lineSum = amounts.reduce((a, b) => a + b, 0);
  const subtotal = toCents(x.subtotal);
  const tax = toCents(x.tax);
  const total = toCents(x.total);

  if (subtotal != null && amounts.length > 0) {
    const tol = Math.max(1, amounts.length);
    if (Math.abs(lineSum - subtotal) > tol) {
      add("error", "lines_vs_subtotal", "subtotal", `Line items add up to ${fmt(lineSum)} but the subtotal says ${fmt(subtotal)} (difference ${fmt(Math.abs(lineSum - subtotal))}).`);
    }
  }
  const base = subtotal ?? (amounts.length > 0 ? lineSum : null);
  if (base != null && total != null) {
    const expected = base + (tax ?? 0);
    if (Math.abs(expected - total) > 2) {
      const taxNote = tax == null ? " (no tax amount was found; if tax is included in the lines, check that)" : "";
      add("error", "total_mismatch", "total", `${subtotal != null ? "Subtotal" : "Line items"} ${fmt(base)} + tax ${fmt(tax ?? 0)} = ${fmt(expected)}, but the total says ${fmt(total)} (difference ${fmt(Math.abs(expected - total))})${taxNote}.`);
    }
  }

  // --- dates ---------------------------------------------------------------
  const inv = parseISO(x.invoice_date);
  const due = parseISO(x.due_date);
  if (x.invoice_date && !inv) add("error", "bad_date", "invoice_date", `Invoice date "${x.invoice_date}" is not a real date.`);
  if (x.due_date && !due) add("warn", "bad_due", "due_date", `Due date "${x.due_date}" is not a real date.`);
  if (inv) {
    const days = (now.getTime() - inv.getTime()) / 86400000;
    if (days < -1) add("warn", "future_date", "invoice_date", `Invoice date ${x.invoice_date} is in the future.`);
    if (days > STALE_DAYS) add("warn", "stale", "invoice_date", `Invoice is dated ${x.invoice_date}, over a year ago. Check it is not an old invoice re-sent.`);
  }
  if (inv && due && due < inv) add("warn", "due_before_invoice", "due_date", "Due date is before the invoice date.");
  if (!x.due_date && x.invoice_date) add("info", "no_due", "due_date", "No due date on the invoice. Payment terms will need confirming.");
  if (x.date_format_ambiguous) {
    add("warn", "ambiguous_date", "invoice_date", `The printed date could be day/month or month/day. It was read as ${x.invoice_date ?? "?"}. Confirm against the document.`);
  }

  // --- model's own signals -------------------------------------------------
  for (const k of CONFIDENCE_KEYS) {
    const c = x.confidence[k];
    if (c == null) continue;
    if (c < LOW_CONFIDENCE) add("warn", `low_conf_${k}`, k === "line_items" ? "line_items" : k, `The reader was not sure about ${k.replace("_", " ")} (confidence ${Math.round(c * 100)}%).`);
  }
  for (const note of x.quality_notes) add("warn", "quality", "document", `Document quality: ${note}`);

  // --- duplicates ----------------------------------------------------------
  const vk = vendorKey(x.vendor_name);
  const nk = numberKey(x.invoice_number);
  for (const k of ctx.known) {
    const where = k.source === "ledger" ? "already approved" : "uploaded earlier in this batch";
    if (ctx.fileHash && k.fileHash && k.fileHash === ctx.fileHash) {
      add("error", "dup_file", "file", `This exact file is ${where}: ${k.label}.`);
    } else if (vk && nk && k.vendorKey === vk && k.numberKey === nk) {
      add("error", "dup_invoice", "invoice_number", `Same vendor and invoice number as ${k.label} (${where}).`);
    } else if (vk && total != null && k.vendorKey === vk && k.totalCents === total && x.invoice_date && k.date === x.invoice_date) {
      add("warn", "dup_possible", "invoice_number", `Same vendor, date and total as ${k.label} (${where}) but a different invoice number. Could be a re-issue.`);
    }
  }

  const status: Status = issues.some((i) => i.severity === "error")
    ? "blocked"
    : issues.some((i) => i.severity === "warn")
      ? "review"
      : "ready";
  return { status, issues: dedupe(issues) };
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.code}|${i.field}|${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
