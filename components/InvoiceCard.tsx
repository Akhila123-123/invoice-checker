"use client";

import { useMemo } from "react";
import { validate } from "@/lib/validate";
import { Decision, Extraction, Issue, KnownInvoice, LineItem, ValidationResult } from "@/lib/types";

export interface Item {
  id: string;
  file: File;
  hash: string;
  url: string;
  state: "queued" | "extracting" | "done" | "failed";
  error?: string;
  mode?: string;
  x?: Extraction;
  edited: string[];
  acked: boolean;
  decision?: Decision;
}

const EXPECTED_CURRENCY = process.env.NEXT_PUBLIC_EXPECTED_CURRENCY || undefined;

const BADGE: Record<ValidationResult["status"], { label: string; text: string }> = {
  ready: { label: "✓ Looks safe to approve", text: "No problems found by the checks. A clerk still makes the final call." },
  review: { label: "⚠ Needs a human look", text: "Compare the highlighted items with the document, then confirm." },
  blocked: { label: "✕ Do not approve yet", text: "Fix the highlighted fields to match the document, or reject." },
};
const SEV_LABEL = { error: "Problem", warn: "Check", info: "Note" } as const;

export function InvoiceCard(props: {
  item: Item;
  known: KnownInvoice[];
  onPatch: (id: string, patch: Partial<Item>) => void;
  onApprove: (id: string, v: ValidationResult) => void;
  onReject: (id: string) => void;
  onUndo: (id: string) => void;
  onRetry: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const { item, known, onPatch } = props;
  const result = useMemo(
    () => (item.x ? validate(item.x, { known, fileHash: item.hash, expectedCurrency: EXPECTED_CURRENCY }) : null),
    [item.x, item.hash, known],
  );

  const isPdf = item.file.type === "application/pdf" || item.file.name.toLowerCase().endsWith(".pdf");

  const head = (badge: React.ReactNode) => (
    <div className="card-head">
      <span className="name">{item.file.name}</span>
      {badge}
      {item.mode === "demo" && <span className="badge neutral">demo data, no AI</span>}
    </div>
  );

  if (item.state === "queued" || item.state === "extracting") {
    return (
      <div className="card">
        {head(<span className="badge neutral"><span className="spinner" />{item.state === "queued" ? "Waiting…" : "Reading invoice…"}</span>)}
      </div>
    );
  }
  if (item.state === "failed" || !item.x || !result) {
    return (
      <div className="card">
        {head(<span className="badge blocked">Could not read</span>)}
        <div className="done">
          <span className="err-text">{item.error ?? "Unknown error."} Nothing was approved. Enter this invoice by hand.</span>
          <button onClick={() => props.onRetry(item.id)}>Try again</button>
          <button onClick={() => props.onRemove(item.id)}>Remove</button>
        </div>
      </div>
    );
  }

  const x = item.x;
  const flagFor = (field: string) => {
    const hit = result.issues.filter((i) => i.field === field);
    return hit.some((i) => i.severity === "error") ? "flag-error" : hit.some((i) => i.severity === "warn") ? "flag-warn" : "";
  };
  const set = (patch: Partial<Extraction>, key: string) =>
    onPatch(item.id, { x: { ...x, ...patch }, edited: item.edited.includes(key) ? item.edited : [...item.edited, key], acked: false });
  const setLine = (i: number, patch: Partial<LineItem>) =>
    set({ line_items: x.line_items.map((l, j) => (j === i ? { ...l, ...patch } : l)) }, `line_items[${i}]`);
  const cls = (field: string, key = field) => [flagFor(field), item.edited.includes(key) ? "edited" : ""].join(" ").trim();
  const numVal = (v: number | null) => (v == null ? "" : v);
  const parse = (s: string) => (s === "" ? null : Number(s));

  const text = (label: string, key: keyof Extraction & string, type = "text") => (
    <label className="f">
      {label}
      <input
        type={type}
        className={cls(key)}
        value={(x[key] as string | null) ?? ""}
        onChange={(e) => set({ [key]: e.target.value || null } as Partial<Extraction>, key)}
      />
    </label>
  );
  const money = (label: string, key: "subtotal" | "tax" | "total") => (
    <label className="f">
      {label}
      <input type="number" step="0.01" className={cls(key)} value={numVal(x[key])} onChange={(e) => set({ [key]: parse(e.target.value) } as Partial<Extraction>, key)} />
    </label>
  );

  if (item.decision) {
    const ok = item.decision.decision === "approved";
    return (
      <div className="card">
        {head(<span className={`badge ${ok ? "ready" : "blocked"}`}>{ok ? "Approved" : "Rejected"}</span>)}
        <div className="done">
          <span>
            {x.vendor_name ?? "?"} · {x.invoice_number ?? "?"} · {x.currency ?? ""} {x.total ?? "?"}
            {item.decision.editedFields.length > 0 && ` · you corrected: ${item.decision.editedFields.join(", ")}`}
          </span>
          <button onClick={() => props.onUndo(item.id)}>Undo</button>
        </div>
      </div>
    );
  }

  const hasWarn = result.issues.some((i) => i.severity === "warn");
  // Anything the clerk typed over needs an explicit confirmation, even if every rule now passes:
  // "fixing" a figure that is wrong on the document itself would approve an amount the supplier never billed.
  const edited = item.edited.length > 0;
  const needsAck = result.status === "review" || (result.status === "ready" && edited);
  const canApprove = result.status !== "blocked" && (!needsAck || item.acked);
  const byOrder = [...result.issues].sort((a, b) => ({ error: 0, warn: 1, info: 2 })[a.severity] - ({ error: 0, warn: 1, info: 2 })[b.severity]);

  return (
    <div className="card">
      {head(<span className={`badge ${result.status}`}>{BADGE[result.status].label}</span>)}
      <div className="card-body">
        <div className="preview">
          {isPdf ? <iframe src={item.url} title={`Preview of ${item.file.name}`} /> : /* eslint-disable-next-line @next/next/no-img-element */ <img src={item.url} alt={`Preview of ${item.file.name}`} />}
        </div>
        <div className="detail">
          {byOrder.length === 0 ? (
            <div className="ok-line">All checks passed: required fields present, arithmetic adds up, dates sensible, not a duplicate.</div>
          ) : (
            <ul className="issues">
              {byOrder.map((i: Issue, n) => (
                <li key={n} className={i.severity}>
                  <b>{SEV_LABEL[i.severity]}</b>
                  <span>{i.message}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="fields">
            {text("Vendor", "vendor_name")}
            {text("Invoice number", "invoice_number")}
            {text("PO number", "po_number")}
            {text("Invoice date", "invoice_date", "date")}
            {text("Due date", "due_date", "date")}
            <label className="f">
              Currency
              <input className={cls("currency")} value={x.currency ?? ""} maxLength={3} onChange={(e) => set({ currency: e.target.value.toUpperCase() || null }, "currency")} />
            </label>
          </div>

          <table className="lines">
            <thead>
              <tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th><th /></tr>
            </thead>
            <tbody>
              {x.line_items.map((l, i) => (
                <tr key={i}>
                  <td><input aria-label={`Line ${i + 1} description`} className={cls(`line_items[${i}]`)} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></td>
                  <td className="n"><input aria-label={`Line ${i + 1} quantity`} type="number" step="any" className={cls(`line_items[${i}]`)} value={numVal(l.quantity)} onChange={(e) => setLine(i, { quantity: parse(e.target.value) })} /></td>
                  <td className="n"><input aria-label={`Line ${i + 1} unit price`} type="number" step="0.01" className={cls(`line_items[${i}]`)} value={numVal(l.unit_price)} onChange={(e) => setLine(i, { unit_price: parse(e.target.value) })} /></td>
                  <td className="n"><input aria-label={`Line ${i + 1} amount`} type="number" step="0.01" className={cls(`line_items[${i}]`)} value={numVal(l.amount)} onChange={(e) => setLine(i, { amount: parse(e.target.value) })} /></td>
                  <td><button aria-label={`Remove line ${i + 1}`} onClick={() => set({ line_items: x.line_items.filter((_, j) => j !== i) }, "line_items")}>×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button onClick={() => set({ line_items: [...x.line_items, { description: "", quantity: null, unit_price: null, amount: null }] }, "line_items")}>+ Add line</button>

          <div className="fields" style={{ marginTop: 12 }}>
            {money("Subtotal", "subtotal")}
            {money("Tax", "tax")}
            {money("Total", "total")}
          </div>

          <div className="actions">
            <span className="why">{BADGE[result.status].text}</span>
            {needsAck && (
              <label className="ack">
                <input type="checkbox" checked={item.acked} onChange={(e) => onPatch(item.id, { acked: e.target.checked })} />
                <span>
                  {edited && "You changed fields from what was read. "}
                  {hasWarn || edited ? "I have compared every highlighted or changed item with the document, and the amounts match what the supplier billed." : ""}
                </span>
              </label>
            )}
            <button className="danger" onClick={() => props.onReject(item.id)}>Reject</button>
            <button className="primary" disabled={!canApprove} onClick={() => props.onApprove(item.id, result)}>Approve</button>
          </div>
        </div>
      </div>
    </div>
  );
}
