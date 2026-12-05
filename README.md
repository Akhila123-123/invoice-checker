# The Invoice That Almost Got Paid: Akhila Thelukuntla

A small web tool for a council accounts team: upload an invoice (PDF or scan), see the extracted fields, and see clearly whether it is **safe to approve** or **needs a human look**.

## The problem, in my words

Clerks retype invoices, and mistakes slip through. Last month one invoice was paid twice. The costly failures are not "the AI misread a field". They are **paying the wrong amount, paying something that isn't an invoice, and paying the same thing twice**. So the tool is built around *deciding what is safe*, not around extraction accuracy alone.

The core design choice: **the AI only reads; plain rules decide.** The model returns what is printed (never "corrected"). Deterministic checks then judge it: arithmetic, required fields, dates, duplicates, document type. A model's own opinion of its accuracy is only a hint.

## Questions I asked (and the answers), and questions I'd still ask

I asked no one (see `docs/QUESTIONS_AND_ASSUMPTIONS.md`), so there are no answers yet. The full list of questions and what I assumed instead is there. The top three:

1. Is there a payment system or ERP with an existing invoice register I can check duplicates against?
2. Can invoice images leave your network, and to which regions/providers? (Affects which AI service is allowed at all.)
3. What does a wrong approval cost vs. a slow review? (Sets how strict the "safe" threshold should be.)

## Assumptions I made

Summarised here, listed in full in `docs/QUESTIONS_AND_ASSUMPTIONS.md`: one currency per council (warn on any other), dd/mm dates unless ambiguous, VAT-style tax, invoices up to 4 MB, a clerk always makes the final click, no ERP integration, browser-local duplicate memory for the demo.

## What I built and how to run it

Next.js (TypeScript) app: upload → AI reads → rules judge → clerk reviews/edits → approve or reject.

| Part | File |
|---|---|
| AI reading (Gemini, structured JSON schema, temperature 0, model fallback chain) | `lib/gemini.ts`, `app/api/extract/route.ts` |
| Rules: the part that decides | `lib/validate.ts` |
| Cleaning/normalising model output, duplicate keys | `lib/normalize.ts` |
| Decision history, CSV export | `lib/ledger.ts` |
| Review UI, summary strip, history panel | `app/page.tsx`, `components/InvoiceCard.tsx`, `app/globals.css` |
| Test invoices + expected values | `samples/`, `scripts/make_samples.py` |
| End-to-end evaluation | `scripts/evaluate.ts` |

**What the clerk sees**

- ✓ **Looks safe**: all checks pass. One click to approve.
- ⚠ **Needs a human look**: e.g. blurry scan, ambiguous date, low confidence, same vendor+date+total as another invoice. Approve is locked until the clerk ticks that they compared the flagged items with the document.
- ✕ **Do not approve yet**: missing required field, subtotal/lines/total don't add up, duplicate, credit note, not an invoice. Approve is disabled.
- Every field is editable and re-checked live. If the clerk changes anything, they must confirm even when all rules then pass (otherwise "fixing" a figure that is wrong *on the document* would approve an amount the supplier never billed). Edited fields are recorded.
- Summary strip, searchable decision history, **Clear history** (with Undo until the page reloads) and CSV export.
- Decisions export to CSV (audit trail). Cells that start with `=`, `+`, `-` or `@` are escaped so invoice text can never run as a spreadsheet formula.

**Run locally**

```bash
npm install
cp .env.example .env.local      # Windows: copy .env.example .env.local
                                # add a free key from https://aistudio.google.com/apikey
npm run dev                     # http://localhost:3000
npm test                        # 21 unit tests on the rules
npm run evaluate                # runs samples/ through the API (app must be running), prints a table
```

No key? `MOCK_EXTRACTION=1 npm run dev` serves canned results for the files in `samples/` so you can try the UI. It is labelled "demo data, no AI" and is *not* an AI result.

**Model settings** (all optional, see `.env.example`): `GEMINI_MODEL` is the first model tried and `GEMINI_FALLBACK_MODELS` lists the others. If a model is rate limited (429), overloaded or missing, the next one is tried. All attempts together stop after about 55 seconds (`GEMINI_TIMEOUT_MS`) so they fit inside a serverless time limit.

**Deploy (free)**: push to GitHub → import in Vercel → set `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS` and `ACCESS_CODE` (so strangers can't burn your quota) → deploy. The extract route sets `maxDuration = 60`; check your Vercel plan's current limit.

## How I checked it works

See `docs/VERIFICATION_LOG.md`: 10 test invoices (clean, multipage, rotated scan, phone photo with stamp, wrong total, re-sent duplicate, ambiguous date, credit note, supplier statement, prompt-injection text), what went wrong, and how I checked. Rules are covered by 21 unit tests, and `npm run typecheck` and `npm run build` pass. The UI was driven in a real browser.

## How I used AI tools

I used AI assistants for coding help and for reading the invoices. The full account, including which parts I wrote, ran and changed myself, is in the "How I used AI tools" section of `docs/VERIFICATION_LOG.md`. In short:

- **At run time**: Gemini only reads the document into fields. It never decides what is safe to approve; plain rules do.
- **While building**: an AI chat assistant helped with the decision history (clear, undo, CSV), the summary strip and history panel, the visual styling, the model fallback chain, and fixing errors I hit. I ran every change, read the error messages, and tested the results myself.

## Known limits

- **Duplicate memory is per browser** (localStorage). A real deployment needs a shared database, ideally the payment system's own register. This is the biggest gap against the "paid twice" problem.
- **Clearing history also clears duplicate memory** (they share one list), so a re-sent invoice is not flagged until it is approved again. Undo only works until the page is reloaded.
- **Free-tier rate limits (429) can block extraction.** The tool tries a chain of models, gives up cleanly after about 55 seconds, and approves nothing automatically. A real deployment needs a paid tier.
- **No login or roles.** No approval limits or four-eyes. Not production-ready.
- **Data privacy:** the free Gemini tier may use submitted data to improve Google products. Fine for synthetic test invoices; **not acceptable for real council data**. A real deployment needs a paid/enterprise tier with no-training terms or a region-pinned provider.
- Model "confidence" is poorly calibrated, so it only triggers a warning and never a pass.
- Tax is checked as `subtotal + tax = total`; mixed/zero-rated VAT lines and reverse-charge aren't modelled.
- Files over 4 MB are rejected (Vercel body limit). Very long invoices are untested beyond 2 pages.
- Not checked: whether the vendor is genuine, bank-detail changes, PO/goods-receipt matching (the classic fraud and error checks).
- `npm install` reports dependency vulnerabilities (mostly in dev tooling). I did not force-upgrade them; they should be reviewed before production.

## What I'd do next with more time

1. Shared duplicate register + vendor master list (flag unknown vendors and changed bank details).
2. PO and goods-receipt matching (three-way match).
3. A bigger, real (anonymised) test set; measure per-field accuracy and track misses.
4. Approval limits, roles, an audit log in a database.
5. Second-reader check: have a second model/pass read amounts independently and flag disagreement.
6. Keep history separate from duplicate memory, so clearing the view never weakens duplicate detection.

## Demo: <link to a 3–5 minute video>

Live link: <https://invoice-checker-sigma.vercel.app/>

Suggested flow: upload `clean_01`, approve it; upload `messy_05` (duplicate, blocked); `messy_04` (wrong total); `messy_06` (ambiguous date, ack gate); `messy_08` (photo with stamp); then show Clear history, Undo and CSV export; reload and re-upload `clean_01` to show the memory.
