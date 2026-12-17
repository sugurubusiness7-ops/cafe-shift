// 確定シフトをカレンダーアプリで購読するためのフィード
//  POST /api/ics { ns, staffId }  → { token }   （staffId "0" は全員分）
//  GET  /api/ics?t=TOKEN          → text/calendar
// トークンと店舗の対応は、サーバーだけが場所を知っている登録簿に置く（URLから店舗のデータの場所は分からない）
const crypto = require("crypto");
const { FB_URL, NS_RE, fbGet } = require("./_send.js");

function icsRoot() {
  const k = process.env.VAPID_PRIVATE_KEY || "";
  return "cs_" + crypto.createHash("sha256").update("cafeshift-ics:" + k).digest("hex");
}
const arr = v => Array.isArray(v) ? v.filter(Boolean) : (v && typeof v === "object" ? Object.values(v).filter(Boolean) : []);
const HOURS_DEFAULT = { dayOp: "09:00", dayCl: "21:00", nightOp: "16:00", nightCl: "22:00" };
const esc = s => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
// 1行75バイトまで（UTF-8の文字の途中で切らない）
function fold(line) {
  const out = []; let cur = "", bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > (out.length ? 74 : 75)) { out.push(cur); cur = ""; bytes = 0; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}
const toClock = (v, sess, isEnd, h) => {
  if (v === "OP") return sess === "night" ? h.nightOp : h.dayOp;
  if (v === "CL") return sess === "night" ? h.nightCl : h.dayCl;
  return /^\d{1,2}:\d{2}$/.test(String(v)) ? v : (isEnd ? (sess === "night" ? h.nightCl : h.dayCl) : (sess === "night" ? h.nightOp : h.dayOp));
};
// "2026-12-17" + "24:00" のような値も正しく扱う
function stamp(ds, hhmm) {
  const [H, M] = hhmm.split(":").map(Number);
  const d = new Date(Date.UTC(+ds.slice(0, 4), +ds.slice(5, 7) - 1, +ds.slice(8), H, M));
  const p = n => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}00`;
}
const firstName = n => String(n || "").split(" ")[0];

function buildIcs({ calName, events }) {
  const now = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Cafe Shift//JA", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(calName)}`, "X-WR-TIMEZONE:Asia/Tokyo", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H",
    "BEGIN:VTIMEZONE", "TZID:Asia/Tokyo", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0900", "TZOFFSETTO:+0900", "TZNAME:JST", "END:STANDARD", "END:VTIMEZONE"];
  events.forEach(e => {
    L.push("BEGIN:VEVENT", `UID:${e.uid}`, `DTSTAMP:${now}`, `DTSTART;TZID=Asia/Tokyo:${e.start}`, `DTEND;TZID=Asia/Tokyo:${e.end}`,
      `SUMMARY:${esc(e.summary)}`, `DESCRIPTION:${esc(e.description)}`, "END:VEVENT");
  });
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}

async function makeFeed(ns, staffId) {
  const staff = arr(await fbGet(`${ns}/staff`));
  const all = String(staffId) === "0";
  const me = all ? null : staff.find(s => String(s.id) === String(staffId));
  if (!all && !me) return null;
  const staffing = (await fbGet(`${ns}/staffing`)) || {};
  const h = { ...HOURS_DEFAULT, ...(staffing.hours || {}) };
  const nightDays = (await fbGet(`${ns}/nightDays`)) || {};
  // 先月〜4か月先
  const now = new Date(Date.now() + 9 * 3600e3);
  const months = [];
  for (let i = -1; i <= 4; i++) { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1)); months.push(d.toISOString().slice(0, 7)); }
  const events = [];
  for (const mk of months) {
    const mo = (await fbGet(`${ns}/confirmed/${mk}`)) || {};
    for (const [ds, v] of Object.entries(mo)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) continue;
      for (const sess of ["day", "night"]) {
        if (sess === "night" && !nightDays[ds]) continue;
        const list = arr(v && v[sess]);
        list.forEach(e => {
          if (!all && String(e.staffId) !== String(staffId)) return;
          const st = toClock(e.start, sess, false, h), en = toClock(e.end, sess, true, h);
          const others = list.filter(x => String(x.staffId) !== String(e.staffId)).map(x => `${firstName(x.name)} ${x.start}〜${x.end}`);
          const label = sess === "night" ? "夜の部" : "昼の部";
          events.push({
            uid: `${ds}-${sess}-${e.staffId}@cafe-shift`,
            start: stamp(ds, st), end: stamp(ds, en > st ? en : st),
            summary: all ? `${firstName(e.name)} ${e.start}〜${e.end}` : `シフト ${e.start}〜${e.end}`,
            description: `${label} ${e.start}〜${e.end}` + (others.length ? `\n一緒に入る人：${others.join("、")}` : "\nこの時間は1人のシフトです"),
          });
        });
      }
    }
  }
  return buildIcs({ calName: all ? "Café Shift（全員）" : `Café Shift（${firstName(me.name)}）`, events });
}

module.exports = async (req, res) => {
  if (!process.env.VAPID_PRIVATE_KEY) { res.status(500).json({ error: "not configured" }); return; }
  try {
    if (req.method === "POST") {
      let b = req.body;
      if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const ns = String((b || {}).ns || ""), staffId = String((b || {}).staffId || "");
      if (!NS_RE.test(ns) || !/^[\w-]{1,40}$/.test(staffId)) { res.status(400).json({ error: "bad request" }); return; }
      const meta = await fbGet(`${ns.replace(/_test$/, "")}/meta`);
      if (!meta) { res.status(404).json({ error: "unknown store" }); return; }
      if (staffId !== "0" && !arr(await fbGet(`${ns}/staff`)).some(s => String(s.id) === staffId)) { res.status(404).json({ error: "unknown staff" }); return; }
      const token = crypto.randomBytes(18).toString("hex");
      const r = await fetch(`${FB_URL}/${icsRoot()}/${token}.json`, { method: "PUT", body: JSON.stringify({ ns, staffId, at: Date.now() }) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      res.status(200).json({ token });
      return;
    }
    const t = String((req.query && req.query.t) || "");
    if (!/^[0-9a-f]{36}$/.test(t)) { res.status(400).send("bad token"); return; }
    const m = await fbGet(`${icsRoot()}/${t}`);
    if (!m || !NS_RE.test(String(m.ns))) { res.status(404).send("not found"); return; }
    const body = await makeFeed(m.ns, m.staffId);
    if (!body) { res.status(404).send("not found"); return; }
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Content-Disposition", 'inline; filename="cafe-shift.ics"');
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(body);
  } catch (e) { res.status(500).json({ error: String(e && e.message || e) }); }
};
module.exports._test = { buildIcs, fold, stamp, makeFeed };
