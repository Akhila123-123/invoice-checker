import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { ExtractionError, extractWithGemini } from "@/lib/gemini";
import { coerceExtraction } from "@/lib/normalize";

export const runtime = "nodejs";
export const maxDuration = 60;

// Vercel caps request bodies at 4.5 MB on serverless functions.
const MAX_BYTES = 4 * 1024 * 1024;

function sniff(b: Buffer): string | null {
  if (b.subarray(0, 4).toString("latin1") === "%PDF") return "application/pdf";
  if (b[0] === 0x89 && b.subarray(1, 4).toString("latin1") === "PNG") return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

export async function POST(req: NextRequest) {
  const code = process.env.ACCESS_CODE;
  if (code && req.headers.get("x-access-code") !== code) {
    return NextResponse.json({ error: "Access code missing or wrong." }, { status: 401 });
  }

  let file: File | null = null;
  try {
    const form = await req.formData();
    const f = form.get("file");
    if (f instanceof File) file = f;
  } catch {
    return NextResponse.json({ error: "Could not read the upload." }, { status: 400 });
  }
  if (!file) return NextResponse.json({ error: "No file uploaded." }, { status: 400 });
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "File is over 4 MB. Please upload a smaller scan." }, { status: 413 });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const mime = sniff(bytes); // trust the bytes, not the filename or declared type
  if (!mime) {
    return NextResponse.json({ error: "Only PDF, PNG, JPEG or WebP files are supported." }, { status: 415 });
  }

  // Demo mode: no AI, canned results for the bundled sample files. Clearly labelled in the UI.
  if (!process.env.GEMINI_API_KEY && process.env.MOCK_EXTRACTION) {
    try {
      const raw = JSON.parse(await readFile(path.join(process.cwd(), "samples", "expected.json"), "utf8"));
      const hit = raw[file.name];
      if (!hit) {
        return NextResponse.json(
          { error: "Demo mode only knows the files in /samples. Set GEMINI_API_KEY for real extraction." },
          { status: 422 },
        );
      }
      return NextResponse.json({ extraction: coerceExtraction(hit.extraction), mode: "demo" });
    } catch {
      return NextResponse.json({ error: "Demo data unavailable." }, { status: 500 });
    }
  }

  try {
    const extraction = await extractWithGemini(bytes, mime);
    return NextResponse.json({ extraction, mode: "live" });
  } catch (e) {
    const err = e instanceof ExtractionError ? e : new ExtractionError("Extraction failed.");
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
}
