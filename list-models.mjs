import { readFileSync } from "node:fs";
const env = readFileSync(".env.local", "utf8");
const key = /GEMINI_API_KEY=(.*)/.exec(env)[1].trim();
const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=" + key);
const j = await r.json();
if (!r.ok) console.log(r.status, j);
else for (const m of j.models) if (m.supportedGenerationMethods?.includes("generateContent")) console.log(m.name);