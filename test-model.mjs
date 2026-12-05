import { readFileSync } from "node:fs";
const env = readFileSync(".env.local", "utf8");
const key = /GEMINI_API_KEY=(.*)/.exec(env)[1].trim();
const models = ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3-flash-preview"];
for (const model of models) {
  const t0 = Date.now();
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ parts: [{ text: "Say hi" }] }] }),
  });
  const body = await r.text();
  console.log(model, "=>", r.status, ((Date.now() - t0) / 1000).toFixed(1) + "s", r.ok ? "OK" : body.slice(0, 250).replace(/\s+/g, " "));
}