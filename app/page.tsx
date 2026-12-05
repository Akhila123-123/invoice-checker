"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { InvoiceCard, Item } from "@/components/InvoiceCard";
import { decisionsToCsv, loadDecisions, saveDecisions } from "@/lib/ledger";
import { numberKey, toCents, vendorKey } from "@/lib/normalize";
import { Decision, Extraction, KnownInvoice, ValidationResult } from "@/lib/types";

async function sha256(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const h = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const known = (x: Extraction, source: KnownInvoice["source"], label: string, hash?: string): KnownInvoice => ({
  source,
  vendorKey: vendorKey(x.vendor_name),
  numberKey: numberKey(x.invoice_number),
  totalCents: toCents(x.total),
  date: x.invoice_date,
  fileHash: hash,
  label,
});

export default function Page() {
  const [items, setItems] = useState<Item[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [over, setOver] = useState(false);
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDecisions(loadDecisions());
    try { setCode(sessionStorage.getItem("ic.code") ?? ""); } catch { /* ignore */ }
    setLoaded(true);
  }, []);
  useEffect(() => { if (loaded) saveDecisions(decisions); }, [decisions, loaded]);
  useEffect(() => { try { sessionStorage.setItem("ic.code", code); } catch { /* ignore */ } }, [code]);

  const patch = useCallback((id: string, p: Partial<Item>) => setItems((cur) => cur.map((i) => (i.id === id ? { ...i, ...p } : i))), []);

  const addFiles = useCallback(async (files: FileList | File[]) => {
    const fresh: Item[] = [];
    for (const file of Array.from(files)) {
      fresh.push({ id: crypto.randomUUID(), file, hash: await sha256(file), url: URL.createObjectURL(file), state: "queued", edited: [], acked: false });
    }
    setItems((cur) => [...cur, ...fresh]);
  }, []);

  // Read one file at a time: friendlier to free-tier rate limits.
  const busy = items.some((i) => i.state === "extracting");
  const next = items.find((i) => i.state === "queued");
  useEffect(() => {
    if (busy || !next) return;
    const id = next.id;
    patch(id, { state: "extracting" });
    (async () => {
      try {
        const fd = new FormData();
        fd.append("file", next.file);
        const res = await fetch("/api/extract", { method: "POST", body: fd, headers: code ? { "x-access-code": code } : {} });
        const json = await res.json().catch(() => ({}));
        if (res.status === 401) setNeedCode(true);
        if (!res.ok) throw new Error(json.error ?? `Server error (${res.status}).`);
        patch(id, { state: "done", x: json.extraction as Extraction, mode: json.mode });
      } catch (e) {
        patch(id, { state: "failed", error: e instanceof Error ? e.message : "Network error." });
      }
    })();
  }, [busy, next, code, patch]);

  // What a given invoice is compared against: approved ones from past sessions + other undecided ones in this batch.
  const knownFor = useMemo(() => {
    const ledger = decisions
      .filter((d) => d.decision === "approved")
      .map<KnownInvoice>((d) => ({ source: "ledger", vendorKey: d.vendorKey, numberKey: d.numberKey, totalCents: d.totalCents, date: d.invoiceDate, fileHash: d.fileHash, label: `${d.invoiceNumber ?? "?"} from ${d.vendorName ?? "?"}` }));
    const approvedIds = new Set(decisions.map((d) => d.id));
    // Only EARLIER uploads in the batch count, so the first copy stays approvable and the later copy gets flagged.
    return (id: string) => [
      ...ledger,
      ...items
        .slice(0, Math.max(0, items.findIndex((i) => i.id === id)))
        .filter((o) => o.x && !o.decision && !approvedIds.has(o.id) && o.state === "done")
        .map((o) => known(o.x!, "queue", `${o.x!.invoice_number ?? "?"} (${o.file.name})`, o.hash)),
    ];
  }, [decisions, items]);

  const decide = (id: string, decision: "approved" | "rejected", v?: ValidationResult) => {
    const it = items.find((i) => i.id === id);
    if (!it?.x) return;
    const d: Decision = {
      id, decision, at: new Date().toISOString(), fileName: it.file.name, fileHash: it.hash,
      vendorName: it.x.vendor_name, invoiceNumber: it.x.invoice_number, vendorKey: vendorKey(it.x.vendor_name), numberKey: numberKey(it.x.invoice_number),
      invoiceDate: it.x.invoice_date, totalCents: toCents(it.x.total), currency: it.x.currency, editedFields: it.edited,
      acknowledgedCodes: decision === "approved" && v ? v.issues.filter((i) => i.severity === "warn").map((i) => i.code) : [],
    };
    setDecisions((cur) => [...cur.filter((x) => x.id !== id), d]);
    patch(id, { decision: d });
  };

  const undo = (id: string) => {
    setDecisions((cur) => cur.filter((x) => x.id !== id));
    patch(id, { decision: undefined, acked: false });
  };
  const retry = (id: string) => patch(id, { state: "queued", error: undefined });
  const remove = (id: string) => setItems((cur) => cur.filter((i) => i.id !== id));

  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([decisionsToCsv(decisions)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = "invoice-decisions.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  const approvedCount = decisions.filter((d) => d.decision === "approved").length;
  const demo = items.some((i) => i.mode === "demo");

  return (
    <main>
      <h1>Invoice Checker</h1>
      <p className="sub">Upload supplier invoices. See what was read, and what is safe to approve.</p>

      <details className="help">
        <summary>How the checks work</summary>
        <div className="legend">
          <span><b>✓ Looks safe</b>: all required fields found, lines and totals add up, dates make sense, not a duplicate. One click to approve.</span>
          <span><b>⚠ Needs a human look</b>: something is uncertain (blurry scan, ambiguous date, low confidence). You must tick that you compared it with the document.</span>
          <span><b>✕ Do not approve yet</b>: something is wrong (missing field, maths does not add up, duplicate, credit note). Correct the fields to match the document or reject.</span>
          <span>The AI only reads the page. The checks are plain rules, not AI opinions. Fields you change are recorded.</span>
        </div>
      </details>

      <div
        className={`drop${over ? " over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void addFiles(e.dataTransfer.files); }}
      >
        <p style={{ margin: "0 0 10px" }}>Drop PDF, PNG, JPEG or WebP invoices here (max 4 MB each)</p>
        <button className="primary" onClick={() => inputRef.current?.click()}>Choose files</button>
        <input ref={inputRef} type="file" hidden multiple accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }} />
      </div>

      {needCode && (
        <div className="banner row">
          <label>This demo needs an access code: <input style={{ width: 160 }} value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <button onClick={() => { setNeedCode(false); setItems((c) => c.map((i) => (i.state === "failed" ? { ...i, state: "queued", error: undefined } : i))); }}>Retry failed</button>
        </div>
      )}
      {demo && <div className="banner">Demo mode: results for the bundled sample files are canned, not read by AI.</div>}

      <div className="toolbar">
        <span className="sub" style={{ margin: 0 }}>
          {items.length} in this session · {approvedCount} approved on this browser
        </span>
        <span className="row">
          <button onClick={exportCsv} disabled={decisions.length === 0}>Export decisions (CSV)</button>
          <button onClick={() => { if (confirm("Forget all approved invoices on this browser? Duplicate detection will stop remembering them.")) setDecisions([]); }} disabled={decisions.length === 0}>Clear history</button>
        </span>
      </div>

      {items.map((it) => (
        <InvoiceCard key={it.id} item={it} known={knownFor(it.id)} onPatch={patch} onApprove={(id, v) => decide(id, "approved", v)} onReject={(id) => decide(id, "rejected")} onUndo={undo} onRetry={retry} onRemove={remove} />
      ))}
    </main>
  );
}
