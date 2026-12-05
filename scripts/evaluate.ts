/**
 * Runs every file in /samples through the running app's /api/extract, compares the reading with
 * samples/expected.json, runs the validation rules (simulating a clerk who approves anything marked
 * "ready", in filename order), and prints a markdown table for the verification log.
 *
 *   npm run dev            (in another terminal, with GEMINI_API_KEY set)
 *   npm run evaluate
 *   BASE_URL=https://your-app.vercel.app ACCESS_CODE=xyz npm run evaluate
 *
 * Raw model output is saved to eval-output/ so you can inspect misreads.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { numberKey, toCents, vendorKey } from "../lib/normalize";
import { Extraction, KnownInvoice } from "../lib/types";
import { validate } from "../lib/validate";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const dir = path.join(__dirname, "..", "samples");
const outDir = path.join(__dirname, "..", "eval-output");
mkdirSync(outDir, { recursive: true });

const expected = JSON.parse(readFileSync(path.join(dir, "expected.json"), "utf8")) as Record<string, { extraction: Extraction; expect: { statuses: string[]; flags: string[]; why: string } }>;
const files = readdirSync(dir).filter((f) => /\.(pdf|png|jpe?g|webp)$/i.test(f)).sort();
const MIME: Record<string, string> = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

function compare(got: Extraction, want: Extraction): string[] {
  const bad: string[] = [];
  const eq = (name: string, a: unknown, b: unknown) => { if (a !== b) bad.push(`${name}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); };
  eq("document_type", got.document_type, want.document_type);
  eq("vendor", vendorKey(got.vendor_name), vendorKey(want.vendor_name));
  eq("invoice_number", got.invoice_number, want.invoice_number);
  eq("invoice_date", got.invoice_date, want.invoice_date);
  eq("due_date", got.due_date, want.due_date);
  eq("currency", got.currency, want.currency);
  eq("subtotal", toCents(got.subtotal), toCents(want.subtotal));
  eq("tax", toCents(got.tax), toCents(want.tax));
  eq("total", toCents(got.total), toCents(want.total));
  eq("line_count", got.line_items.length, want.line_items.length);
  const g = got.line_items.map((l) => toCents(l.amount)).sort().join(",");
  const w = want.line_items.map((l) => toCents(l.amount)).sort().join(",");
  eq("line_amounts", g, w);
  return bad;
}

async function main() {
  const known: KnownInvoice[] = [];
  const rows: string[] = [];
  let pass = 0;
  for (const f of files) {
    const want = expected[f];
    if (!want) continue;
    const bytes = readFileSync(path.join(dir, f));
    const fd = new FormData();
    fd.append("file", new File([bytes], f, { type: MIME[f.split(".").pop()!.toLowerCase()] }));
    const t0 = Date.now();
    const res = await fetch(`${BASE}/api/extract`, { method: "POST", body: fd, headers: process.env.ACCESS_CODE ? { "x-access-code": process.env.ACCESS_CODE } : {} });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const json = (await res.json()) as { extraction?: Extraction; error?: string; mode?: string };
    if (!res.ok || !json.extraction) {
      rows.push(`| ${f} | ERROR | ${json.error ?? res.status} | | | ❌ |`);
      continue;
    }
    writeFileSync(path.join(outDir, `${f}.json`), JSON.stringify(json.extraction, null, 2));
    const x = json.extraction;
    const wrong = compare(x, want.extraction);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const v = validate(x, { known, fileHash: hash, now: new Date("2026-12-05T00:00:00Z") });
    if (v.status === "ready") {
      known.push({ source: "ledger", vendorKey: vendorKey(x.vendor_name), numberKey: numberKey(x.invoice_number), totalCents: toCents(x.total), date: x.invoice_date, fileHash: hash, label: x.invoice_number ?? f });
    }
    const codes = v.issues.filter((i) => i.severity !== "info").map((i) => i.code);
    const statusOk = want.expect.statuses.includes(v.status);
    const flagsOk = want.expect.flags.every((c) => codes.includes(c));
    const ok = statusOk && flagsOk;
    if (ok) pass++;
    rows.push(`| ${f} | ${wrong.length === 0 ? "all fields match" : `${wrong.length} wrong: ${wrong.join("; ")}`} | ${v.status}${codes.length ? ` (${codes.join(", ")})` : ""} | ${want.expect.statuses.join("/")}${want.expect.flags.length ? ` + ${want.expect.flags.join(", ")}` : ""} | ${secs}s | ${ok ? "✅" : "❌"} |`);
  }
  const table = ["| File | Extraction vs expected | Tool verdict | Expected verdict | Time | Verdict correct? |", "|---|---|---|---|---|---|", ...rows].join("\n");
  console.log(table);
  console.log(`\nVerdicts correct: ${pass}/${files.length}`);
  writeFileSync(path.join(outDir, "results.md"), table + `\n\nVerdicts correct: ${pass}/${files.length}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
