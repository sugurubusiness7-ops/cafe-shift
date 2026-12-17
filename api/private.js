// 管理者だけのデータ（管理者自身の休み）
//  店舗のデータとは別の、サーバーだけが場所を知っている保存先に置く。スタッフの端末には届かない。
//  POST { action:"login", ns, pin }           → { token }  管理者PINを確かめて合言葉（60日有効）を返す
//  POST { action:"get",   ns, token }         → { offDays, wages }
//  POST { action:"put",   ns, token, offDays }→ { ok }
//  POST { action:"putWages", ns, token, wages:{ base, byId:{ "スタッフID": 時給 } } } → { ok }   … 時給も管理者だけ
const crypto = require("crypto");
const { FB_URL, NS_RE, fbGet } = require("./_send.js");

const secret = () => process.env.VAPID_PRIVATE_KEY || "";
const baseNs = ns => ns.replace(/_test$/, "");
const privPath = ns => "cs_" + crypto.createHash("sha256").update("cafeshift-private:" + secret() + ":" + ns).digest("hex");
const b64 = s => Buffer.from(s).toString("base64url");
const sign = s => crypto.createHmac("sha256", secret()).update(s).digest("base64url");
function makeToken(ns) { const body = b64(JSON.stringify({ ns, exp: Date.now() + 60 * 864e5 })); return body + "." + sign(body); }
function readToken(tok, ns) {
  const [body, sig] = String(tok || "").split(".");
  if (!body || !sig) return false;
  const want = sign(body);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return false;
  try { const j = JSON.parse(Buffer.from(body, "base64url").toString()); return j.ns === ns && j.exp > Date.now(); } catch { return false; }
}
// アプリと同じ形式（p1$salt$hex、PBKDF2-SHA256 60000回）。古い平文にも対応
function checkPin(pin, stored) {
  if (!stored) return String(pin) === "0000";
  if (!String(stored).startsWith("p1$")) return String(pin) === String(stored);
  const [, salt, hex] = String(stored).split("$");
  const got = crypto.pbkdf2Sync(String(pin), Buffer.from(salt, "utf8"), 60000, 32, "sha256").toString("hex");
  return got.length === hex.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(hex));
}
const put = (path, v) => fetch(`${FB_URL}/${path}.json`, { method: "PUT", body: JSON.stringify(v) });
const cleanWages = w => {
  const out = { base: Math.min(100000, Math.max(0, Math.round(Number(w && w.base) || 0))) || 1200, byId: {} };
  Object.entries((w && w.byId) || {}).slice(0, 300).forEach(([id, v]) => {
    const n = Math.round(Number(v) || 0);
    if (/^[\w-]{1,40}$/.test(id) && n > 0 && n <= 100000) out.byId[id] = n;
  });
  return out;
};
const cleanDays = o => {
  const out = {};
  Object.entries(o && typeof o === "object" ? o : {}).slice(0, 800).forEach(([ds, v]) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) return;
    out[ds] = { note: String((v && v.note) || "").slice(0, 60), kind: v && v.kind === "bo" ? "bo" : "off" };
  });
  return out;
};

module.exports = async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ error: "POST only" }); return; }
  if (!secret()) { res.status(500).json({ error: "not configured" }); return; }
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
  b = b || {};
  const ns = String(b.ns || "");
  if (!NS_RE.test(ns)) { res.status(400).json({ error: "bad request" }); return; }
  const root = privPath(ns);
  try {
    if (b.action === "login") {
      // 5回まちがえると5分休み（総当たり対策）
      const lock = (await fbGet(`${root}/lock`)) || { n: 0, until: 0 };
      if (lock.until > Date.now()) { res.status(429).json({ error: "locked" }); return; }
      const meta = await fbGet(`${baseNs(ns)}/meta`);
      if (!meta) { res.status(404).json({ error: "unknown store" }); return; }
      if (!checkPin(String(b.pin || ""), meta.adminPin)) {
        const n = (lock.n || 0) + 1;
        await put(`${root}/lock`, n >= 5 ? { n: 0, until: Date.now() + 5 * 60e3 } : { n, until: 0 });
        res.status(403).json({ error: "wrong pin" }); return;
      }
      if (lock.n) await put(`${root}/lock`, { n: 0, until: 0 });
      res.status(200).json({ token: makeToken(ns) }); return;
    }
    if (!readToken(b.token, ns)) { res.status(401).json({ error: "unauthorized" }); return; }
    if (b.action === "get") { res.status(200).json({ offDays: (await fbGet(`${root}/offDays`)) || {}, wages: (await fbGet(`${root}/wages`)) || null }); return; }
    if (b.action === "putWages") {
      const r = await put(`${root}/wages`, cleanWages(b.wages));
      if (!r.ok) throw new Error("HTTP " + r.status);
      res.status(200).json({ ok: true }); return;
    }
    if (b.action === "put") {
      const r = await put(`${root}/offDays`, cleanDays(b.offDays));
      if (!r.ok) throw new Error("HTTP " + r.status);
      res.status(200).json({ ok: true }); return;
    }
    res.status(400).json({ error: "bad action" });
  } catch (e) { res.status(500).json({ error: String(e && e.message || e) }); }
};
module.exports._test = { checkPin, makeToken, readToken, privPath };
