import { describe, expect, it } from "vitest";
import { coerceExtraction, numberKey, toNumber, vendorKey } from "../lib/normalize";
import { validate } from "../lib/validate";
import { Extraction, KnownInvoice } from "../lib/types";

const NOW = new Date("2026-12-05T00:00:00Z");

const good = (over: Partial<Extraction> = {}): Extraction => ({
  document_type: "invoice",
  vendor_name: "Northgate Office Supplies Ltd",
  vendor_tax_id: null,
  invoice_number: "INV-0042",
  po_number: null,
  invoice_date: "2026-11-10",
  due_date: "2026-12-10",
  date_format_ambiguous: false,
  currency: "GBP",
  line_items: [
    { description: "Paper", quantity: 10, unit_price: 5, amount: 50 },
    { description: "Toner", quantity: 2, unit_price: 25, amount: 50 },
  ],
  subtotal: 100,
  tax: 20,
  total: 120,
  confidence: { vendor_name: 0.99, invoice_number: 0.98, invoice_date: 0.97, total: 0.99, line_items: 0.95 },
  quality_notes: [],
  ...over,
});

const run = (x: Extraction, known: KnownInvoice[] = [], extra = {}) => validate(x, { known, now: NOW, ...extra });
const codes = (r: ReturnType<typeof run>) => r.issues.map((i) => i.code);

describe("validate", () => {
  it("a clean invoice is ready", () => {
    expect(run(good())).toEqual({ status: "ready", issues: [] });
  });

  it("flags a total that does not add up and blocks", () => {
    const r = run(good({ total: 1120 }));
    expect(r.status).toBe("blocked");
    expect(codes(r)).toContain("total_mismatch");
  });

  it("flags lines that do not add up to the subtotal", () => {
    const r = run(good({ subtotal: 90, total: 110 }));
    expect(codes(r)).toContain("lines_vs_subtotal");
    expect(r.status).toBe("blocked");
  });

  it("tolerates 1p rounding on tax", () => {
    expect(run(good({ tax: 20.01 })).status).toBe("ready");
  });

  it("uses line sum when there is no subtotal", () => {
    const r = run(good({ subtotal: null, total: 150 }));
    expect(codes(r)).toContain("total_mismatch");
  });

  it("warns on a line whose qty x price is not its amount", () => {
    const x = good();
    x.line_items[0].amount = 60;
    x.subtotal = 110;
    x.total = 130;
    const r = run(x);
    expect(codes(r)).toContain("line_math");
    expect(r.status).toBe("review");
  });

  it("blocks missing required fields", () => {
    const r = run(good({ invoice_number: null, total: null, vendor_name: null }));
    expect(codes(r)).toEqual(expect.arrayContaining(["missing_number", "missing_total", "missing_vendor"]));
    expect(r.status).toBe("blocked");
  });

  it("blocks credit notes and non-invoices", () => {
    expect(codes(run(good({ document_type: "credit_note", total: -120, subtotal: -100, tax: -20, line_items: [] })))).toContain("credit_note");
    expect(codes(run(good({ document_type: "statement" })))).toContain("not_invoice");
  });

  it("rejects impossible dates", () => {
    expect(codes(run(good({ invoice_date: "2026-02-30" })))).toContain("bad_date");
  });

  it("warns on future, stale, and due-before-invoice dates", () => {
    expect(codes(run(good({ invoice_date: "2027-03-01", due_date: null })))).toContain("future_date");
    expect(codes(run(good({ invoice_date: "2024-01-01", due_date: null })))).toContain("stale");
    expect(codes(run(good({ due_date: "2026-11-01" })))).toContain("due_before_invoice");
  });

  it("warns when the date is ambiguous", () => {
    const r = run(good({ date_format_ambiguous: true }));
    expect(codes(r)).toContain("ambiguous_date");
    expect(r.status).toBe("review");
  });

  it("warns on low model confidence and quality notes", () => {
    const r = run(good({ confidence: { ...good().confidence, total: 0.6 }, quality_notes: ["blurry"] }));
    expect(codes(r)).toEqual(expect.arrayContaining(["low_conf_total", "quality"]));
  });

  it("warns on missing or unexpected currency", () => {
    expect(codes(run(good({ currency: null })))).toContain("missing_currency");
    expect(codes(run(good({ currency: "USD" }), [], { expectedCurrency: "GBP" }))).toContain("unexpected_currency");
  });

  it("blocks an already-approved invoice even with different formatting", () => {
    const known: KnownInvoice[] = [{ source: "ledger", vendorKey: vendorKey("NORTHGATE OFFICE SUPPLIES LIMITED"), numberKey: numberKey("inv 42"), totalCents: 12000, date: "2026-11-10", label: "INV-42" }];
    const r = run(good(), known);
    expect(codes(r)).toContain("dup_invoice");
    expect(r.status).toBe("blocked");
  });

  it("blocks a byte-identical file", () => {
    const known: KnownInvoice[] = [{ source: "ledger", vendorKey: "other", numberKey: "x", totalCents: 1, date: null, fileHash: "abc", label: "x" }];
    expect(codes(run(good(), known, { fileHash: "abc" }))).toContain("dup_file");
  });

  it("warns (not blocks) on same vendor+date+total with a different number", () => {
    const known: KnownInvoice[] = [{ source: "queue", vendorKey: vendorKey("Northgate Office Supplies"), numberKey: "inv99", totalCents: 12000, date: "2026-11-10", label: "INV-99" }];
    const r = run(good(), known);
    expect(codes(r)).toContain("dup_possible");
    expect(r.status).toBe("review");
  });

  it("does not call different vendors with the same invoice number duplicates", () => {
    const known: KnownInvoice[] = [{ source: "ledger", vendorKey: "acme", numberKey: numberKey("INV-0042"), totalCents: 5, date: null, label: "acme" }];
    expect(run(good(), known).status).toBe("ready");
  });
});

describe("normalize", () => {
  it("vendorKey ignores case, punctuation and legal suffix", () => {
    expect(vendorKey("Smith & Sons Ltd.")).toBe(vendorKey("SMITH AND SONS LIMITED"));
  });
  it("numberKey ignores separators and leading zeros", () => {
    expect(numberKey("INV-0042")).toBe(numberKey("inv/42"));
    expect(numberKey("2026-0007")).not.toBe(numberKey("2026-7x"));
  });
  it("toNumber handles messy strings", () => {
    expect(toNumber("1,234.50")).toBe(1234.5);
    expect(toNumber("£(120.00)")).toBe(-120);
    expect(toNumber("1.234,50")).toBe(1234.5);
    expect(toNumber("abc")).toBeNull();
    expect(toNumber(NaN)).toBeNull();
  });
  it("coerceExtraction never throws on junk and rejects non-ISO dates", () => {
    const x = coerceExtraction({ invoice_date: "04/05/2026", total: "12.00", document_type: "bogus", line_items: [null, { description: 5 }] });
    expect(x.invoice_date).toBeNull();
    expect(x.total).toBe(12);
    expect(x.document_type).toBe("other");
    expect(x.line_items).toHaveLength(1);
    expect(coerceExtraction("garbage").line_items).toEqual([]);
  });
});
