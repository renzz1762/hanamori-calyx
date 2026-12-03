// /api/tts?t=<teks>  ->  audio/mpeg (suara cewek lembut dari ElevenLabs)
// Dipanggil dari hcstream.web.id (cadangan kalau rute /_tts di Cloudflare worker belum aktif).
// Env opsional di Vercel: ELEVEN_API_KEY, ELEVEN_VOICE_ID, ELEVEN_MODEL. Kalau kosong, pakai nilai di bawah.
// JANGAN taruh file ini di repo publik selama kunci masih tertulis di sini.
const ELEVEN_KEY_FALLBACK = "sk_1daa5595a1410a2ad10c6367d5cc0dded834030a3fa76770";
const ELEVEN_VOICE_FALLBACK = "WAotVoK2Yv2ufjocfYYs"; // Siti
const PREMADE = ["cgSgspJ2msm6clMCkdW9", "EXAVITQu4vr4xnSDxMaL", "pFZP5JQG7iQjIQuC4Bku", "XrExE9yKIg1WjnnlVkGX", "Xb7hH8MSUJpSbSDYk0k2"]; // Jessica, Sarah, Lily, Matilda, Alice

const ORIGINS = new Set([
  "https://hcstream.web.id", "https://www.hcstream.web.id", "https://appassets.androidplatform.net",
  "http://localhost", "https://localhost", "capacitor://localhost", "ionic://localhost",
]);
const HITS = new Map();
let voiceBadUntil = 0;
let premadeOk = "";

function limited(ip, max) {
  const now = Date.now();
  const e = HITS.get(ip);
  if (!e || now - e.t > 60000) {
    if (HITS.size > 5000) HITS.clear();
    HITS.set(ip, { t: now, n: 1 });
    return false;
  }
  return ++e.n > max;
}

async function eleven(t, o = {}) {
  const key = process.env.ELEVEN_API_KEY || ELEVEN_KEY_FALLBACK;
  const voice = String(o.voice || process.env.ELEVEN_VOICE_ID || ELEVEN_VOICE_FALLBACK).replace(/[^A-Za-z0-9]/g, "");
  const model = process.env.ELEVEN_MODEL || "eleven_flash_v2_5";
  const body = { text: t, model_id: model, voice_settings: { stability: 0.55, similarity_boost: 0.75, style: 0, speed: 0.95 } };
  if (o.lang !== false && /v2_5$/.test(model)) body.language_code = "id";
  return fetch("https://api.elevenlabs.io/v1/text-to-speech/" + voice + "?output_format=mp3_44100_64", {
    method: "POST",
    headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify(body),
  });
}

async function elevenTry(t) {
  const bad = (s) => s === 402 || s === 404;
  let first = 0;
  if (Date.now() >= voiceBadUntil) {
    let r = await eleven(t);
    if (r.status === 422) r = await eleven(t, { lang: false });
    if (r.ok || !bad(r.status)) return { r, fb: false };
    first = r.status;
    voiceBadUntil = Date.now() + 60 * 1000;
  }
  const list = premadeOk ? [premadeOk, ...PREMADE.filter((v) => v !== premadeOk)] : PREMADE;
  let last = first || 404;
  for (const v of list.slice(0, 4)) {
    const r2 = await eleven(t, { voice: v });
    if (r2.ok) { premadeOk = v; return { r: r2, fb: true }; }
    last = r2.status;
    if (!bad(r2.status)) break;
  }
  return { r: { ok: false, status: first || last }, fb: false };
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin || "";
  const allowed = ORIGINS.has(origin);
  if (allowed) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); }
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "X-HC-Worker, X-HC-Up, X-HC-Voice");
  res.setHeader("X-HC-Worker", "tts");
  if (req.method === "OPTIONS") return res.status(allowed ? 204 : 403).end();
  if (req.method !== "GET") return res.status(405).end("method not allowed");
  if (!allowed) return res.status(403).end("forbidden");
  const ip = String(req.headers["x-forwarded-for"] || "x").split(",")[0].trim();
  if (limited(ip, 45)) return res.status(429).end("too many requests");
  const t = String((req.query && req.query.t) || "").trim();
  if (!t || t.length > 220) return res.status(400).end("bad request");
  try {
    const { r, fb } = await elevenTry(t);
    if (!r.ok) {
      res.setHeader("X-HC-Up", String(r.status));
      res.setHeader("Cache-Control", "no-store");
      return res.status(502).end("tts upstream " + r.status);
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader("Content-Type", "audio/mpeg");
    if (fb) { res.setHeader("X-HC-Voice", "fallback"); res.setHeader("Cache-Control", "no-store"); }
    else res.setHeader("Cache-Control", "public, max-age=604800");
    return res.status(200).send(buf);
  } catch {
    res.setHeader("Cache-Control", "no-store");
    return res.status(502).end("upstream error");
  }
};
