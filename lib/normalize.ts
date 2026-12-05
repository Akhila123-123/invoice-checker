import { CONFIDENCE_KEYS, DocType, Extraction, LineItem } from "./types";

const SUFFIX =
  /\b(ltd|limited|llc|inc|incorporated|plc|llp|co|company|corp|corporation|gmbh|pvt|private|the)\b/g;

/** "Northgate Office Supplies Ltd." and "NORTHGATE OFFICE SUPPLIES LIMITED" -> same key. */
export function vendorKey(s?: string | null): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(SUFFIX, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "INV-0042", "inv 42" and "INV/042" -> same key. */
export function numberKey(s?: string | null): string {
  const t = (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return t.replace(/^([a-z]*)0+(?=\d)/, "$1");
}

export const toCents = (n: number | null | undefined): number | null =>
  n == null || !Number.isFinite(n) ? null : Math.round(n * 100);

/** Lenient number parser for when the model returns "1,234.50" or "(120.00)" despite the schema. */
export function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  let t = v.replace(/[^0-9.,()\-]/g, "");
  if (!t) return null;
  const negative = /\(.*\)/.test(t) || t.startsWith("-");
  t = t.replace(/[^0-9.,]/g, "");
  if (!t) return null;
  if (t.includes(".") && t.includes(",")) {
    // whichever separator comes last is the decimal point
    t = t.lastIndexOf(",") > t.lastIndexOf(".") ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  } else if (t.includes(",")) t = /,\d{1,2}$/.test(t) ? t.replace(",", ".") : t.replace(/,/g, "");
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

const str = (v: unknown): string | null => {
  if (typeof v !== "string") return v == null ? null : String(v);
  const t = v.trim();
  return t ? t : null;
};

function isoDate(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) return null;
  return v.trim();
}

const DOC_TYPES: DocType[] = ["invoice", "credit_note", "statement", "other"];

/** Turn whatever the model returned into a well-formed Extraction. Never throws. */
export function coerceExtraction(raw: unknown): Extraction {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const items: LineItem[] = Array.isArray(r.line_items)
    ? r.line_items
        .filter((x) => x && typeof x === "object")
        .map((x) => {
          const li = x as Record<string, unknown>;
          return {
            description: str(li.description) ?? "",
            quantity: toNumber(li.quantity),
            unit_price: toNumber(li.unit_price),
            amount: toNumber(li.amount),
          };
        })
    : [];
  const conf = (r.confidence && typeof r.confidence === "object" ? r.confidence : {}) as Record<
    string,
    unknown
  >;
  const confidence = Object.fromEntries(
    CONFIDENCE_KEYS.map((k) => {
      const n = toNumber(conf[k]);
      return [k, n == null ? null : Math.min(1, Math.max(0, n))];
    }),
  ) as Extraction["confidence"];
  const dt = DOC_TYPES.includes(r.document_type as DocType) ? (r.document_type as DocType) : "other";
  const cur = str(r.currency)?.toUpperCase() ?? null;
  return {
    document_type: dt,
    vendor_name: str(r.vendor_name),
    vendor_tax_id: str(r.vendor_tax_id),
    invoice_number: str(r.invoice_number),
    po_number: str(r.po_number),
    invoice_date: isoDate(r.invoice_date),
    due_date: isoDate(r.due_date),
    date_format_ambiguous: r.date_format_ambiguous === true,
    currency: cur && /^[A-Z]{3}$/.test(cur) ? cur : null,
    line_items: items,
    subtotal: toNumber(r.subtotal),
    tax: toNumber(r.tax),
    total: toNumber(r.total),
    confidence,
    quality_notes: Array.isArray(r.quality_notes)
      ? r.quality_notes.map(str).filter((x): x is string => !!x)
      : [],
  };
}
