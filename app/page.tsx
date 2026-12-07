"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { InvoiceCard, Item } from "@/components/InvoiceCard";
import { decisionsToCsv, loadDecisions, saveDecisions } from "@/lib/ledger";
import { numberKey, toCents, vendorKey } from "@/lib/normalize";
import { Decision, Extraction, Issue, KnownInvoice, Status, ValidationResult } from "@/lib/types";
import { validate } from "@/lib/validate";

const EXPECTED_CURRENCY = process.env.NEXT_PUBLIC_EXPECTED_CURRENCY || undefined;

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
  (({ queued: "", extracting: "info", done: "", failed: "bad" }) as Record<string, string>)[s] ?? "";

const VERDICT: Record<Status, { label: string; chip: string }> = {
  ready: { label: "✓ Looks safe", chip: "good" },
  review: { label: "⚠ Needs a human look", chip: "warn" },
  blocked: { label: "✕ Do not approve yet", chip: "bad" },
};
const SEV_WORD: Record<string, string> = { error: "Problem", warn: "Check", info: "Note" };
const RANK: Record<string, number> = { error: 0, warn: 1, info: 2 };
const bySeverity = (a: Issue, b: Issue) => RANK[a.severity] - RANK[b.severity];
const reasonText = (i: Issue) => `${SEV_WORD[i.severity] ?? "Note"}: ${i.message}`;
const reasonClass = (r: string) => (r.startsWith("Problem") ? "error" : r.startsWith("Check") ? "warn" : "info");

// ---- Files and folders -----------------------------------------------------
const OK_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
const OK_EXT = /\.(pdf|png|jpe?g|webp)$/i;
const isSupported = (f: File) => OK_TYPES.includes(f.type) || OK_EXT.test(f.name);

interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  file?: (ok: (f: File) => void, fail?: () => void) => void;
  createReader?: () => { readEntries: (ok: (e: FsEntry[]) => void, fail?: () => void) => void };
}

async function walk(entry: FsEntry, out: File[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const f = await new Promise<File | null>((res) => entry.file!((x) => res(x), () => res(null)));
    if (f) out.push(f);
  } else if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise<FsEntry[]>((res) => reader.readEntries((e) => res(e), () => res([])));
      if (batch.length === 0) break;
      for (const e of batch) await walk(e, out);
    }
  }
}

/** Reads files from a drop, including whole folders (and their subfolders). */
async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  // The browser empties the drop data after the event, so grab every entry before awaiting anything.
  const entries = Array.from(dt.items ?? []).map((i) =>
    i.kind === "file" ? (i.webkitGetAsEntry?.() as unknown as FsEntry | null) : null,
  );
  if (!entries.some(Boolean)) return Array.from(dt.files);
  const out: File[] = [];
  for (const e of entries) if (e) await walk(e, out);
  return out;
}

const folderAttrs = { webkitdirectory: "" } as unknown as React.InputHTMLAttributes<HTMLInputElement>;

export default function Page() {
  const [items, setItems] = useState<Item[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [cleared, setCleared] = useState<Decision[] | null>(null); // holds cleared history so it can be undone
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "approved" | "rejected">("all");
  const [over, setOver] = useState(false);
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDecisions(loadDecisions());
    try { setCode(sessionStorage.getItem("ic.code") ?? ""); } catch { /* ignore */ }
    setLoaded(true);
  }, []);
  useEffect(() => { if (loaded) saveDecisions(decisions); }, [decisions, loaded]);
  useEffect(() => { try { sessionStorage.setItem("ic.code", code); } catch { /* ignore */ } }, [code]);

  const patch = useCallback((id: string, p: Partial<Item>) => setItems((cur) => cur.map((i) => (i.id === id ? { ...i, ...p } : i))), []);

  const addFiles = useCallback(async (files: FileList | File[]) => {
    const all = Array.from(files);
    if (all.length === 0) {
      setNotice("No files found. Drop PDF, PNG, JPEG or WebP files, or a folder that contains them.");
      return;
    }
    const good = all.filter(isSupported);
    const skipped = all.length - good.length;
    if (good.length === 0) {
      setNotice("None of those files can be read. Only PDF, PNG, JPEG and WebP files are supported.");
      return;
    }
    setNotice(skipped > 0 ? `Added ${good.length} file${good.length === 1 ? "" : "s"}. Skipped ${skipped} that ${skipped === 1 ? "is" : "are"} not PDF, PNG, JPEG or WebP.` : null);
    const fresh: Item[] = [];
    for (const file of good) {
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

  const decide = (id: string, decision: "approved" | "rejected", v?: ValidationResult, note?: string) => {
    const it = items.find((i) => i.id === id);
    if (!it?.x) return;
    const res = v ?? validate(it.x, { known: knownFor(id), fileHash: it.hash, expectedCurrency: EXPECTED_CURRENCY });
    const d: Decision = {
      id, decision, at: new Date().toISOString(), fileName: it.file.name, fileHash: it.hash,
      vendorName: it.x.vendor_name, invoiceNumber: it.x.invoice_number, vendorKey: vendorKey(it.x.vendor_name), numberKey: numberKey(it.x.invoice_number),
      invoiceDate: it.x.invoice_date, totalCents: toCents(it.x.total), currency: it.x.currency, editedFields: it.edited,
      acknowledgedCodes: decision === "approved" ? res.issues.filter((i) => i.severity === "warn").map((i) => i.code) : [],
      verdict: res.status,
      reasons: [...res.issues].sort(bySeverity).map(reasonText),
      note: note && note.trim() ? note.trim() : undefined,
    };
    setDecisions((cur) => [...cur.filter((x) => x.id !== id), d]);
    patch(id, { decision: d });
  };

  const reject = (id: string) => {
    const note = window.prompt("Why are you rejecting this invoice? (optional, it is saved in the history and the CSV)", "");
    if (note === null) return; // cancelled: do nothing
    decide(id, "rejected", undefined, note);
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
      .filter((d) => !q || [d.vendorName, d.invoiceNumber, d.fileName, d.note, ...(d.reasons ?? [])].some((v) => (v ?? "").toLowerCase().includes(q)))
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
            <button onClick={() => folderRef.current?.click()}>Upload a folder</button>
            <button onClick={exportCsv} disabled={decisions.length === 0}>Export CSV</button>
          </div>
        </header>

        {needCode && (
          <div className="banner row">
            <label>This demo needs an access code: <input style={{ width: 160 }} value={code} onChange={(e) => setCode(e.target.value)} /></label>
            <button onClick={() => { setNeedCode(false); setItems((c) => c.map((i) => (i.state === "failed" ? { ...i, state: "queued", error: undefined } : i))); }}>Retry failed</button>
          </div>
        )}
        {notice && (
          <div className="banner row">
            <span style={{ flex: 1 }}>{notice}</span>
            <button onClick={() => setNotice(null)}>Dismiss</button>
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
              <h2>Upload invoices</h2>
              <div
                className={`drop${over ? " over" : ""}`}
                onDragOver={(e) => { e.preventDefault(); setOver(true); }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => { e.preventDefault(); setOver(false); void filesFromDrop(e.dataTransfer).then(addFiles); }}
              >
                <p style={{ margin: "0 0 4px" }}>Drop invoice files or a whole folder here</p>
                <p className="muted" style={{ margin: "0 0 12px", fontSize: 13 }}>PDF, PNG, JPEG, WebP · up to 4 MB each · subfolders are included</p>
                <div className="row" style={{ justifyContent: "center" }}>
                  <button onClick={() => inputRef.current?.click()}>Browse files</button>
                  <button onClick={() => folderRef.current?.click()}>Upload a folder</button>
                </div>
                <input ref={inputRef} type="file" hidden multiple accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }} />
                <input ref={folderRef} type="file" hidden multiple {...folderAttrs} onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }} />
              </div>
            </section>

            <section className="vi-card">
              <h2>Active invoices <span className="chip">{items.length}</span></h2>
              {items.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>Nothing uploaded yet.</p>
              ) : (
                <ul className="vi-queue">
                  {items.map((it) => {
                    const v = it.x
                      ? validate(it.x, { known: knownFor(it.id), fileHash: it.hash, expectedCurrency: EXPECTED_CURRENCY })
                      : null;
                    const reasons = v ? [...v.issues].filter((i) => i.severity !== "info").sort(bySeverity) : [];
                    return (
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
                              {(it.state !== "done" || !v) && <span className={`chip ${stateChip(it.state)}`}>{stateLabel(it.state)}</span>}
                              {v && !it.decision && <span className={`chip ${VERDICT[v.status].chip}`}>{VERDICT[v.status].label}</span>}
                              {it.decision && (
                                <span className={`chip ${it.decision.decision === "approved" ? "good" : "bad"}`}>
                                  {it.decision.decision === "approved" ? "Approved" : "Rejected"}
                                </span>
                              )}
                            </span>
                            {it.state === "failed" && <small className="bad-text">{it.error ?? "Could not read this file."}</small>}
                            {v && !it.decision && v.status === "ready" && <small className="good-text">All checks passed.</small>}
                            {v && !it.decision && reasons.length > 0 && (
                              <ul className="vi-reasons">
                                {reasons.slice(0, 2).map((r, n) => (
                                  <li key={n} className={r.severity}>{r.message}</li>
                                ))}
                                {reasons.length > 2 && <li className="more">+{reasons.length - 2} more on the card</li>}
                              </ul>
                            )}
                          </span>
                        </a>
                      </li>
                    );
                  })}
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
                  <span>Upload files or a folder. Each invoice appears here with its verdict, the reasons, the fields and the approval controls.</span>
                </div>
              ) : (
                items.map((it) => (
                  <div key={it.id} id={`inv-${it.id}`} className="vi-invwrap">
                    <InvoiceCard item={it} known={knownFor(it.id)} onPatch={patch} onApprove={(id, v) => decide(id, "approved", v)} onReject={reject} onUndo={undo} onRetry={retry} onRemove={remove} />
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
                  No decisions yet. Approve or reject an invoice and it will appear here with the reasons.
                  {cleared && cleared.length > 0 ? " History was cleared: use “Undo clear” to bring it back." : ""}
                </p>
              ) : (
                <>
                  <div className="row" style={{ marginBottom: 12 }}>
                    <input style={{ width: 280 }} placeholder="Search vendor, number, file or reason" value={query} onChange={(e) => setQuery(e.target.value)} />
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as "all" | "approved" | "rejected")}>
                      <option value="all">All</option>
                      <option value="approved">Approved</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table className="hist">
                      <thead>
                        <tr>
                          <th>When</th>
                          <th>Decision</th>
                          <th>Vendor</th>
                          <th>Invoice no.</th>
                          <th className="r">Total</th>
                          <th>Why</th>
                        </tr>
                      </thead>
                      <tbody>
                        {history.map((d) => (
                          <tr key={d.id}>
                            <td className="nw">{new Date(d.at).toLocaleString()}</td>
                            <td><span className={`chip ${d.decision === "approved" ? "good" : "bad"}`}>{d.decision === "approved" ? "Approved" : "Rejected"}</span></td>
                            <td>{d.vendorName ?? "?"}</td>
                            <td>{d.invoiceNumber ?? "?"}</td>
                            <td className="r nw">{d.currency ?? ""} {money(d.totalCents)}</td>
                            <td className="why-cell">
                              {d.verdict && <span className={`chip ${VERDICT[d.verdict].chip}`}>Checks said: {VERDICT[d.verdict].label}</span>}
                              {d.note && <div className="note"><b>Rejected because:</b> {d.note}</div>}
                              {d.reasons && d.reasons.length > 0 && (
                                <ul className="vi-reasons">
                                  {d.reasons.slice(0, 4).map((r, n) => (
                                    <li key={n} className={reasonClass(r)}>{r.replace(/^(Problem|Check|Note): /, "")}</li>
                                  ))}
                                  {d.reasons.length > 4 && <li className="more">+{d.reasons.length - 4} more (see the CSV)</li>}
                                </ul>
                              )}
                              {d.editedFields.length > 0 && <div className="sub-note">Edited: {d.editedFields.join(", ")}</div>}
                              {d.acknowledgedCodes.length > 0 && <div className="sub-note">Warnings acknowledged: {d.acknowledgedCodes.join(", ")}</div>}
                            </td>
                          </tr>
                        ))}
                        {history.length === 0 && (
                          <tr><td colSpan={6} className="muted">Nothing matches your search.</td></tr>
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
