// 宛先スタッフの端末へプッシュ通知を送る共通処理（notify / cron から使う）
const { sendPush } = require("./_webpush.js");
const crypto = require("crypto");

const FB_URL = "https://cafe-shift-default-rtdb.asia-southeast1.firebasedatabase.app";
const NS_RE = /^cs_[0-9a-f]{64}(_test)?$/;
const keyOf = (s) => String(s).replace(/[.#$\[\]\/]/g, "_");

function vapidFromEnv() {
  const v = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY,
              subject: process.env.VAPID_SUBJECT || "https://cafe-shift-rxmn.vercel.app" };
  return v.publicKey && v.privateKey ? v : null;
}
// サーバーだけが知っている登録簿の場所（秘密鍵から作るので外からは分からない）
function registryPath() {
  const k = process.env.VAPID_PRIVATE_KEY || "";
  return "cs_" + crypto.createHash("sha256").update("cafeshift-registry:" + k).digest("hex");
}
async function fbGet(path) {
  const r = await fetch(`${FB_URL}/${path}.json`);
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}
async function sendToUsers(ns, to, payload, vapid) {
  let sent = 0, removed = 0;
  const all = (await fbGet(`${ns}/pushSubs`)) || {};
  await Promise.all(to.map(async (uid) => {
    const subs = all[keyOf(uid)] || {};
    await Promise.all(Object.entries(subs).map(async ([sk, sub]) => {
      if (!sub || !sub.endpoint || !sub.keys) return;
      try {
        const st = await sendPush(sub, payload, vapid);
        if (st >= 200 && st < 300) sent++;
        else if (st === 404 || st === 410) {
          removed++;
          await fetch(`${FB_URL}/${ns}/pushSubs/${keyOf(uid)}/${sk}.json`, { method: "DELETE" });
        }
      } catch {}
    }));
  }));
  return { sent, removed };
}
module.exports = { FB_URL, NS_RE, keyOf, vapidFromEnv, registryPath, fbGet, sendToUsers };
