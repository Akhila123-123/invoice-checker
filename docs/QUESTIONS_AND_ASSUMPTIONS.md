# Questions & Assumptions

I did not have access to the council, so these are the questions I would ask, in priority order, and what I assumed instead so I could carry on.

| # | Question for the council | What I assumed |
|---|---|---|
| 1 | Where is the system of record for invoices/payments? Can we query already-paid invoices to catch duplicates? | No integration. Duplicates are checked against what was approved in this browser plus the current batch. **This is the biggest gap.** |
| 2 | How do you define a duplicate? Same vendor + number? Same amount and date? Across financial years? | Same vendor + invoice number (ignoring case, punctuation, leading zeros, "Ltd/Limited") = blocked. Same vendor + date + total with a different number = warning. Identical file = blocked. |
| 3 | Can invoice images leave your network? To which providers/regions? Any data-protection or procurement rules on AI use? | Not for real data on the free tier. The demo uses synthetic invoices only. A real deployment needs a no-training, region-appropriate provider. |
| 4 | What does a wrong approval cost vs. a slow review? Who is accountable for the click? | A human always makes the final click. When uncertain the tool slows the clerk down rather than letting it through. |
| 5 | Which currency/currencies, and which date format (dd/mm vs mm/dd)? | One home currency (configurable, warn on others). Day-first dates, but if both parts are ≤12 the tool says the date is ambiguous rather than silently choosing. |
| 6 | What tax rules apply (VAT, reverse charge, zero-rated lines)? | Simple `subtotal + tax = total`. Missing tax is flagged, not assumed zero. |
| 7 | How many invoices a week exactly, and what mix (native PDFs vs scans vs phone photos)? | Hundreds a week; a mix including bad scans. Hence a one-file-at-a-time queue and a human-look tier for poor quality. |
| 8 | Are credit notes, statements and multi-invoice PDFs sent to the same inbox? | Yes. Credit notes and statements are detected and blocked from the normal approval path. |
| 9 | Do you need PO / goods-receipt matching, vendor master checks, or bank-detail change alerts? | Out of scope for this task. Listed under "next". PO number is captured but not matched. |
| 10 | Who needs access? Roles, approval limits, audit retention, accessibility requirements? | Single user, no login. Decisions can be exported as CSV. Accessible basics (labels, keyboard, colour not the only signal) but not audited. |
| 11 | Maximum file size and page count? Languages other than English? | 4 MB per file, English, up to a few pages. |
| 12 | What accuracy would make you trust it, and how would you measure it? | I measure per-field accuracy and "was the verdict right" on a test set. No target was agreed. |
| 13 | Who owns the data afterwards? Retention? Deletion? | Nothing is stored server-side. The server holds files only in memory while a request runs. Decisions live in the browser. |
