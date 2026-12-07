export interface LineItem {
  description: string;
  quantity: number | null;
  unit_price: number | null;
  amount: number | null;
}

export type DocType = "invoice" | "credit_note" | "statement" | "other";

export const CONFIDENCE_KEYS = [
  "vendor_name",
  "invoice_number",
  "invoice_date",
  "total",
  "line_items",
] as const;
export type ConfidenceKey = (typeof CONFIDENCE_KEYS)[number];

/** What the model reads off the page. Everything is as printed, never "fixed". */
export interface Extraction {
  document_type: DocType;
  vendor_name: string | null;
  vendor_tax_id: string | null;
  invoice_number: string | null;
  po_number: string | null;
  /** ISO yyyy-mm-dd, or null if absent/unreadable */
  invoice_date: string | null;
  due_date: string | null;
  /** true when the printed date could be read as dd/mm or mm/dd (both parts <= 12) */
  date_format_ambiguous: boolean;
  /** ISO 4217 code, or null if not printed */
  currency: string | null;
  line_items: LineItem[];
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  /** 0..1 per key field. A hint, not a guarantee. */
  confidence: Record<ConfidenceKey, number | null>;
  /** Legibility problems the model noticed: skew, blur, handwriting, cut-off, etc. */
  quality_notes: string[];
}

export type Severity = "error" | "warn" | "info";

export interface Issue {
  code: string;
  severity: Severity;
  /** field key used to highlight the input, e.g. "total", "line_items[2]" */
  field: string;
  message: string;
}

export type Status = "ready" | "review" | "blocked";

export interface KnownInvoice {
  source: "ledger" | "queue";
  vendorKey: string;
  numberKey: string;
  totalCents: number | null;
  date: string | null;
  fileHash?: string;
  label: string;
}

export interface ValidationResult {
  status: Status;
  issues: Issue[];
}

export interface Decision {
  id: string;
  decision: "approved" | "rejected";
  at: string;
  fileName: string;
  fileHash: string;
  vendorName: string | null;
  invoiceNumber: string | null;
  vendorKey: string;
  numberKey: string;
  invoiceDate: string | null;
  totalCents: number | null;
  currency: string | null;
  editedFields: string[];
  acknowledgedCodes: string[];
  /** What the checks said when the clerk decided: ready, review or blocked. Older records do not have it. */
  verdict?: Status;
  /** Plain-language reasons from the checks at the time of the decision. */
  reasons?: string[];
  /** Free-text reason the clerk typed when rejecting. */
  note?: string;
}
