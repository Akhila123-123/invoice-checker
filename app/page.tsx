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

const money = (c: number | null | undefined) =>
  c == null ? "—" : (c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

const stateLabel = (s: string) =>
  (({ queued: "Queued", extracting: "Reading…", done: "Read", failed: "Failed" }) as Record<string, string>)[s] ?? s;
const stateChip = (s: string) =>
  (({ queued: "", extracting: "info", done: "good", failed: "bad" }) as Record<string, string>)[s] ?? "";

export default function Page() {
  const [items, setItems] = useState<Item[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [cleared, setCleared] = useState<Decision[] | null>(null); // holds cleared history so it can be undone
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "approved" | "rejected">("all");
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
    const url = URL.createObjectURL(new Blob(["\uFEFF" + decisionsToCsv(decisions)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = "invoice-decisions.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  // Clear history, with an Undo that lasts until the page is reloaded.
  const clearHistory = () => {
    if (!confirm("Clear all history?\n\nYou can undo this until you reload the page.\nWhile it is cleared, duplicate detection will NOT remember these invoices.")) return;
    setCleared(decisions);
    setDecisions([]);
  };
  const undoClear = () => {
    if (!cleared) return;
    setDecisions((cur) => {
      const ids = new Set(cur.map((d) => d.id));
      return [...cleared.filter((d) => !ids.has(d.id)), ...cur];
    });
    setCleared(null);
  };

  const approvedCount = decisions.filter((d) => d.decision === "approved").length;
  const rejectedCount = decisions.filter((d) => d.decision === "rejected").length;
  const withWarnings = decisions.filter((d) => d.decision === "approved" && d.acknowledgedCodes.length > 0).length;
  const edited = decisions.filter((d) => d.editedFields.length > 0).length;
  const decided = approvedCount + rejectedCount;
  const approvalRate = decided ? `${Math.round((approvedCount / decided) * 100)}%` : "—";
  const demo = items.some((i) => i.mode === "demo");

  const approvedValue = useMemo(() => {
    const byCur = new Map<string, number>();
    for (const d of decisions) {
      if (d.decision !== "approved" || d.totalCents == null) continue;
      const cur = d.currency || "";
      byCur.set(cur, (byCur.get(cur) ?? 0) + d.totalCents);
    }
    const parts = Array.from(byCur.entries()).map(([cur, c]) => `${cur} ${money(c)}`.trim());
    return parts.length ? parts.join(" · ") : "—";
  }, [decisions]);

  const history = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...decisions]
      .filter((d) => statusFilter === "all" || d.decision === statusFilter)
      .filter((d) => !q || [d.vendorName, d.invoiceNumber, d.fileName].some((v) => (v ?? "").toLowerCase().includes(q)))
      .sort((a, b) => b.at.localeCompare(a.at));
  }, [decisions, query, statusFilter]);

  return (
    <>
      <nav className="vi-nav">
        <div className="vi-nav-in">
          <span className="vi-logo">🧾</span>
          <span className="vi-brand">Invoice Checker</span>
          <div className="vi-tabs">
            <a className="active" href="#top">Overview</a>
            <a href="#upload">Upload</a>
            <a href="#invoices">Invoices</a>
            <a href="#history">History</a>
          </div>
          <span className="vi-pill">
            <i className={`dot${demo ? " demo" : ""}`} />
            {demo ? "Demo data, no AI" : "AI reads · rules decide"}
          </span>
        </div>
      </nav>

      <main id="top">
        <header className="vi-head">
          <div>
            <h1>Invoice Checker &amp; Verification</h1>
            <p className="vi-crumb">Home / Invoice Checker</p>
          </div>
          <div className="row">
            <button className="primary" onClick={() => inputRef.current?.click()}>↑ Upload invoices</button>
            <button onClick={exportCsv} disabled={decisions.length === 0}>Export CSV</button>
          </div>
        </header>

        {needCode && (
          <div className="banner row">
            <label>This demo needs an access code: <input style={{ width: 160 }} value={code} onChange={(e) => setCode(e.target.value)} /></label>
            <button onClick={() => { setNeedCode(false); setItems((c) => c.map((i) => (i.state === "failed" ? { ...i, state: "queued", error: undefined } : i))); }}>Retry failed</button>
          </div>
        )}
        {demo && <div className="banner">Demo mode: results for the bundled sample files are canned, not read by AI.</div>}

        <section className="vi-stats">
          <div className="vi-stat">
            <h3>Invoices this session</h3>
            <div className="big">{items.length}</div>
            <p>Read by the AI</p>
            <div className="foot"><span>{busy ? "Reading now…" : "Idle"}</span><span className="chip">{decisions.length} saved</span></div>
          </div>
          <div className="vi-stat">
            <h3>Approved value</h3>
            <div className="big small">{approvedValue}</div>
            <p>Total of approved invoices</p>
            <div className="foot"><span>On this browser</span><span className="chip good">{approvedCount} approved</span></div>
          </div>
          <div className="vi-stat">
            <h3>Approval rate</h3>
            <div className="big">{approvalRate}</div>
            <p>Approved out of decided</p>
            <div className="foot"><span>{decided} decided</span><span className="chip bad">{rejectedCount} rejected</span></div>
          </div>
          <div className="vi-stat">
            <h3>Needed a human look</h3>
            <div className="big">{withWarnings}</div>
            <p>Approved after a warning</p>
            <div className="foot"><span>Fields corrected</span><span className="chip warn">{edited} edited</span></div>
          </div>
        </section>

        <div className="vi-grid">
          <aside className="vi-left">
            <section id="upload" className="vi-card">
              <h2>Drag &amp; drop invoice upload</h2>
              <div
                className={`drop${over ? " over" : ""}`}
                onDragOver={(e) => { e.preventDefault(); setOver(true); }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => { e.preventDefault(); setOver(false); void addFiles(e.dataTransfer.files); }}
              >
                <p style={{ margin: "0 0 4px" }}>Drag and drop invoice PDF or image here</p>
                <p className="muted" style={{ margin: "0 0 12px", fontSize: 13 }}>PDF, PNG, JPEG, WebP · up to 4 MB each</p>
                <button onClick={() => inputRef.current?.click()}>Browse files</button>
                <input ref={inputRef} type="file" hidden multiple accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }} />
              </div>
            </section>

            <section className="vi-card">
              <h2>Active invoices <span className="chip">{items.length}</span></h2>
              {items.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>Nothing uploaded yet.</p>
              ) : (
                <ul className="vi-queue">
                  {items.map((it) => (
                    <li key={it.id}>
                      <a className="vi-q" href={`#inv-${it.id}`}>
                        {it.file.type.startsWith("image/") ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img className="thumb" src={it.url} alt="" />
                        ) : (
                          <span className="thumb pdf">PDF</span>
                        )}
                        <span className="meta">
                          <b>{it.file.name}</b>
                          <small>{fmtSize(it.file.size)}</small>
                          <span className="bar"><i className={it.state === "extracting" ? "run" : it.state === "queued" ? "q" : "full"} /></span>
                          {it.x && (
                            <small>
                              {it.x.vendor_name ?? "Vendor not found"} · {it.x.invoice_date ?? "no date"} · {String(it.x.total ?? "—")}
                            </small>
                          )}
                          <span className="chips">
                            <span className={`chip ${stateChip(it.state)}`}>{stateLabel(it.state)}</span>
                            {it.decision && (
                              <span className={`chip ${it.decision.decision === "approved" ? "good" : "bad"}`}>
                                {it.decision.decision === "approved" ? "Approved" : "Rejected"}
                              </span>
                            )}
                          </span>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>

          <div className="vi-right">
            <details className="help">
              <summary>How the checks work</summary>
              <div className="legend">
                <span><b>✓ Looks safe</b>: all required fields found, lines and totals add up, dates make sense, not a duplicate. One click to approve.</span>
                <span><b>⚠ Needs a human look</b>: something is uncertain (blurry scan, ambiguous date, low confidence). You must tick that you compared it with the document.</span>
                <span><b>✕ Do not approve yet</b>: something is wrong (missing field, maths does not add up, duplicate, credit note). Correct the fields to match the document or reject.</span>
                <span>The AI only reads the page. The checks are plain rules, not AI opinions. Fields you change are recorded.</span>
              </div>
            </details>

            <section id="invoices">
              <h2 className="vi-h2">Parsed invoices</h2>
              {items.length === 0 ? (
                <div className="vi-empty">
                  <b>No invoices yet</b>
                  <span>Upload an invoice and its extracted fields, checks and approval controls will appear here.</span>
                </div>
              ) : (
                items.map((it) => (
                  <div key={it.id} id={`inv-${it.id}`} className="vi-invwrap">
                    <InvoiceCard item={it} known={knownFor(it.id)} onPatch={patch} onApprove={(id, v) => decide(id, "approved", v)} onReject={(id) => decide(id, "rejected")} onUndo={undo} onRetry={retry} onRemove={remove} />
                  </div>
                ))
              )}
            </section>

            <section id="history" className="vi-card">
              <div className="vi-cardhead">
                <h2>Decision history <span className="chip">{decisions.length}</span></h2>
                <div className="row">
                  <button onClick={exportCsv} disabled={decisions.length === 0}>Export CSV</button>
                  <button onClick={clearHistory} disabled={decisions.length === 0}>Clear history</button>
                  {cleared && cleared.length > 0 && (
                    <button className="primary" onClick={undoClear}>Undo clear ({cleared.length})</button>
                  )}
                </div>
              </div>
              {decisions.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  No decisions yet. Approve or reject an invoice and it will appear here.
                  {cleared && cleared.length > 0 ? " History was cleared: use “Undo clear” to bring it back." : ""}
                </p>
              ) : (
                <>
                  <div className="row" style={{ marginBottom: 12 }}>
                    <input style={{ width: 260 }} placeholder="Search vendor, number or file" value={query} onChange={(e) => setQuery(e.target.value)} />
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as "all" | "approved" | "rejected")}>
                      <option value="all">All</option>
                      <option value="approved">Approved</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                      <thead>
                        <tr style={{ textAlign: "left" }}>
                          <th style={{ padding: 8 }}>When</th>
                          <th style={{ padding: 8 }}>Decision</th>
                          <th style={{ padding: 8 }}>Vendor</th>
                          <th style={{ padding: 8 }}>Invoice no.</th>
                          <th style={{ padding: 8, textAlign: "right" }}>Total</th>
                          <th style={{ padding: 8 }}>Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {history.map((d) => (
                          <tr key={d.id}>
                            <td style={{ padding: 8, whiteSpace: "nowrap" }}>{new Date(d.at).toLocaleString()}</td>
                            <td style={{ padding: 8 }}>
                              <span className={`chip ${d.decision === "approved" ? "good" : "bad"}`}>{d.decision === "approved" ? "Approved" : "Rejected"}</span>
                            </td>
                            <td style={{ padding: 8 }}>{d.vendorName ?? "?"}</td>
                            <td style={{ padding: 8 }}>{d.invoiceNumber ?? "?"}</td>
                            <td style={{ padding: 8, textAlign: "right", whiteSpace: "nowrap" }}>{d.currency ?? ""} {money(d.totalCents)}</td>
                            <td style={{ padding: 8, fontSize: 12, opacity: 0.8 }}>
                              {d.editedFields.length > 0 ? `Edited: ${d.editedFields.join(", ")}. ` : ""}
                              {d.acknowledgedCodes.length > 0 ? `Warnings acknowledged: ${d.acknowledgedCodes.join(", ")}.` : ""}
                            </td>
                          </tr>
                        ))}
                        {history.length === 0 && (
                          <tr><td colSpan={6} style={{ padding: 12, opacity: 0.7 }}>Nothing matches your search.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          </div>
        </div>

        <footer className="vi-foot">The AI reads the invoice. Plain rules decide what is safe to approve. A clerk makes the final click.</footer>
      </main>
    </>
  );
}
