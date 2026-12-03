// POST /api/notify  { ns, to: ["1","0",...], title, body, tag }
// 送信には Vercel の環境変数 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY が必要
// 宛先スタッフの端末（ロック画面・通知センター）へプッシュ通知を送る
const { sendPush } = require("./_webpush.js");

const FB_URL = "https://cafe-shift-default-rtdb.asia-southeast1.firebasedatabase.app";
const NS_RE = /^cs_[0-9a-f]{64}(_test)?$/;
const keyOf = (s) => String(s).replace(/[.#$\[\]\/]/g, "_");

module.exports = async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ error: "POST only" }); return; }
  const vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY,
                  subject: process.env.VAPID_SUBJECT || "https://cafe-shift-rxmn.vercel.app" };
  if (!vapid.publicKey || !vapid.privateKey) { res.status(500).json({ error: "VAPID keys are not configured" }); return; }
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
  let sent = 0, removed = 0;
  try {
    const r = await fetch(`${FB_URL}/${ns}/pushSubs.json`);
    const all = (await r.json()) || {};
    await Promise.all(to.map(async (uid) => {
      const subs = all[keyOf(uid)] || {};
      await Promise.all(Object.entries(subs).map(async ([sk, sub]) => {
        if (!sub || !sub.endpoint || !sub.keys) return;
        try {
          const st = await sendPush(sub, payload, vapid);
          if (st >= 200 && st < 300) sent++;
          else if (st === 404 || st === 410) {          // 解除された購読は削除
            removed++;
            await fetch(`${FB_URL}/${ns}/pushSubs/${keyOf(uid)}/${sk}.json`, { method: "DELETE" });
          }
        } catch {}
      }));
    }));
    res.status(200).json({ ok: true, sent, removed });
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
};
