// POST /api/notify  { ns, to: ["1","0",...], title, body, tag }
// 宛先スタッフの端末（ロック画面・通知センター）へプッシュ通知を送る
// 送信には Vercel の環境変数 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY が必要
const { NS_RE, vapidFromEnv, sendToUsers } = require("./_send.js");

module.exports = async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ error: "POST only" }); return; }
  const vapid = vapidFromEnv();
  if (!vapid) { res.status(500).json({ error: "VAPID keys are not configured" }); return; }
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
  b = b || {};
  const ns = String(b.ns || "");
  if (!NS_RE.test(ns)) { res.status(400).json({ error: "bad ns" }); return; }
  const to = [...new Set((Array.isArray(b.to) ? b.to : [b.to]).filter(x => x !== undefined && x !== null).map(String))].slice(0, 50);
  const payload = {
    title: String(b.title || "Café Shift").slice(0, 80),
    body: String(b.body || "").slice(0, 300),
    tag: String(b.tag || "cafe-" + Date.now()).slice(0, 64),
    url: "/",
  };
  try { res.status(200).json({ ok: true, ...(await sendToUsers(ns, to, payload, vapid)) }); }
  catch (e) { res.status(500).json({ error: String(e && e.message || e) }); }
};
