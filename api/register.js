// POST /api/register { ns }  毎日の自動リマインドの対象としてお店を登録する
const { FB_URL, NS_RE, registryPath, fbGet, vapidFromEnv } = require("./_send.js");

module.exports = async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ error: "POST only" }); return; }
  if (!vapidFromEnv()) { res.status(500).json({ error: "not configured" }); return; }
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
  const ns = String((b || {}).ns || "");
  if (!NS_RE.test(ns) || ns.endsWith("_test")) { res.status(400).json({ error: "bad ns" }); return; }
  try {
    const meta = await fbGet(`${ns}/meta`);
    if (!meta) { res.status(404).json({ error: "unknown store" }); return; }
    await fetch(`${FB_URL}/${registryPath()}/${ns}.json`, { method: "PUT", body: JSON.stringify({ at: Date.now() }) });
    res.status(200).json({ ok: true });
  } catch (e) { res.status(500).json({ error: String(e && e.message || e) }); }
};
