// 毎日 18:00（日本時間）ごろに Vercel が呼び出す自動リマインド
//  ・明日シフトがある人へ「明日 10:00〜15:00 シフトです」
//  ・希望の締め切りが3日後／明日／今日で、まだ提出していない人へリマインド（最大3回）
const { registryPath, fbGet, vapidFromEnv, sendToUsers, FB_URL } = require("./_send.js");

const arr = v => Array.isArray(v) ? v.filter(Boolean) : (v && typeof v === "object" ? Object.values(v).filter(Boolean) : []);
const W = ["日","月","火","水","木","金","土"];
function jstDate(offsetDays) {
  const d = new Date(Date.now() + 9 * 3600e3 + offsetDays * 864e5);
  return d.toISOString().slice(0, 10);
}
const md = ds => `${parseInt(ds.slice(5,7))}/${parseInt(ds.slice(8))}（${W[new Date(ds + "T00:00:00Z").getUTCDay()]}）`;

async function runStore(ns, vapid) {
  const out = { tomorrow: 0, deadline: 0 };
  const today = jstDate(0), tomorrow = jstDate(1);
  // 明日のシフト
  const day = (await fbGet(`${ns}/confirmed/${tomorrow.slice(0,7)}/${tomorrow}`)) || {};
  const perStaff = {};
  ["day", "night"].forEach(sess => arr(day[sess]).forEach(e => {
    (perStaff[String(e.staffId)] = perStaff[String(e.staffId)] || []).push(`${sess === "night" ? "夜 " : ""}${e.start}〜${e.end}`);
  }));
  for (const [sid, list] of Object.entries(perStaff)) {
    const r = await sendToUsers(ns, [sid], { title: "Café Shift", body: `明日 ${md(tomorrow)} は ${list.join("、")} のシフトです`, tag: `cafe-tmr-${tomorrow}`, url: "/" }, vapid);
    out.tomorrow += r.sent;
  }
  // 提出締め切り
  const deadlines = (await fbGet(`${ns}/deadlines`)) || {};
  const staff = arr(await fbGet(`${ns}/staff`));
  // 月ごとに決めた締め切り＋「毎月の締め切り（前月の◯日）」
  const rule = Number(deadlines._rule) || 0;
  const mks = new Set(Object.keys(deadlines).filter(k => /^\d{4}-\d{2}$/.test(k)));
  for (let i = 0; i < 3; i++) { const d = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1 + i, 1)); mks.add(d.toISOString().slice(0, 7)); }
  const dlOf = mk => {
    if (deadlines[mk]) return deadlines[mk];
    if (!rule) return "";
    const p = new Date(Date.UTC(+mk.slice(0, 4), +mk.slice(5, 7) - 2, 1));
    const last = new Date(Date.UTC(p.getUTCFullYear(), p.getUTCMonth() + 1, 0)).getUTCDate();
    return `${p.toISOString().slice(0, 7)}-${String(Math.min(rule, last)).padStart(2, "0")}`;
  };
  for (const mk of mks) {
    const dl = dlOf(mk);
    const in3 = jstDate(3);
    if (dl !== today && dl !== tomorrow && dl !== in3) continue;
    const shifts = (await fbGet(`${ns}/shifts/${mk}`)) || {};
    const unsub = staff.filter(s => !Object.values(shifts[String(s.id)] || {}).some(v => v && v._submitted));
    const when = dl === today ? "今日" : dl === tomorrow ? "明日" : "3日後";
    for (const s of unsub) {
      const r = await sendToUsers(ns, [String(s.id)], { title: "Café Shift", body: `${parseInt(mk.slice(5))}月のシフト希望の締め切りは${when}（${md(dl)}）です。まだ提出されていません`, tag: `cafe-dl-${mk}-${dl}`, url: "/" }, vapid);
      out.deadline += r.sent;
    }
  }
  return out;
}

module.exports = async (req, res) => {
  const ua = String(req.headers["user-agent"] || "");
  const auth = String(req.headers["authorization"] || "");
  const okCaller = ua.includes("vercel-cron") || (process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`);
  if (!okCaller) { res.status(401).json({ error: "unauthorized" }); return; }
  const vapid = vapidFromEnv();
  if (!vapid) { res.status(500).json({ error: "not configured" }); return; }
  try {
    const reg = (await fbGet(registryPath())) || {};
    const results = {};
    for (const ns of Object.keys(reg)) {
      try { results[ns.slice(0, 10)] = await runStore(ns, vapid); }
      catch (e) {
        results[ns.slice(0, 10)] = { error: String(e.message || e) };
        // お店が無くなっていたら登録簿から外す
        try { if (!(await fbGet(`${ns}/meta`))) await fetch(`${FB_URL}/${registryPath()}/${ns}.json`, { method: "DELETE" }); } catch {}
      }
    }
    res.status(200).json({ ok: true, results });
  } catch (e) { res.status(500).json({ error: String(e && e.message || e) }); }
};
