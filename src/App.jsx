import { useState, useRef, useEffect, useCallback, Fragment } from "react";
import { createPortal } from "react-dom";

/* ═══════════════════════════════════════════════
   DESIGN TOKENS
═══════════════════════════════════════════════ */
const C = {
  // デザイン方針：京都の町家の「漆喰の白・墨・藍」を下地に、自分のシフトだけ柿色で温かく強調する
  // 面と線（ニュートラル：わずかに青みのある薄墨）
  cream:"#F2F3F5",      // 画面の地
  paper:"#E9ECF0",      // 弱い塗り（入力済み・選択肢の地）
  latte:"#DCE0E6",      // 区切り線・枠
  // 主役の色
  espresso:"#1D2533",   // 墨紺：主要テキスト・主ボタン・濃いカード
  mocha:"#34558B",      // 藍：リンク・補助の強調
  caramel:"#C0782A",    // 柿：あなたのシフト・注目
  // 夜の部
  night:"#1F2442", nightAcc:"#4352A6", nightSoft:"#323A66",
  // グレー（文字に使う400以上はコントラストを確保）
  g100:"#F0F2F5", g200:"#E2E6EB", g300:"#C5CBD4",
  g400:"#7F8794", g500:"#566070", g600:"#38414E",
  // 状態色（確定=緑 / 保留=琥珀 / 要対応=赤）
  red:"#B93A2C", redBg:"#FBEEEC", redLight:"#EDBDB5",
  green:"#2A7653", greenBg:"#E8F3ED", greenLight:"#A9D1BC",
  amber:"#A3640F", amberBg:"#FAF1E2", amberLight:"#E8CB95",
  blue:"#2F5BB7", blueBg:"#EBF0FA",
};
// 本文・見出しとも日本語に強いサンセリフに統一。ブランドロゴのみセリフ
const SANS  = "-apple-system,BlinkMacSystemFont,'Hiragino Sans','Hiragino Kaku Gothic ProN','Noto Sans JP','Yu Gothic UI',sans-serif";
const SERIF = SANS;
const BRAND = "'Iowan Old Style','Palatino Linotype','Hiragino Mincho ProN',Georgia,serif";
const TIMECLOCK_URL = "https://attendance.moneyforward.com/my_page";

/* ═══════════════════════════════════════════════
   TIME / SHIFT HELPERS
   OP and CL are sentinel strings prepended to
   every time-select dropdown.
═══════════════════════════════════════════════ */
function genTimes(fromH, toH) {
  const out = [];
  for (let h = fromH; h <= toH; h++)
    for (let m = 0; m < 60; m += 30) {
      if (h === toH && m > 0) break;
      out.push(`${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}`);
    }
  return out;
}
const DAY_TIMES   = ["OP", "CL", ...genTimes(9, 21)];
const NIGHT_TIMES = ["OP", "CL", ...genTimes(16, 22)];

function isSentinel(v) { return v === "OP" || v === "CL"; }

/* ─── PIN・秘密の答えの保護（平文で保存しない） ─── */
// 形式: p1$<salt>$<hex>（PBKDF2-SHA256）。古い平文データはログイン時に自動で置き換える
const HASH_ITER = 60000;
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
async function hashSecret(value, salt) {
  const sl = salt || toHex(crypto.getRandomValues(new Uint8Array(12)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(value)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name:"PBKDF2", hash:"SHA-256", salt:new TextEncoder().encode(sl), iterations:HASH_ITER }, key, 256);
  return `p1$${sl}$${toHex(bits)}`;
}
const isHashed = v => typeof v === "string" && v.startsWith("p1$");
async function checkSecret(input, stored) {
  if (stored == null || stored === "") return false;
  if (!isHashed(stored)) return String(input) === String(stored);
  const salt = stored.split("$")[1];
  return (await hashSecret(input, salt)) === stored;
}
// 秘密の答え：表記ゆれ（全角半角・カタカナ/ひらがな・大文字小文字・前後の空白）を吸収して比べる
const normAnswer = v => String(v || "").normalize("NFKC").trim().toLowerCase()
  .replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
async function checkAnswer(input, stored) {
  if (await checkSecret(normAnswer(input), stored)) return true;
  return checkSecret(String(input || "").trim(), stored);          // 以前の形式で保存された答え
}
// 店舗の設定（管理者PINなど）。テストモードでも本番側の設定を使う
const metaUrl = () => _store ? `${FB_URL}/cs_${_store.hash}/meta.json` : null;
async function getMeta() {
  const u = metaUrl(); if (!u) return null;
  const r = await fetch(u, { cache: "no-store" });
  if (!r.ok) throw new FbError(r.status === 401 || r.status === 403 ? "denied" : "offline", "HTTP " + r.status);
  const m = await r.json();
  try { if (m && m.adminPin) localStorage.setItem("cafeAdminPin:" + _store.hash, m.adminPin); } catch {}
  return m;
}
async function patchMeta(fields) {
  const u = metaUrl(); if (!u) throw new Error("no store");
  const r = await fetch(u, { method: "PATCH", body: JSON.stringify(fields) });
  if (!r.ok) throw new Error("HTTP " + r.status);
}
// PINの連続ミス対策（5回まちがえると5分間ロック）
function failState(k) { try { return JSON.parse(localStorage.getItem("cafeFail:" + k) || "null") || { n: 0, until: 0 }; } catch { return { n: 0, until: 0 }; } }
function lockedMsg(k) { const f = failState(k); const left = Math.ceil((f.until - Date.now()) / 60000); return f.until > Date.now() ? `入力ミスが続いたため、あと${left}分お待ちください` : ""; }
function noteFail(k) { const f = failState(k); f.n = (f.n || 0) + 1; if (f.n >= 5) { f.until = Date.now() + 5 * 60000; f.n = 0; } try { localStorage.setItem("cafeFail:" + k, JSON.stringify(f)); } catch {} }
function clearFail(k) { try { localStorage.removeItem("cafeFail:" + k); } catch {} }

// ログイン中のユーザー情報には PIN などを持たせない
const publicUser = u => { const c = { ...u }; ["pin","recoveryAnswer","recoveryCode"].forEach(k => delete c[k]);
  Object.keys(c).forEach(k => { if (k.startsWith("__")) delete c[k]; }); return c; };

// 開始時間に応じて選べる終了時間の候補を返す
//  OP開始 → CL と すべての時刻 / 時刻開始 → CL と それより後の時刻 / CL開始 → CL のみ
function endOptionsFor(start, times) {
  const clock = times.filter(t => !isSentinel(t));
  if (start === "CL") return ["CL"];
  if (start === "OP") return ["CL", ...clock];
  return ["CL", ...clock.filter(t => t > start)];
}

// Returns colour metadata for a time value (OP/CL/HH:MM)
function timeColor(v) {
  if (v === "OP") return { color: C.amber,    bg: C.amberBg, label: "OP" };
  if (v === "CL") return { color: C.blue,     bg: C.blueBg,  label: "CL" };
  return                 { color: C.nightAcc, bg: "#EEF0FF", label: v    };
}

// Display label for a shift entry {start,end}
function shiftLabel(e) {
  if (!e) return "—";
  // Always show start〜end. If start is OP/CL and end is also same sentinel, just show start.
  // If end is different (time or different sentinel), show both.
  if (isSentinel(e.start) && e.start === e.end) return e.start;
  if (isSentinel(e.start)) return `${e.start} 〜 ${e.end}`;
  return `${e.start} 〜 ${e.end}`;
}

function defaultEntry(session) {
  // Default: OP start, CL end (full day), sensible defaults
  return session === "night"
    ? { start: "OP", end: "CL" }
    : { start: "OP", end: "CL" };
}

/* ═══════════════════════════════════════════════
   INITIAL DATA
═══════════════════════════════════════════════ */
// pin:null → triggers first-time setup on first login
// 初期スタッフなし — 管理者が設定画面で追加する
const INIT_STAFF = [];
const SECRET_QUESTIONS = [
  "小学校の名前は？",
  "好きな食べ物は？",
  "生まれた町の名前は？",
  "初めて飼ったペットの名前は？",
  "お気に入りのスポーツは？",
  "好きな花の名前は？",
  "子供の頃のあだ名は？",
];
const HUE = [150, 220, 35, 350, 270, 185, 80, 20];
const sColor = i => `hsl(${HUE[i % HUE.length]},52%,42%)`;
const sBg    = i => `hsl(${HUE[i % HUE.length]},52%,92%)`;

/* ═══════════════════════════════════════════════
   DATE HELPERS
═══════════════════════════════════════════════ */
const daysIn  = (y,m) => new Date(y, m+1, 0).getDate();
const firstOf = (y,m) => new Date(y, m, 1).getDay();
const jpW = d => ["日","月","火","水","木","金","土"][d];
const mkDs = (y,m,d) => `${y}-${String(m+1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
const fmtDs = ds => { const [,mm,dd] = ds.split("-"); return `${parseInt(mm)}月${parseInt(dd)}日`; };
const nowTime = () => new Date().toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit"});
const todayStr = () => { const d = new Date(); return mkDs(d.getFullYear(), d.getMonth(), d.getDate()); };

/* ═══════════════════════════════════════════════
   FIREBASE REALTIME DATABASE — 全端末リアルタイム同期
   ログイン不要・URLを送るだけで全員共有
═══════════════════════════════════════════════ */

const FB_URL = "https://cafe-shift-default-rtdb.asia-southeast1.firebasedatabase.app";

// テストモード: true=テスト用DB、false=本番DB
let _testMode = (typeof sessionStorage !== "undefined" && sessionStorage.getItem("cafeTestMode") === "1");
function fbPath(key) {
  return `${FB_URL}/${NS()}/${key}.json`;
}

/* ═══════════════════════════════════════════════
   通知モジュール
   ① 画面内バナー（アプリを開いている間はいつでも確実に出る）
   ② OS通知（許可した端末。サービスワーカー経由で表示）
   ③ プッシュ通知（サーバーから送る。アプリを閉じていてもロック画面に届く）
═══════════════════════════════════════════════ */
const _shownNotifIds = new Set();
let _notifSeeded = false;
let _swReg = null;

function isIOS() {
  const ua = navigator.userAgent || "";
  return /iPhone|iPad|iPod/i.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
}
function isStandalone() {
  return !!(navigator.standalone || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches));
}
// iPhoneのSafari(通常タブ)では Notification 自体が存在しない
function notifSupported()  { return typeof Notification !== "undefined"; }
function notifPermission() { return notifSupported() ? Notification.permission : "unsupported"; }

async function registerSW() {
  if (!("serviceWorker" in navigator)) return null;
  try { _swReg = await navigator.serviceWorker.register("/sw.js"); return _swReg; } catch { return null; }
}

// ── サーバー経由のプッシュ通知（アプリを閉じていてもロック画面・通知センターに届く） ──
const b64uToU8 = v => { const p = v.replace(/-/g, "+").replace(/_/g, "/"); const b = atob(p + "=".repeat((4 - p.length % 4) % 4)); return Uint8Array.from(b, c => c.charCodeAt(0)); };
const pushKey = id => String(id).replace(/[.#$\[\]\/]/g, "_");
async function subId(endpoint) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(buf)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
}
const pushOn = () => { try { return localStorage.getItem("cafePushOn:" + NS()) === "1"; } catch { return false; } };
// この端末の購読を、ログイン中の人あてとして登録する
async function ensurePushSub(uid) {
  try {
    if (!_store || uid === undefined || uid === null) return false;
    if (!("serviceWorker" in navigator) || typeof PushManager === "undefined" || notifPermission() !== "granted") return false;
    await registerSW();
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToU8(VAPID_PUBLIC) });
    const j = sub.toJSON();
    const sid = await subId(j.endpoint);
    let prev = null; try { prev = localStorage.getItem("cafePushUid:" + NS()); } catch {}
    if (prev !== null && prev !== String(uid)) fetch(`${FB_URL}/${NS()}/pushSubs/${pushKey(prev)}/${sid}.json`, { method: "DELETE" }).catch(() => {});
    const r = await fetch(`${FB_URL}/${NS()}/pushSubs/${pushKey(uid)}/${sid}.json`, { method: "PUT",
      body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys, at: Date.now() }) });
    if (!r.ok) return false;
    try { localStorage.setItem("cafePushUid:" + NS(), String(uid)); localStorage.setItem("cafePushOn:" + NS(), "1"); } catch {}
    return true;
  } catch { return false; }
}
// ログアウトした端末には届かないようにする
async function removePushSub(uid) {
  try {
    const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) { const sid = await subId(sub.endpoint); await fetch(`${FB_URL}/${NS()}/pushSubs/${pushKey(uid)}/${sid}.json`, { method: "DELETE" }); }
    localStorage.removeItem("cafePushUid:" + NS()); localStorage.removeItem("cafePushOn:" + NS());
  } catch {}
}
// 宛先の端末へプッシュ通知を送る（サーバー関数 /api/notify）
function sendPush(to, text, tag) {
  if (!_store) return Promise.resolve(null);
  const list = (Array.isArray(to) ? to : [to]).map(String);
  return fetch("/api/notify", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ns: NS(), to: list, title: "Café Shift", body: stripEmoji(text) || "新しいお知らせがあります", tag: tag || ("cafe-" + Date.now()) }) })
    .then(r => r.ok ? r.json() : null).catch(() => null);
}

// OS通知を表示。成功したら true
async function showBrowserNotif(title, body, tag) {
  if (!notifSupported() || Notification.permission !== "granted") return false;
  const opts = { body, icon: "/icon-192.png", badge: "/icon-192.png",
                 tag: tag || ("cafe-" + Date.now()), renotify: true, vibrate: [200, 100, 200] };
  try {
    const reg = _swReg || (navigator.serviceWorker && await navigator.serviceWorker.getRegistration());
    if (reg && reg.showNotification) { await reg.showNotification(title, opts); return true; }
  } catch {}
  try { new Notification(title, opts); return true; } catch {}
  return false;
}

// notifs が変わったとき：自分宛ての新着だけ通知する（初回読み込み分は通知しない）
const _osShown = new Set();   // この端末でOS通知を出したID
function handleNotifChange(data) {
  const arr = Array.isArray(data) ? data : (data && typeof data === "object" ? Object.values(data) : []);
  // 取り消された（一覧から消えた）通知は、出してあるOS通知も閉じる
  const alive = new Set(arr.filter(Boolean).map(n => n.id));
  [..._osShown].forEach(id => {
    if (alive.has(id)) return;
    _osShown.delete(id);
    try { navigator.serviceWorker && navigator.serviceWorker.getRegistration().then(r => r && r.getNotifications({ tag: "cafe-" + id }).then(l => l.forEach(x => x.close()))); } catch {}
    try { window.dispatchEvent(new CustomEvent("cafe-toast-remove", { detail: { id } })); } catch {}
  });
  if (!_notifSeeded) { arr.forEach(n => n && _shownNotifIds.add(n.id)); _notifSeeded = true; return; }
  const uid = window._cafeCurrentUserId;
  arr.forEach(n => {
    if (!n || _shownNotifIds.has(n.id)) return;
    _shownNotifIds.add(n.id);
    if (uid === undefined || String(n.to) !== String(uid) || n.read) return;
    try { window.dispatchEvent(new CustomEvent("cafe-toast", { detail: { text: n.text, type: n.type, id: n.id } })); } catch {}
    // 画面を見ていないとき（別アプリ・画面ロック直前など）はOS通知も出す
    if (!pushOn() && (document.visibilityState !== "visible" || !document.hasFocus())) {
      _osShown.add(n.id);
      showBrowserNotif("Café Shift", stripEmoji(n.text) || "新しい通知があります", "cafe-" + n.id);
    }
  });
}

// ───────── Firebase 同期レイヤー ─────────
// 方針
//  ・サーバー(Firebase)が正。ただし最後に読めた内容を端末にキャッシュし、リロード直後も即表示
//  ・保存は「最新のサーバー値」に変更を当てて書き込む（同時操作で他人の入力を消さない）
//  ・失敗した保存は捨てずに待ち行列へ。電波が戻れば自動で再送
//  ・権限エラー(ルール期限切れ等)は通常の通信エラーと区別して表示
// 店舗コード：管理者が決めるコードから保存先を作る。コードを知らない人は保存先が分からず、データを読めない
let _store = null;
try { const v = JSON.parse(localStorage.getItem("cafeStore") || "null"); if (v && /^[0-9a-f]{64}$/.test(v.hash)) _store = v; } catch {}
const NS = () => _store ? `cs_${_store.hash}${_testMode ? "_test" : ""}` : (_testMode ? "cafeshift_test" : "cafeshift");
const SESSION_KEY = () => `cafeSession:${NS()}`;
const normStoreCode = c => String(c || "").normalize("NFKC").toUpperCase().replace(/[\s\-ー－_]/g, "");
async function storeHash(code) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("cafeshift-store:" + normStoreCode(code)));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function saveStore(code, hash) {
  try { localStorage.setItem("cafeStore", JSON.stringify({ code: normStoreCode(code), hash })); } catch {}
}
function clearStore() { try { localStorage.removeItem("cafeStore"); } catch {} }
// 読みやすい店舗コードを自動で作る（例：KR7F-92QX-M4TB）
function genStoreCode() {
  const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const r = crypto.getRandomValues(new Uint8Array(12));
  const s = [...r].map(x => A[x % A.length]).join("");
  return `${s.slice(0,4)}-${s.slice(4,8)}-${s.slice(8,12)}`;
}
const fmtStoreCode = c => { const v = normStoreCode(c); return v.length === 12 ? `${v.slice(0,4)}-${v.slice(4,8)}-${v.slice(8)}` : v; };
// プッシュ通知（サーバー経由でロック画面に届く）用の公開鍵
const VAPID_PUBLIC = "BKizbdzkeURaaVCaNNk6GC30yZAvTp2VU_rsJ0A89HCtQTVvPN0dXWdTy9WXc_TA5bfx631ZweO_ZVMNVGrQ83I";
const cacheKey = key => `cafeCache:${NS()}:${key}`;
function readCache(key) {
  try { const v = localStorage.getItem(cacheKey(key)); return v === null ? undefined : JSON.parse(v); } catch { return undefined; }
}
function writeCache(key, sv) {   // sv は ser() 済みの文字列
  try { if (sv === "null") localStorage.removeItem(cacheKey(key)); else localStorage.setItem(cacheKey(key), sv); } catch {}
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
class FbError extends Error { constructor(kind, msg) { super(msg); this.kind = kind; } } // kind: "denied" | "offline"

async function fbFetch(url, opts) {
  let res;
  // 応答が返らないまま固まらないよう15秒で打ち切る（打ち切った保存は再送待ちに回る）
  const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 15000) : null;
  try { res = await fetch(url, { ...(opts || {}), ...(ctl ? { signal: ctl.signal } : {}) }); }
  catch (e) { throw new FbError("offline", "network"); }
  finally { if (timer) clearTimeout(timer); }
  if (res.status === 401 || res.status === 403) throw new FbError("denied", "HTTP " + res.status);
  if (!res.ok) throw new FbError("offline", "HTTP " + res.status);
  return res;
}
// 読み込み（失敗は例外）。null → undefined（＝データなし）
async function fbGet(key) {
  const data = await (await fbFetch(fbPath(key))).json();
  return data === null ? undefined : data;
}
async function fbPut(key, value) {
  await fbFetch(fbPath(key), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
}
// 一時的な失敗だけ短くリトライ（権限エラーは即失敗）
async function withRetry(fn) {
  let err;
  for (let i = 0; i < 3; i++) {
    try { return await fn(); } catch (e) { err = e; if (e.kind === "denied") break; await sleep(500 * (i + 1)); }
  }
  throw err;
}

const _lastVal   = {};  // key -> 最後にサーバーと一致した内容(ser済み)
const _pending   = {};  // key -> 書き込み処理中の件数
const _chain     = {};  // key -> 書き込みを順番に流すPromise
const _setterMap = {};  // key -> [setState関数]
const _sseOpen   = {};  // key -> SSEが接続中か
const _queue     = [];  // 保存に失敗して再送待ちの変更 [{key, updater, initial}]

// 同期状態を画面に知らせる  state: "ok" | "offline" | "denied"
let _syncState = "ok";
function emitSync(state) {
  if (state) _syncState = state;
  try { window.dispatchEvent(new CustomEvent("cafe-sync", { detail: { state: _syncState, queued: _queue.length } })); } catch {}
}
const queuedFor = key => _queue.some(q => q.key === key);

// Firebaseは空の配列/オブジェクトを保存しないので、空は "null" として扱う
function ser(v) {
  if (v === undefined || v === null) return "null";
  if (Array.isArray(v) && v.length === 0) return "null";
  if (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0) return "null";
  return JSON.stringify(v);
}

// サーバーの内容（他の端末の変更・リセットを含む）を画面に反映
function applyRemote(key, data) {
  if (_pending[key] > 0 || queuedFor(key)) return;   // 自分の未保存の変更がある間は上書きしない
  const sv = ser(data);
  writeCache(key, sv);
  if (sv === _lastVal[key]) return;
  _lastVal[key] = sv;
  (_setterMap[key] || []).forEach(fn => fn(sv === "null" ? null : data));
  if (key === "notifs") handleNotifChange(data);
}

// 読み取り → 変更を最新データに適用 → 書き込み
function persistWrite(key, updater, initial) {
  _pending[key] = (_pending[key] || 0) + 1;
  const run = async () => {
    try {
      let next;
      if (typeof updater === "function") {
        const remote = await withRetry(() => fbGet(key));
        next = updater(remote === undefined ? initial : remote);
      } else next = updater;
      await withRetry(() => fbPut(key, next));
      _lastVal[key] = ser(next);
      writeCache(key, _lastVal[key]);
      return next;
    } finally { _pending[key]--; }
  };
  const p = (_chain[key] || Promise.resolve()).then(run, run);
  _chain[key] = p.catch(() => {});
  return p;
}

// 失敗した保存を順番に再送
let _flushing = false;
async function flushQueue() {
  if (_flushing || _queue.length === 0) return;
  _flushing = true;
  try {
    while (_queue.length) {
      const q = _queue[0];
      try {
        const next = await persistWrite(q.key, q.updater, q.initial);
        _queue.shift();
        if (!queuedFor(q.key)) (_setterMap[q.key] || []).forEach(fn => fn(ser(next) === "null" ? null : next));
      } catch (e) { emitSync(e.kind || "offline"); return; }
    }
    emitSync("ok");
  } finally { _flushing = false; }
}
if (typeof window !== "undefined") {
  setInterval(flushQueue, 5000);
  window.addEventListener("online", flushQueue);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") flushQueue(); });
  // 未保存の変更があるまま閉じようとしたら警告
  window.addEventListener("beforeunload", (e) => {
    if (_queue.length || Object.values(_pending).some(n => n > 0)) { e.preventDefault(); e.returnValue = ""; }
  });
}

// リアルタイム受信（SSE）。切れたらポーリングで補う
// リアルタイム受信は「1本だけ」。キーごとに接続するとブラウザの同時接続数（6本）を使い切り、
// 保存や読み込みの通信が止まってしまうため、名前空間全体を1本のストリームで受け取る
let _rootES = null, _rootOpen = false;
function ensureRootStream() {
  if (_rootES || typeof EventSource === "undefined") return;
  try {
    const es = new EventSource(`${FB_URL}/${NS()}.json`);
    _rootES = es;
    es.onopen = () => { _rootOpen = true; };
    const onEvt = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (!d) return;
        const path = d.path || "/";
        if (path === "/") {
          const obj = (d.data && typeof d.data === "object") ? d.data : {};
          if (e.type === "put") Object.keys(_setterMap).forEach(k => applyRemote(k, obj[k] === undefined ? null : obj[k]));
          else Object.keys(obj).forEach(k => { if (_setterMap[k]) applyRemote(k, obj[k]); });
          return;
        }
        const k = path.split("/")[1];
        if (!k || !_setterMap[k]) return;
        if (path === "/" + k && e.type === "put") applyRemote(k, d.data);
        else pull(k);                                   // 一部だけの更新はキーごと取り直す
      } catch {}
    };
    es.addEventListener("put", onEvt);
    es.addEventListener("patch", onEvt);
    es.onerror = () => { _rootOpen = false; };       // 自動で再接続される
  } catch {}
}

// 読み込みの成否で状態を更新（保存待ちがある間は「ok」にしない）
async function pull(key) {
  try {
    applyRemote(key, await fbGet(key));
    if (_syncState !== "ok" && _queue.length === 0) emitSync("ok");
  } catch (e) { if (_syncState !== "denied" || e.kind === "denied") emitSync(e.kind || "offline"); }
}
// 全キーを取り直し、リアルタイム受信もつなぎ直す（アプリ復帰時）
let _lastRefresh = 0;
function refreshAll() {
  if (Date.now() - _lastRefresh < 2000) return;
  _lastRefresh = Date.now();
  try { if (_rootES) _rootES.close(); } catch {}
  _rootES = null; _rootOpen = false;
  Object.keys(_setterMap).forEach(k => pull(k));
  ensureRootStream();
  flushQueue();
}
// SSEが繋がっていないキーは3秒ごと、全キーも60秒ごとに再取得
let _tick = 0;
if (typeof window !== "undefined") setInterval(() => {
  _tick++;
  const full = _tick % 20 === 0;
  for (const key of Object.keys(_setterMap)) {
    if (_rootOpen && !full) continue;
    pull(key);
  }
}, 3000);

// 開いていたタブを端末に記憶（リロード後も同じ画面に戻る）
function goHomeTab(role) { try { localStorage.setItem(`cafeTab:${role}`, "home"); } catch {} }
function useRememberedTab(role, def, allowed) {
  const k = `cafeTab:${role}`;
  const [tab, setTabRaw] = useState(() => { try { const v = localStorage.getItem(k); return allowed.includes(v) ? v : def; } catch { return def; } });
  const setTab = useCallback(v => { setTabRaw(v); try { localStorage.setItem(k, v); } catch {} }, [k]);
  return [tab, setTab];
}

function usePersist(key, initial) {
  const initRef = useRef(initial);
  // 端末キャッシュがあれば即表示（リロード直後も空にならない）
  const [val, setVal] = useState(() => {
    const c = readCache(key);
    if (c !== undefined) {
      _lastVal[key] = ser(c);
      if (key === "notifs") handleNotifChange(c);   // 既存の通知は「新着」扱いしない
      return c;
    }
    return initial;
  });

  useEffect(() => {
    const handler = (fresh) => setVal(fresh === null || fresh === undefined ? initRef.current : fresh);
    if (!_setterMap[key]) _setterMap[key] = [];
    _setterMap[key].push(handler);
    pull(key);
    ensureRootStream();
    return () => {
      _setterMap[key] = (_setterMap[key] || []).filter(fn => fn !== handler);
    };
  }, [key]);

  const setAndSave = useCallback((updater) => {
    // ① 画面はすぐ更新
    setVal(prev => typeof updater === "function" ? updater(prev) : updater);
    // ② 保存。すでに再送待ちがあれば順番を守るため後ろに並ぶ
    if (_queue.length) { _queue.push({ key, updater, initial: initRef.current }); emitSync(); flushQueue(); return; }
    persistWrite(key, updater, initRef.current).then(next => {
      if (!_pending[key] && !queuedFor(key)) setVal(ser(next) === "null" ? initRef.current : next);
      if (_syncState !== "ok") emitSync("ok");
    }).catch((e) => {
      _queue.push({ key, updater, initial: initRef.current });
      emitSync(e.kind || "offline");
    });
  }, [key]);

  return [val, setAndSave];
}

/* ═══════════════════════════════════════════════
   ROOT APP
═══════════════════════════════════════════════ */
function CafeApp() {
  // ── Viewport lock: prevent pinch-zoom and fix layout ──
  useEffect(() => {
    // Force correct viewport meta (overrides any parent iframe settings)
    let vp = document.querySelector('meta[name="viewport"]');
    if (!vp) { vp = document.createElement("meta"); vp.name = "viewport"; document.head.appendChild(vp); }
    vp.content = "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover";
    const addMeta=(n,c)=>{if(!document.querySelector(`meta[name="${n}"]`)){const m=document.createElement("meta");m.name=n;m.content=c;document.head.appendChild(m);}};
    addMeta("apple-mobile-web-app-capable","yes");
    addMeta("apple-mobile-web-app-status-bar-style","default");
    addMeta("apple-mobile-web-app-title","Café Shift");
    addMeta("mobile-web-app-capable","yes");
    addMeta("theme-color","#FFFFFF");

    // Global CSS reset to prevent layout drift
    const style = document.createElement("style");
    style.id = "cafe-shift-global";
    style.textContent = `
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0; padding: 0;
        width: 100%; height: 100%;
        overflow-x: hidden;
        -webkit-text-size-adjust: 100%;
        touch-action: manipulation;
      }
      #root { width: 100%; min-height: 100vh; }
      button, input, select, textarea {
        font-size: 16px; /* prevents iOS zoom on focus */
        -webkit-appearance: none;
      }
      button { cursor: pointer; -webkit-tap-highlight-color: transparent; }
      body { background: #F2F3F5; color: #1D2533; -webkit-font-smoothing: antialiased; }
      button:active { transform: scale(0.985); }
      :focus-visible { outline: 2px solid #34558B; outline-offset: 2px; }
      input:focus, select:focus, textarea:focus { border-color: #34558B !important; box-shadow: 0 0 0 3px rgba(52,85,139,0.15); }
      @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
      /* ── パソコン・タブレット横向き（幅960px以上）：左にメニュー、中央に広い作業エリア ── */
      .cafe-sidebar { display: none; }
      .cafe-cols > .cafe-col { min-width: 0; }
      @media (min-width: 960px) {
        .cafe-tabbar { display: none !important; }
        .cafe-sidebar { display: flex !important; }
        .cafe-page { max-width: none !important; margin: 0 0 0 248px !important; width: auto !important; padding-bottom: 48px !important; }
        .cafe-header-inner { max-width: 1160px; margin: 0 auto; height: 68px !important; padding: 0 32px !important; }
        .cafe-header-inner .cafe-title { font-size: 21px !important; }
        .cafe-content { max-width: 1160px; margin: 0 auto; padding: 8px 16px 0; }
        .cafe-cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 0 20px; align-items: start; }
        .cafe-sheet-wrap { align-items: center !important; padding: 24px; }
        .cafe-sheet { border-radius: 20px !important; max-width: 560px !important; box-shadow: 0 24px 64px rgba(20,14,10,0.25); }
        .cafe-sheet .cafe-grab { display: none; }
        .cafe-composer { bottom: 0 !important; }
        .cafe-auth { min-height: auto !important; margin: 7vh auto 40px !important; background: #fff; border: 1px solid #E6E4E0;
          border-radius: 24px; padding: 36px 40px 32px !important; box-shadow: 0 12px 40px rgba(29,37,51,0.08); max-width: 460px !important; }
        .cafe-grid-wrap { max-height: calc(100vh - 220px) !important; }
      }
      @media (hover: hover) {
        .cafe-sidebar button:hover { background: #F0F2F5; }
      }
    `;
    if (!document.getElementById("cafe-shift-global")) document.head.appendChild(style);
    return () => {}; // keep styles on unmount (app lifetime)
  }, []);

  const [appReady, setAppReady] = useState(false);
  const now = new Date();
  // All state is shared across all devices via Firebase Realtime Database
  const [staff,      setStaff]      = usePersist("staff",      INIT_STAFF);
  const [nightDays,  setNightDays]  = usePersist("nightDays",  {});
  const [deadlines,  setDeadlines]  = usePersist("deadlines",  {});
  const [extensions, setExtensions] = usePersist("extensions", {});
  const [shifts,     setShifts]     = usePersist("shifts",     {});
  const [confirmed,  setConfirmed]  = usePersist("confirmed",  {});
  const [messages,   setMessages]   = usePersist("messages",   []);
  const [helpReqs,   setHelpReqs]   = usePersist("helpReqs",   []);
  const [notifs,     setNotifs]     = usePersist("notifs",     []);
  // absences: [{id, staffId, name, dateStr, session, reason, status:"pending"|"approved"|"rejected"}]
  const [absences,   setAbsences]   = usePersist("absences",   []);
  const [changeReqs, setChangeReqs] = usePersist("changeReqs", []);
  // extReqs: manager→staff extension requests
  // {id, staffId, name, dateStr, session, reqEnd, status:"pending"|"accepted"|"countered"|"confirmed"|"rejected", counterEnd, note}
  const [extReqs,    setExtReqs]    = usePersist("extReqs",    []);
  // subReqs: staff peer substitute requests
  // {id, fromStaffId, fromName, dateStr, session, reason, status:"open"|"accepted"|"rejected", acceptedBy, acceptedByName}
  const [subReqs,    setSubReqs]    = usePersist("subReqs",    []);
  // スタッフ同士の交代依頼 {id, fromId, fromName, toId, toName, a:{ds,sess,start,end}, b|null, status}
  const [swapReqs,   setSwapReqs]   = usePersist("swapReqs",   []);
  // 管理者からのシフト依頼 {id, staffId, name, ds, sess, start, end, note, status:pending|accepted|declined|cancelled, reason}
  const [offers,     setOffers]     = usePersist("offers",     []);
  const [staffing,   setStaffing]   = usePersist("staffing",   {});   // 曜日ごとの必要人数
  const [announces,  setAnnounces]  = usePersist("announces",  []);   // お知らせ
  const [openShifts, setOpenShifts] = usePersist("openShifts", []);   // 空きシフトの募集
  const [wishAsks,   setWishAsks]   = usePersist("wishAsks",   []);
  const [dayMemos,   setDayMemos]   = usePersist("dayMemos",   {});   // 日ごとのメモ（全員へ・個人へ）   // 管理者からの希望のお願い（スタッフにも見える）
  // 表示する年月は端末ごと（誰かが月を切り替えても他の人の画面は変わらない）。初期値は「来月」
  const [year,  setYear]  = useState(() => now.getFullYear() + (now.getMonth() === 11 ? 1 : 0));
  const [month, setMonth] = useState(() => (now.getMonth() + 1) % 12);

  // ログイン状態はこの端末に保存（リロードやアプリを閉じても入り直さなくてよい。30日で失効）
  const restored = useState(() => { try {
    const v = JSON.parse(localStorage.getItem(SESSION_KEY()) || "null");
    if (v && v.user && Date.now() - (v.at || 0) < 30 * 864e5) { if (Date.now() - (v.at || 0) > 30 * 60000) goHomeTab("staff"); return v; }
  } catch {} return null; })[0];
  const [view, setView]           = useState(() => restored ? (restored.user.role==="admin" ? "admin"
    : (restored.view==="staff" && Date.now()-(restored.at||0) < 30*60000) ? "staff" : "choose") : "login");
  const [user, setUser]           = useState(() => restored ? restored.user : null);
  if (user && window._cafeCurrentUserId === undefined) window._cafeCurrentUserId = user.id;
  useEffect(() => {
    try {
      if (user && ["choose","staff","admin"].includes(view)) localStorage.setItem(SESSION_KEY(), JSON.stringify({ user, view, at: Date.now() }));
      else if (!user) localStorage.removeItem(SESSION_KEY());
    } catch {}
  }, [user, view]);
  const [setupSummary, setSetupSummary] = useState(null); // {pin,question,answer} — shown once after first setup
  // テストモード: 切替時はページを再読み込みして、読み込み先(本番/テスト)を完全に切り替える
  const testMode = _testMode;
  const setTestMode = (val) => {
    const v = typeof val === "function" ? val(_testMode) : val;
    if (v === _testMode) return;
    try { sessionStorage.setItem("cafeTestMode", v ? "1" : "0"); } catch {}
    window.location.reload();
  };
  // 画面内バナー / 通信エラー / 通知設定ガイド
  const [toast, setToast] = useState(null);
  const [sync, setSync] = useState({ state: "ok", queued: 0 });   // 保存・通信の状態
  const [notifGuide, setNotifGuide] = useState(false);
  const monthKey = `${year}-${String(month+1).padStart(2,"0")}`;

  // Mark app as ready after initial load (≈1s for storage reads)
  // 端末キャッシュがあれば待たずに表示。初回（キャッシュなし）だけ読み込みを少し待つ
  useEffect(() => {
    const t = setTimeout(() => setAppReady(true), readCache("staff") !== undefined ? 0 : 1200);
    return () => clearTimeout(t);
  }, []);

  // 通知を許可済みの端末は、ログイン中の人あてにプッシュ通知を受け取れるようにしておく
  useEffect(() => { if (user) ensurePushSub(user.id); }, [user && user.id]);
  // 毎日の自動リマインド（前日のシフト・提出締め切り）の対象としてサーバーに登録
  useEffect(() => {
    if (!user || !_store) return;
    fetch("/api/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ns: `cs_${_store.hash}` }) }).catch(() => {});
  }, [user && user.id]);

  // 新しいバージョンが公開されたら自動で切り替える（データはサーバーと端末に保存済みなので消えない）
  const [updateReady, setUpdateReady] = useState(false);
  useEffect(() => {
    const cur = [...document.scripts].map(x => x.src || "").find(x => /\/assets\/[^/]+\.js/.test(x));
    if (!cur) return;
    const safeToReload = () => _queue.length === 0 && !Object.values(_pending).some(Boolean) &&
      !(document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) &&
      !document.querySelector('[role="dialog"]');
    const check = async () => {
      try {
        const html = await (await fetch("/?_v=" + Date.now(), { cache: "no-store" })).text();
        const m = html.match(/\/assets\/[^"'\s]+\.js/);
        if (!m || cur.endsWith(m[0])) return;
        if (document.visibilityState !== "visible" || safeToReload()) location.reload();
        else setUpdateReady(true);
      } catch {}
    };
    const t = setInterval(check, 3 * 60000);
    const onVis = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, []);

  // 店舗コードが変更・無効になった端末は入口に戻す
  useEffect(() => {
    if (!_store) return;
    const check = async () => {
      try {
        const m = await getMeta();
        if (m === null) {
          clearStore();
          try { sessionStorage.setItem("cafeStoreMsg", "店舗コードが変更されたか、無効になりました。管理者から新しいコードを受け取ってください"); } catch {}
          location.replace("/");
        }
      } catch {}
    };
    check();
    const t = setInterval(check, 120000);
    const onVis = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, []);

  // 通知の土台：サービスワーカー登録・画面内バナー・通信エラー表示
  useEffect(() => {
    registerSW();
    const onToast = (e) => { setToast(e.detail); try { navigator.vibrate && (navigator.userActivation && !navigator.userActivation.hasBeenActive) || navigator.vibrate(150); } catch {} };
    const onSync  = (e) => setSync(e.detail);
    window.addEventListener("cafe-toast", onToast);
    const onToastRemove = (e) => setToast(t => (t && t.id === e.detail.id) ? null : t);
    window.addEventListener("cafe-toast-remove", onToastRemove);
    window.addEventListener("cafe-sync", onSync);
    return () => { window.removeEventListener("cafe-toast", onToast); window.removeEventListener("cafe-sync", onSync); };
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);

  // 未読数をタブ名とアプリアイコンのバッジに反映
  const myUnread = user ? notifs.filter(n => String(n.to) === String(user.id) && !n.read).length : 0;
  useEffect(() => {
    document.title = (myUnread > 0 ? `(${myUnread}) ` : "") + "Café Shift";
    try { if (navigator.setAppBadge) { myUnread > 0 ? navigator.setAppBadge(myUnread) : navigator.clearAppBadge(); } } catch {}
  }, [myUnread]);

  // ログイン後、通知がオフなら設定ガイドを自動表示（「今日は表示しない」で24時間スヌーズ）
  useEffect(() => {
    if (!user || !["choose", "admin"].includes(view)) return;
    if (notifPermission() === "granted") return;
    if (!(notifSupported() || (isIOS() && !isStandalone()))) return;
    let t = 0; try { t = Number(localStorage.getItem("cafeNotifSnooze_" + user.id) || 0); } catch {}
    if (Date.now() - t > 24 * 3600 * 1000) setNotifGuide(true);
  }, [view, user && user.id]);

  function prevM() { if(month===0){setYear(y=>y-1);setMonth(11);}else setMonth(m=>m-1); }
  function nextM() { if(month===11){setYear(y=>y+1);setMonth(0);}else setMonth(m=>m+1); }

  async function loginDone(u) {
    if (u.__selfRegister) {
      // Brand new user self-registration: add to staff list then setup
      const newId = Date.now(); // 同時に登録しても番号がかぶらない
      const [hp, ha] = await Promise.all([hashSecret(u.__setupPIN), hashSecret(normAnswer(u.__setupA))]);
      const newStaff = {id:newId, name:u.name, pin:hp,
        recoveryQuestion:u.__setupQ, recoveryAnswer:ha, recoveryCode:null};
      setStaff(prev=>[...prev, newStaff]);
      const clean = {id:newId, name:u.name, role:"staff"};
      setUser(clean);
      setSetupSummary({ pin:u.__setupPIN, question:u.__setupQ, answer:u.__setupA });
      setView("setupDone");
      return;
    }
    if (u.__setupPIN) {
      // First-time: save PIN + secret question/answer
      const [hp, ha] = await Promise.all([hashSecret(u.__setupPIN), hashSecret(normAnswer(u.__setupA))]);
      setStaff(prev => prev.map(s => s.id===u.id
        ? {...s, pin:hp, recoveryQuestion:u.__setupQ, recoveryAnswer:ha, recoveryCode:null}
        : s));
      const clean = publicUser(u);
      window._cafeCurrentUserId = clean.id;
      setUser(clean);
      // Store summary for the confirmation screen (shown once only)
      setSetupSummary({ pin:u.__setupPIN, question:u.__setupQ, answer:u.__setupA });
      setView("setupDone");
      return;
    }
    if (u.__changePIN) {
      // Self-service PIN change — keep secret Q&A intact
      const hp = await hashSecret(u.__changePIN);
      setStaff(prev => prev.map(s => s.id===u.id ? {...s, pin:hp} : s));
      const clean = publicUser(u);
      window._cafeCurrentUserId = clean.id;
      setUser(clean);
      (goHomeTab("staff"), setView("choose"));
      return;
    }
    if (u.__unlockRequest) {
      setMessages(prev=>[...prev,{id:Date.now(),from:u.id,to:0,
        text:`🔓【PIN解除依頼】${u.name} さんがPINを忘れています。管理者による解除をお願いします。`,
        ts:new Date().toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit"}),
        read:false, isUnlockReq:true, staffId:u.id}]);
      sendPush("0", `${u.name} さんからPIN解除依頼`, "cafe-unlock-"+u.id);
      setNotifs(prev=>[...prev,{id:Date.now(),to:0,type:"unlock",
        text:`🔓 ${u.name} さんからPIN解除依頼`,
        ts:new Date().toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit"}),read:false}]);
      return;
    }
    // 古い平文のPIN・秘密の答えは、正しくログインできたタイミングで保護形式に置き換える
    if (u.__migrate) {
      const m = u.__migrate;
      const upd = {};
      if (m.pin) upd.pin = await hashSecret(m.pin);
      if (m.answer) upd.recoveryAnswer = await hashSecret(normAnswer(m.answer));
      if (Object.keys(upd).length) setStaff(prev => prev.map(s => s.id===u.id ? {...s, ...upd} : s));
    }
    u = publicUser(u);
    setUser(u);
    window._cafeCurrentUserId = u.id;
    if (u.role === "admin") setView("admin");
    else (goHomeTab("staff"), setView("choose"));
  }
  function logout() { if (user) removePushSub(user.id); if (user && user.role === "admin") aoffForget(); setUser(null); window._cafeCurrentUserId = undefined; setView("login");
    try { localStorage.removeItem(SESSION_KEY()); } catch {} }
  // 削除されたスタッフのログイン状態は解除する（読み込み完了後に判定）
  useEffect(() => {
    if (!appReady || !user || user.role !== "staff") return;
    const list = Array.isArray(staff) ? staff : [];
    if (list.some(s => String(s.id) === String(user.id))) return;
    // 端末の表示が古いだけの可能性があるので、サーバーで確認してからログアウト
    let alive = true;
    fbGet("staff").then(remote => {
      if (!alive) return;
      const arr = Array.isArray(remote) ? remote : Object.values(remote || {});
      if (!arr.some(s => s && String(s.id) === String(user.id))) {
        try { sessionStorage.setItem("cafeLoginMsg", "アカウントが削除されたため、ログアウトしました。管理者に確認してください"); } catch {}
        logout();
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [appReady, staff, user && user.id]);
  // アプリを開き直したら、すぐ最新の状態を取り直す（ホーム画面のアプリは裏で止まっていることがある）
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") refreshAll(); };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("focus", refresh);
    return () => { document.removeEventListener("visibilitychange", refresh); window.removeEventListener("pageshow", refresh); window.removeEventListener("focus", refresh); };
  }, []);

  const ctx = {
    staff, setStaff, nightDays, setNightDays,
    deadlines, setDeadlines, extensions, setExtensions,
    shifts, setShifts, confirmed, setConfirmed,
    messages, setMessages, helpReqs, setHelpReqs,
    notifs, setNotifs,
    absences, setAbsences,
    changeReqs, setChangeReqs,
    extReqs, setExtReqs,
    subReqs, setSubReqs, swapReqs, setSwapReqs, offers, setOffers,
    staffing, setStaffing, announces, setAnnounces, openShifts, setOpenShifts, wishAsks, setWishAsks, dayMemos, setDayMemos,
    year, month, monthKey, prevM, nextM, logout,
    testMode, setTestMode,
    openNotifGuide: () => setNotifGuide(true),
  };
  function pushNotif(to, type, text, extra) {
    const nid = Date.now()+Math.random();
    setNotifs(prev=>[...prev,{id:nid,to,type,text,ts:nowTime(),read:false,...(extra||{})}].slice(-300));
    sendPush(to, text, extra && extra.msgId ? "cafe-msg-"+extra.msgId : "cafe-"+nid);
  }
  // expose pushNotif via ctx
  ctx.pushNotif = pushNotif;
  applyHours(staffing);

  const loadingScreen = (
    <div style={{position:"fixed",inset:0,
      background:C.cream,
      display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:16}}>
      <div style={{width:64,height:64,borderRadius:20,background:C.paper,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 12px"}}><Icon name="calendar" size={30} color={C.espresso}/></div>
      <div style={{fontFamily:SERIF,fontSize:28,color:"#fff",letterSpacing:2}}>Café Shift</div>
      <div style={{color:"rgba(255,255,255,0.6)",fontSize:13,fontFamily:SANS}}>データを読み込み中...</div>
      <div style={{width:48,height:4,borderRadius:4,background:"rgba(255,255,255,0.15)",overflow:"hidden",marginTop:4}}>
        <div style={{width:"60%",height:"100%",background:C.caramel,borderRadius:4,
          animation:"slide 1.2s ease-in-out infinite"}}/>
      </div>
      <style>{`@keyframes slide{0%{transform:translateX(-100%)}100%{transform:translateX(200%)}}`}</style>
    </div>
  );

  let screen;
  if (!appReady)               screen = loadingScreen;
  else if (view === "login")     screen = <Login staff={staff} onLogin={loginDone} testMode={testMode} setTestMode={setTestMode}/>;
  else if (view === "setupDone") screen = <SetupDoneScreen user={user} summary={setupSummary} onOk={()=>{ setSetupSummary(null); (goHomeTab("staff"), setView("choose")); }} />;
  else if (view === "choose" || view === "staff") screen = <StaffApp key={user && user.id} user={user} ctx={ctx} />;
  else if (view === "admin")     screen = <AdminApp ctx={ctx} />;

  // 画面の種類に関係なく出す表示（通知バナー・通信エラー・通知設定ガイド）
  const closeGuide = (snooze) => {
    if (snooze && user) { try { localStorage.setItem("cafeNotifSnooze_" + user.id, String(Date.now())); } catch {} }
    setNotifGuide(false);
  };

  return (
    <>
      {screen}
      {appReady && toast && (
        <div onClick={()=>setToast(null)} role="alert"
          style={{position:"fixed",top:"calc(8px + env(safe-area-inset-top))",left:12,right:12,zIndex:10003,
            maxWidth:456,margin:"0 auto",background:`${C.espresso}`,color:"#fff",
            borderRadius:16,padding:"12px 14px",display:"flex",alignItems:"center",gap:10,cursor:"pointer",
            boxShadow:"0 8px 28px rgba(0,0,0,0.35)",animation:"toastIn 0.3s ease-out",fontFamily:SANS}}>
          <span style={{width:34,height:34,borderRadius:10,background:"rgba(255,255,255,0.14)",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
            <Icon name={toast.icon==="✅"?"checkCircle":((NOTIF_META[toast.type]||{}).icon||"bell")} size={19}/>
          </span>
          <div style={{flex:1,fontSize:13.5,lineHeight:1.5,fontWeight:600}}>{stripEmoji(toast.text)}</div>
          <Icon name="x" size={16} style={{opacity:0.6}}/>
          <style>{`@keyframes toastIn{from{transform:translateY(-24px);opacity:0}to{transform:translateY(0);opacity:1}}`}</style>
        </div>
      )}
      {updateReady && (
        <button onClick={()=>location.reload()} style={{position:"fixed",left:12,right:12,bottom:"calc(70px + env(safe-area-inset-bottom))",zIndex:10001,
          maxWidth:456,margin:"0 auto",display:"flex",alignItems:"center",gap:10,padding:"12px 14px",borderRadius:14,border:"none",
          background:C.espresso,color:"#fff",fontFamily:SANS,fontSize:14,fontWeight:600,cursor:"pointer",boxShadow:"0 8px 24px rgba(0,0,0,0.22)",textAlign:"left"}}>
          <Icon name="alert" size={18}/><span style={{flex:1}}>新しいバージョンがあります。入力中の内容は保存済みです</span><span style={{fontWeight:800}}>更新</span>
        </button>
      )}
      {appReady && sync.state !== "ok" && (
        <SyncBanner state={sync.state} queued={sync.queued} isAdmin={!!user && user.role==="admin"}/>
      )}
      {appReady && notifGuide && user && (
        <NotifySetup user={user} onClose={closeGuide}/>
      )}
    </>
  );
}

/* 通知がオフのときに出す細いバナー（タップで設定ガイドを開く） */
function NotifOffBanner({ onOpen }) {
  if (notifPermission() === "granted") return null;
  if (!(notifSupported() || (isIOS() && !isStandalone()))) return null;
  return (
    <button onClick={onOpen}
      style={{display:"flex",alignItems:"center",gap:10,width:"calc(100% - 32px)",margin:"10px 16px 0",minHeight:44,
        padding:"8px 14px",borderRadius:12,border:"none",background:C.amberBg,color:C.amber,textAlign:"left",
        fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>
      <Icon name="bell" size={18}/><span style={{flex:1}}>通知がオフです。オンにすると見逃しません</span><Icon name="right" size={16}/>
    </button>
  );
}

/* ═══════════════════════════════════════════════
   通知設定ガイド — ログイン後に自動表示 / 🔔メニューからいつでも開ける
═══════════════════════════════════════════════ */
function NotifySetup({ user, onClose }) {
  const [perm, setPerm]     = useState(notifPermission());
  const [tested, setTested] = useState(null);   // null:未実施 / true:表示できた / false:失敗
  const ios = isIOS();
  const needsInstall = ios && !isStandalone();     // iPhoneはホーム画面に追加しないと通知できない

  async function turnOn() {
    try {
      const r = await Notification.requestPermission();   // ※ボタンを押した直後に呼ぶ必要がある
      setPerm(r);
      if (r === "granted") {
        await registerSW();
        const ok = await ensurePushSub(user ? user.id : undefined);
        if (!ok) await showBrowserNotif("Café Shift", "通知がオンになりました", "cafe-welcome-" + Date.now());
        setTested(ok ? "subscribed" : true);
      }
    } catch { setPerm(notifPermission()); }
  }
  // サーバーから自分あてに本物のプッシュ通知を送る。ホーム画面に戻ってロック画面で確認できる
  async function sendTest() {
    setTested("sending");
    const ok = await ensurePushSub(user ? user.id : undefined);
    if (ok) {
      const r = await sendPush(user.id, "テスト通知です。ロック画面や通知センターに出ていれば設定完了です", "cafe-test-" + Date.now());
      if (r && r.sent > 0) { setTested("pushed"); return; }
    }
    setTested(await showBrowserNotif("Café Shift", "テスト通知です。これが見えていれば設定完了です", "cafe-test-" + Date.now()));
  }

  const Step = ({ n, children }) => (
    <div style={{display:"flex",gap:10,alignItems:"flex-start",marginBottom:10}}>
      <div style={{width:24,height:24,borderRadius:"50%",background:C.espresso,color:"#fff",fontSize:12,fontWeight:700,
        display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,fontFamily:SANS}}>{n}</div>
      <div style={{fontSize:13,color:C.g600,lineHeight:1.6,fontFamily:SANS,paddingTop:2}}>{children}</div>
    </div>
  );

  return (
    <div onClick={e=>{ if(e.target===e.currentTarget) onClose(false); }}
      className="cafe-sheet-wrap"
      style={{position:"fixed",inset:0,background:"rgba(20,14,10,0.45)",zIndex:10002,display:"flex",
      alignItems:"flex-end",justifyContent:"center",fontFamily:SANS}}>
      <div role="dialog" aria-modal="true" aria-label="通知の設定" className="cafe-sheet"
        style={{background:"#fff",borderRadius:"22px 22px 0 0",width:"100%",maxWidth:480,maxHeight:"90vh",
        overflowY:"auto",padding:"10px 20px calc(env(safe-area-inset-bottom) + 18px)",animation:"sheetIn .22s ease-out"}}>
        <style>{`@keyframes sheetIn{from{transform:translateY(40px);opacity:.4}to{transform:none;opacity:1}}`}</style>
        <div style={{width:36,height:4,borderRadius:2,background:C.g200,margin:"0 auto 18px"}}/>
        <div style={{display:"flex",gap:14,alignItems:"flex-start",marginBottom:18}}>
          <span style={{width:48,height:48,borderRadius:14,flexShrink:0,display:"flex",alignItems:"center",justifyContent:"center",
            background:perm==="granted"?C.greenBg:C.paper}}>
            <Icon name={perm==="granted"?"checkCircle":"bell"} size={26} color={perm==="granted"?C.green:C.espresso}/>
          </span>
          <div>
            <div style={{fontSize:19,fontWeight:800,color:C.espresso}}>
              {perm==="granted" ? "通知はオンです" : "通知をオンにしましょう"}
            </div>
            <div style={{fontSize:14,color:C.g500,marginTop:4,lineHeight:1.6}}>
              シフトの確定、代理のお願い、メッセージが届いたらすぐ分かります。
            </div>
          </div>
        </div>

        {/* iPhone: まずホーム画面に追加 */}
        {needsInstall && (
          <div style={{background:C.amberBg,border:`1px solid ${C.amberLight}`,borderRadius:14,padding:"14px 14px 6px",marginBottom:12}}>
            <div style={{fontWeight:700,color:C.amber,fontSize:13,marginBottom:10}}>iPhoneは先に「ホーム画面に追加」が必要です</div>
            <Step n="1">Safari の画面下の <b>共有ボタン（□に↑）</b> をタップ<br/><span style={{fontSize:12,color:C.g400}}>※LINEなどのアプリ内ブラウザでは追加できません。Safariで開き直してください</span></Step>
            <Step n="2"><b>「ホーム画面に追加」</b> → 右上の <b>「追加」</b></Step>
            <Step n="3">ホーム画面に追加された <b>Café Shift のアイコンから開き直す</b></Step>
            <Step n="4">もう一度ログインすると、この画面で <b>「通知をオンにする」</b> を押せます</Step>
            <div style={{fontSize:12,color:C.g400,margin:"2px 0 8px"}}>※ iOS 16.4 以上が必要です</div>
          </div>
        )}

        {/* 通知に非対応のブラウザ */}
        {!needsInstall && !notifSupported() && (
          <div style={{background:C.redBg,border:`1px solid ${C.redLight}`,borderRadius:12,padding:"12px 14px",
            fontSize:12,color:C.red,lineHeight:1.7,marginBottom:12}}>
            このブラウザは通知に対応していません。Chrome や Safari で開き直してください。
            （画面右上のベルの数字で新着を確認できます）
          </div>
        )}

        {/* 許可前: 大きなボタン */}
        {!needsInstall && notifSupported() && perm==="default" && (
          <Btn variant="primary" full onClick={turnOn}
            style={{justifyContent:"center",fontSize:16,minHeight:52,marginBottom:12}}>
            通知をオンにする
          </Btn>
        )}

        {/* 許可済み: テスト */}
        {!needsInstall && perm==="granted" && (
          <div style={{marginBottom:12}}>
            <Btn variant="outline" full onClick={sendTest} style={{justifyContent:"center",fontSize:14,padding:"13px"}}>
              テスト通知を送る
            </Btn>
            {tested==="sending" && <div style={{marginTop:8,fontSize:13,color:C.g500,lineHeight:1.6}}>送信しています…</div>}
            {tested==="pushed" && <div style={{marginTop:8,fontSize:13,color:C.green,lineHeight:1.6}}>送信しました。数秒以内に通知が届きます。ホーム画面に戻ったり画面をロックしたりして、ロック画面・通知センターに出るか確認してください。</div>}
            {tested==="subscribed" && <div style={{marginTop:8,fontSize:13,color:C.green,lineHeight:1.6}}>この端末で通知を受け取れるようになりました。アプリを閉じていても、ロック画面や通知センターに届きます。</div>}
            {tested===true  && <div style={{marginTop:8,fontSize:13,color:C.green,lineHeight:1.6}}>通知を表示しました。</div>}
            {tested===false && <div style={{marginTop:8,fontSize:12,color:C.red,lineHeight:1.6}}>通知を表示できませんでした。端末の「設定 → 通知 → Café Shift（またはブラウザ）」で通知を許可してください。</div>}
          </div>
        )}

        {/* 拒否されている */}
        {!needsInstall && perm==="denied" && (
          <div style={{background:C.redBg,border:`1px solid ${C.redLight}`,borderRadius:14,padding:"14px 14px 8px",marginBottom:12}}>
            <div style={{fontWeight:700,color:C.red,fontSize:13,marginBottom:8}}>通知がブロックされています</div>
            {ios
              ? <Step n="1">iPhoneの <b>設定 → 通知 → Café Shift</b> を開き、<b>通知を許可</b> をオンにする</Step>
              : <Step n="1">アドレスバー左の <b>鍵マーク（サイトの設定）→ 通知</b> を <b>許可</b> にする</Step>}
            <Step n="2">このアプリを開き直す</Step>
          </div>
        )}

        <div style={{fontSize:12,color:C.g400,lineHeight:1.7,marginBottom:14}}>
          通知をオンにすると、アプリを閉じていてもロック画面・通知センター・バナーに届きます。iPhoneでは「設定 → 通知 → Café Shift」でロック画面・通知センター・バナーがオンになっているかも確認してください。
        </div>

        <div style={{display:"flex",gap:8}}>
          <button onClick={()=>onClose(true)}
            style={{flex:1,minHeight:48,padding:"0 6px",borderRadius:12,border:"none",background:C.g100,
              color:C.g600,fontSize:14,fontWeight:600,cursor:"pointer",fontFamily:SANS}}>今日は表示しない</button>
          <button onClick={()=>onClose(false)}
            style={{flex:1,minHeight:48,padding:"0 6px",borderRadius:12,border:"none",
              background:perm==="granted"?C.espresso:"#fff",color:perm==="granted"?"#fff":C.espresso,fontSize:14,fontWeight:700,
              boxShadow:perm==="granted"?"none":`inset 0 0 0 1px ${C.g300}`,
              cursor:"pointer",fontFamily:SANS}}>{perm==="granted" ? "閉じる" : "あとで"}</button>
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════
   LOGIN  — steps: select | setup | pin | change | recovery | recoverNew | adminUnlock
═══════════════════════════════════════════════ */
function Login({ staff, onLogin, testMode=false, setTestMode=()=>{} }) {
  const [step,    setStep]   = useState("select");
  const [chosen,  setChosen] = useState(null);
  const [isAdmin, setIsAdmin]= useState(false);
  // Self-registration fields
  const [regFamily, setRegFamily] = useState("");
  const [regGiven,  setRegGiven]  = useState("");
  const [pin,     setPin]    = useState("");
  const [newPin1, setNewPin1]= useState("");
  const [newPin2, setNewPin2]= useState("");
  const [setupQ,  setSetupQ] = useState(SECRET_QUESTIONS[0]);
  const [setupA,  setSetupA] = useState("");
  const [recAns,  setRecAns] = useState("");
  const [unlockReqSent, setUnlockReqSent] = useState(false);
  const [err,     setErr]    = useState("");
  const [target,  setTarget] = useState("pin"); // which 4-digit field is active

  function goSelect()  { setStep("select"); setPin(""); setNewPin1(""); setNewPin2(""); setErr(""); setTarget("pin"); setRegFamily(""); setRegGiven(""); }
  function pickAdmin() { setIsAdmin(true);  setChosen(null); setPin(""); setErr(""); setStep("pin"); setTarget("pin"); }
  function handleRegNameNext() {
    const name = [regFamily.trim(), regGiven.trim()].filter(Boolean).join(" ");
    if (!name) { setErr("お名前を入力してください"); return; }
    setErr("");
    // Go to PIN setup (chosen=null signals self-registration)
    setStep("setup"); setTarget("newPin1"); setNewPin1(""); setNewPin2("");
  }
  function pickStaff(s) {
    setIsAdmin(false); setChosen(s); setPin(""); setErr("");
    setNewPin1(""); setNewPin2("");
    // First time: no PIN set → go to setup
    if (!s.pin) { setStep("setup"); setSetupQ(SECRET_QUESTIONS[0]); setSetupA(""); setTarget("newPin1"); }
    else         { setStep("pin"); setTarget("pin"); }
  }

  function tapDigit(d) {
    const map = { pin:[pin,setPin], newPin1:[newPin1,setNewPin1], newPin2:[newPin2,setNewPin2] };
    const [val, setter] = map[target]||map.pin;
    if (val.length >= 4) return;
    const next = val + d;
    setter(next);
    if (next.length === 4) {
      if (target === "pin") {
        setTimeout(() => attemptLogin(next), 120);
      } else if (target === "newPin1") {
        // Auto-advance to confirmation step
        setTimeout(() => { setTarget("newPin2"); setNewPin2(""); setErr(""); }, 200);
      }
      // newPin2: user taps confirm button (or auto for change/recover flows handled below)
    }
  }
  function tapBack() {
    const map = { pin:setPin, newPin1:setNewPin1, newPin2:setNewPin2 };
    (map[target]||setPin)(v=>v.slice(0,-1)); setErr("");
  }
  function currentVal() { return target==="newPin1"?newPin1:target==="newPin2"?newPin2:pin; }

  async function attemptLogin(p) {
    const fk = isAdmin ? "admin" : "staff" + (chosen && chosen.id);
    const lk = lockedMsg(fk);
    if (lk) { setErr(lk); setPin(""); return; }
    if (isAdmin) {
      let stored = null;
      try { const m = await getMeta(); stored = m && m.adminPin; }
      catch { try { stored = _store && localStorage.getItem("cafeAdminPin:" + _store.hash); } catch {} }
      const ok = stored ? await checkSecret(p, stored) : p === "0000";
      if (ok) { clearFail(fk); privateLogin(p); onLogin({id:0,name:"管理者",role:"admin",...(stored?{}:{__needAdminPin:true})}); }
      else { noteFail(fk); setErr(lockedMsg(fk) || "PINが違います"); setPin(""); }
      return;
    }
    const stored = chosen?.pin;
    if (await checkSecret(p, stored)) {
      clearFail(fk);
      const ra = chosen?.recoveryAnswer;
      const migrate = {};
      if (!isHashed(stored)) migrate.pin = p;
      if (ra && !isHashed(ra)) migrate.answer = ra;
      onLogin({...chosen, role:"staff", ...(Object.keys(migrate).length ? {__migrate:migrate} : {})});
    } else { noteFail(fk); setErr(lockedMsg(fk) || "PINが違います"); setPin(""); }
  }

  // ── First-time Setup ──
  function submitSetup() {
    if (newPin1.length < 4) { setErr("4桁のPINを入力してください"); return; }
    if (newPin1 !== newPin2) { setErr("PINが一致しません"); setNewPin2(""); setTarget("newPin2"); return; }
    const ans = setupA.trim();
    if (!ans) { setErr("答えを入力してください"); return; }
    if (chosen) {
      // Existing staff first-time setup
      onLogin({ ...chosen, role:"staff", __setupPIN: newPin1, __setupQ: setupQ, __setupA: ans });
    } else {
      // Self-registration: new user
      const name = [regFamily.trim(), regGiven.trim()].filter(Boolean).join(" ");
      onLogin({ name, role:"staff", __setupPIN: newPin1, __setupQ: setupQ, __setupA: ans, __selfRegister: true });
    }
  }

  // ── PIN Change ──
  function startChange() { setNewPin1(""); setNewPin2(""); setErr(""); setStep("change"); setTarget("newPin1"); }
  function submitChange() {
    if (newPin1.length < 4) { setErr("新しいPINを4桁入力してください"); return; }
    if (newPin1 !== newPin2) { setErr("PINが一致しません"); setNewPin2(""); setTarget("newPin2"); return; }
    onLogin({ ...chosen, role:"staff", __changePIN: newPin1 });
  }

  // ── Recovery ──
  function startRecovery() { setStep("recovery"); setRecAns(""); setErr(""); setUnlockReqSent(false); }
  async function submitRecovery() {
    const ans = recAns.trim();
    const stored = chosen?.recoveryAnswer||"";
    const ok = isHashed(stored) ? await checkAnswer(ans, stored) : normAnswer(ans) === normAnswer(stored);
    if (ok) { setStep("recoverNew"); setNewPin1(""); setNewPin2(""); setErr(""); setTarget("newPin1"); }
    else { setErr("答えが違います"); }
  }
  function submitRecoverNew() {
    if (newPin1.length < 4) { setErr("4桁入力してください"); return; }
    if (newPin1 !== newPin2) { setErr("PINが一致しません"); setNewPin2(""); setTarget("newPin2"); return; }
    onLogin({ ...chosen, role:"staff", __changePIN: newPin1 });
  }
  function sendUnlockRequest() {
    onLogin({ ...chosen, role:"staff", __unlockRequest: true });
    setUnlockReqSent(true);
  }

  // Shared PIN dots + numpad
  const pinDots = (val) => (
    <div role="status" aria-label={`${val.length}桁入力済み`} style={{display:"flex",justifyContent:"center",gap:18,margin:"22px 0 10px"}}>
      {[0,1,2,3].map(i=>(
        <div key={i} style={{width:14,height:14,borderRadius:"50%",boxSizing:"border-box",
          border:`2px solid ${err?C.red:val.length>i?C.espresso:C.g300}`,
          background:val.length>i?(err?C.red:C.espresso):"transparent",transition:"all 0.15s"}}/>
      ))}
    </div>
  );
  const numpad = (
    <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:12,margin:"14px auto 0",maxWidth:300}}>
      {["1","2","3","4","5","6","7","8","9","","0","⌫"].map((d,i)=>(
        d==="" ? <span key={i}/> :
        <button key={i} onClick={()=>d==="⌫"?tapBack():tapDigit(d)} aria-label={d==="⌫"?"1文字消す":d}
          style={{height:64,borderRadius:18,border:"none",
            background:d==="⌫"?"transparent":C.g100,
            fontSize:26,fontWeight:500,cursor:"pointer",
            color:C.espresso,fontFamily:SANS,display:"flex",alignItems:"center",justifyContent:"center",
            fontVariantNumeric:"tabular-nums"}}>
          {d==="⌫" ? <Icon name="left" size={24} color={C.g600}/> : d}
        </button>
      ))}
    </div>
  );

  const rowBtn = { display:"flex",alignItems:"center",gap:12,width:"100%",minHeight:60,padding:"10px 14px",
    border:"none",background:"#fff",cursor:"pointer",fontFamily:SANS,color:C.espresso,fontSize:16,fontWeight:600,textAlign:"left" };
  return (
    <div style={{position:"fixed",inset:0,background:step==="select"?C.cream:"#fff",fontFamily:SANS,overflowY:"auto",
      WebkitOverflowScrolling:"touch"}}>
      <div className="cafe-auth" style={{width:"100%",maxWidth:420,margin:"0 auto",minHeight:"100%",boxSizing:"border-box",display:"flex",flexDirection:"column",
        padding:"calc(env(safe-area-inset-top) + 20px) 20px calc(env(safe-area-inset-bottom) + 20px)"}}>
      <div style={{flex:1}}>

        {/* ── SELECT ── */}
        {step==="select" && (<>
          <div style={{display:"flex",alignItems:"center",gap:12,margin:"18px 4px 28px"}}>
            <div style={{width:48,height:48,borderRadius:14,background:C.espresso,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9z"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8 3c0 1.2 1 1.4 1 2.6M12 3c0 1.2 1 1.4 1 2.6"/>
              </svg>
            </div>
            <div>
              <div style={{fontFamily:BRAND,fontSize:26,fontWeight:600,color:C.espresso,letterSpacing:0.2,lineHeight:1.1}}>Café Shift</div>
              <div style={{fontSize:13,color:C.g500,marginTop:3}}>シフトの提出・確認・連絡をひとつに</div>
            </div>
          </div>

          <LoginNotice/>
          <div style={{fontSize:22,fontWeight:800,color:C.espresso,margin:"0 4px 4px"}}>ログイン</div>
          <div style={{fontSize:14,color:C.g500,margin:"0 4px 14px"}}>自分の名前を選んでください</div>
          <div style={{background:"#fff",borderRadius:16,border:`1px solid ${C.g200}`,overflow:"hidden"}}>
            {staff.length===0 && <div style={{padding:"18px 16px",fontSize:14,color:C.g500}}>まだスタッフが登録されていません。下の「はじめて使う」から登録できます。</div>}
            {staff.map((s,i)=>(
              <button key={s.id} onClick={()=>pickStaff(s)}
                style={{...rowBtn,borderTop:i?`1px solid ${C.g100}`:"none"}}>
                <Avatar name={s.name} idx={i} size={38}/>
                <span style={{flex:1}}>{s.name}</span>
                {!s.pin && <span style={{fontSize:12,fontWeight:700,color:C.amber,background:C.amberBg,borderRadius:999,padding:"3px 9px"}}>初回設定</span>}
                <Icon name="right" size={18} color={C.g300}/>
              </button>
            ))}
          </div>
          <button onClick={()=>{ setChosen(null); setNewPin1(""); setNewPin2(""); setSetupA(""); setSetupQ(SECRET_QUESTIONS[0]); setErr(""); setTarget("newName"); setStep("register"); }}
            style={{...rowBtn,marginTop:12,borderRadius:16,border:`1px solid ${C.g200}`,fontWeight:600,color:C.espresso}}>
            <span style={{width:38,height:38,borderRadius:"50%",background:C.g100,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
              <Icon name="plus" size={20} color={C.mocha}/></span>
            <span style={{flex:1}}>はじめて使う（新規登録）</span>
            <Icon name="right" size={18} color={C.g300}/>
          </button>

          <button onClick={pickAdmin}
            style={{display:"flex",alignItems:"center",justifyContent:"center",gap:8,width:"100%",marginTop:28,minHeight:48,
              border:"none",background:"none",color:C.g600,fontSize:15,fontWeight:600,cursor:"pointer",fontFamily:SANS}}>
            <Icon name="lock" size={17}/> 管理者としてログイン
          </button>
        </>)}

        {/* ── FIRST-TIME SETUP ── */}
        {step==="setup" && (<>
          <button onClick={goSelect} style={backBtn}><Icon name="left" size={18}/> 戻る</button>
          <div style={{textAlign:"center",marginBottom:16}}>
            {chosen
              ? <Avatar name={chosen.name} idx={staff.findIndex(s=>s.id===chosen.id)} size={52}/>
              : null}
            <div style={{fontFamily:SERIF,fontSize:19,color:C.espresso,marginTop:8}}>
              {chosen ? chosen.name : [regFamily,regGiven].filter(Boolean).join(" ")}
            </div>
            <div style={{color:C.g400,fontSize:12,marginTop:2}}>PINと秘密の質問を登録してください</div>
          </div>

          {/* Step 1: new PIN — auto-advances on 4 digits */}
          {target==="newPin1" && (<>
            <div style={{textAlign:"center",fontSize:13,color:C.g500,fontFamily:SANS}}>
              新しいPINを入力（4桁）
            </div>
            {pinDots(newPin1)}
            {err && <ErrMsg>{err}</ErrMsg>}
            {numpad}
            <div style={{textAlign:"center",fontSize:12,color:C.g400,fontFamily:SANS,marginTop:8}}>
              4桁入力すると自動で次へ進みます
            </div>
          </>)}

          {/* Step 2: confirm PIN — with back button + live mismatch */}
          {target==="newPin2" && (<>
            <div style={{textAlign:"center",fontSize:13,color:C.g500,fontFamily:SANS}}>
              もう一度入力して確認
            </div>
            <div style={{textAlign:"center",fontSize:12,color:C.g400,fontFamily:SANS,marginTop:2}}>
              最初に入力したPINと同じ番号を入れてください
            </div>
            {pinDots(newPin2)}
            {newPin2.length===4 && newPin2!==newPin1
              ? <ErrMsg>PINが一致しません</ErrMsg>
              : newPin2.length===4 && newPin2===newPin1
                ? <div style={{textAlign:"center",color:C.green,fontSize:13,fontFamily:SANS,margin:"4px 0",fontWeight:600}}>一致しています</div>
                : err ? <ErrMsg>{err}</ErrMsg> : null
            }
            {numpad}
            <div style={{display:"flex",gap:8,marginTop:12}}>
              <button onClick={()=>{setTarget("newPin1");setNewPin1("");setNewPin2("");setErr("");}}
                style={{flex:1,padding:"12px",border:`1px solid ${C.latte}`,borderRadius:11,
                  background:"#fff",color:C.g500,fontSize:13,cursor:"pointer",fontFamily:SANS}}>
                入力し直す
              </button>
              <Btn variant="primary" onClick={()=>{
                if(newPin2.length<4){setErr("4桁入力してください");return;}
                if(newPin1!==newPin2){setErr("PINが一致しません");setNewPin2("");return;}
                setTarget("setupQ");setErr("");
              }} style={{flex:2,justifyContent:"center"}}>次へ</Btn>
            </div>
          </>)}

          {/* Step 3: secret question & answer */}
          {target==="setupQ" && (<>
            <div style={{fontSize:13,fontWeight:700,color:C.espresso,fontFamily:SANS,marginBottom:8}}>秘密の質問を選択</div>
            {SECRET_QUESTIONS.map(q=>(
              <button key={q} onClick={()=>setSetupQ(q)} style={{
                display:"block",width:"100%",padding:"10px 14px",borderRadius:10,marginBottom:6,
                border:`1.5px solid ${setupQ===q?C.caramel:C.latte}`,
                background:setupQ===q?`${C.caramel}15`:"#fff",
                fontFamily:SANS,fontSize:13,color:setupQ===q?C.mocha:C.g600,
                textAlign:"left",cursor:"pointer",fontWeight:setupQ===q?700:400,
              }}>{q}</button>
            ))}
            <div style={{marginTop:10}}>
              <div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginBottom:6}}>答え（ひらがな・カタカナ・漢字・記号など自由に入力できます）</div>
              <input style={{...inputSt,width:"100%",boxSizing:"border-box"}}
                placeholder="例：さくら"
                value={setupA} onChange={e=>setSetupA(e.target.value)}/>
            </div>
            {err && <ErrMsg>{err}</ErrMsg>}
            <Btn variant="primary" full onClick={submitSetup} style={{marginTop:12,justifyContent:"center"}}>
              設定を完了する
            </Btn>
          </>)}
        </>)}

        {/* ── NEW USER REGISTRATION ── */}
        {step==="register" && (<>
          <button onClick={goSelect} style={backBtn}><Icon name="left" size={18}/> 戻る</button>
          <div style={{textAlign:"center",marginBottom:16}}>
            <div style={{fontSize:22,fontWeight:800,color:C.espresso,marginBottom:4}}>はじめまして</div>
            <div style={{color:C.g400,fontSize:13}}>お名前を入力してください</div>
          </div>
          <div style={{display:"flex",gap:8,marginBottom:10}}>
            <div style={{flex:1}}>
              <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginBottom:4}}>姓（苗字）</div>
              <input style={{...inputSt,width:"100%",boxSizing:"border-box",fontSize:16}}
                placeholder="例：田中" autoFocus
                value={regFamily} onChange={e=>setRegFamily(e.target.value)}
                onKeyDown={e=>e.key==="Enter"&&document.getElementById("regGivenInput")?.focus()}/>
            </div>
            <div style={{flex:1}}>
              <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginBottom:4}}>名（名前）</div>
              <input id="regGivenInput" style={{...inputSt,width:"100%",boxSizing:"border-box",fontSize:16}}
                placeholder="例：葵"
                value={regGiven} onChange={e=>setRegGiven(e.target.value)}
                onKeyDown={e=>e.key==="Enter"&&handleRegNameNext()}/>
            </div>
          </div>
          {(regFamily||regGiven)&&(
            <div style={{fontSize:13,color:C.g500,fontFamily:SANS,marginBottom:8}}>
              表示名：<strong style={{color:C.espresso}}>{[regFamily,regGiven].filter(Boolean).join(" ")}</strong>
            </div>
          )}
          {err && <ErrMsg>{err}</ErrMsg>}
          <Btn variant="primary" full onClick={handleRegNameNext}
            disabled={!regFamily.trim()&&!regGiven.trim()}
            style={{justifyContent:"center",marginTop:4}}>
            次へ
          </Btn>
        </>)}

        {/* ── PIN ENTRY ── */}
        {step==="pin" && (<>
          <button onClick={goSelect} style={backBtn}><Icon name="left" size={18}/> 戻る</button>
          <div style={{textAlign:"center",marginTop:12}}>
            <div style={{display:"flex",justifyContent:"center"}}>
              {!isAdmin&&chosen
                ? <Avatar name={chosen.name} idx={staff.findIndex(s=>s.id===chosen.id)} size={64}/>
                : <span style={{width:64,height:64,borderRadius:"50%",background:C.espresso,display:"flex",alignItems:"center",justifyContent:"center"}}><Icon name="lock" size={28} color="#fff"/></span>}
            </div>
            <div style={{fontSize:21,fontWeight:800,color:C.espresso,marginTop:12}}>{isAdmin?"管理者":chosen?.name}</div>
            <div style={{color:C.g500,fontSize:14,marginTop:4}}>4桁のPINを入力</div>
          </div>
          {pinDots(pin)}
          {err && <ErrMsg>{err}</ErrMsg>}
          {numpad}
          {!isAdmin && (<>
            <div style={{display:"flex",justifyContent:"center",gap:8,marginTop:18}}>
              <button onClick={startRecovery} style={{minHeight:44,padding:"0 14px",border:"none",background:"none",
                color:C.mocha,fontSize:14,fontWeight:600,cursor:"pointer",fontFamily:SANS}}>PINを忘れた</button>
              <span style={{width:1,background:C.g200,margin:"12px 0"}}/>
              <button onClick={startChange} style={{minHeight:44,padding:"0 14px",border:"none",background:"none",
                color:C.mocha,fontSize:14,fontWeight:600,cursor:"pointer",fontFamily:SANS}}>PINを変更</button>
            </div>
          </>)}
        </>)}

        {/* ── PIN CHANGE ── */}
        {step==="change" && (<>
          <button onClick={()=>{setStep("pin");setTarget("pin");setPin("");setErr("");}} style={backBtn}><Icon name="left" size={18}/> 戻る</button>
          <div style={{textAlign:"center",marginBottom:8}}>
            <div style={{fontFamily:SERIF,fontSize:18,color:C.espresso}}>PINを変更</div>
            <div style={{color:C.g400,fontSize:13}}>{chosen?.name}</div>
          </div>
          {target==="newPin1" && (<>
            <div style={{textAlign:"center",fontSize:13,color:C.g500,fontFamily:SANS,marginTop:10}}>新しいPINを入力（4桁）</div>
            {pinDots(newPin1)}{err&&<ErrMsg>{err}</ErrMsg>}{numpad}
            <div style={{textAlign:"center",fontSize:12,color:C.g400,fontFamily:SANS,marginTop:8}}>
              4桁入力すると自動で次へ進みます
            </div>
          </>)}
          {target==="newPin2" && (<>
            <div style={{textAlign:"center",fontSize:13,color:C.g500,fontFamily:SANS,marginTop:10}}>もう一度入力して確認</div>
            {pinDots(newPin2)}
            {newPin2.length===4 && newPin2!==newPin1
              ? <ErrMsg>PINが一致しません</ErrMsg>
              : newPin2.length===4 && newPin2===newPin1
                ? <div style={{textAlign:"center",color:C.green,fontSize:13,fontFamily:SANS,margin:"4px 0",fontWeight:600}}>一致しています</div>
                : err?<ErrMsg>{err}</ErrMsg>:null
            }
            {numpad}
            <div style={{display:"flex",gap:8,marginTop:12}}>
              <button onClick={()=>{setTarget("newPin1");setNewPin1("");setNewPin2("");setErr("");}}
                style={{flex:1,padding:"12px",border:`1px solid ${C.latte}`,borderRadius:11,
                  background:"#fff",color:C.g500,fontSize:13,cursor:"pointer",fontFamily:SANS}}>
                入力し直す
              </button>
              <Btn variant="primary" onClick={submitChange} style={{flex:2,justifyContent:"center"}}>変更を確定</Btn>
            </div>
          </>)}
        </>)}

        {/* ── RECOVERY ── */}
        {step==="recovery" && (<>
          <button onClick={()=>{setStep("pin");setTarget("pin");setErr("");}} style={backBtn}><Icon name="left" size={18}/> 戻る</button>
          <div style={{textAlign:"center",marginBottom:16}}>
            <div style={{fontFamily:SERIF,fontSize:18,color:C.espresso,marginBottom:4}}>PIN リカバリー</div>
            <div style={{fontSize:13,color:C.g500,fontFamily:SANS}}>秘密の質問に答えてください</div>
          </div>
          {chosen?.recoveryQuestion ? (<>
            <div style={{background:C.paper,borderRadius:12,padding:"12px 16px",marginBottom:12,
              fontSize:14,fontWeight:600,color:C.espresso,fontFamily:SANS}}>
              {chosen.recoveryQuestion}
            </div>
            <input style={{...inputSt,width:"100%",boxSizing:"border-box",marginBottom:8}}
              placeholder="答えを入力"
              value={recAns} onChange={e=>setRecAns(e.target.value)}/>
            {err && <ErrMsg>{err}</ErrMsg>}
            <Btn variant="primary" full onClick={submitRecovery} style={{justifyContent:"center"}}>確認</Btn>
            <div style={{marginTop:12,padding:"1px 0",borderTop:`1px solid ${C.latte}`}}/>
            <div style={{fontSize:12,color:C.g400,textAlign:"center",fontFamily:SANS,marginTop:10}}>
              どうしても分からない場合
            </div>
            {!unlockReqSent
              ?<button onClick={sendUnlockRequest} style={{width:"100%",marginTop:6,padding:"10px",
                border:`1px solid ${C.redLight}`,borderRadius:10,background:C.redBg,
                color:C.red,fontSize:13,cursor:"pointer",fontFamily:SANS}}>
                管理者にPIN解除を依頼する
              </button>
              :<div style={{marginTop:8,background:C.greenBg,borderRadius:10,padding:"10px 14px",
                fontSize:12,color:C.green,textAlign:"center",fontFamily:SANS}}>
                管理者に解除依頼を送信しました
              </div>
            }
          </>) : (
            <div style={{fontSize:13,color:C.g400,fontFamily:SANS,textAlign:"center",padding:"20px 0"}}>
              秘密の質問が設定されていません。<br/>管理者に問い合わせてください。
            </div>
          )}
        </>)}

        {/* ── RECOVER NEW PIN ── */}
        {step==="recoverNew" && (<>
          <div style={{textAlign:"center",marginBottom:8}}>
            <div style={{fontFamily:SERIF,fontSize:18,color:C.espresso}}>新しいPINを設定</div>
          </div>
          {target==="newPin1" && (<>
            <div style={{textAlign:"center",fontSize:13,color:C.g500,fontFamily:SANS,marginTop:10}}>新しいPINを入力（4桁）</div>
            {pinDots(newPin1)}{err&&<ErrMsg>{err}</ErrMsg>}{numpad}
            <div style={{textAlign:"center",fontSize:12,color:C.g400,fontFamily:SANS,marginTop:8}}>
              4桁入力すると自動で次へ進みます
            </div>
          </>)}
          {target==="newPin2" && (<>
            <div style={{textAlign:"center",fontSize:13,color:C.g500,fontFamily:SANS,marginTop:10}}>もう一度入力して確認</div>
            {pinDots(newPin2)}
            {newPin2.length===4 && newPin2!==newPin1
              ? <ErrMsg>PINが一致しません</ErrMsg>
              : newPin2.length===4 && newPin2===newPin1
                ? <div style={{textAlign:"center",color:C.green,fontSize:13,fontFamily:SANS,margin:"4px 0",fontWeight:600}}>一致しています</div>
                : err?<ErrMsg>{err}</ErrMsg>:null
            }
            {numpad}
            <div style={{display:"flex",gap:8,marginTop:12}}>
              <button onClick={()=>{setTarget("newPin1");setNewPin1("");setNewPin2("");setErr("");}}
                style={{flex:1,padding:"12px",border:`1px solid ${C.latte}`,borderRadius:11,
                  background:"#fff",color:C.g500,fontSize:13,cursor:"pointer",fontFamily:SANS}}>
                入力し直す
              </button>
              <Btn variant="primary" onClick={submitRecoverNew} style={{flex:2,justifyContent:"center"}}>保存して完了</Btn>
            </div>
          </>)}
        </>)}

      </div>
      {/* ── テストモード切替 ── */}
      {(step==="select" || testMode) && (
        <div style={{marginTop:24,display:"flex",flexDirection:"column",alignItems:"center",gap:8}}>
          {testMode && (
            <div style={{padding:"8px 12px",borderRadius:10,background:C.amberBg,fontSize:13,color:C.amber,fontWeight:600,textAlign:"center"}}>
              テストモード中：本番のデータには影響しません
            </div>
          )}
          <button onClick={()=>setTestMode(!testMode)} aria-pressed={testMode}
            style={{display:"flex",alignItems:"center",gap:10,padding:"8px 12px",border:"none",background:"none",cursor:"pointer",
              fontFamily:SANS,fontSize:13,color:C.g500}}>
            <Icon name="flask" size={16}/> テストモード
            <span style={{width:38,height:22,borderRadius:999,background:testMode?C.amber:C.g300,position:"relative",transition:"background .2s"}}>
              <span style={{position:"absolute",top:2,left:testMode?18:2,width:18,height:18,borderRadius:"50%",background:"#fff",
                boxShadow:"0 1px 2px rgba(0,0,0,.2)",transition:"left .2s"}}/>
            </span>
          </button>
        </div>
      )}
      </div>
    </div>
  );
}

// ログイン画面の上に出すお知らせ（アカウント削除など）
function LoginNotice() {
  const [m, setM] = useState(() => { try { return sessionStorage.getItem("cafeLoginMsg") || ""; } catch { return ""; } });
  if (!m) return null;
  const close = () => { try { sessionStorage.removeItem("cafeLoginMsg"); } catch {} setM(""); };
  return (
    <div role="alert" style={{display:"flex",gap:8,alignItems:"flex-start",background:C.redBg,color:C.red,borderRadius:12,padding:"10px 12px",fontSize:14,margin:"0 0 16px",lineHeight:1.6}}>
      <Icon name="alert" size={18} style={{flexShrink:0,marginTop:2}}/><span style={{flex:1}}>{m}</span>
      <button aria-label="閉じる" onClick={close} style={{border:"none",background:"none",color:C.red,cursor:"pointer",display:"flex"}}><Icon name="x" size={16}/></button>
    </div>
  );
}

function SetupDoneScreen({ user, summary, onOk }) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div style={{position:"fixed",inset:0,background:"#fff",fontFamily:SANS,overflowY:"auto"}}>
      <div className="cafe-auth" style={{maxWidth:420,margin:"0 auto",padding:"calc(env(safe-area-inset-top) + 32px) 20px calc(env(safe-area-inset-bottom) + 24px)"}}>
        <span style={{width:56,height:56,borderRadius:16,background:C.greenBg,display:"flex",alignItems:"center",justifyContent:"center"}}>
          <Icon name="checkCircle" size={30} color={C.green}/></span>
        <h2 style={{fontSize:24,fontWeight:800,color:C.espresso,margin:"16px 0 6px"}}>登録が完了しました</h2>
        <p style={{color:C.g500,fontSize:15,margin:"0 0 22px",lineHeight:1.6}}>{user?.name} さんのPINと秘密の質問です。忘れたときに必要になるので控えておいてください。</p>

        <div style={{border:`1px solid ${C.g200}`,borderRadius:16,overflow:"hidden",marginBottom:16}}>
          <div style={{padding:"16px 18px"}}>
            <div style={{fontSize:13,color:C.g500,marginBottom:10}}>PIN</div>
            <div style={{display:"flex",gap:10}}>
              {(summary?.pin||"").split("").map((d,i)=>(
                <div key={i} style={{width:48,height:56,borderRadius:12,background:C.g100,display:"flex",alignItems:"center",
                  justifyContent:"center",fontSize:28,fontWeight:700,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{d}</div>
              ))}
            </div>
          </div>
          <div style={{padding:"16px 18px",borderTop:`1px solid ${C.g100}`}}>
            <div style={{fontSize:13,color:C.g500,marginBottom:6}}>秘密の質問</div>
            <div style={{fontSize:15,fontWeight:600,color:C.espresso}}>{summary?.question}</div>
            <div style={{fontSize:13,color:C.g500,margin:"12px 0 4px"}}>答え</div>
            <div style={{fontSize:18,fontWeight:700,color:C.espresso}}>{summary?.answer}</div>
          </div>
        </div>

        <div style={{display:"flex",gap:10,background:C.amberBg,borderRadius:12,padding:"12px 14px",marginBottom:22,
          fontSize:13,color:C.amber,lineHeight:1.6}}>
          <Icon name="alert" size={18} style={{flexShrink:0,marginTop:1}}/>
          <span>この画面は一度しか表示されません。スクリーンショットかメモで控えてください。PINは他の人に教えないでください。</span>
        </div>

        <button role="checkbox" aria-checked={confirmed} onClick={()=>setConfirmed(v=>!v)}
          style={{display:"flex",alignItems:"center",gap:14,width:"100%",minHeight:60,padding:"10px 16px",marginBottom:12,borderRadius:14,cursor:"pointer",
            border:`2px solid ${confirmed?C.green:C.g300}`,background:confirmed?C.greenBg:"#fff",fontFamily:SANS,textAlign:"left"}}>
          <span style={{width:28,height:28,borderRadius:8,flexShrink:0,display:"flex",alignItems:"center",justifyContent:"center",
            border:confirmed?"none":`2px solid ${C.g400}`,background:confirmed?C.green:"#fff",boxSizing:"border-box"}}>
            {confirmed && <Icon name="check" size={18} color="#fff" stroke={3}/>}
          </span>
          <span style={{flex:1}}>
            <span style={{display:"block",fontSize:16,fontWeight:700,color:confirmed?C.green:C.espresso}}>PINと答えを控えました</span>
            <span style={{display:"block",fontSize:13,color:C.g500,marginTop:2}}>{confirmed?"「はじめる」を押してください":"タップしてチェックを入れてください"}</span>
          </span>
        </button>
        <Btn variant="primary" full onClick={onOk} disabled={!confirmed} style={{minHeight:52,fontSize:16}}>はじめる</Btn>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════
   CHOOSE ACTION  (after staff login)
═══════════════════════════════════════════════ */
function ChooseAction({ user, onShift, onLogout, testMode, ctx }) {
  // 直近の確定シフト（今日以降）
  const todayStr = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; })();
  const upcoming = [];
  Object.values((ctx && ctx.confirmed) || {}).forEach(mo => Object.entries(mo || {}).forEach(([ds, v]) => {
    if (ds < todayStr) return;
    ["day","night"].forEach(sess => asArr(v && v[sess]).forEach(e => {
      if (String(e.staffId) === String(user.id)) upcoming.push({ ds, sess, e });
    }));
  }));
  upcoming.sort((a,b)=> a.ds.localeCompare(b.ds) || (a.sess==="day"?-1:1));
  const next = upcoming[0];
  const wd = ds => jpW(new Date(ds+"T00:00:00").getDay());
  const tile = { display:"flex",alignItems:"center",gap:14,width:"100%",minHeight:76,padding:"14px 16px",borderRadius:18,
    border:`1px solid ${C.g200}`,background:"#fff",cursor:"pointer",textDecoration:"none",color:C.espresso,fontFamily:SANS,
    textAlign:"left",boxSizing:"border-box" };
  const ic = (name, bg, col) => <span style={{width:46,height:46,borderRadius:14,background:bg,flexShrink:0,display:"flex",
    alignItems:"center",justifyContent:"center"}}><Icon name={name} size={24} color={col}/></span>;
  return (
    <div style={{position:"fixed",inset:0,background:C.cream,fontFamily:SANS,overflowY:"auto"}}>
      <div style={{maxWidth:420,margin:"0 auto",padding:"calc(env(safe-area-inset-top) + 20px) 20px calc(env(safe-area-inset-bottom) + 24px)"}}>
        {testMode && <div style={{background:C.amberBg,color:C.amber,borderRadius:10,padding:"8px 12px",fontSize:13,fontWeight:600,marginBottom:14}}>テストモード中：本番のデータには影響しません</div>}
        <div style={{display:"flex",alignItems:"center",gap:12,margin:"8px 0 22px"}}>
          <Avatar name={user.name} idx={(ctx?.staff||[]).findIndex(s=>String(s.id)===String(user.id))} size={44}/>
          <div style={{flex:1}}>
            <div style={{fontSize:13,color:C.g500}}>おつかれさまです</div>
            <div style={{fontSize:21,fontWeight:800}}>{user.name} さん</div>
          </div>
        </div>

        <div style={{background:C.espresso,color:"#fff",borderRadius:18,padding:"16px 18px",marginBottom:14}}>
          <div style={{fontSize:13,opacity:0.7}}>次のシフト</div>
          {next ? (<>
            <div style={{fontSize:22,fontWeight:800,marginTop:4,fontVariantNumeric:"tabular-nums"}}>
              {parseInt(next.ds.slice(5,7))}月{parseInt(next.ds.slice(8))}日（{wd(next.ds)}）{next.ds===todayStr && <span style={{fontSize:13,fontWeight:700,background:"rgba(255,255,255,0.18)",borderRadius:999,padding:"2px 8px",marginLeft:6,verticalAlign:"middle"}}>今日</span>}
            </div>
            <div style={{fontSize:15,marginTop:2,opacity:0.9}}>{next.sess==="night"?"夜の部 ":""}{shiftLabel(next.e)}</div>
          </>) : <div style={{fontSize:15,marginTop:6,opacity:0.9}}>確定したシフトはまだありません</div>}
        </div>

        {(() => { const n = asArr(ctx && ctx.openShifts).filter(o=>o.status==="open"&&o.ds>=todayStr&&!asArr(o.applicants).some(a=>String(a.id)===String(user.id))).length;
          return n>0 && (
          <button onClick={onShift} style={{...tile,marginBottom:10}}>
            {ic("users", C.greenBg, C.green)}
            <div style={{flex:1}}><div style={{fontWeight:700,fontSize:16}}>募集中のシフトが{n}件あります</div>
              <div style={{fontSize:13,color:C.g500,marginTop:2}}>「交代・申請」から立候補できます</div></div>
            <Icon name="right" size={18} color={C.g400}/>
          </button>); })()}
        {(() => { const n = asArr(ctx && ctx.announces).filter(a=>!(a.readBy||{})[String(user.id)]).length;
          return n>0 && (
          <button onClick={onShift} style={{...tile,marginBottom:10}}>
            {ic("bell", C.paper, C.espresso)}
            <div style={{flex:1}}><div style={{fontWeight:700,fontSize:16}}>未読のお知らせが{n}件あります</div>
              <div style={{fontSize:13,color:C.g500,marginTop:2}}>タップして確認する</div></div>
            <Icon name="right" size={18} color={C.g400}/>
          </button>); })()}
        {(() => { const n = asArr(ctx && ctx.offers).filter(o=>String(o.staffId)===String(user.id)&&o.status==="pending"&&o.ds>=todayStr).length;
          return n>0 && (
          <button onClick={onShift} style={{...tile,border:`1.5px solid ${C.caramel}`,marginBottom:10}}>
            {ic("calendar", C.amberBg, C.caramel)}
            <div style={{flex:1}}><div style={{fontWeight:700,fontSize:16}}>シフトの依頼が{n}件あります</div>
              <div style={{fontSize:13,color:C.g500,marginTop:2}}>タップして「入れる／入れない」を答える</div></div>
            <Icon name="right" size={18} color={C.g400}/>
          </button>); })()}
        <div style={{display:"flex",flexDirection:"column",gap:10}}>
          <a href={TIMECLOCK_URL} target="_blank" rel="noopener noreferrer" style={tile}>
            {ic("timer", C.blueBg, C.blue)}
            <div style={{flex:1}}>
              <div style={{fontWeight:700,fontSize:17}}>打刻する</div>
              <div style={{fontSize:13,color:C.g500,marginTop:2}}>勤怠システムを開きます</div>
            </div>
            <Icon name="external" size={18} color={C.g400}/>
          </a>
          <button onClick={onShift} style={tile}>
            {ic("calendar", C.paper, C.espresso)}
            <div style={{flex:1}}>
              <div style={{fontWeight:700,fontSize:17}}>シフト</div>
              <div style={{fontSize:13,color:C.g500,marginTop:2}}>希望の提出・確定シフト・交代・チャット</div>
            </div>
            <Icon name="right" size={18} color={C.g400}/>
          </button>
        </div>

        <button onClick={onLogout} style={{display:"flex",alignItems:"center",justifyContent:"center",gap:8,width:"100%",marginTop:24,minHeight:48,
          border:"none",background:"none",color:C.g500,fontSize:15,fontWeight:600,cursor:"pointer",fontFamily:SANS}}>
          <Icon name="logout" size={17}/> ログアウト
        </button>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════
   STAFF APP
═══════════════════════════════════════════════ */
function StaffApp({ user, ctx }) {
  const [tab, setTab] = useRememberedTab("staff", "home", ["home","calendar","confirmed","request","chat"]);
  const [acceptConfirm,  setAcceptConfirm]  = useState(null); // 代理承認確認
  const [declineConfirm, setDeclineConfirm] = useState(null); // 不可確認
  const { messages, setMessages, helpReqs, monthKey, logout, extReqs, subReqs } = ctx;
  const unread = messages.filter(m => String(m.to)===String(user.id) && !m.read && !m.cancelled).length;
  const myHelps = helpReqs.filter(h => String(h.staffId)===String(user.id) && !h.resolved && h.monthKey===monthKey);
  const reqBadge = (
    (extReqs||[]).filter(e=>String(e.staffId)===String(user.id)&&e.status==="pending").length +
    (subReqs||[]).filter(r=>r.status==="open"&&String(r.fromStaffId)!==String(user.id)&&
      !(r.decliners||[]).map(String).includes(String(user.id))).length
  );
  const si = ctx.staff.findIndex(s => s.id === user.id);
  const homeBadge = asArr(ctx.offers).filter(o=>String(o.staffId)===String(user.id)&&o.status==="pending"&&o.ds>=todayStr()).length
    + asArr(ctx.announces).filter(a=>!(a.readBy||{})[String(user.id)]).length;

  const TAB_TITLES = { home:"ホーム", calendar:"希望提出", confirmed:"確定シフト", request:"交代・申請", chat:"チャット" };
  return (
    <>
    <div style={pageStyle} className="cafe-page">
      {ctx.testMode && <TestModeStrip/>}
      <AppHeader
        title={TAB_TITLES[tab]}
        sub={user.name}
        left={<Avatar name={user.name} idx={si} size={34}/>}
        right={<>
          <NotifBell myId={user.id} notifs={ctx.notifs} setNotifs={ctx.setNotifs} onNavigate={setTab} onSettings={ctx.openNotifGuide}/>
          <AccountMenu onLogout={logout} onNotif={ctx.openNotifGuide} testMode={ctx.testMode} setTestMode={ctx.setTestMode}/>
        </>}/>

      <div className="cafe-content">
      {myHelps.length>0 && tab!=="chat" && (
        <button onClick={()=>setTab("chat")}
          style={{display:"flex",alignItems:"center",gap:12,width:"calc(100% - 32px)",margin:"12px 16px 0",padding:"12px 14px",borderRadius:14,
            background:C.redBg,border:`1px solid ${C.redLight}`,cursor:"pointer",textAlign:"left",fontFamily:SANS,color:C.red}}>
          <Icon name="sos" size={22}/>
          <div style={{flex:1}}>
            <div style={{fontWeight:700,fontSize:14}}>管理者からヘルプ依頼が{myHelps.length}件あります</div>
            <div style={{fontSize:12,opacity:0.85,marginTop:1}}>チャットで確認する</div>
          </div>
          <Icon name="right" size={18}/>
        </button>
      )}

      {tab==="home"      && <StaffHome user={user} ctx={ctx} go={setTab}/>}
      {tab==="calendar"  && <StaffCalendar user={user} ctx={ctx}/>}
      {tab==="confirmed" && <ConfirmedView ctx={ctx} staffView userId={user.id}/>}
      {tab==="request"   && <OpenShiftBoard user={user} ctx={ctx}/>}
      {tab==="request"   && <SwapCenter user={user} ctx={ctx}/>}
      {tab==="request"   && <StaffRequestView user={user} ctx={ctx} acceptConfirm={acceptConfirm} setAcceptConfirm={setAcceptConfirm} declineConfirm={declineConfirm} setDeclineConfirm={setDeclineConfirm}/>}
      {tab==="chat"      && <ChatHub ctx={ctx} me={user.id} meName={user.name}/>}
      </div>
    </div>
    <TabBar active={tab} onChange={setTab} who={user.name} role="staff" tabs={[
      {k:"home",      icon:"home",        label:"ホーム", badge:homeBadge},
      {k:"calendar",  icon:"calendar",    label:"希望提出"},
      {k:"confirmed", icon:"checkCircle", label:"確定シフト"},
      {k:"request",   icon:"swap",        label:"交代・申請", badge:reqBadge},
      {k:"chat",      icon:"chat",        label:"チャット",   badge:unread},
    ]}/>

    {/* ── 代理承認確認モーダル (StaffApp最上位でrender) ── */}
    {acceptConfirm && (
      <SubAcceptModal
        sr={acceptConfirm}
        user={user}
        ctx={ctx}
        onCancel={()=>setAcceptConfirm(null)}
        onConfirm={()=>{
          // Execute accept logic here (lifted from StaffRequestView)
          const sr=acceptConfirm;
          setAcceptConfirm(null);
          ctx.setSubReqs(prev=>prev.map(r=>r.id===sr.id?{...r,status:"awaiting_admin",acceptedBy:user.id,acceptedByName:user.name,acceptedAt:Date.now()}:r));
          ctx.pushNotif(String(sr.fromStaffId),"subreq",`${user.name}さんが${fmtDs(sr.dateStr)}の代理を引き受けました。管理者の承認待ちです`);
          ctx.pushNotif("0","subreq",`【承認待ち】代理：${sr.fromName} → ${user.name}（${fmtDs(sr.dateStr)}${sr.session==="night"?"夜":"昼"}）理由：${sr.reason||"なし"}`);
        }}
      />
    )}
    {/* ── 不可確認モーダル ── */}
    {declineConfirm && (
      <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.6)",zIndex:9999,
        display:"flex",alignItems:"center",justifyContent:"center",padding:24}}>
        <div style={{background:"#fff",borderRadius:24,padding:"28px 24px",width:"100%",maxWidth:400,
          boxShadow:"0 24px 80px rgba(0,0,0,0.4)",textAlign:"center"}}>
          <div style={{width:64,height:64,borderRadius:20,background:C.paper,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 12px"}}><Icon name="alert" size={30} color={C.amber}/></div>
          <div style={{fontFamily:SERIF,fontSize:20,color:C.espresso,marginBottom:8}}>
            本当に不可にしますか？
          </div>
          <div style={{background:C.paper,borderRadius:12,padding:"12px 16px",marginBottom:16}}>
            <div style={{fontSize:14,fontWeight:700,color:C.espresso,fontFamily:SANS}}>
              {fmtDs(declineConfirm.dateStr)}（{declineConfirm.session==="night"?"夜の部":"昼の部"}）
            </div>
            {declineConfirm.origEntry&&(
              <div style={{fontSize:13,color:C.mocha,fontFamily:SANS,marginTop:4}}>
                {declineConfirm.origEntry.start} 〜 {declineConfirm.origEntry.end}
              </div>
            )}
            <div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginTop:4}}>
              欠勤者：{declineConfirm.fromName}
            </div>
          </div>
          <div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginBottom:20,lineHeight:1.6}}>
            不可にすると、この代理依頼は一覧から消えます。
          </div>
          <div style={{display:"flex",gap:10}}>
            <button onClick={()=>setDeclineConfirm(null)}
              style={{flex:1,padding:"13px",borderRadius:12,border:`1px solid ${C.latte}`,
                background:"#fff",color:C.g500,fontSize:14,cursor:"pointer",fontFamily:SANS}}>
              戻る
            </button>
            <button onClick={()=>{
              // Execute decline — call declineSubReq via a ref approach
              // Pass the sr back to StaffRequestView via a callback
              if(declineConfirm.__doDecline) declineConfirm.__doDecline();
              setDeclineConfirm(null);
            }}
              style={{flex:2,padding:"13px",borderRadius:12,border:"none",
                background:`${C.red}`,
                color:"#fff",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>
              不可にする
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

/* ─── Staff Calendar & Submission ─── */
function StaffCalendar({ user, ctx }) {
  const { nightDays, shifts, setShifts, confirmed, deadlines, extensions, year, month, monthKey } = ctx;
  const myShifts   = shifts[monthKey]?.[String(user.id)] || {};
  const submitted  = Object.values(myShifts).some(v => v._submitted);
  // 確定済み日を収集
  const myConfirmedDates = Object.entries(confirmed[monthKey]||{}).reduce((acc,[ds,sess])=>{
    const hasDay   = sess.day?.find(e=>String(e.staffId)===String(user.id));
    const hasNight = sess.night?.find(e=>String(e.staffId)===String(user.id));
    if(hasDay)   acc[ds+"_day"]   = hasDay;
    if(hasNight) acc[ds+"_night"] = hasNight;
    return acc;
  },{});
  const confirmedDayCount = new Set(Object.keys(myConfirmedDates).map(k=>k.split("_")[0])).size;
  const hasConfirmed = confirmedDayCount > 0;
  const [draft, setDraft] = useState({});
  const [sel,   setSel]   = useState(null); // {dateStr,session}
  const deadline       = deadlineOf(deadlines, monthKey);
  const pastDeadline   = deadline && todayStr() > deadline;
  const extInfo        = extOf(extensions, monthKey, user.id);
  const hasExtension   = extInfo.active;
  const canSubmit      = !pastDeadline || (pastDeadline && hasExtension);

  // 月を切り替えたとき・他の端末/管理者側で内容が変わったときに、画面の下書きを最新に合わせる
  // （編集のたびに即保存しているので、下書き＝保存内容。自分の操作とは競合しない）
  const myShiftsKey = JSON.stringify(myShifts);
  useEffect(() => {
    const d = {};
    Object.entries(myShifts).forEach(([k,v]) => { d[k] = {...v}; });
    setDraft(d);
  }, [monthKey, myShiftsKey]);

  function toggleSession(dateStr, session) {
    if (!canSubmit || (submitted && pastDeadline && !hasExtension)) return;
    setSel(prev => prev?.dateStr===dateStr && prev?.session===session ? null : {dateStr,session});
    setDraft(prev => {
      const cell = {...(prev[dateStr]||{})};
      let next;
      if (cell[session]) {
        delete cell[session];
        if (!cell.day && !cell.night) { const n={...prev}; delete n[dateStr]; next=n; }
        else next={...prev,[dateStr]:cell};
      } else {
        cell[session] = defaultEntry(session);
        next={...prev,[dateStr]:cell};
      }
      // Immediately persist so changes survive reload
      setShifts(sp => ({...sp,[monthKey]:{...sp[monthKey],[String(user.id)]:next}}));
      return next;
    });
  }

  function updateTime(dateStr, session, field, val) {
    setDraft(prev => {
      const entry = {...(prev[dateStr]?.[session]||defaultEntry())};
      entry[field] = val;
      const next = {...prev,[dateStr]:{...prev[dateStr],[session]:entry}};
      setShifts(sp => ({...sp,[monthKey]:{...sp[monthKey],[String(user.id)]:next}}));
      return next;
    });
  }

  // その日の希望に添える一言（例：他にいなければ入れます）
  function updateNote(dateStr, text) {
    setDraft(prev => {
      if (!prev[dateStr]) return prev;
      const cell = { ...prev[dateStr] }; if (text) cell.note = text.slice(0, 40); else delete cell.note;
      const next = { ...prev, [dateStr]: cell };
      setShifts(sp => ({...sp,[monthKey]:{...sp[monthKey],[String(user.id)]:next}}));
      return next;
    });
  }

  function removeDate(dateStr) {
    setDraft(prev => {
      const n={...prev}; delete n[dateStr];
      // Immediately persist to shifts so changes survive page reload
      setShifts(sp => ({...sp,[monthKey]:{...sp[monthKey],[String(user.id)]:n}}));
      return n;
    });
    if (sel?.dateStr === dateStr) setSel(null);
  }

  function submit() {
    const wasSubmitted = Object.values(myShifts).some(v => v._submittedAt);
    const entries = {};
    Object.entries(draft).forEach(([k,v]) => { entries[k] = {...v,_submitted:true,_submittedAt:new Date().toISOString()}; });
    setShifts(prev => ({...prev,[monthKey]:{...prev[monthKey],[String(user.id)]:entries}}));
    setSel(null);
    const n = Object.keys(entries).length;
    ctx.pushNotif("0","submitted",`${user.name}さんが${month+1}月のシフト希望を${wasSubmitted?"修正して再提出":"提出"}しました（${n}日）`);
    try { window.dispatchEvent(new CustomEvent("cafe-toast", { detail: { icon: "✅", type: "confirmed", text: `${month+1}月のシフト希望を提出しました。管理者に通知しました` } })); } catch {}
  }
  function resetSubmit() {
    setShifts(prev => {
      const c = {...prev};
      if (c[monthKey]?.[String(user.id)]) {
        const r = {};
        Object.entries(c[monthKey][String(user.id)]).forEach(([k,v]) => { r[k]={...v,_submitted:false}; });
        c[monthKey] = {...c[monthKey],[String(user.id)]:r};
      }
      return c;
    });
  }

  const days = daysIn(year,month), firstDay = firstOf(year,month);
  const cells = []; for (let i=0;i<firstDay;i++) cells.push(null);
  for (let d=1; d<=days; d++) cells.push({d, dateStr:mkDs(year,month,d)});

  const selEntry = sel && draft[sel.dateStr]?.[sel.session];
  const times    = sel?.session==="night" ? NIGHT_TIMES : DAY_TIMES;

  return (
    <div style={{paddingBottom:80}}>
      <MonthNav year={year} month={month} onPrev={ctx.prevM} onNext={ctx.nextM}/>

      {deadline && (
        <div style={{margin:"0 16px 12px",padding:"10px 14px",borderRadius:10,fontFamily:SANS,fontSize:12,
          background:pastDeadline?(hasExtension?C.amberBg:C.redBg):"#F0FDF4",
          border:`1px solid ${pastDeadline?(hasExtension?C.amberLight:C.redLight):C.greenLight}`,
          color:pastDeadline?(hasExtension?C.amber:C.red):C.green}}>
          <div style={{fontSize:14,fontWeight:800}}>{pastDeadline
            ? hasExtension ? (extInfo.until ? `${fmtDs(extInfo.until)}まで延長されています` : "締め切り後ですが、提出・修正が許可されています") : `締め切り（${fmtDs(deadline)}）を過ぎました`
            : `締め切り：${fmtDs(deadline)}（あと${Math.max(0, Math.round((new Date(deadline+"T00:00:00") - new Date(todayStr()+"T00:00:00"))/864e5))}日）`}</div>
          <div style={{fontSize:13,marginTop:2,lineHeight:1.5,color:C.espresso}}>{pastDeadline
            ? hasExtension ? "管理者が延長しました。この日までに提出・修正してください" : "希望の追加・修正はできません。提出・修正したいときは、管理者に延長をお願いしてください"
            : "締め切りの日までは、提出したあとも何度でも修正できます"}</div>
          {pastDeadline && !hasExtension && <ExtRequestBox ctx={ctx} user={user} mk={monthKey}/>}
        </div>
      )}

      <WishAskBanner ctx={ctx} mk={monthKey}/>
      {/* ステータスバナー：提出前/提出済み/確定済み */}
      {!submitted && (
        <div style={{margin:"0 16px 12px",padding:"10px 14px",borderRadius:12,
          background:"#fff",border:`1px solid ${C.g200}`,
          display:"flex",alignItems:"center",gap:10}}>
          <Icon name="inbox" size={18} color={C.g400}/>
          <span style={{flex:1,color:C.g500,fontSize:13,fontFamily:SANS}}>シフト希望を入力して提出してください</span>
        </div>
      )}
      {submitted && !hasConfirmed && (
        <div style={{margin:"0 16px 12px",padding:"11px 16px",borderRadius:12,
          background:C.amberBg,
          display:"flex",alignItems:"center",gap:10}}>
          <Icon name="clock" size={20} color={C.amber}/>
          <div style={{flex:1}}>
            <div style={{color:C.amber,fontWeight:700,fontSize:13,fontFamily:SANS}}>提出済み（確定待ち）</div>
            <div style={{color:C.amber,fontSize:12,fontFamily:SANS,marginTop:1}}>管理者がシフトを確定するまでお待ちください</div>
          </div>
          {(!pastDeadline || hasExtension) && (
            <Btn variant="outline" onClick={resetSubmit}
              style={{fontSize:13,minHeight:36,padding:"0 14px",borderColor:C.amber,color:C.amber,background:"#fff"}}>
              修正
            </Btn>
          )}
        </div>
      )}
      {hasConfirmed && (
        <div style={{margin:"0 16px 12px",padding:"11px 16px",borderRadius:12,
          background:C.greenBg,
          display:"flex",alignItems:"center",gap:10}}>
          <Icon name="checkCircle" size={20} color={C.green}/>
          <div style={{flex:1}}>
            <div style={{color:C.green,fontWeight:700,fontSize:13,fontFamily:SANS}}>確定済み（{confirmedDayCount}日）</div>
            <div style={{color:C.green,fontSize:12,fontFamily:SANS,marginTop:1}}>
              {submitted && !hasConfirmed ? "一部未確定あり" : "シフトが確定しました"}
            </div>
          </div>
          {(!pastDeadline || hasExtension) && submitted && (
            <Btn variant="outline" onClick={resetSubmit}
              style={{fontSize:13,minHeight:36,padding:"0 14px",borderColor:C.green,color:C.green,background:"#fff"}}>
              修正
            </Btn>
          )}
        </div>
      )}

      {/* Calendar grid */}
      <div style={{padding:"0 14px 12px"}}>
        <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:3}}>
          {["日","月","火","水","木","金","土"].map(w => (
            <div key={w} style={{textAlign:"center",fontSize:12,fontWeight:600,paddingBottom:4,
              fontFamily:SANS,color:w==="日"?C.red:w==="土"?C.nightAcc:C.g400}}>{w}</div>
          ))}
          {cells.map((cell,i) => {
            if (!cell) return <div key={`e${i}`}/>;
            const {d,dateStr} = cell;
            const hasNight = !!nightDays[dateStr];
            const cv = draft[dateStr]||{};
            const dow = (firstDay+d-1)%7;
            const isSelD = sel?.dateStr===dateStr && sel?.session==="day";
            const isSelN = sel?.dateStr===dateStr && sel?.session==="night";
            const dc = timeColor(cv.day?.start||"");
            const nc = cv.night && timeColor(cv.night?.start||"");
            const locked = !canSubmit;
            // 確定済みかどうかチェック
            const confDay   = myConfirmedDates[dateStr+"_day"];
            const confNight = myConfirmedDates[dateStr+"_night"];
            const asked = !confDay && !cv.day && askOf(ctx, dateStr);
            return (
              <div key={dateStr} style={{display:"flex",flexDirection:"column",gap:2}}>
                <button onClick={() => toggleSession(dateStr,"day")} aria-label={`${md(dateStr)}${asked?"（管理者からのお願いの日）":""}`} style={{
                  width:"100%",aspectRatio:"1",borderRadius:8,display:"flex",flexDirection:"column",
                  alignItems:"center",justifyContent:"center",gap:1,
                  background:confDay?C.greenBg:cv.day?dc.bg:asked?"#FBF3E7":"#fff",
                  border:isSelD?`2px solid ${confDay?C.green:dc.color}`:
                    confDay?`2px solid ${C.green}`:
                    cv.day?`1.5px solid ${dc.color}60`:asked?`1.5px dashed ${C.caramel}`:"1px solid #EDE5D8",
                  cursor:locked?"not-allowed":"pointer",fontFamily:SANS,
                  color:dayColor(dateStr),
                }}>
                  <span style={{fontSize:12,fontWeight:(cv.day||confDay||asked)?700:400}}>{d}</span>
                  {asked && <span style={{fontSize:11,color:C.mocha,fontWeight:800,lineHeight:1}}>お願い</span>}
                  {confDay && <span style={{fontSize:12,color:C.green,fontWeight:800,lineHeight:1}}>確定</span>}
                  {!confDay && cv.day && <span style={{fontSize:12,color:dc.color,fontWeight:800,lineHeight:1}}>
                    {cv.day.start}
                  </span>}
                </button>
                {hasNight && (
                  <button onClick={()=>!locked&&toggleSession(dateStr,"night")} style={{
                    width:"100%",borderRadius:6,padding:"3px 0",
                    display:"flex",alignItems:"center",justifyContent:"center",gap:2,
                    background:cv.night?`${C.night}`:"rgba(91,110,225,0.06)",
                    border:isSelN?`2px solid ${C.nightAcc}`:cv.night?`1.5px solid ${C.nightAcc}60`:"1px dashed #C4C9E8",
                    cursor:locked?"not-allowed":"pointer",fontFamily:SANS,
                    color:cv.night?"#A5B4FC":"#94A3B8",
                  }}>
                    <Icon name="moon" size={14} color={C.nightAcc}/>
                    <span style={{fontSize:12,fontWeight:cv.night?700:400}}>
                      {cv.night ? (isSentinel(cv.night.start)?cv.night.start:cv.night.start) : "夜"}
                    </span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Time picker panel */}
      {sel && selEntry && (!submitted || (!pastDeadline || hasExtension)) && canSubmit && (
        <TimePickerPanel sel={sel} entry={selEntry} times={times} onUpdate={updateTime} note={(draft[sel.dateStr]||{}).note||""} onNote={updateNote}/>
      )}

      {/* Draft list */}
      <div style={{padding:"0 16px"}}>
        <SectionLabel>希望日一覧（{Object.keys(draft).length}日）</SectionLabel>
        {Object.entries(draft).sort(([a],[b])=>a.localeCompare(b)).map(([k,v]) => (
          <DraftDayCard key={k} dateStr={k} v={v}
            onRemove={((!submitted||(!pastDeadline||hasExtension))&&canSubmit)?()=>removeDate(k):null}
            onSelectSess={((!submitted||(!pastDeadline||hasExtension))&&canSubmit)?s=>setSel({dateStr:k,session:s}):null}
            selectedSess={sel?.dateStr===k?sel.session:null}/>
        ))}
        {Object.keys(draft).length===0 && <EmptyMsg>カレンダーで希望日をタップしてください</EmptyMsg>}
      </div>

      {(!submitted || (!pastDeadline||hasExtension)) && canSubmit && Object.keys(draft).length>0 && (
        <div style={{padding:"16px"}}>
          <Btn variant="primary" full onClick={submit} style={{justifyContent:"center",fontSize:15,padding:"15px"}}>
            シフトを提出する →
          </Btn>
        </div>
      )}
    </div>
  );
}

/* ─── Time Picker Panel ─── */
function TimePickerPanel({ sel, entry, times, onUpdate, note, onNote }) {
  const isNight = sel.session === "night";
  return (
    <div style={{margin:"0 16px 14px",borderRadius:16,overflow:"hidden",
      boxShadow:"0 4px 20px rgba(29,37,51,0.12)"}}>
      <div style={{background:isNight?`${C.night}`:`${C.espresso}`,
        padding:"13px 18px",display:"flex",alignItems:"center",gap:10}}>
        <Icon name={isNight?"moon":"sun"} size={22} color={isNight? C.nightAcc:C.amber}/>
        <div>
          <div style={{color:"rgba(255,255,255,0.65)",fontSize:12,fontFamily:SANS}}>{isNight?"夜の部":"昼の部"}</div>
          <div style={{color:"#fff",fontFamily:SERIF,fontSize:17}}>
            {fmtDs(sel.dateStr)}（{jpW(new Date(sel.dateStr).getDay())}）
          </div>
        </div>
      </div>
      <div style={{background:"#fff",padding:"14px 16px",display:"flex",gap:10,alignItems:"flex-end"}}>
        <div style={{flex:1}}>
          <div style={{fontSize:12,color:C.g400,marginBottom:6,fontFamily:SANS}}>開始時間</div>
          <select style={selectSt} value={entry.start}
            onChange={e=>{
              const v=e.target.value;
              onUpdate(sel.dateStr,sel.session,"start",v);
              // If end is now same or before start, auto-advance end
              if(!isSentinel(v)&&!isSentinel(entry.end)&&entry.end<=v){
                const idx=times.indexOf(v);
                const next=times[idx+1];
                if(next&&!isSentinel(next)) onUpdate(sel.dateStr,sel.session,"end",next);
              }
            }}>
            {times.map(t=><option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div style={{color:C.g400,paddingBottom:12,fontSize:14}}>→</div>
        <div style={{flex:1}}>
          <div style={{fontSize:12,color:C.g400,marginBottom:6,fontFamily:SANS}}>終了時間</div>
          <select style={selectSt} value={entry.end}
            onChange={e=>onUpdate(sel.dateStr,sel.session,"end",e.target.value)}>
            {times.map(t=>{
              // Disable options that are same or before start (for time strings only)
              // Only disable pure time options that are before/equal to a time start
              // Never restrict when start is OP/CL (sentinels can pair with anything)
              const disabled = !isSentinel(entry.start) && !isSentinel(t) && t <= entry.start;
              return <option key={t} value={t} disabled={disabled}
                style={{color:disabled?"#ccc":"inherit"}}>{t}</option>;
            })}
          </select>
        </div>
      </div>
      {onNote && (
        <div style={{background:"#fff",padding:"0 16px 14px",borderTop:`1px solid ${C.g100}`}}>
          <div style={{fontSize:13,fontWeight:700,color:C.espresso,margin:"10px 0 6px",fontFamily:SANS}}>ひとこと（任意・管理者に表示）</div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
            {WISH_NOTE_PRESETS.map(t => (
              <button key={t} onClick={()=>onNote(sel.dateStr, note===t ? "" : t)} aria-pressed={note===t}
                style={{minHeight:36,padding:"0 10px",borderRadius:999,cursor:"pointer",fontFamily:SANS,fontSize:13,fontWeight:700,
                  border:`1.5px solid ${note===t?C.caramel:C.g200}`,background:note===t?"#FFF6D9":"#fff",color:C.espresso}}>{t}</button>
            ))}
          </div>
          <input aria-label="希望へのひとこと" value={note} maxLength={40} onChange={e=>onNote(sel.dateStr, e.target.value)} placeholder="自由に書く（40字まで）"
            style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:8,fontSize:15,color:C.espresso}}/>
        </div>
      )}
    </div>
  );
}

/* ─── Draft Day Card ─── */
function DraftDayCard({ dateStr, v, onRemove, onSelectSess, selectedSess }) {
  const noteLine = v.note ? <div style={{fontSize:13,fontWeight:700,color:C.espresso,background:"#FFF6D9",borderLeft:`3px solid ${C.caramel}`,borderRadius:4,padding:"3px 8px",margin:"0 12px 8px"}}>ひとこと：{v.note}</div> : null;
  const dow = new Date(dateStr).getDay();
  const dcol = dow===0?C.red:dow===6?C.nightAcc:C.espresso;
  return (
    <div style={{display:"flex",background:"#fff",borderRadius:14,border:`1px solid ${C.g200}`,marginBottom:8,overflow:"hidden"}}>
      <div style={{width:64,flexShrink:0,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",
        borderRight:`1px solid ${C.g100}`,padding:"10px 0",fontFamily:SANS}}>
        <div style={{fontSize:12,color:C.g500}}>{parseInt(dateStr.slice(5,7))}月</div>
        <div style={{fontSize:22,fontWeight:800,color:dcol,lineHeight:1.1,fontVariantNumeric:"tabular-nums"}}>{parseInt(dateStr.slice(8))}</div>
        <div style={{fontSize:12,color:dcol}}>{jpW(dow)}</div>
      </div>
      <div style={{flex:1,minWidth:0}}>
        {["day","night"].filter(s=>v[s]).map((s,i) => {
          const e = v[s];
          const isSel = selectedSess === s;
          return (
            <div key={s} onClick={() => onSelectSess?.(s)}
              style={{minHeight:52,padding:"8px 12px",display:"flex",alignItems:"center",gap:10,
                background:isSel?C.paper:"#fff",
                borderTop:i>0?`1px solid ${C.g100}`:"none",cursor:onSelectSess?"pointer":"default"}}>
              <Icon name={s==="night"?"moon":"sun"} size={18} color={s==="night"? C.nightAcc:C.amber}/>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontSize:12,color:C.g500,fontFamily:SANS}}>{s==="night"?"夜の部":"昼の部"}</div>
                <div style={{fontWeight:700,color:C.espresso,fontSize:16,fontFamily:SANS,fontVariantNumeric:"tabular-nums"}}>{shiftLabel(e)}</div>
              </div>
              {isSel && <span style={{fontSize:12,fontWeight:700,color:C.mocha,fontFamily:SANS}}>編集中</span>}
            </div>
          );
        })}
        {noteLine}
      </div>
      {onRemove && (
        <button onClick={onRemove} aria-label={`${fmtDs(dateStr)}の希望を削除`}
          style={{width:48,flexShrink:0,border:"none",borderLeft:`1px solid ${C.g100}`,background:"#fff",color:C.g400,cursor:"pointer",
            display:"flex",alignItems:"center",justifyContent:"center"}}><Icon name="trash" size={18}/></button>
      )}
    </div>
  );
}

/* ─── Staff Chat ─── */

/* ═══════════════════════════════════════════════
   ADMIN APP
═══════════════════════════════════════════════ */
function AdminApp({ ctx }) {
  const [tab, setTab] = useRememberedTab("admin", "home", ["home","build","confirmed","chat","more"]);
  const [sub, setSub] = useState(null);   // 「その他」から開いた画面
  const [recruit, setRecruit] = useState(null);   // 人手不足の日から募集・依頼
  const [homeEdit, setHomeEdit] = useState(null); // 見通しから確定シフトを変更
  const unsubCount = ctx.staff.filter(s => !Object.values((ctx.shifts[ctx.monthKey] || {})[String(s.id)] || {}).some(v => v && (v._submitted || v.day || v.night))).length;
  const { messages } = ctx;
  const unread = messages.filter(m => String(m.to)==="0" && !m.read && !m.cancelled).length;
  // 管理者の対応待ち（欠勤申請・変更申請・延長依頼への返答）
  const reqTodo = (ctx.absences||[]).filter(a=>a.status==="pending").length
             + (ctx.changeReqs||[]).filter(r=>r.status==="pending").length
             + (ctx.extReqs||[]).filter(e=>["accepted","countered","rejected"].includes(e.status)).length;
  const todo = (ctx.absences||[]).filter(a=>a.status==="pending").length
             + (ctx.changeReqs||[]).filter(r=>r.status==="pending").length
             + (ctx.extReqs||[]).filter(e=>["accepted","countered","rejected"].includes(e.status)).length
             + asArr(ctx.swapReqs).filter(r=>r.status==="awaiting_admin").length
             + asArr(ctx.subReqs).filter(r=>r.status==="awaiting_admin").length
             + extRequests(ctx).length;
  const go = (k) => { setSub(null); setTab(k); };
  // 通知からの移動先（旧タブ名にも対応）
  const nav = (k) => {
    const m = { overview:"home", requests:"home", request:"home", night:"more:night", deadline:"more:deadline", settings:"more:settings" };
    const d = m[k] || k;
    if (d.startsWith("more:")) { setTab("more"); setSub(d.slice(5)); } else go(d);
  };
  const SUBS = {
    night:    { title:"夜の部の営業日", icon:"moon",     desc:"夜の部を開く日を選ぶ" },
    deadline: { title:"提出期限・延長",   icon:"clock",    desc:"今月の締め切りと、遅れた人への延長許可" },
    settings: { title:"スタッフ・設定",   icon:"users",    desc:"スタッフの追加・削除、PIN解除、データ管理" },
    myoff:    { title:"休み・バックオフィス", icon:"lock", desc:"管理者だけが見られる、自分の休みとバックオフィスの日" },
  };
  const TITLES = { home:"ホーム", build:"シフト作成", confirmed:"確定シフト", chat:"チャット", more: sub ? SUBS[sub].title : "その他" };

  return (
    <>
    <div style={pageStyle} className="cafe-page">
      {ctx.testMode && <TestModeStrip/>}
      <AppHeader
        title={TITLES[tab]}
        sub="管理者"
        left={tab==="more" && sub
          ? <button aria-label="戻る" onClick={()=>setSub(null)} style={{width:34,height:40,border:"none",background:"none",padding:0,color:C.espresso,cursor:"pointer",display:"flex",alignItems:"center"}}><Icon name="left" size={22}/></button>
          : <span style={{width:34,height:34,borderRadius:10,background:C.espresso,color:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontFamily:BRAND,fontSize:16,fontWeight:700}}>C</span>}
        right={<>
          <NotifBell myId={0} notifs={ctx.notifs} setNotifs={ctx.setNotifs} onNavigate={nav} isAdmin onSettings={ctx.openNotifGuide}/>
          <AccountMenu onLogout={ctx.logout} onNotif={ctx.openNotifGuide} testMode={ctx.testMode} setTestMode={ctx.setTestMode}/>
        </>}/>
      <div className="cafe-content">
      {tab==="home" && <NotifOffBanner onOpen={ctx.openNotifGuide}/>}

      {tab==="home" && <>
        <AdminCounts ctx={ctx} unsubCount={unsubCount}/>
        <div className="cafe-cols">
          <div className="cafe-col">
            <div style={{height:14}}/>
            <PeriodView ctx={ctx} staffView={false} storeKey="adminHome" title="シフトの見通し" onEdit={(ds,sess,entry)=>setHomeEdit({ds,sess,entry})}/>
            <TodayChanges ctx={ctx}/>
            <div id="sec-approvals"><SwapApprovals ctx={ctx}/></div>
            <div id="sec-requests"><ExtRequestList ctx={ctx}/>{reqTodo>0 && <AdminRequestsView ctx={ctx} embedded/>}</div>
          </div>
          <div className="cafe-col">
            <div id="sec-shortage"><ShortageList ctx={ctx} onRecruit={x=>setRecruit(x)}/></div>
            <div id="sec-offers"><OpenShiftAdmin ctx={ctx}/><OfferStatus ctx={ctx}/></div>
            <LaborCostCard ctx={ctx}/>
            <AnnounceAdmin ctx={ctx}/>
            <SwapLog ctx={ctx}/>
          </div>
        </div>
        <div id="sec-overview"><AdminOverview ctx={ctx}/></div>
        <ConfirmedEditSheet edit={homeEdit} ctx={ctx} onClose={()=>setHomeEdit(null)}/>
        <AddShiftSheet open={!!recruit} ctx={ctx} defaultDate={recruit&&recruit.ds} defaultSess={recruit&&recruit.sess} defaultHow="open" onClose={()=>setRecruit(null)}/>
      </>}
      {tab==="build"     && <ShiftBuilder ctx={ctx}/>}
      {tab==="confirmed" && <ConfirmedView ctx={ctx} staffView={false}/>}
      {tab==="chat"      && <ChatHub ctx={ctx} me={0} meName="管理者" isAdmin/>}
      {tab==="more" && !sub && (
        <div style={{padding:"16px"}}>
          <div style={cardSt}>
            {Object.entries(SUBS).map(([k,v],i)=>(
              <button key={k} onClick={()=>setSub(k)}
                style={{display:"flex",alignItems:"center",gap:14,width:"100%",padding:"15px 16px",border:"none",
                  borderTop:i?`1px solid ${C.g100}`:"none",background:"#fff",cursor:"pointer",textAlign:"left",fontFamily:SANS,color:C.espresso}}>
                <span style={{width:38,height:38,borderRadius:11,background:C.paper,display:"flex",alignItems:"center",justifyContent:"center"}}><Icon name={v.icon} size={20}/></span>
                <span style={{flex:1}}>
                  <span style={{display:"block",fontSize:15,fontWeight:700}}>{v.title}</span>
                  <span style={{display:"block",fontSize:12,color:C.g500,marginTop:2}}>{v.desc}</span>
                </span>
                <Icon name="right" size={18} color={C.g400}/>
              </button>
            ))}
          </div>
        </div>
      )}
      {tab==="more" && sub==="night"    && <NightSettings ctx={ctx}/>}
      {tab==="more" && sub==="deadline" && <DeadlineSettings ctx={ctx}/>}
      {tab==="more" && sub==="settings" && <AdminSettings ctx={ctx}/>}
      {tab==="more" && sub==="myoff"    && <AdminOffSettings ctx={ctx}/>}
      </div>
    </div>
    <TabBar active={tab} onChange={go} who="管理者" role="admin" tabs={[
      {k:"home",      icon:"home",        label:"ホーム",   badge:todo},
      {k:"build",     icon:"table",       label:"シフト作成"},
      {k:"confirmed", icon:"checkCircle", label:"確定シフト"},
      {k:"chat",      icon:"chat",        label:"チャット", badge:unread},
      {k:"more",      icon:"menu",        label:"その他"},
    ]}/>
    </>
  );
}

/* テストモード中であることを常に示す帯 */
function TestModeStrip() {
  return (
    <div style={{background:"#C2570C",color:"#fff",fontFamily:SANS,fontSize:12,fontWeight:700,textAlign:"center",
      padding:"calc(6px + env(safe-area-inset-top)) 12px 6px",display:"flex",alignItems:"center",justifyContent:"center",gap:6}}>
      <Icon name="flask" size={15}/> テストモード中：本番のデータには影響しません
    </div>
  );
}

/* ヘッダー右の「…」メニュー */
function AccountMenu({ onLogout, onNotif, testMode, setTestMode }) {
  const [open, setOpen] = useState(false);
  const row = {display:"flex",alignItems:"center",gap:12,width:"100%",padding:"14px 4px",border:"none",background:"none",
    cursor:"pointer",fontFamily:SANS,fontSize:15,color:C.espresso,textAlign:"left",borderBottom:`1px solid ${C.g100}`};
  return (
    <>
      <HeaderIconBtn icon="more" label="メニュー" onClick={()=>setOpen(true)}/>
      <Sheet open={open} onClose={()=>setOpen(false)} title="メニュー">
        <a href={TIMECLOCK_URL} target="_blank" rel="noopener noreferrer" style={{...row,textDecoration:"none"}}>
          <Icon name="timer"/><span style={{flex:1}}>打刻する（MoneyForward勤怠）</span><Icon name="external" size={16} color={C.g400}/>
        </a>
        <button style={row} onClick={()=>{ setOpen(false); onNotif(); }}><Icon name="bell"/><span style={{flex:1}}>通知の受け取り設定</span><Icon name="right" size={16} color={C.g400}/></button>
        {setTestMode && <button style={row} onClick={()=>setTestMode(!testMode)}>
          <Icon name="flask"/><span style={{flex:1}}>テストモード</span>
          <span style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:999,background:testMode?"#C2570C":C.paper,color:testMode?"#fff":C.g500}}>{testMode?"ON":"OFF"}</span>
        </button>}
        <button style={{...row,color:C.red,borderBottom:"none"}} onClick={()=>{ setOpen(false); onLogout(); }}><Icon name="logout"/><span>ログアウト</span></button>
      </Sheet>
    </>
  );
}

/* ─── Admin Overview ─── */
function AdminOverview({ ctx }) {
  const { staff, shifts, confirmed, deadlines, extensions, setExtensions, messages, year, month, monthKey, prevM, nextM } = ctx;
  const subCount = staff.filter(s => { const ms=shifts[monthKey]?.[String(s.id)]||{}; return Object.values(ms).some(v=>v._submitted||v.day||v.night); }).length;
  const confCount = staff.filter(s => {
    const mConf = confirmed[monthKey]||{};
    return Object.values(mConf).some(sess=>
      sess.day?.find(e=>String(e.staffId)===String(s.id)) ||
      sess.night?.find(e=>String(e.staffId)===String(s.id))
    );
  }).length;
  const deadline = deadlineOf(deadlines, monthKey);
  const today = todayStr();
  const [extSheet, setExtSheet] = useState(null);

  return (
    <div style={{paddingBottom:32}}>
      <MonthNav year={year} month={month} onPrev={prevM} onNext={nextM}/>
      <RemindButton ctx={ctx}/>
      {deadline && (
        <div style={{margin:"0 16px 12px",padding:"10px 14px",borderRadius:10,fontFamily:SANS,fontSize:12,
          background:today>deadline?C.redBg:C.amberBg,
          border:`1px solid ${today>deadline?C.redLight:C.amberLight}`,
          color:today>deadline?C.red:C.amber}}>
          {today>deadline?"提出期限終了："+fmtDs(deadline):"提出期限："+fmtDs(deadline)}
        </div>
      )}
      <div style={{display:"flex",gap:8,padding:"0 16px 14px"}}>
        {[["総スタッフ",staff.length,C.espresso],["提出済み",subCount,C.amber],["確定済み",confCount,C.green],["未提出",staff.length-subCount,C.red]].map(([l,v,col]) => (
          <div key={l} style={{flex:1,background:"#fff",borderRadius:12,padding:"12px 4px",textAlign:"center",
            boxShadow:"0 2px 8px rgba(29,37,51,0.06)",border:`1px solid ${C.latte}`}}>
            <div style={{fontFamily:SERIF,fontSize:22,color:col}}>{v}</div>
            <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginTop:2}}>{l}</div>
          </div>
        ))}
      </div>
      {staff.map((s,si) => {
        const ms = shifts[monthKey]?.[String(s.id)]||{};
        const isSub = Object.values(ms).some(v=>v._submitted||v.day||v.night);
        const dc = Object.keys(ms).length;
        const uf = messages.filter(m=>String(m.from)===String(s.id)&&m.to===0&&!m.read&&!m.cancelled).length;
        const ex = extOf(extensions, monthKey, s.id);
        const hasExt = ex.active;
        return (
          <div key={s.id} style={{margin:"0 16px 10px",background:"#fff",borderRadius:16,
            boxShadow:"0 2px 8px rgba(29,37,51,0.06)",border:`1px solid ${C.latte}`,overflow:"hidden"}}>
            <div style={{padding:"13px 16px",display:"flex",alignItems:"center",gap:12}}>
              <Avatar name={s.name} idx={si} size={38}/>
              <div style={{flex:1}}>
                <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                  <span style={{fontWeight:700,fontSize:15,fontFamily:SANS,color:C.espresso}}>{s.name}</span>
                  {uf>0 && <Badge>{uf}件未読</Badge>}
                  {hasExt && <span style={{fontSize:12,fontWeight:700,background:C.amberBg,color:C.amber,
                    borderRadius:6,padding:"1px 6px",border:`1px solid ${C.amberLight}`,fontFamily:SANS}}>{ex.until ? `${md(ex.until)}まで延長中` : "延長中"}</span>}
                  {ex.requested && <span style={{fontSize:12,fontWeight:700,background:C.redBg,color:C.red,borderRadius:6,padding:"1px 6px",fontFamily:SANS}}>延長のお願いあり</span>}
                </div>
                {(()=>{
                  const mConf=confirmed[monthKey]||{};
                  const confDays=new Set(Object.entries(mConf).filter(([,sess])=>
                    sess.day?.find(e=>String(e.staffId)===String(s.id))||
                    sess.night?.find(e=>String(e.staffId)===String(s.id))
                  ).map(([ds])=>ds));
                  const cd=confDays.size;
                  return(
                    <div style={{display:"flex",gap:6,alignItems:"center",marginTop:2,flexWrap:"wrap"}}>
                      {isSub&&<span style={{fontSize:12,color:C.amber,fontFamily:SANS,fontWeight:600}}>
                        提出済み（{dc}日）
                      </span>}
                      {!isSub&&<span style={{fontSize:12,color:C.g400,fontFamily:SANS}}>未提出</span>}
                      {cd>0&&<span style={{fontSize:12,color:C.green,fontFamily:SANS,fontWeight:700}}>
                        確定（{cd}日）
                      </span>}
                    </div>
                  );
                })()}
              </div>
            </div>
            {(()=>{
              const mConf=confirmed[monthKey]||{};
              const confEntries=Object.entries(mConf).filter(([,sess])=>
                sess.day?.find(e=>String(e.staffId)===String(s.id))||
                sess.night?.find(e=>String(e.staffId)===String(s.id))
              ).sort(([a],[b])=>a.localeCompare(b));
              return(
                <>
                {dc>0&&(
                  <div style={{padding:"0 16px 6px"}}>
                    <div style={{fontSize:12,color:C.amber,fontFamily:SANS,marginBottom:4,fontWeight:700}}>提出済みシフト</div>
                    <div style={{display:"flex",flexWrap:"wrap",gap:4}}>
                      {Object.entries(ms).sort(([a],[b])=>a.localeCompare(b)).flatMap(([k,v])=>{
                        const chips=[];
                        if(v.day){const tc=timeColor(v.day.start||"");chips.push(<Chip key={k+"d"} color={tc.color} bg={tc.bg}>{k.slice(5)} {shiftLabel(v.day)}</Chip>);}
                        if(v.night)chips.push(<Chip key={k+"n"} color="#A5B4FC" bg="#1A1F3A22">{k.slice(5)}</Chip>);
                        return chips;
                      })}
                    </div>
                  </div>
                )}
                {confEntries.length>0&&(
                  <div style={{padding:"0 16px 10px"}}>
                    <div style={{fontSize:12,color:C.green,fontFamily:SANS,marginBottom:4,fontWeight:700}}>確定済みシフト</div>
                    <div style={{display:"flex",flexWrap:"wrap",gap:4}}>
                      {confEntries.flatMap(([ds,sess])=>{
                        const chips=[];
                        const de=sess.day?.find(e=>String(e.staffId)===String(s.id));
                        const ne=sess.night?.find(e=>String(e.staffId)===String(s.id));
                        if(de)chips.push(<Chip key={ds+"cd"} color={C.green} bg={C.greenBg}>{ds.slice(5)} {shiftLabel(de)}</Chip>);
                        if(ne)chips.push(<Chip key={ds+"cn"} color="#10B981" bg="#ECFDF5">{ds.slice(5)}</Chip>);
                        return chips;
                      })}
                    </div>
                  </div>
                )}
                </>
              );
            })()}
            {deadline && (
              <div style={{padding:"0 16px 12px",display:"flex",gap:8}}>
                <Btn variant="outline" onClick={()=>setExtSheet(String(s.id))} style={{fontSize:13,minHeight:38,padding:"4px 12px",color:C.amber,borderColor:C.amberLight}}>{hasExt?"延長の日付を変える":"締め切りを延長する"}</Btn>
                {hasExt && <Btn variant="outline" onClick={()=>revokeExtension(ctx, monthKey, s.id)} style={{fontSize:13,minHeight:38,padding:"4px 12px",color:C.red,borderColor:C.redLight}}>延長を取り消す</Btn>}
              </div>
            )}
          </div>
        );
      })}
      {extSheet && <ExtendSheet ctx={ctx} mk={monthKey} staffId={extSheet} onClose={()=>setExtSheet(null)}/>}
    </div>
  );
}

/* ─── Shift Builder ─── */
function ShiftBuilder({ ctx }) {
  const { staff, nightDays, shifts, confirmed, setConfirmed, year, month, monthKey, prevM, nextM,
          messages, setMessages, helpReqs, setHelpReqs, extReqs, setExtReqs } = ctx;
  const [mode, setMode] = useState("grid");       // grid=一覧表 / manual=日別 / ai=AI自動
  const [filter, setFilter] = useState("wishes");   // all|wishes|confirmed
  const [pending, setPending] = useState({});
  const [checked, setChecked] = useState({});       // まとめ操作で選んだ日
  const [bulkMsg, setBulkMsg] = useState(null);     // まとめ確定の結果メッセージ
  const [adoptEdit, setAdoptEdit] = useState(null); // 採用時間の調整シート
  const [confEdit, setConfEdit] = useState(null);   // 確定シフトの変更シート
  const [addOpen, setAddOpen] = useState(false);    // シフト追加シート
  const [needDs, setNeedDs] = useState(null);       // 日ごとの必要人数
  const adminOffDays = useAdminOff().days;          // 管理者の休み・バックオフィス（管理者の画面だけ）
  const [adminDayDs, setAdminDayDs] = useState(null);
  const [aiResult, setAiResult] = useState(null);
  const [loading, setLoading] = useState(false);
  // Extension request modal
  const [extModal, setExtModal] = useState(null); // {dateStr, session, staffId, name, currentEnd}
  const [extEnd, setExtEnd] = useState("17:00");
  const [extNote, setExtNote] = useState("");

  function openExtModal(dateStr, session, entry) {
    setExtModal({dateStr, session, staffId:entry.staffId, name:entry.name, currentEnd:entry.end});
    setExtEnd("17:00"); setExtNote("");
  }
  function sendExtReq() {
    if (!extModal) return;
    const id = Date.now();
    setExtReqs(prev=>[...prev,{id, staffId:extModal.staffId, name:extModal.name,
      dateStr:extModal.dateStr, session:extModal.session,
      reqEnd:extEnd, note:extNote.trim(), status:"pending"}]);
    ctx.pushNotif(String(extModal.staffId),"extreq",
      `管理者から${fmtDs(extModal.dateStr)}（${extModal.session==="night"?"夜":"昼"}）〜${extEnd}への延長依頼`);
    setExtModal(null);
  }

  function sendSOS(staffId, dateStr, session) {
    if ((helpReqs||[]).find(h=>String(h.staffId)===String(staffId)&&h.date===dateStr&&h.session===session&&!h.resolved)) return;
    const id=Date.now();
    setHelpReqs(prev=>[...prev,{id,staffId,date:dateStr,session,monthKey,resolved:false}]);
    const txt=`🆘【シフトSOS】${fmtDs(dateStr)}（${session==="night"?"夜の部":"昼の部"}）のシフトに入れますか？`;
    setMessages(prev=>[...prev,{id,from:0,to:staffId,text:txt,ts:nowTime(),read:false,isHelp:true,sosKey:`${String(staffId)}_${dateStr}_${session}`}]);
    ctx.pushNotif(staffId,"sos",txt);
  }

  function cancelSOS(staffId, dateStr, session) {
    // Resolve the helpReq
    setHelpReqs(prev=>prev.map(h=>
      String(h.staffId)===String(staffId)&&h.date===dateStr&&h.session===session&&!h.resolved
        ? {...h,resolved:true} : h
    ));
    // Auto-cancel the corresponding chat message
    const sosKey=`${String(staffId)}_${dateStr}_${session}`;
    setMessages(prev=>prev.map(m=>m.sosKey===sosKey ? {...m,cancelled:true} : m));
    // Remove the notification
    ctx.setNotifs(prev=>prev.filter(n=>!(String(n.to)===String(staffId)&&n.type==="sos")));
  }

  const days = daysIn(year,month);
  const daysArr = []; for (let d=1;d<=days;d++) daysArr.push({d,dateStr:mkDs(year,month,d)});

  function getWishes(dateStr,session) {
    return staff.flatMap(s => {
      const e = shifts[monthKey]?.[String(s.id)]?.[dateStr]?.[session];
      // Accept entries with _submitted=true OR entries that have start data (safety net)
      if (!e) return [];
      if (!e._submitted && !e.start) return [];
      const submitted = !!shifts[monthKey]?.[String(s.id)]?.[dateStr]?._submitted;
      return [{staffId:s.id, name:s.name, start:e.start||"OP", end:e.end||"CL", submitted, note: shifts[monthKey]?.[String(s.id)]?.[dateStr]?.note || ""}];
    });
  }
  const getPending   = (ds,sess) => (pending[ds]||{})[sess]||[];
  const getConfirmed = (ds,sess) => (confirmed[monthKey]||{})[ds]?.[sess]||[];
  // スタッフ別の今月の合計（確定した日は確定、まだの日は採用中の人）
  const gridTotals = totalsFor(daysArr.map(x=>x.dateStr), ds => {
    const cd = asArr(getConfirmed(ds,"day")), cn = nightDays[ds] ? asArr(getConfirmed(ds,"night")) : [];
    if (cd.length || cn.length) return [...cd.map(e=>({sess:"day",e})), ...cn.map(e=>({sess:"night",e}))];
    return [...getPending(ds,"day").map(e=>({sess:"day",e})), ...(nightDays[ds] ? getPending(ds,"night") : []).map(e=>({sess:"night",e}))];
  });

  function togglePending(dateStr,session,staffId,entry) {
    setPending(prev => {
      const arr = (prev[dateStr]?.[session]||[]);
      const newArr = arr.find(x=>x.staffId===staffId)
        ? arr.filter(x=>x.staffId!==staffId)
        : [...arr, {staffId,...entry}];
      return {...prev,[dateStr]:{...(prev[dateStr]||{}),[session]:newArr}};
    });
  }
  // 採用者の時間を設定（追加 or 更新）/ 採用を外す
  function setAdopt(dateStr, session, staffId, entry) {
    setPending(prev => {
      const arr = (prev[dateStr]?.[session]||[]).filter(x=>String(x.staffId)!==String(staffId));
      const next = entry ? [...arr, {staffId, ...entry}] : arr;
      return {...prev,[dateStr]:{...(prev[dateStr]||{}),[session]:next}};
    });
  }
  // 一覧表のマスをタップ：未採用なら希望どおりで採用、採用中なら時間調整シートを開く
  function onCell(dateStr, sess, st, w, sel) {
    if (!sel) { setAdopt(dateStr, sess, st.id, {name:st.name, start:w.start, end:w.end}); return; }
    setAdoptEdit({ key:`${dateStr}_${sess}_${st.id}_${Date.now()}`, dateStr, sess, staffId:st.id, name:st.name,
      idx:staff.findIndex(x=>String(x.id)===String(st.id)), wish:w, start:sel.start, end:sel.end, adopted:true });
  }
  // 日付のリストをまとめて確定（採用者がいる日だけ）。スタッフには1人1通で通知
  function confirmDates(dates) {
    const valid = dates.filter(ds => ((pending[ds]||{}).day||[]).length + ((pending[ds]||{}).night||[]).length > 0);
    if (valid.length === 0) return 0;
    setConfirmed(prev => {
      const mo = {...(prev[monthKey]||{})};
      const clean = e => ({staffId:e.staffId, name:e.name, start:e.start, end:e.end,
        ...(e.added?{added:true,addedAt:e.addedAt||Date.now()}:{}), ...(e.swap?{swap:e.swap}:{}), ...(e.edited?{edited:true}:{})});
      valid.forEach(ds => { mo[ds] = {day:(pending[ds].day||[]).map(clean), night:(pending[ds].night||[]).map(clean)}; });
      return {...prev,[monthKey]:mo};
    });
    const perStaff = {};
    valid.forEach(ds => [...(pending[ds].day||[]),...(pending[ds].night||[])].forEach(e => {
      (perStaff[e.staffId] = perStaff[e.staffId] || new Set()).add(ds);
    }));
    Object.entries(perStaff).forEach(([sid,set]) => {
      const arr = [...set].sort();
      ctx.pushNotif(String(sid),"confirmed", arr.length===1
        ? `${fmtDs(arr[0])} のシフトが確定しました`
        : `${arr.length}日分のシフトが確定しました（${fmtDs(arr[0])}〜${fmtDs(arr[arr.length-1])}）`);
    });
    const clear = prev => { const n={...prev}; valid.forEach(ds=>delete n[ds]); return n; };
    setPending(clear); setChecked(clear);
    return valid.length;
  }
  function confirmDay(dateStr) { confirmDates([dateStr]); }
  function confirmAll() { confirmDates(Object.keys(pending)); }

  // 一覧表の「まとめ操作」
  const gridRows = [];
  daysArr.forEach(({d,dateStr}) => {
    const dow = (firstOf(year,month)+d-1)%7;
    const hasNight = !!nightDays[dateStr];
    const hasWish = getWishes(dateStr,"day").length>0 || (hasNight && getWishes(dateStr,"night").length>0);
    const isConf = getConfirmed(dateStr,"day").length>0 || (hasNight && getConfirmed(dateStr,"night").length>0);
    if (filter==="wishes" && !hasWish && !isConf) return;
    if (filter==="confirmed" && !isConf) return;
    gridRows.push({d,dateStr,dow,hasWish,isConf});
  });
  const eligible    = gridRows.filter(r=>!r.isConf && r.hasWish).map(r=>r.dateStr);   // 確定できる候補日
  const checkedList = eligible.filter(ds=>checked[ds]);
  const pendCount   = ds => getPending(ds,"day").length + (nightDays[ds] ? getPending(ds,"night").length : 0);
  const readyList   = checkedList.filter(ds=>pendCount(ds)>0);                        // 採用者セット済みの選択日

  function setAllWishes(dates) {   // 選んだ日に「提出済みの希望者」を全員セット
    setPending(prev => {
      const n = {...prev};
      dates.forEach(ds => {
        n[ds] = { day:getWishes(ds,"day").filter(w=>w.submitted).map(w=>({staffId:w.staffId,...w})),
                  night:nightDays[ds] ? getWishes(ds,"night").filter(w=>w.submitted).map(w=>({staffId:w.staffId,...w})) : [] };
      });
      return n;
    });
  }
  function reedit(dateStr) {       // 確定を取り消して、採用者を選び直せる状態に戻す
    setPending(prev=>({...prev,[dateStr]:{day:getConfirmed(dateStr,"day"),night:getConfirmed(dateStr,"night")}}));
    setConfirmed(prev=>{const c={...prev};if(c[monthKey]){const r={...c[monthKey]};delete r[dateStr];c[monthKey]=r;}return c;});
  }
  function bulkConfirm() {
    const names = new Set();
    readyList.forEach(ds=>[...getPending(ds,"day"),...getPending(ds,"night")].forEach(e=>names.add(String(e.staffId))));
    const n = confirmDates(readyList);
    if (n>0) { setBulkMsg(`${n}日分を確定しました（${names.size}名に通知）`); setTimeout(()=>setBulkMsg(null),6000); }
  }

  async function generateAI() {
    setLoading(true); setAiResult(null);
    const data = staff.map(s => {
      const ms = shifts[monthKey]?.[String(s.id)]||{};
      const avail = Object.entries(ms).filter(([,v])=>v._submitted).flatMap(([d,v]) => {
        const r=[];
        if(v.day)   r.push(`${d}昼(${shiftLabel(v.day)})`);
        if(v.night) r.push(`${d}夜(${shiftLabel(v.night)})`);
        return r;
      }).join(",");
      return `${s.name}:${avail||"希望なし"}`;
    }).join("\n");
    const monthStr = `${year}-${String(month+1).padStart(2,"0")}`;
    const prompt = [
      `カフェのシフト管理者として、以下の希望をもとに${year}年${month+1}月のシフト表を作成してください。`,
      ``,
      `スタッフの希望:`,
      data,
      ``,
      `ルール: 昼の部は毎日最低1名、希望があるスタッフを優先。`,
      ``,
      `以下のJSON形式のみで返答（説明文不要）:`,
      `{"schedule":[{"date":"${monthStr}-01","day":[{"staffId":1,"name":"スタッフ名","start":"OP","end":"CL"}],"night":[]}],"notes":"補足コメント"}`,
    ].join("\n");
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages",{method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({model:"claude-sonnet-4-20250514",max_tokens:2000,
          messages:[{role:"user",content:prompt}]})});
      const d = await r.json();
      if (d.error) throw new Error(d.error.message||"API error");
      const text = d.content.map(c=>c.text||"").join("");
      // Extract JSON - find the outermost {} block
      const start = text.indexOf("{");
      const end   = text.lastIndexOf("}");
      if (start === -1 || end === -1) throw new Error("No JSON in response");
      const parsed = JSON.parse(text.slice(start, end+1));
      if (!parsed.schedule) throw new Error("Missing schedule field");
      setAiResult(parsed);
      const p={};
      parsed.schedule.forEach(day=>{
        p[day.date]={};
        if(day.day?.length)  p[day.date].day  = day.day;
        if(day.night?.length)p[day.date].night = day.night;
      });
      setPending(p);
    } catch(e) { setAiResult({error:`生成失敗: ${e.message||String(e)}`}); }
    setLoading(false);
  }

  return (
    <div style={{paddingBottom:80}}>
      <MonthNav year={year} month={month} onPrev={prevM} onNext={nextM}/>
      <div style={{display:"flex",justifyContent:"flex-end",padding:"0 16px 10px"}}>
        <Btn variant="outline" onClick={()=>setAddOpen(true)} style={{minHeight:40,fontSize:14,gap:6}}><Icon name="plus" size={17}/>シフトを追加・依頼</Btn>
      </div>
      <AddShiftSheet open={addOpen} ctx={ctx} defaultDate={mkDs(year,month,1)}
        onClose={(ok)=>{ setAddOpen(false); if(ok){ setBulkMsg(ok==="ask"?"依頼を送りました。返事はホームで確認できます":ok==="open"?"募集を出しました。立候補はホームで確認できます":"シフトを追加しました（本人に通知済み）"); setTimeout(()=>setBulkMsg(null),5000);} }}/>
      <ConfirmedEditSheet edit={confEdit} ctx={ctx} onClose={()=>setConfEdit(null)} onRequestExt={(ds,sess,entry)=>openExtModal(ds,sess,entry)}/>
      <div style={{padding:"0 16px 12px"}}>
        <Segmented value={mode} onChange={setMode} options={[["grid","一覧表"],["manual","日別"]]}/>
      </div>
      {mode==="ai" && (
        <div style={{padding:"0 16px 12px"}}>
          <Btn variant="primary" full onClick={generateAI} disabled={loading}
            style={{justifyContent:"center",background:C.mocha}}>
            {loading?"生成中...":"AIでシフト案を生成"}
          </Btn>
          {aiResult?.error && <p style={{color:C.red,fontSize:13,fontFamily:SANS,marginTop:8}}>{aiResult.error}</p>}
          {aiResult?.notes && (
            <div style={{marginTop:8,background:"#F0F0FF",borderRadius:10,padding:"10px 14px",
              fontSize:13,color:"#4338CA",border:"1px solid #C7D2FE",fontFamily:SANS}}>
              {aiResult.notes}
            </div>
          )}
          {Object.keys(pending).length>0 && (
            <div style={{marginTop:10}}>
              <Btn variant="primary" full onClick={confirmAll}
                style={{justifyContent:"center",background:`${C.green}`}}>
                AI案をすべて確定
              </Btn>
            </div>
          )}
        </div>
      )}

      {/* Submitted staff summary */}
      {(() => {
        const submittedStaff = staff.filter(s=>Object.values(shifts[monthKey]?.[String(s.id)]||{}).some(v=>v._submitted));
        if (submittedStaff.length === 0) return (
          <div style={{margin:"0 16px 10px",padding:"10px 14px",borderRadius:10,
            background:C.amberBg,border:`1px solid ${C.amberLight}`,fontSize:12,color:C.amber,fontFamily:SANS}}>
            まだ誰もシフトを提出していません。スタッフがシフトを提出してから作成してください。
          </div>
        );
        return (
          <div style={{margin:"0 16px 10px",padding:"10px 14px",borderRadius:10,
            background:C.greenBg,border:`1px solid ${C.greenLight}`,fontSize:12,color:C.green,fontFamily:SANS}}>
            提出済み: {submittedStaff.map(s=>s.name).join("、")}（{submittedStaff.length}名）
          </div>
        );
      })()}
      <WishAskAdmin ctx={ctx}/>
      {/* Filter toggle */}
      <div style={{padding:"0 16px 10px",display:"flex",gap:6}}>
        {[["all","全日表示"],["wishes","希望あり"],["confirmed","確定済み"]].map(([v,l])=>(
          <button key={v} onClick={()=>setFilter(v)} style={{
            minHeight:34,padding:"0 12px",borderRadius:999,fontSize:13,cursor:"pointer",fontFamily:SANS,
            border:`1px solid ${filter===v?C.espresso:C.latte}`,
            background:filter===v?C.espresso:"#fff",
            color:filter===v?"#fff":C.g600,fontWeight:filter===v?700:500
          }}>{l}</button>
        ))}
      </div>

      {/* ── 一覧表モード：まとめ操作 + 表 ── */}
      {needDs && <NeedSheet ds={needDs} ctx={ctx} onClose={()=>setNeedDs(null)}/>}
      {adminDayDs && <AdminDaySheet ds={adminDayDs} onClose={()=>setAdminDayDs(null)}/>}
      <AdoptSheet edit={adoptEdit} onClose={()=>setAdoptEdit(null)}
        onSave={(st,en)=>{ setAdopt(adoptEdit.dateStr,adoptEdit.sess,adoptEdit.staffId,{name:adoptEdit.name,start:st,end:en}); setAdoptEdit(null); }}
        onRemove={()=>{ setAdopt(adoptEdit.dateStr,adoptEdit.sess,adoptEdit.staffId,null); setAdoptEdit(null); }}/>
      {mode==="grid" && (
        <div style={{paddingBottom:8}}>
          {bulkMsg && (
            <div style={{margin:"0 16px 10px",padding:"10px 14px",borderRadius:10,background:C.greenBg,
              border:`1.5px solid ${C.green}`,color:C.green,fontWeight:700,fontSize:13,fontFamily:SANS}}>{bulkMsg}</div>
          )}
          <div style={{margin:"0 16px 8px",display:"flex",gap:6}}>
            <button onClick={()=>{const o={};eligible.forEach(ds=>o[ds]=true);setChecked(o);}} disabled={eligible.length===0}
              style={{flex:1,padding:"9px 4px",borderRadius:10,border:`1px solid ${C.latte}`,background:"#fff",fontSize:12,
                fontFamily:SANS,color:C.g600,cursor:eligible.length?"pointer":"not-allowed",opacity:eligible.length?1:0.45}}>
              全選択（{eligible.length}）</button>
            <button onClick={()=>setChecked({})} disabled={checkedList.length===0}
              style={{flex:1,padding:"9px 4px",borderRadius:10,border:`1px solid ${C.latte}`,background:"#fff",fontSize:12,
                fontFamily:SANS,color:C.g600,cursor:checkedList.length?"pointer":"not-allowed",opacity:checkedList.length?1:0.45}}>
              解除</button>
            <button onClick={()=>setAllWishes(checkedList)} disabled={checkedList.length===0}
              style={{flex:1.6,padding:"9px 4px",borderRadius:10,border:`1.5px solid ${C.caramel}`,background:`${C.caramel}12`,
                color:C.mocha,fontSize:12,fontWeight:700,fontFamily:SANS,
                cursor:checkedList.length?"pointer":"not-allowed",opacity:checkedList.length?1:0.45}}>
              希望者を全員セット</button>
          </div>
          <details style={{margin:"0 16px 10px",fontSize:12,color:C.g500,fontFamily:SANS,lineHeight:1.6}}>
            <summary style={{cursor:"pointer",color:C.mocha,fontWeight:700,fontSize:13,minHeight:32,display:"flex",alignItems:"center",gap:4,listStyle:"none"}}>
              <Icon name="alert" size={14}/>表の使い方</summary>
            <div style={{marginTop:4}}>
              希望をタップで採用、もう一度タップで時間を調整。日ごとに「確定する」か、チェックした日をまとめて確定できます。
              緑の枠は確定済み（タップで時間変更・外す・延長のお願い）。青い枠は希望なしで追加したシフトです。赤い人数は必要人数に足りない日です。「人数」を押すと、その日だけ必要人数を変えられます。いちばん下の行は、スタッフごとのこの月の日数・時間・人件費の概算（交通費込み）です。
            </div>
          </details>
          <ShiftGrid staff={staff} rows={gridRows} nightDays={nightDays}
            getWishes={getWishes} getPending={getPending} getConfirmed={getConfirmed}
            checked={checked} setChecked={setChecked}
            onCell={onCell}
            needFn={(ds,sess)=>needOf(ctx.staffing,ds,sess)}
            onNeed={setNeedDs} totals={gridTotals} adminOff={adminOffDays} onAdminDay={setAdminDayDs} askFn={ds=>askOf(ctx, ds)} staffing={ctx.staffing} costFn={(id,t)=>costOf(ctx, id, t)}
            onReedit={reedit}
            onConfirmDay={(ds)=>{ const n=confirmDates([ds]); if(n){ setBulkMsg(`${fmtDs(ds)}を確定しました`); setTimeout(()=>setBulkMsg(null),5000);} }}
            onExtend={(ds,sess,entry)=>setConfEdit({ds,sess,entry})}/>

          {/* 画面下に固定：どこまでスクロールしても押せる */}
          <div style={{position:"sticky",bottom:0,zIndex:6,marginTop:10,
            padding:"10px 16px calc(10px + env(safe-area-inset-bottom))",
            background:"linear-gradient(to top, #F2F3F5 70%, rgba(242,243,245,0))"}}>
            <Btn variant="primary" full onClick={bulkConfirm} disabled={readyList.length===0}
              style={{justifyContent:"center",background:`${C.green}`,
                boxShadow:"0 6px 18px rgba(5,150,105,0.35)"}}>
              選んだ{readyList.length}日をまとめて確定
            </Btn>
            {checkedList.length>0 && readyList.length<checkedList.length && (
              <div style={{fontSize:12,color:C.amber,fontFamily:SANS,marginTop:4,textAlign:"center"}}>
                採用者が未セットの{checkedList.length-readyList.length}日は確定されません
              </div>
            )}
          </div>
        </div>
      )}

      {/* 日別モード：まとめて確定ボタン */}
      {mode==="manual" && Object.values(pending).some(v=>((v.day||[]).length+(v.night||[]).length)>0) && (
        <div style={{padding:"0 16px 10px"}}>
          <Btn variant="primary" full onClick={confirmAll}
            style={{justifyContent:"center",background:`${C.green}`}}>
            採用を選んだ日をまとめて確定（{Object.values(pending).filter(v=>((v.day||[]).length+(v.night||[]).length)>0).length}日）
          </Btn>
        </div>
      )}

      {mode!=="grid" && daysArr.map(({d,dateStr}) => {
        const dow = (firstOf(year,month)+d-1)%7;
        const hasNight = !!nightDays[dateStr];
        const dayWishes = getWishes(dateStr,"day");
        const nightWishes = hasNight ? getWishes(dateStr,"night") : null;
        const dayPend = getPending(dateStr,"day");
        const nightPend = getPending(dateStr,"night");
        const dayConf = getConfirmed(dateStr,"day");
        const nightConf = getConfirmed(dateStr,"night");
        const isConf = dayConf.length>0||(hasNight&&nightConf.length>0);
        const hasWishes = dayWishes.length>0||(nightWishes&&nightWishes.length>0);

        // Filter
        if (filter==="wishes" && !hasWishes && !isConf) return null;
        if (filter==="confirmed" && !isConf) return null;

        return (
          <div key={dateStr} style={{margin:"0 16px 10px",borderRadius:16,overflow:"hidden",background:"#fff",
            border:`1px solid ${isConf?C.greenLight:C.g200}`}}>
            <div style={{padding:"10px 12px 4px 16px",display:"flex",alignItems:"center",justifyContent:"space-between",minHeight:44}}>
              <div style={{display:"flex",alignItems:"baseline",gap:6}}>
                <span style={{fontFamily:SANS,fontSize:17,fontWeight:800,color:dow===0?C.red:dow===6?C.nightAcc:C.espresso,fontVariantNumeric:"tabular-nums"}}>{fmtDs(dateStr)}</span>
                <span style={{fontSize:13,color:C.g500,fontFamily:SANS}}>{jpW(dow)}</span>
                {isConf && <span style={{fontSize:12,color:C.green,fontWeight:700,fontFamily:SANS,display:"inline-flex",alignItems:"center",gap:3}}><Icon name="checkCircle" size={14}/>確定済み</span>}
              </div>
              {mode==="manual" && !isConf && (dayPend.length>0||nightPend.length>0) && (
                <Btn onClick={()=>{ const n=confirmDates([dateStr]); if(n){ setBulkMsg(`${fmtDs(dateStr)}を確定しました`); setTimeout(()=>setBulkMsg(null),5000);} }}
                  style={{fontSize:13,minHeight:36,padding:"0 16px",background:C.green}}>この日を確定</Btn>
              )}
            </div>
            <BuilderSession label="昼の部" isNight={false}
              wishes={dayWishes} pending={dayPend} confirmed={dayConf}
              isConfirmed={!!dayConf.length} staff={staff}
              onToggle={(sid,e)=>togglePending(dateStr,"day",sid,e)} onAdjust={(w,sel)=>onCell(dateStr,"day",{id:w.staffId,name:w.name},w,sel)} borderBottom={hasNight}
              dateStr={dateStr} session="day" onSOS={sendSOS} onCancelSOS={cancelSOS} helpReqs={helpReqs}/>
            {hasNight && (
              <BuilderSession label="夜の部" isNight
                wishes={nightWishes} pending={nightPend} confirmed={nightConf}
                isConfirmed={!!nightConf.length} staff={staff}
                onToggle={(sid,e)=>togglePending(dateStr,"night",sid,e)} onAdjust={(w,sel)=>onCell(dateStr,"night",{id:w.staffId,name:w.name},w,sel)} borderBottom={false}
                dateStr={dateStr} session="night" onSOS={sendSOS} onCancelSOS={cancelSOS} helpReqs={helpReqs}/>
            )}
            {isConf && (
              <div style={{padding:"8px 16px 12px",background:"#fff",borderTop:`1px solid ${C.latte}`}}>
                {/* ⏰ Extension buttons per confirmed staff */}
                {[...dayConf,...nightConf].map(entry=>(
                  <div key={entry.staffId} style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                    <span style={{fontSize:12,color:C.espresso,fontFamily:SANS,flex:1}}>
                      {entry.name}　{entry.start}〜{entry.end}
                    </span>
                    {!(extReqs||[]).find(e=>String(e.staffId)===String(entry.staffId)&&e.dateStr===dateStr&&e.status==="pending") ? (
                      <button onClick={()=>openExtModal(dateStr,dayConf.includes(entry)?"day":"night",entry)}
                        style={{fontSize:12,padding:"4px 10px",borderRadius:8,border:`1px solid ${C.amberLight}`,
                          background:C.amberBg,color:C.amber,cursor:"pointer",fontFamily:SANS,fontWeight:600,flexShrink:0}}>
                        延長依頼
                      </button>
                    ) : (
                      <span style={{fontSize:12,color:C.amber,fontFamily:SANS,flexShrink:0}}>依頼送信済</span>
                    )}
                  </div>
                ))}
                <Btn variant="outline" onClick={()=>{
                  setPending(prev=>({...prev,[dateStr]:{day:dayConf,night:nightConf}}));
                  setConfirmed(prev=>{const c={...prev};if(c[monthKey]){const r={...c[monthKey]};delete r[dateStr];c[monthKey]=r;}return c;});
                }} style={{fontSize:12,padding:"4px 12px",color:C.amber,borderColor:C.amberLight,marginTop:4}}>
                  再編集
                </Btn>
              </div>
            )}
          </div>
        );
      })}

      {/* ⏰ Extension modal */}
      {extModal && (
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:100,
          display:"flex",alignItems:"flex-end",justifyContent:"center"}}
          onClick={e=>{if(e.target===e.currentTarget)setExtModal(null);}}>
          <div style={{background:"#fff",borderRadius:"20px 20px 0 0",padding:"24px 20px 36px",
            width:"100%",maxWidth:480}}>
            <div style={{fontWeight:700,fontSize:16,fontFamily:SANS,color:C.espresso,marginBottom:4}}>
              延長依頼を送る
            </div>
            <div style={{fontSize:13,color:C.g500,fontFamily:SANS,marginBottom:16}}>
              {extModal.name}　{fmtDs(extModal.dateStr)}（{extModal.session==="night"?"夜":"昼"}）
            </div>
            <div style={{background:C.paper,borderRadius:10,padding:"10px 14px",marginBottom:14,fontSize:13,fontFamily:SANS}}>
              現在のシフト：<strong>〜{extModal.currentEnd}</strong>
            </div>
            <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14}}>
              <span style={{fontSize:13,color:C.g600,fontFamily:SANS,flexShrink:0}}>延長後の終了：</span>
              <select style={{...selectSt,flex:1}} value={extEnd} onChange={e=>setExtEnd(e.target.value)}>
                {["CL",...DAY_TIMES.filter(t=>!isSentinel(t))].map(t=><option key={t}>{t}</option>)}
              </select>
            </div>
            <div style={{marginBottom:16}}>
              <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginBottom:4}}>メモ（任意）</div>
              <input style={{...inputSt,width:"100%",boxSizing:"border-box"}}
                placeholder="例：閉店作業があるため"
                value={extNote} onChange={e=>setExtNote(e.target.value)}/>
            </div>
            <div style={{display:"flex",gap:10}}>
              <button onClick={()=>setExtModal(null)}
                style={{flex:1,padding:"13px",borderRadius:12,border:`1px solid ${C.latte}`,
                  background:"#fff",color:C.g500,fontSize:14,cursor:"pointer",fontFamily:SANS}}>
                キャンセル
              </button>
              <button onClick={sendExtReq}
                style={{flex:2,padding:"13px",borderRadius:12,border:"none",
                  background:`${C.espresso}`,
                  color:"#fff",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>
                依頼を送る →
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── 一覧表：全スタッフの希望・採用・確定を1画面で ─── */
// 希望の範囲内で選べる開始・終了時間
function rangeOptions(wish, sess) {
  const times = sess === "night" ? NIGHT_TIMES : DAY_TIMES;
  const clock = times.filter(t => !isSentinel(t));
  const lo = toHour(wish.start, sess), hi = toHour(wish.end, sess, true);
  const starts = [...(wish.start === "OP" ? ["OP"] : []), ...clock.filter(t => { const h = toHour(t, sess); return h >= lo && h < hi; })];
  const endsFor = st => {
    const sh = toHour(st, sess);
    return [...clock.filter(t => { const h = toHour(t, sess, true); return h > sh && h <= hi; }), ...(wish.end === "CL" ? ["CL"] : [])];
  };
  return { starts, endsFor };
}

function ShiftGrid({ staff, rows, nightDays, getWishes, getPending, getConfirmed, checked, setChecked,
                     onCell, onReedit, onExtend, onConfirmDay, needFn, onNeed, totals, adminOff, onAdminDay, askFn, staffing, costFn }) {
  const short = n => { const f = (n || "").split(" ")[0]; return f.length > 4 ? f.slice(0, 4) : f; };
  const lab = e => `${e.start}-${e.end}`;                  // 例: OP-13:00 / 10:00-CL
  const Lab = ({ e }) => (`${e.start}-${e.end}`.length > 9
    ? <span style={{display:"flex",flexDirection:"column",lineHeight:1.15}}><span>{e.start}</span><span>–{e.end}</span></span>
    : <span>{lab(e)}</span>);
  const th = { position:"sticky", top:0, zIndex:2, background:"#FAFAF8", padding:"8px 4px", fontSize:12,
               color:C.g600, fontFamily:SANS, fontWeight:700, borderBottom:`1px solid ${C.latte}`, textAlign:"center" };
  return (
    <div className="cafe-grid-wrap" style={{margin:"0 12px",border:`1px solid ${C.latte}`,borderRadius:16,overflow:"auto",
      maxHeight:"calc(100vh - 250px)",minHeight:180,background:"#fff",WebkitOverflowScrolling:"touch"}}>
      <table style={{borderCollapse:"separate",borderSpacing:0,minWidth:"100%"}}>
        <thead>
          <tr>
            <th style={{...th,left:0,zIndex:4,minWidth:104,textAlign:"left",paddingLeft:12}}>日付</th>
            {staff.map((s, i) => (
              <th key={s.id} style={{...th,minWidth:80}}>
                <div style={{display:"flex",justifyContent:"center"}}><Avatar name={s.name} idx={i} size={24}/></div>
                <div style={{marginTop:3,whiteSpace:"nowrap"}}>{short(s.name)}</div>
              </th>
            ))}
            <th style={{...th,minWidth:52}}>人数</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr><td colSpan={staff.length + 2} style={{padding:"32px 12px",textAlign:"center",color:C.g400,fontSize:13,fontFamily:SANS,lineHeight:1.7}}>
              表示する日がありません。<br/>上の切り替えで「全日」を選ぶと、希望のない日も表示されます。
            </td></tr>
          )}
          {rows.map(({ d, dateStr, dow }) => {
            const hasNight = !!nightDays[dateStr];
            const sessions = hasNight ? ["day", "night"] : ["day"];
            const wishes = { day:getWishes(dateStr,"day"), night:hasNight ? getWishes(dateStr,"night") : [] };
            const pend   = { day:getPending(dateStr,"day"), night:getPending(dateStr,"night") };
            const conf   = { day:getConfirmed(dateStr,"day"), night:getConfirmed(dateStr,"night") };
            const isConf = conf.day.length > 0 || (hasNight && conf.night.length > 0);
            const hasWish = wishes.day.length > 0 || wishes.night.length > 0;
            const nSel = pend.day.length + (hasNight ? pend.night.length : 0);
            const nConf = conf.day.length + (hasNight ? conf.night.length : 0);
            const canCheck = !isConf && hasWish;
            const on = !!checked[dateStr];
            const bg = isConf ? "#F3F8F5" : on ? "#FBF6EE" : "#fff";
            const dcol = dayColor(dateStr);
            const td = { padding:"6px 4px",borderBottom:`1px solid ${C.g100}`,background:bg,verticalAlign:"middle",textAlign:"center" };
            return (
              <tr key={dateStr}>
                <td style={{...td,position:"sticky",left:0,zIndex:1,textAlign:"left",paddingLeft:10,
                  borderRight:`1px solid ${C.g100}`,minWidth:104}}>
                  <div style={{display:"flex",alignItems:"center",gap:8}}>
                    {canCheck
                      ? <button aria-label={`${fmtDs(dateStr)}を選択`} aria-pressed={on} onClick={()=>setChecked(prev=>({...prev,[dateStr]:!prev[dateStr]}))}
                          style={{width:22,height:22,borderRadius:7,flexShrink:0,cursor:"pointer",padding:0,
                            border:`2px solid ${on?C.espresso:C.g300}`,background:on?C.espresso:"#fff",color:"#fff",
                            display:"flex",alignItems:"center",justifyContent:"center"}}>{on && <Icon name="check" size={14} stroke={3}/>}</button>
                      : <span style={{width:22,flexShrink:0,display:"flex",justifyContent:"center",color:C.green}}>{isConf && <Icon name="checkCircle" size={18}/>}</span>}
                    <div>
                      <div style={{fontFamily:SANS,fontSize:14,fontWeight:700,color:dcol,whiteSpace:"nowrap",fontVariantNumeric:"tabular-nums"}}>
                        {parseInt(dateStr.slice(5,7))}/{d}<span style={{fontSize:12,fontWeight:500,marginLeft:2}}>{jpW(dow)}</span>
                        {holidayName(dateStr) && <span title={holidayName(dateStr)} style={{fontSize:11,fontWeight:700,marginLeft:3}}>祝</span>}
                        {askFn && askFn(dateStr) && <span title="スタッフに希望をお願いしている日" style={{fontSize:10,fontWeight:800,marginLeft:4,color:"#fff",background:C.caramel,borderRadius:4,padding:"0 4px"}}>お願い</span>}

                      </div>
                      {isConf
                        ? <button onClick={()=>onReedit(dateStr)} aria-label={`${fmtDs(dateStr)}の確定を取り消して編集`}
                            style={{fontSize:11,color:C.green,background:"none",border:"none",padding:"2px 0",cursor:"pointer",fontFamily:SANS,fontWeight:700,whiteSpace:"nowrap"}}>
                            <span style={{display:"inline-flex",alignItems:"center",gap:2}}>確定済<Icon name="edit" size={11}/></span></button>
                        : nSel>0
                          ? <button onClick={()=>onConfirmDay(dateStr)} aria-label={`${fmtDs(dateStr)}を確定`}
                              style={{marginTop:2,fontSize:12,fontWeight:700,border:"none",borderRadius:999,padding:"4px 10px",
                                background:C.green,color:"#fff",cursor:"pointer",fontFamily:SANS,whiteSpace:"nowrap"}}>確定する</button>
                          : <div style={{fontSize:12,color:C.g400,fontFamily:SANS}}>{hasWish?"未選択":"希望なし"}</div>}
                      {staffing && (() => { const ents = isConf ? [...conf.day.map(e=>({sess:"day",e})), ...(hasNight?conf.night:[]).map(e=>({sess:"night",e}))]
                          : [...pend.day.map(e=>({sess:"day",e})), ...(hasNight?pend.night:[]).map(e=>({sess:"night",e}))];
                        if (!ents.length) return null;
                        return <div style={{width:96}}><CoverStrip staffing={staffing} ds={dateStr} entries={ents} height={7} label={`${fmtDs(dateStr)}の時間帯ごとの人数。赤は足りない時間`}/></div>; })()}
                      {onAdminDay && (() => { const k = adminDayKind(adminOff && adminOff[dateStr]); return (
                        <button onClick={()=>onAdminDay(dateStr)} aria-label={`${fmtDs(dateStr)}の自分の予定：${k==="off"?"休み":k==="bo"?"バックオフィス":"なし"}`}
                          style={{display:"block",marginTop:3,minHeight:24,padding:"0 7px",borderRadius:6,cursor:"pointer",fontFamily:SANS,fontSize:11,fontWeight:800,whiteSpace:"nowrap",
                            border:`1px ${k?"solid":"dashed"} ${k==="off"?C.espresso:k==="bo"?C.blue:C.g300}`,background:k==="off"?C.espresso:k==="bo"?C.blue:"#fff",color:k?"#fff":C.espresso}}>
                          {k==="off"?"自分：休み":k==="bo"?"自分：BO":"自分の予定"}</button>); })()}
                    </div>
                  </div>
                </td>
                {staff.map(st => (
                  <td key={st.id} style={td}>
                    {sessions.map(sess => {
                      const w   = wishes[sess].find(x => String(x.staffId) === String(st.id));
                      const c   = conf[sess].find(x => String(x.staffId) === String(st.id));
                      const sel = pend[sess].find(x => String(x.staffId) === String(st.id));
                      const night = sess === "night";
                      const base = { display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:1,width:"100%",
                                     minHeight:34,margin:"2px 0",padding:"4px 3px",borderRadius:9,fontSize:12,fontFamily:SANS,
                                     lineHeight:1.2,whiteSpace:"nowrap",fontVariantNumeric:"tabular-nums" };
                      const tag = hasNight && <span style={{fontSize:12,opacity:0.75,fontWeight:600}}>{night?"夜":"昼"}</span>;
                      if (isConf) {
                        return c
                          ? <button key={sess} onClick={()=>onExtend(dateStr,sess,c)} aria-label={`${st.name} ${lab(c)}（確定）タップで時間を変更`}
                              style={{...base,border:`1.5px solid ${c.added?C.blue:C.green}`,background:"#fff",color:c.added?C.blue:C.green,fontWeight:700,cursor:"pointer"}}>{tag}<Lab e={c}/>
                              {(c.added||c.swap) && <span style={{display:"flex",gap:2}}><EntryTags e={c} compact/></span>}</button>
                          : <span key={sess} style={{display:"block",color:C.g300,fontSize:12,margin:"8px 0"}}>–</span>;
                      }
                      if (!w) return <span key={sess} style={{display:"block",color:C.g300,fontSize:12,margin:"8px 0"}}>–</span>;
                      const adjusted = sel && (sel.start !== w.start || sel.end !== w.end);
                      return (
                        <button key={sess} onClick={()=>onCell(dateStr,sess,st,w,sel)}
                          aria-label={`${st.name} 希望${lab(w)}${w.note?`（${w.note}）`:""}${sel?`、${lab(sel)}で採用中（タップで時間調整）`:"（タップで採用）"}`}
                          style={{...base,cursor:"pointer",fontWeight:sel?700:600,
                            border:sel?`1.5px solid ${night?C.night:C.espresso}`:`1.5px ${w.submitted?"solid":"dashed"} ${C.g300}`,
                            background:sel?(night?C.night:C.espresso):"#fff",color:sel?"#fff":w.submitted?C.espresso:C.g400}}>
                          {tag}
                          <Lab e={sel || w}/>
                          {adjusted && <span style={{fontSize:12,opacity:0.75,fontWeight:500}}>希望 {lab(w)}</span>}
                          {!sel && !w.submitted && <span style={{fontSize:12,fontWeight:500}}>未提出</span>}
                          {w.note && <span title={w.note} style={{fontSize:10,fontWeight:800,color:sel?"#fff":C.espresso,background:sel?"rgba(255,255,255,0.2)":"#FFF6D9",borderLeft:`3px solid ${C.caramel}`,borderRadius:3,padding:"0 4px",maxWidth:72,overflow:"hidden",textOverflow:"ellipsis"}}>{w.note}</span>}
                        </button>
                      );
                    })}
                  </td>
                ))}
                {(() => { const need = needFn ? needFn(dateStr,"day") + (hasNight ? needFn(dateStr,"night") : 0) : 0;
                  const n = isConf ? nConf : nSel;
                  const ents = isConf ? [...conf.day.map(e=>({sess:"day",e})), ...(hasNight?conf.night:[]).map(e=>({sess:"night",e}))] : [...pend.day.map(e=>({sess:"day",e})), ...(hasNight?pend.night:[]).map(e=>({sess:"night",e}))];
                  const gapN = staffing && n > 0 ? hourGaps(staffing, dateStr, ents).length : 0;
                  const short = (need > 0 && n < need) || gapN > 0;
                  return (
                <td style={{...td,fontFamily:SANS,color:short?C.red:isConf?C.green:C.espresso,fontWeight:700,background:short?C.redBg:td.background,padding:onNeed?2:td.padding}}>
                  {(() => { const body = <>
                    <div style={{fontSize:15,fontVariantNumeric:"tabular-nums"}}>{n || "–"}</div>
                    <div style={{fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>{need===0?"休み":n<need?`必要${need}`:gapN?"時間不足":`/${need}`}</div></>;
                    return onNeed
                      ? <button onClick={()=>onNeed(dateStr)} aria-label={`${fmtDs(dateStr)}の必要人数（${need}人）を変える`}
                          style={{width:"100%",minHeight:44,border:`1px dashed ${short?C.red:C.g300}`,borderRadius:9,background:"transparent",cursor:"pointer",color:"inherit",fontFamily:SANS,padding:"2px 0"}}>{body}</button>
                      : body; })()}
                </td>); })()}
              </tr>
            );
          })}
        </tbody>
        {totals && (
          <tfoot>
            <tr>
              <td style={{position:"sticky",bottom:0,left:0,zIndex:4,background:C.paper,borderTop:`1.5px solid ${C.latte}`,padding:"8px 4px 8px 12px",fontSize:13,fontWeight:800,color:C.espresso,fontFamily:SANS,whiteSpace:"nowrap"}}>
                この月の合計{costFn && <div style={{fontSize:13,fontWeight:800,fontVariantNumeric:"tabular-nums"}}>人件費 約{yen(staff.reduce((a,st)=>a+costFn(st.id, totals[String(st.id)]),0))}</div>}</td>
              {staff.map(st => { const x = totals[String(st.id)] || { days:0, hours:0 }; return (
                <td key={st.id} style={{position:"sticky",bottom:0,zIndex:3,background:C.paper,borderTop:`1.5px solid ${C.latte}`,padding:"6px 2px",textAlign:"center",fontFamily:SANS,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>
                  <div style={{fontSize:14,fontWeight:800}}>{x.days}日</div>
                  <div style={{fontSize:12,fontWeight:700}}>{fmtH(x.hours)}時間</div>
                  {costFn && <div style={{fontSize:12,fontWeight:700}}>{yen(costFn(st.id, x))}</div>}
                </td>); })}
              <td style={{position:"sticky",bottom:0,zIndex:3,background:C.paper,borderTop:`1.5px solid ${C.latte}`}}/>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

// 採用時間の調整シート（希望の範囲内で開始・終了を変える）
function AdoptSheet({ edit, onClose, onSave, onRemove }) {
  const [st, setSt] = useState(edit ? edit.start : "");
  const [en, setEn] = useState(edit ? edit.end : "");
  useEffect(() => { if (edit) { setSt(edit.start); setEn(edit.end); } }, [edit && edit.key]);
  if (!edit) return null;
  const { starts, endsFor } = rangeOptions(edit.wish, edit.sess);
  const ends = endsFor(st);
  const endVal = ends.includes(en) ? en : (ends[ends.length - 1] || "");
  const presets = [
    ["希望どおり", edit.wish.start, edit.wish.end],
  ];
  return (
    <Sheet open onClose={onClose} title="採用する時間"
      footer={<>
        {edit.adopted && <Btn variant="outline" onClick={onRemove} style={{flex:1,color:C.red,borderColor:C.redLight}}>採用を外す</Btn>}
        <Btn variant="primary" onClick={()=>onSave(st, endVal)} disabled={!endVal} style={{flex:2}}>{edit.adopted ? "この時間に変更" : "この時間で採用"}</Btn>
      </>}>
      <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:14}}>
        <Avatar name={edit.name} idx={edit.idx} size={40}/>
        <div>
          <div style={{fontSize:16,fontWeight:700,fontFamily:SANS}}>{edit.name}</div>
          <div style={{fontSize:13,color:C.g500,fontFamily:SANS}}>{fmtDs(edit.dateStr)}（{jpW(new Date(edit.dateStr).getDay())}）{edit.sess==="night"?"夜の部":"昼の部"}</div>
        </div>
      </div>
      <div style={{background:C.paper,borderRadius:12,padding:"10px 14px",fontSize:13,fontFamily:SANS,color:C.g600,marginBottom:14}}>
        提出された希望：<b style={{color:C.espresso}}>{edit.wish.start} 〜 {edit.wish.end}</b>
        {edit.wish.note && <div style={{fontSize:14,fontWeight:700,color:C.espresso,marginTop:4,background:"#FFF6D9",borderLeft:`3px solid ${C.caramel}`,borderRadius:4,padding:"3px 8px"}}>ひとこと：{edit.wish.note}</div>}
        <div style={{fontSize:12,color:C.g500,marginTop:2}}>この範囲の中で、実際に入ってもらう時間を選べます。</div>
      </div>
      <div style={{display:"flex",gap:10,alignItems:"flex-end"}}>
        <label style={{flex:1,fontSize:12,color:C.g500,fontFamily:SANS}}>開始
          <select aria-label="開始時間" style={{...selectSt,marginTop:4}} value={st}
            onChange={e=>{ const v=e.target.value; setSt(v); const ne=endsFor(v); if(!ne.includes(en)) setEn(ne[ne.length-1]||""); }}>
            {starts.map(t=><option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <span style={{paddingBottom:13,color:C.g400}}>〜</span>
        <label style={{flex:1,fontSize:12,color:C.g500,fontFamily:SANS}}>終了
          <select aria-label="終了時間" style={{...selectSt,marginTop:4}} value={endVal} onChange={e=>setEn(e.target.value)}>
            {ends.map(t=><option key={t} value={t}>{t}</option>)}
          </select>
        </label>
      </div>
      {(st!==edit.wish.start || endVal!==edit.wish.end) && (
        <button onClick={()=>{ setSt(edit.wish.start); setEn(edit.wish.end); }}
          style={{marginTop:12,fontSize:13,border:"none",background:"none",color:C.caramel,fontWeight:700,cursor:"pointer",padding:0,fontFamily:SANS}}>
          希望どおりの時間に戻す
        </button>
      )}
    </Sheet>
  );
}

function BuilderSession({ label, isNight, wishes, pending, confirmed, isConfirmed, staff, onToggle, onAdjust, borderBottom, dateStr, session, onSOS, onCancelSOS, helpReqs }) {
  return (
    <div style={{background:"#fff",borderBottom:borderBottom?`1px solid ${C.g100}`:"none",padding:"8px 16px 12px"}}>
      <div style={{fontSize:12,fontWeight:700,color:isNight?C.nightAcc:C.amber,fontFamily:SANS,marginBottom:8,display:"flex",alignItems:"center",gap:4}}>
        {label}
        {isConfirmed && <span style={{color:C.green}}> 確定({confirmed.length}名)</span>}
        {!isConfirmed && <span style={{color:C.g400,fontWeight:400}}>（希望{wishes.length}名・選択{pending.length}名）</span>}
      </div>
      {!isConfirmed && wishes.length===0 && <p style={{fontSize:12,color:C.g400,margin:"0 0 6px",fontFamily:SANS}}>希望なし</p>}
      {!isConfirmed && wishes.map((w) => {
        const tc = timeColor(w.start||"");
        const si = staff.findIndex(s=>s.id===w.staffId);
        const selected = pending.find(x=>x.staffId===w.staffId);
        return (
          <div key={w.staffId} style={{display:"flex",alignItems:"stretch",gap:6,marginBottom:6}}>
          <button onClick={()=>onToggle(w.staffId,w)} aria-pressed={!!selected} style={{
            display:"flex",alignItems:"center",gap:10,flex:1,minWidth:0,minHeight:52,padding:"8px 10px",
            borderRadius:12,cursor:"pointer",textAlign:"left",fontFamily:SANS,
            background:selected?(isNight?`${C.nightAcc}12`:C.paper):"#fff",
            border:`1.5px solid ${selected?(isNight?C.nightAcc:C.espresso):C.g200}`,
          }}>
            <Avatar name={w.name} idx={si} size={30}/>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontWeight:700,fontSize:14,color:C.espresso}}>{w.name}</div>
              <div style={{fontSize:12,color:C.g500,marginTop:1,fontVariantNumeric:"tabular-nums"}}>
                {selected && (selected.start!==w.start || selected.end!==w.end)
                  ? <><b style={{color:C.espresso}}>{shiftLabel(selected)}</b>（希望 {shiftLabel(w)}）</>
                  : <>希望 {shiftLabel(w)}</>}
              </div>
            </div>
            <div style={{width:22,height:22,borderRadius:"50%",
              background:selected?(isNight?C.nightAcc:C.espresso):"#fff",border:selected?"none":`2px solid ${C.g300}`,boxSizing:"border-box",
              display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
              {selected && <Icon name="check" size={13} color="#fff" stroke={3}/>}
            </div>
          </button>
          {selected && onAdjust && (
            <button onClick={()=>onAdjust(w,selected)} aria-label={`${w.name}の採用時間を調整`}
              style={{width:56,flexShrink:0,borderRadius:12,border:`1px solid ${C.g200}`,background:"#fff",cursor:"pointer",
                display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:2,color:C.mocha,fontFamily:SANS,fontSize:12,fontWeight:700}}>
              <Icon name="clock" size={17}/>時間
            </button>
          )}
          </div>
        );
      })}
      {isConfirmed && confirmed.map((c,i) => {
        const tc = timeColor(c.start||"");
        const si = staff.findIndex(s=>s.id===c.staffId);
        return (
          <div key={c.staffId} style={{display:"flex",alignItems:"center",gap:8,padding:"6px 4px",
            borderBottom:i<confirmed.length-1?`1px solid ${C.g100}`:"none"}}>
            <Avatar name={c.name} idx={si} size={26}/>
            <span style={{fontWeight:600,fontSize:13,color:C.espresso,fontFamily:SANS,flex:1}}>{c.name}</span>
            <span style={{fontSize:12,borderRadius:4,padding:"1px 7px",
              background:isNight?"#1A1F3A":tc.bg,color:isNight?"#A5B4FC":tc.color,
              border:`1px solid ${tc.color}60`,fontFamily:SANS}}>{shiftLabel(c)}</span>
          </div>
        );
      })}
      {/* SOS buttons — toggle: send / cancel */}
      {!isConfirmed && onSOS && wishes.length < 2 && (
        <div style={{display:"flex",flexWrap:"wrap",gap:6,marginTop:6}}>
          {staff.filter(s=>!wishes.find(w=>w.staffId===s.id)).map(s=>{
            const sent = (helpReqs||[]).find(h=>String(h.staffId)===String(s.id)&&h.date===dateStr&&h.session===session&&!h.resolved);
            return (
              <div key={s.id} style={{display:"flex",alignItems:"center",gap:3}}>
                <button onClick={()=>sent ? onCancelSOS(s.id,dateStr,session) : onSOS(s.id,dateStr,session)}
                  style={{fontSize:12,fontWeight:600,borderRadius:8,padding:"5px 10px",cursor:"pointer",
                    fontFamily:SANS,border:`1px solid ${sent?"#FCD34D":C.redLight}`,
                    background:sent?"#FEF9C3":C.redBg, color:sent?"#92400E":C.red,
                    transition:"all 0.15s"}}>
                  {sent?`${s.name} 依頼済`:`${s.name}に依頼`}
                </button>
                {sent&&(
                  <span style={{fontSize:12,color:C.g400,fontFamily:SANS}}>← 押すと取消</span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ─── Confirmed View (staff + admin) ─── */
// 時間バー用：OP/CLを時間帯の端として扱う
const SESS_RANGE = { day:[9,21], night:[16,22] };
const asArr = x => Array.isArray(x) ? x : (x && typeof x === "object" ? Object.values(x) : []);
function toHour(v, sess, isEnd) {
  const r = SESS_RANGE[sess];
  if (v === "OP") return r[0];
  if (v === "CL") return r[1];
  const [h, m] = String(v).split(":");
  const x = Number(h) + Number(m || 0) / 60;
  return isNaN(x) ? (isEnd ? r[1] : r[0]) : Math.min(Math.max(x, r[0]), r[1]);
}
// 2人のシフトが重なる時間（なければ null）
function overlapLabel(a, b, sess) {
  const as = toHour(a.start, sess), ae = toHour(a.end, sess, true);
  const bs = toHour(b.start, sess), be = toHour(b.end, sess, true);
  const st = Math.max(as, bs), en = Math.min(ae, be);
  if (en - st <= 0) return null;
  return `${as >= bs ? a.start : b.start}〜${ae <= be ? a.end : b.end}`;
}
function TimeAxis({ sess }) {
  const [lo, hi] = SESS_RANGE[sess];
  const ticks = sess === "day" ? [9, 12, 15, 18, 21] : [16, 18, 20, 22];
  return (
    <div style={{position:"relative",height:13,marginBottom:2}}>
      {ticks.map((t, i) => <span key={t} style={{position:"absolute",left:`${((t-lo)/(hi-lo))*100}%`,whiteSpace:"nowrap",
        transform:i===0?"translateX(0)":i===ticks.length-1?"translateX(-100%)":"translateX(-50%)",
        fontSize:12,color:C.g400,fontFamily:SANS}}>{t}時</span>)}
    </div>
  );
}
function TimeBar({ e, sess, color }) {
  const [lo, hi] = SESS_RANGE[sess];
  const st = toHour(e.start, sess), en = toHour(e.end, sess, true);
  const left = ((st - lo) / (hi - lo)) * 100, w = Math.max(((en - st) / (hi - lo)) * 100, 3);
  return (
    <div style={{position:"relative",height:7,borderRadius:4,background:C.g100,marginTop:6}}>
      <div style={{position:"absolute",left:`${left}%`,width:`${w}%`,top:0,bottom:0,borderRadius:4,background:color}}/>
    </div>
  );
}

function ConfirmedView({ ctx, staffView, userId }) {
  const { confirmed, nightDays, staff, year, month, monthKey, prevM, nextM } = ctx;
  const mConf = confirmed[monthKey] || {};
  // 表示：スタッフ＝自分／全員の日／一覧表、管理者＝日ごと／一覧表
  const [view, setView] = useState("period");
  const onlyMine = view === "mine";
  const [confEdit, setConfEdit] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const days = daysIn(year, month);
  const daysArr = []; for (let d = 1; d <= days; d++) daysArr.push({ d, dateStr: mkDs(year, month, d) });

  const dayList   = ds => asArr(mConf[ds] && mConf[ds].day);
  const nightList = ds => nightDays[ds] ? asArr(mConf[ds] && mConf[ds].night) : [];
  const isMine = (ds) => staffView && [...dayList(ds), ...nightList(ds)].some(x => String(x.staffId) === String(userId));
  const confDates = daysArr.filter(({ dateStr }) => dayList(dateStr).length + nightList(dateStr).length > 0);
  const myDates   = confDates.filter(({ dateStr }) => isMine(dateStr));
  const shown     = (staffView && onlyMine) ? myDates : confDates;
  const myMonth = staffView ? (totalsFor(confDates.map(x=>x.dateStr), ds => confEntriesOf(ctx, ds))[String(userId)] || { days:0, hours:0 }) : null;
  const isPeriod = view === "period";

  // 今日のメンバー（表示月に関係なく、本日の確定を見る）
  const tStr = todayStr();
  const tConf = (confirmed[tStr.slice(0, 7)] || {})[tStr] || {};
  const tDay = asArr(tConf.day), tNight = nightDays[tStr] ? asArr(tConf.night) : [];
  const chipFor = (e, sess) => {
    const me = staffView && String(e.staffId) === String(userId);
    return (
      <span key={sess + e.staffId} style={{display:"inline-flex",alignItems:"center",gap:4,margin:"2px 4px 2px 0",padding:"3px 8px",
        borderRadius:10,fontSize:12,fontFamily:SANS,fontWeight:me?800:600,
        background:me?C.caramel:"#fff",color:me?"#fff":C.espresso,border:`1px solid ${me?C.caramel:C.latte}`}}>
        {e.name.split(" ")[0]}<span style={{fontWeight:500,opacity:0.85}}>{e.start}-{e.end}</span>
      </span>
    );
  };

  return (
    <div style={{paddingBottom:40}}>
      {!isPeriod && <MonthNav year={year} month={month} onPrev={prevM} onNext={nextM}/>}
      {isPeriod && <div style={{height:12}}/>}

      {/* 今日のメンバー */}
      {!isPeriod && (tDay.length + tNight.length) > 0 && (
        <div style={{margin:"0 16px 10px",padding:"12px 14px",borderRadius:14,background:"#FFF8EB",border:`1.5px solid ${C.caramel}`}}>
          <div style={{fontWeight:700,color:C.mocha,fontSize:13,fontFamily:SANS,marginBottom:6}}>
            今日（{fmtDs(tStr)}）のメンバー
          </div>
          {tDay.length > 0 && <div style={{marginBottom:4}}>
            <span style={{fontSize:12,color:C.amber,fontWeight:700,fontFamily:SANS,marginRight:6}}>昼</span>{tDay.map(e => chipFor(e, "d"))}</div>}
          {tNight.length > 0 && <div>
            <span style={{fontSize:12,color:C.nightAcc,fontWeight:700,fontFamily:SANS,marginRight:6}}>夜</span>{tNight.map(e => chipFor(e, "n"))}</div>}
        </div>
      )}

      {/* 見出し */}
      {!isPeriod && <div style={{margin:"0 16px 10px",padding:"10px 16px",borderRadius:12,
        background:`${C.greenBg}`,
        border:`1px solid ${C.greenLight}`,display:"flex",alignItems:"center",gap:8}}>
        <Icon name="checkCircle" size={22} color={C.green}/>
        <div style={{flex:1}}>
          <div style={{fontWeight:700,color:C.green,fontFamily:SANS,fontSize:14}}>確定シフト</div>
          <div style={{fontSize:12,color:C.green,fontFamily:SANS,marginTop:1,opacity:0.85}}>
            {staffView ? "同じ時間帯に入る人と、重なる時間が分かります" : "日ごとの確定メンバーと時間帯です"}
          </div>
        </div>
        <div style={{textAlign:"right"}}>
          <div style={{fontFamily:SERIF,fontSize:18,color:C.green,fontWeight:700,lineHeight:1.1}}>
            {staffView ? myDates.length : confDates.length}日</div>
          <div style={{fontSize:12,color:C.green,fontFamily:SANS}}>{staffView ? `あなたの出勤・${fmtH(myMonth.hours)}時間` : "確定済み"}</div>
        </div>
      </div>}

      {/* 表示の切り替え */}
      <div style={{padding:"0 16px 10px",display:"flex",gap:8,alignItems:"center"}}>
        <div style={{flex:1}}>
          <Segmented value={view} onChange={setView}
            options={staffView ? [["period","見通し"],["mine",`自分（${myDates.length}）`],["all","全員"],["table","一覧表"]] : [["period","見通し"],["table","一覧表"],["all","日ごと"]]}/>
        </div>
        {!staffView && <Btn variant="outline" onClick={()=>setAddOpen(true)} style={{minHeight:40,fontSize:14,flexShrink:0,gap:4}}><Icon name="plus" size={16}/>追加</Btn>}
      </div>
      {!staffView && <>
        <AddShiftSheet open={addOpen} ctx={ctx} defaultDate={mkDs(year,month,1)} onClose={()=>setAddOpen(false)}/>
        <ConfirmedEditSheet edit={confEdit} ctx={ctx} onClose={()=>setConfEdit(null)}/>
      </>}
      {isPeriod && (
        <PeriodView ctx={ctx} staffView={staffView} userId={userId} storeKey={staffView ? "staffConf" : "adminConf"}
          onEdit={staffView ? null : (ds, sess, entry)=>setConfEdit({ds,sess,entry})}/>
      )}
      {view === "table" && (
        <ConfirmedTable ctx={ctx} staffView={staffView} userId={userId} dates={confDates.map(x=>x.dateStr)}
          onCell={staffView ? null : (ds, sess, entry)=>setConfEdit({ds,sess,entry})}/>
      )}

      {!isPeriod && view !== "table" && shown.length === 0 && (
        <div style={{padding:"40px 16px",textAlign:"center"}}>
          <div style={{width:64,height:64,borderRadius:20,background:C.paper,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 12px"}}><Icon name="inbox" size={30} color={C.g400}/></div>
          <div style={{fontFamily:SANS,fontSize:17,fontWeight:700,color:C.espresso,marginBottom:6}}>
            {confDates.length === 0 ? "確定したシフトはまだありません" : "この月のあなたの出勤はありません"}</div>
          <div style={{fontSize:13,color:C.g400,fontFamily:SANS}}>
            {confDates.length === 0
              ? (staffView ? "管理者がシフトを確定するまでお待ちください" : "シフト作成タブで確定してください")
              : "「全員の日」や「一覧表」で他の人のシフトを見られます"}
          </div>
        </div>
      )}

      {!isPeriod && view !== "table" && shown.map(({ d, dateStr }) => {
        const dow = (firstOf(year, month) + d - 1) % 7;
        const dayConf = dayList(dateStr), nightConf = nightList(dateStr);
        const mine = isMine(dateStr);
        return (
          <div key={dateStr} style={{margin:"0 16px 10px",borderRadius:16,overflow:"hidden",background:"#fff",
            border:`1px solid ${mine?C.caramel:C.g200}`,boxShadow:mine?`inset 3px 0 0 ${C.caramel}`:"none"}}>
            <div style={{padding:"12px 16px 4px",display:"flex",alignItems:"baseline",gap:6}}>
              <span style={{fontFamily:SANS,fontSize:17,fontWeight:800,color:dow===0?C.red:dow===6?C.nightAcc:C.espresso,fontVariantNumeric:"tabular-nums"}}>{fmtDs(dateStr)}</span>
              <span style={{fontSize:13,color:C.g500,fontFamily:SANS}}>{jpW(dow)}曜日</span>
              {mine && <span style={{marginLeft:"auto",fontSize:12,color:C.caramel,background:C.amberBg,borderRadius:999,padding:"3px 10px",fontFamily:SANS,fontWeight:700}}>あなたの出勤日</span>}
            </div>
            {dayConf.length > 0 && (
              <ConfirmedSession label="昼の部" entries={dayConf} staff={staff} sess="day"
                myId={userId} staffView={staffView} borderBottom={nightConf.length > 0}
                onEdit={staffView ? null : e=>setConfEdit({ds:dateStr,sess:"day",entry:e})}/>
            )}
            {nightConf.length > 0 && (
              <ConfirmedSession label="夜の部" entries={nightConf} staff={staff} sess="night"
                myId={userId} staffView={staffView} isNight borderBottom={false}
                onEdit={staffView ? null : e=>setConfEdit({ds:dateStr,sess:"night",entry:e})}/>
            )}
          </div>
        );
      })}
      <div style={{height:12}}/>
      <CalendarLink staffId={staffView ? userId : "0"} forAll={!staffView}/>
    </div>
  );
}

function ConfirmedSession({ label, entries, staff, sess, myId, staffView, isNight, borderBottom, onEdit }) {
  const me = staffView ? entries.find(x => String(x.staffId) === String(myId)) : null;
  // 自分を先頭、あとは開始が早い順
  const sorted = [...entries].sort((a, b) => {
    const am = me && a === me ? -1 : 0, bm = me && b === me ? -1 : 0;
    return (am - bm) || (toHour(a.start, sess) - toHour(b.start, sess));
  });
  return (
    <div style={{background:isNight?"#F8F9FF":"#fff",borderBottom:borderBottom?`1px solid ${C.latte}`:"none",padding:"12px 16px"}}>
      <div style={{display:"flex",alignItems:"center",marginBottom:4}}>
        <div style={{fontSize:12,fontWeight:700,color:isNight?C.nightAcc:C.amber,fontFamily:SANS,flex:1,display:"flex",alignItems:"center",gap:5}}>
          <Icon name={isNight?"moon":"sun"} size={14}/>{label}</div>
        <div style={{fontSize:12,color:C.g400,fontFamily:SANS}}>
          {me ? (entries.length > 1 ? `あなた＋${entries.length - 1}名` : "あなた1人") : `${entries.length}名`}
        </div>
      </div>
      <TimeAxis sess={sess}/>
      {sorted.map((e, i) => {
        const tc = timeColor(e.start || "");
        const si = staff.findIndex(s => String(s.id) === String(e.staffId));
        const isMe = me && e === me;
        const ov = me && !isMe ? overlapLabel(me, e, sess) : null;
        return (
          <div key={e.staffId} style={{padding:"8px 0",borderBottom:i < sorted.length - 1 ? `1px solid ${C.g100}` : "none"}}>
            <div style={{display:"flex",alignItems:"center",gap:8}}>
              <Avatar name={e.name} idx={si} size={28}/>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontWeight:isMe?800:600,fontSize:14,color:isMe?C.caramel:C.espresso,fontFamily:SANS}}>
                  {e.name}{isMe && "（あなた）"}
                </div>
                {(e.added || e.swap || e.edited) && <div style={{display:"flex",gap:4,flexWrap:"wrap",marginTop:3}}><EntryTags e={e}/></div>}
              </div>
              <span style={{fontSize:12,borderRadius:6,padding:"2px 8px",fontFamily:SANS,fontWeight:700,
                background:isNight?"#1A1F3A":tc.bg,color:isNight?"#A5B4FC":tc.color,border:`1px solid ${tc.color}60`}}>{shiftLabel(e)}</span>
              {onEdit && <button onClick={()=>onEdit(e)} aria-label={`${e.name}のシフトを変更`}
                style={{minWidth:44,minHeight:36,border:`1px solid ${C.g200}`,borderRadius:10,background:"#fff",color:C.mocha,cursor:"pointer",
                  display:"flex",alignItems:"center",justifyContent:"center",gap:3,fontSize:12,fontWeight:700,fontFamily:SANS}}><Icon name="edit" size={15}/>変更</button>}
            </div>
            <TimeBar e={e} sess={sess} color={isMe ? C.caramel : isNight ? C.nightAcc : C.mocha}/>
            {me && !isMe && (
              <div style={{fontSize:12,fontFamily:SANS,marginTop:4,color:ov?C.green:C.g400,fontWeight:ov?700:400}}>
                {ov ? `あなたと重なる時間：${ov}` : "あなたとは時間が重なりません"}
              </div>
            )}
          </div>
        );
      })}
      {me && entries.length === 1 && (
        <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginTop:6}}>この時間帯は、あなた1人のシフトです。</div>
      )}
    </div>
  );
}

/* ─── Night Settings ─── */
function NightSettings({ ctx }) {
  const { nightDays, setNightDays, year, month, monthKey, prevM, nextM } = ctx;
  function toggle(ds) { setNightDays(prev=>{if(prev[ds]){const n={...prev};delete n[ds];return n;}return{...prev,[ds]:true};}); }
  const days=daysIn(year,month), firstDay=firstOf(year,month);
  const cells=[]; for(let i=0;i<firstDay;i++)cells.push(null);
  for(let d=1;d<=days;d++)cells.push({d,dateStr:mkDs(year,month,d)});
  return (
    <div style={{paddingBottom:32}}>
      <MonthNav year={year} month={month} onPrev={prevM} onNext={nextM}/>
      <div style={{padding:"0 16px 12px"}}>
        <div style={{background:`${C.night}`,borderRadius:14,padding:"14px 16px",marginBottom:14}}>
          <p style={{margin:0,color:"rgba(255,255,255,0.8)",fontSize:13,fontFamily:SANS}}>夜の部を開放する日をタップしてください</p>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:3}}>
          {["日","月","火","水","木","金","土"].map(w=>(
            <div key={w} style={{textAlign:"center",fontSize:12,fontWeight:600,paddingBottom:4,fontFamily:SANS,
              color:w==="日"?C.red:w==="土"?C.nightAcc:C.g400}}>{w}</div>
          ))}
          {cells.map((cell,i)=>{
            if(!cell) return <div key={`e${i}`}/>;
            const{d,dateStr}=cell; const on=!!nightDays[dateStr]; const dow=(firstDay+d-1)%7;
            return(
              <button key={dateStr} onClick={()=>toggle(dateStr)} style={{
                width:"100%",aspectRatio:"1",borderRadius:8,display:"flex",flexDirection:"column",
                alignItems:"center",justifyContent:"center",cursor:"pointer",fontFamily:SANS,
                border:on?`2px solid ${C.nightAcc}`:"1px solid #DDE2F5",
                background:on?`${C.night}`:"#fff",
                color:on?"#fff":dow===0?C.red:dow===6?C.nightAcc:C.espresso,
              }}>
                <span style={{fontSize:12,fontWeight:on?700:400}}>{d}</span>
                {on&&<Icon name="moon" size={14} color={C.nightAcc}/>}
              </button>
            );
          })}
        </div>
      </div>
      <div style={{padding:"0 16px"}}>
        <SectionLabel>開放中の日</SectionLabel>
        {Object.keys(nightDays).filter(k=>k.startsWith(monthKey)).length===0
          ? <EmptyMsg>今月は夜の部の開放日がありません</EmptyMsg>
          : Object.keys(nightDays).filter(k=>k.startsWith(monthKey)).sort().map(k=>(
            <div key={k} style={{background:"#fff",borderRadius:12,padding:"11px 14px",marginBottom:8,
              display:"flex",alignItems:"center",gap:10,border:`1px solid ${C.latte}`}}>
              <Icon name="moon" size={20} color={C.nightAcc}/>
              <div style={{flex:1,fontFamily:SANS}}>
                <div style={{fontWeight:700,color:C.espresso}}>{fmtDs(k)}（{jpW(new Date(k).getDay())}）</div>
                <div style={{fontSize:12,color:C.nightAcc}}>夜の部 開放中</div>
              </div>
              <Btn variant="outline" onClick={()=>toggle(k)} style={{fontSize:12,padding:"4px 10px",color:C.red,borderColor:C.redLight}}>解除</Btn>
            </div>
          ))
        }
      </div>
    </div>
  );
}

/* ─── Deadline & Extension ─── */
function DeadlineSettings({ ctx }) {
  const { deadlines, setDeadlines, extensions, setExtensions, staff, shifts, monthKey, year, month, prevM, nextM } = ctx;
  const deadline = deadlines[monthKey]||"";
  const [input, setInput] = useState(deadline);
  useEffect(()=>setInput(deadlines[monthKey]||""),[monthKey]);
  function save() { if(!input) return; setDeadlines(prev=>({...prev,[monthKey]:input})); }
  function clear() { setDeadlines(prev=>{const c={...prev};delete c[monthKey];return c;}); setInput(""); }
  const eff = deadlineOf(deadlines, monthKey);
  const pastDeadline = eff && todayStr() > eff;
  const rule = Number(deadlines._rule) || 0;
  const [extSheet, setExtSheet] = useState(null);
  const setRule = v => setDeadlines(prev => { const c = { ...prev }; if (!v) delete c._rule; else c._rule = v; return c; });
  const unsub = staff.filter(s=>!Object.values(shifts[monthKey]?.[String(s.id)]||{}).some(v=>v._submitted));
  return (
    <div style={{padding:"0 16px 32px"}}>
      <MonthNav year={year} month={month} onPrev={prevM} onNext={nextM}/>
      <SectionLabel>毎月の締め切り</SectionLabel>
      <div style={{background:"#fff",borderRadius:14,padding:"16px",marginBottom:16,border:`1px solid ${C.latte}`}}>
        <label style={{display:"block",fontSize:14,fontWeight:700,color:C.espresso,fontFamily:SANS}}>希望の締め切り（日付を決めていない月に使います）
          <select aria-label="毎月の締め切り" value={rule} onChange={e=>setRule(Number(e.target.value))} style={{...selectSt,marginTop:6}}>
            <option value={0}>決めない</option>
            {Array.from({length:28},(_,i)=>i+1).map(n=><option key={n} value={n}>前の月の{n}日</option>)}
          </select></label>
        <div style={{fontSize:13,color:C.espresso,marginTop:8,lineHeight:1.6}}>締め切りを過ぎると、スタッフは希望の追加・修正ができなくなります（延長を許可した人を除く）。締め切りの日までは、提出後も修正できます。</div>
      </div>
      <SectionLabel>提出期限の設定</SectionLabel>
      <div style={{background:"#fff",borderRadius:14,padding:"16px",marginBottom:16,border:`1px solid ${C.latte}`}}>
        <div style={{fontSize:13,color:C.g500,fontFamily:SANS,marginBottom:8}}>{year}年{month+1}月のシフト提出期限</div>
        <div style={{display:"flex",gap:8,marginBottom:10}}>
          <input type="date" value={input} onChange={e=>setInput(e.target.value)} style={{...inputSt,flex:1}}/>
          <Btn variant="primary" onClick={save}>設定</Btn>
          {deadline&&<Btn variant="outline" onClick={clear} style={{color:C.red,borderColor:C.redLight}}>解除</Btn>}
        </div>
        {eff&&(
          <div style={{fontSize:13,fontWeight:700,fontFamily:SANS,color:pastDeadline?C.red:C.green,
            padding:"8px 12px",borderRadius:8,background:pastDeadline?C.redBg:C.greenBg}}>
            {pastDeadline?"締め切りを過ぎました（"+fmtDs(eff)+"）":"この月の締め切り："+fmtDs(eff)}{!deadline?"（毎月の締め切り）":""}
          </div>
        )}
      </div>
      <SectionLabel right={<button onClick={()=>setExtSheet("pick")} style={{display:"flex",alignItems:"center",gap:4,minHeight:36,border:"none",background:"none",color:C.mocha,fontWeight:700,fontSize:14,cursor:"pointer",fontFamily:SANS}}><Icon name="plus" size={16}/>延長する人を選ぶ</button>}>締め切りの延長</SectionLabel>
      <div style={{fontSize:13,color:C.espresso,lineHeight:1.6,margin:"0 4px 8px"}}>延長した人だけ、決めた日まで提出・修正できます。お願いがなくても、管理者から延長できます。</div>
      {staff.map(s=>{
        const si=ctx.staff.findIndex(x=>x.id===s.id);
        const ex=extOf(extensions, monthKey, s.id);
        const sub=!unsub.some(u=>u.id===s.id);
        return(
          <div key={s.id} style={{background:"#fff",borderRadius:12,padding:"12px 14px",marginBottom:8,display:"flex",alignItems:"center",gap:10,border:`1px solid ${ex.requested?C.amber:C.latte}`,flexWrap:"wrap"}}>
            <Avatar name={s.name} idx={si} size={34}/>
            <div style={{flex:1,minWidth:120}}>
              <div style={{fontWeight:700,fontFamily:SANS,color:C.espresso,fontSize:15}}>{s.name}</div>
              <div style={{fontSize:13,fontWeight:700,fontFamily:SANS,color:ex.active?C.amber:ex.requested?C.red:sub?C.green:C.espresso}}>
                {ex.active ? (ex.until ? `${md(ex.until)}まで延長中` : "延長中") : ex.requested ? `延長のお願いあり${ex.note?`：${ex.note}`:""}` : sub ? "提出済み" : "未提出"}</div>
            </div>
            <Btn variant="outline" onClick={()=>setExtSheet(String(s.id))} style={{fontSize:13,minHeight:38,padding:"4px 12px",color:C.amber,borderColor:C.amberLight}}>{ex.active?"日付を変える":"延長する"}</Btn>
            {ex.active && <Btn variant="outline" onClick={()=>revokeExtension(ctx, monthKey, s.id)} style={{fontSize:13,minHeight:38,padding:"4px 12px",color:C.red,borderColor:C.redLight}}>取り消す</Btn>}
          </div>
        );
      })}
      {extSheet && <ExtendSheet ctx={ctx} mk={monthKey} staffId={extSheet==="pick"?null:extSheet} onClose={()=>setExtSheet(null)}/>}
    </div>
  );
}

/* ─── Sub Accept Modal ─── */
function SubAcceptModal({ sr, user, ctx, onCancel, onConfirm }) {
  return (
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.6)",zIndex:9999,
      display:"flex",alignItems:"center",justifyContent:"center",padding:24}}>
      <div style={{background:"#fff",borderRadius:24,padding:"32px 24px",width:"100%",maxWidth:400,
        boxShadow:"0 24px 80px rgba(0,0,0,0.4)",textAlign:"center"}}>
        <div style={{width:64,height:64,borderRadius:20,background:C.paper,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 12px"}}><Icon name="users" size={30} color={C.green}/></div>
        <div style={{fontFamily:SERIF,fontSize:22,color:C.espresso,marginBottom:8}}>
          代理を引き受けますか？
        </div>
        <div style={{background:C.paper,borderRadius:14,padding:"16px",marginBottom:16}}>
          <div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginBottom:6}}>シフト詳細</div>
          <div style={{fontWeight:700,fontSize:17,color:C.espresso,fontFamily:SANS}}>
            {fmtDs(sr.dateStr)}（{sr.session==="night"?"夜の部":"昼の部"}）
          </div>
          <div style={{fontSize:15,color:C.mocha,fontFamily:SANS,marginTop:4,fontWeight:600}}>
            {sr.part ? `${sr.part.start} 〜 ${sr.part.end}（${sr.origEntry?.start||"OP"}〜${sr.origEntry?.end||"CL"} の一部）` : `${sr.origEntry?.start||"OP"} 〜 ${sr.origEntry?.end||"CL"}`}
          </div>
          <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginTop:6}}>
            欠勤者：{sr.fromName}
          </div>
        </div>
        <div style={{background:"#F0FDF4",borderRadius:12,padding:"10px 14px",marginBottom:20,
          border:`1px solid ${C.greenLight}`,fontSize:13,color:C.green,fontFamily:SANS}}>
          引き受けると管理者に承認を依頼します。承認されると確定シフトに反映されます
        </div>
        <div style={{display:"flex",gap:10}}>
          <button onClick={onCancel}
            style={{flex:1,padding:"13px",borderRadius:12,border:`1px solid ${C.latte}`,
              background:"#fff",color:C.g500,fontSize:14,cursor:"pointer",fontFamily:SANS}}>
            キャンセル
          </button>
          <button onClick={onConfirm}
            style={{flex:2,padding:"13px",borderRadius:12,border:"none",
              background:`${C.espresso}`,
              color:"#fff",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>
            引き受ける
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── Staff: 申請 & 受信 ─── */
function StaffRequestView({ user, ctx, acceptConfirm, setAcceptConfirm, declineConfirm, setDeclineConfirm }) {
  const { confirmed, absences, setAbsences, changeReqs, setChangeReqs,
          extReqs, setExtReqs, subReqs, setSubReqs,
          monthKey, year, month, prevM, nextM, staff, setConfirmed } = ctx;
  const myConfirmed = confirmed[monthKey]||{};

  const [type,       setType]       = useState("sub");   // sub | change | extend
  const [selKey,     setSelKey]     = useState("");
  const [reason,     setReason]     = useState("");
  const [newStart,   setNewStart]   = useState("09:00");
  const [newEnd,     setNewEnd]     = useState("15:00");
  const [counterEnd,     setCounterEnd]     = useState("15:00");
  const [subPart, setSubPart] = useState("all"); const [spSt, setSpSt] = useState("OP"); const [spEn, setSpEn] = useState("CL"); const [subErr, setSubErr] = useState("");
  const [sentInfo,    setSentInfo]    = useState(null); // 送信完了バナー
  const [declineInfo, setDeclineInfo] = useState(null); // 不可したシフトの確認バナー
  // acceptConfirm is lifted to StaffApp — received via props

  // My confirmed shifts
  // 代理申請済み（open/allDeclined/absenceSent）のシフトは除外
  const activeSubDates = new Set(
    (subReqs||[])
      .filter(r=>String(r.fromStaffId)===String(user.id)&&["open","allDeclined","absenceSent","awaiting_admin"].includes(r.status))
      .map(r=>`${r.dateStr}_${r.session}`)
  );
  const myShifts = Object.entries(myConfirmed).flatMap(([dateStr,sessions])=>{
    const rows=[];
    const dow = jpW(new Date(dateStr).getDay());
    const dayE  = sessions.day?.find(e=>String(e.staffId)===String(user.id));
    const nightE= sessions.night?.find(e=>String(e.staffId)===String(user.id));
    if(dayE   && !activeSubDates.has(`${dateStr}_day`))
      rows.push({dateStr,session:"day",
        label:`${fmtDs(dateStr)}（${dow}）昼 ${dayE.start}〜${dayE.end}`});
    if(nightE && !activeSubDates.has(`${dateStr}_night`))
      rows.push({dateStr,session:"night",
        label:`${fmtDs(dateStr)}（${dow}）夜 ${nightE.start}〜${nightE.end}`});
    return rows;
  }).sort((a,b)=>a.dateStr.localeCompare(b.dateStr));

  const selObj = selKey ? JSON.parse(selKey) : null;

  // シフトを選んだら、現在の時間を新開始/新終了の初期値にする
  useEffect(() => {
    if (!selKey) return;
    const o = JSON.parse(selKey);
    const cur = myConfirmed[o.dateStr]?.[o.session]?.find(e => String(e.staffId) === String(user.id));
    if (cur) { setNewStart(cur.start); setNewEnd(cur.end); setSpSt(cur.start); setSpEn(cur.end); }
    setSubPart("all"); setSubErr("");
  }, [selKey]);

  // Incoming extension requests from manager
  const myExtReqs = (extReqs||[]).filter(e=>String(e.staffId)===String(user.id)&&e.status==="pending");
  // Open sub requests from peers (not from me AND not already declined by me)
  const openSubReqs = (subReqs||[]).filter(r=>
    r.status==="open" &&
    String(r.fromStaffId)!==String(user.id) &&
    !(r.decliners||[]).map(String).includes(String(user.id))
  );
  // My own sub requests (to show status)
  const mySubReqs = (subReqs||[]).filter(r=>String(r.fromStaffId)===String(user.id));

  function submitRequest() {
    if(!selKey||!reason.trim()) return;
    const id=Date.now();
    if(type==="sub") {
      if(!selObj) return;
      // Absent: send sub request to ALL other staff (no admin notification)
      const existingConf = myConfirmed[selObj.dateStr]?.[selObj.session]?.find(e=>String(e.staffId)===String(user.id));
      let part = null;
      if (subPart==="part") {
        const sp = splitShift(existingConf||{start:"OP",end:"CL"}, {start:spSt,end:spEn}, selObj.session);
        if (sp.err) { setSubErr(sp.err); return; }
        if (!sp.whole) part = {start:spSt,end:spEn};
      }
      setSubErr("");
      setSubReqs(prev=>[...prev,{id,fromStaffId:user.id,fromName:user.name,...(part?{part}:{}),
        dateStr:selObj.dateStr,session:selObj.session,reason:reason.trim(),
        origEntry:existingConf?{start:existingConf.start,end:existingConf.end}:{start:"OP",end:"CL"},
        status:"open",acceptedBy:null,acceptedByName:null}]);
      // Notify all other staff
      staff.filter(s=>String(s.id)!==String(user.id)).forEach(s=>{
        ctx.pushNotif(String(s.id),"subreq",`🆘 ${user.name}：${fmtDs(selObj.dateStr)}（${selObj.session==="night"?"夜":"昼"}）${part?` ${part.start}〜${part.end}`:""}代理募集中`);
      });
      // Also notify admin
      ctx.pushNotif("0","subreq",`🆘 ${user.name}が${fmtDs(selObj.dateStr)}（${selObj.session==="night"?"夜":"昼"}）の代理申請を開始しました`);
    } else {
      // Change or extend → goes to admin
      const base={id,staffId:user.id,name:user.name,dateStr:selObj.dateStr,session:selObj.session,
        reason:reason.trim(),status:"pending",requestedAt:new Date().toISOString()};
      const sessTimes2 = selObj.session==="night" ? NIGHT_TIMES : DAY_TIMES;
      const curE = myConfirmed[selObj.dateStr]?.[selObj.session]?.find(e=>String(e.staffId)===String(user.id));
      const st = type==="extend" && curE ? curE.start : newStart;
      let opts = endOptionsFor(st, sessTimes2);
      if (type==="extend" && curE) opts = curE.end==="CL" ? [] : opts.filter(t=>t==="CL"||t>curE.end);
      const en = opts.includes(newEnd) ? newEnd : opts[0];
      if (!en) return; // 選べる終了時間がない
      setChangeReqs(prev=>[...prev,{...base,newEntry:{start:st,end:en},reqType:type}]);
      ctx.pushNotif("0","change",`${type==="extend"?"⏰":"🔄"} ${user.name}：${fmtDs(selObj.dateStr)} ${type==="extend"?"延長":"変更"}申請`);
    }
    const sentLabel = myShifts.find(s=>s.dateStr===selObj?.dateStr&&s.session===selObj?.session)?.label||"";
    setSentInfo({type,dateStr:selObj?.dateStr,session:selObj?.session,label:sentLabel});
    setReason(""); setSelKey("");
  }

  function declineSubReq(sr) {
    const otherStaff = staff.filter(s=>String(s.id)!==String(sr.fromStaffId));
    const newDecliners = [...new Set([...(sr.decliners||[]).map(String), String(user.id)])];
    const allDone = otherStaff.every(s=>newDecliners.includes(String(s.id)));
    setSubReqs(prev=>prev.map(r=>
      r.id===sr.id
        ? {...r, decliners:newDecliners, status:allDone?"allDeclined":"open"}
        : r
    ));
    // 不可した人に確認バナーを表示
    setDeclineInfo({sr, allDone});
    if(allDone) {
      // 欠勤申請者本人に通知（「全員不可」を知らせる）
      ctx.pushNotif(String(sr.fromStaffId),"subreq",`😔 ${fmtDs(sr.dateStr)}（${sr.session==="night"?"夜":"昼"}）全員が不可のため代理が見つかりませんでした`);
    }
  }

  function sendAbsenceToAdmin(sr) {
    const id=Date.now();
    setAbsences(prev=>[...prev,{id,staffId:user.id,name:user.name,
      dateStr:sr.dateStr,session:sr.session,
      reason:sr.reason,status:"pending",requestedAt:new Date().toISOString()}]);
    ctx.pushNotif("0","absence",`🤒 ${user.name}：${fmtDs(sr.dateStr)} 欠勤申請（代理不在）`);
    // Mark sub request as closed
    setSubReqs(prev=>prev.map(r=>r.id===sr.id?{...r,status:"absenceSent"}:r));
  }

  function startAcceptSubReq(sr) {
    // Show confirmation screen first
    setAcceptConfirm(sr);
  }

  function acceptSubReq(sr) {
    setAcceptConfirm(null);
    setSubReqs(prev=>prev.map(r=>r.id===sr.id ? {...r,status:"awaiting_admin",acceptedBy:user.id,acceptedByName:user.name,acceptedAt:Date.now()} : r));
    ctx.pushNotif(String(sr.fromStaffId),"subreq",`${user.name}さんが${fmtDs(sr.dateStr)}の代理を引き受けました。管理者の承認待ちです`);
    ctx.pushNotif("0","subreq",`【承認待ち】代理：${sr.fromName} → ${user.name}（${fmtDs(sr.dateStr)}${sr.session==="night"?"夜":"昼"}）理由：${sr.reason||"なし"}`);
  }

  function acceptExtReq(er) {
    setExtReqs(prev=>prev.map(e=>e.id===er.id?{...e,status:"accepted",confirmedEnd:er.reqEnd}:e));
    ctx.pushNotif("0","extreq",`✅ ${user.name}が${fmtDs(er.dateStr)}延長を承認（〜${er.reqEnd}）`);
  }
  function counterExtReq(er) {
    setExtReqs(prev=>prev.map(e=>e.id===er.id?{...e,status:"countered",counterEnd}:e));
    ctx.pushNotif("0","extreq",`🔄 ${user.name}が${fmtDs(er.dateStr)}延長をカウンター（〜${counterEnd}）`);
  }
  function rejectExtReq(er) {
    setExtReqs(prev=>prev.map(e=>e.id===er.id?{...e,status:"rejected"}:e));
    ctx.pushNotif("0","extreq",`❌ ${user.name}が${fmtDs(er.dateStr)}延長を断りました`);
  }

  const myCh = (changeReqs||[]).filter(r=>String(r.staffId)===String(user.id));
  const sbadge=s=>s==="approved"||s==="accepted"?<span style={SBadge.green}>承認済</span>:s==="rejected"?<span style={SBadge.red}>却下</span>:s==="cancelled"?<span style={SBadge.amber}>取消</span>:<span style={SBadge.amber}>審査中</span>;

  return(
    <div style={{paddingBottom:60}}>
      <MonthNav year={year} month={month} onPrev={prevM} onNext={nextM}/>
      <div style={{padding:"0 16px"}}>

        {/* ── 管理者からの延長依頼 ── */}
        {myExtReqs.length>0&&(<>
          <SectionLabel>管理者から延長依頼（{myExtReqs.length}件）</SectionLabel>
          {myExtReqs.map(er=>{
            const curEntry=myConfirmed[er.dateStr]?.[er.session]?.find(e=>String(e.staffId)===String(user.id));
            return(
              <div key={er.id} style={{background:"#fff",borderRadius:14,padding:"14px 16px",marginBottom:12,
                border:`1.5px solid ${C.caramel}`}}>
                <div style={{fontWeight:700,color:C.espresso,fontFamily:SANS,fontSize:14,marginBottom:8}}>
                  {fmtDs(er.dateStr)}（{er.session==="night"?"夜":"昼"}）の延長依頼
                </div>
                <div style={{display:"flex",gap:8,marginBottom:10}}>
                  {curEntry&&<div style={{flex:1,background:C.paper,borderRadius:8,padding:"8px 10px",fontSize:12,fontFamily:SANS}}>
                    <div style={{color:C.g400,fontSize:12,marginBottom:2}}>現在</div>
                    <div style={{fontWeight:600,color:C.espresso}}>{curEntry.start} 〜 {curEntry.end}</div>
                  </div>}
                  <div style={{color:C.caramel,fontSize:18,alignSelf:"center"}}>→</div>
                  <div style={{flex:1,background:C.amberBg,borderRadius:8,padding:"8px 10px",fontSize:12,fontFamily:SANS,border:`1px solid ${C.amberLight}`}}>
                    <div style={{color:C.amber,fontSize:12,marginBottom:2}}>依頼時間</div>
                    <div style={{fontWeight:700,color:C.mocha}}>{curEntry?.start||"OP"} 〜 {er.reqEnd}</div>
                  </div>
                </div>
                {er.note&&<div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginBottom:10}}>{er.note}</div>}
                {/* Counter */}
                <div style={{display:"flex",gap:6,alignItems:"center",marginBottom:10,background:C.paper,
                  borderRadius:8,padding:"8px 10px"}}>
                  <span style={{fontSize:12,color:C.g500,fontFamily:SANS,flexShrink:0}}>カウンター提案：〜</span>
                  <select style={{...selectSt,flex:1,padding:"5px 8px",fontSize:14}} value={counterEnd}
                    onChange={e=>setCounterEnd(e.target.value)}>
                    {["CL",...DAY_TIMES.filter(t=>!isSentinel(t))].map(t=><option key={t}>{t}</option>)}
                  </select>
                </div>
                <div style={{display:"flex",gap:8}}>
                  <Btn variant="primary" onClick={()=>acceptExtReq(er)}
                    style={{flex:1,justifyContent:"center",fontSize:12,padding:"9px",background:`${C.green}`}}>
                    〜{er.reqEnd}でOK
                  </Btn>
                  <Btn variant="outline" onClick={()=>counterExtReq(er)}
                    style={{flex:1,justifyContent:"center",fontSize:12,padding:"9px",color:C.amber,borderColor:C.amberLight}}>
                    〜{counterEnd}で提案
                  </Btn>
                  <Btn variant="outline" onClick={()=>rejectExtReq(er)}
                    style={{justifyContent:"center",fontSize:12,padding:"9px",color:C.red,borderColor:C.redLight}}>断る</Btn>
                </div>
              </div>
            );
          })}
        </>)}

        {/* ── 仲間からの代理募集 ── */}
        {openSubReqs.length>0&&(<>
          <SectionLabel>代理募集：助けてください（{openSubReqs.length}件）</SectionLabel>
          {openSubReqs.map(sr=>(
            <div key={sr.id} style={{background:"#fff",borderRadius:14,padding:"14px 16px",marginBottom:10,
              border:`1.5px solid ${C.redLight}`}}>
              <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}>
                <Icon name="sos" size={22} color={C.red}/>
                <div style={{flex:1}}>
                  <div style={{fontWeight:700,color:C.espresso,fontFamily:SANS,fontSize:14}}>
                    {fmtDs(sr.dateStr)}（{sr.session==="night"?"夜":"昼"}）
                  </div>
                  <div style={{fontSize:12,color:C.g500,fontFamily:SANS}}>
                    {sr.fromName}が代理を探しています
                  </div>
                  {sr.origEntry&&<div style={{fontSize:13,color:C.espresso,fontFamily:SANS,fontWeight:600}}>
                    {sr.part ? `代わってほしい時間：${sr.part.start} 〜 ${sr.part.end}（${sr.origEntry.start}〜${sr.origEntry.end} の一部）` : `シフト時間：${sr.origEntry.start} 〜 ${sr.origEntry.end}`}
                  </div>}
                </div>
              </div>
              <div style={{background:C.redBg,borderRadius:8,padding:"6px 10px",marginBottom:10,
                fontSize:12,color:C.red,fontFamily:SANS}}>
                理由：{sr.reason}
              </div>
              <div style={{display:"flex",gap:8}}>
                <Btn variant="primary" onClick={()=>startAcceptSubReq(sr)}
                  style={{flex:2,justifyContent:"center",fontSize:13,padding:"12px",
                    background:`${C.espresso}`}}>
                  代理を引き受ける
                </Btn>
                <button onClick={()=>setDeclineConfirm({...sr, __doDecline:()=>declineSubReq(sr)})}
                  style={{flex:1,padding:"12px",borderRadius:11,cursor:"pointer",
                    fontFamily:SANS,fontSize:13,fontWeight:700,
                    background:C.redBg,color:C.red,border:`2px solid ${C.red}`}}>
                  不可
                </button>
              </div>
            </div>
          ))}
        </>)}

        {/* ── 不可確認バナー ── */}
        {declineInfo && (
          <div style={{background:C.redBg,borderRadius:14,padding:"16px",marginBottom:14,
            border:`1px solid ${C.redLight}`,display:"flex",gap:12,alignItems:"flex-start"}}>
            <Icon name="x" size={24} color={C.red}/>
            <div style={{flex:1}}>
              <div style={{fontWeight:700,color:C.red,fontFamily:SANS,fontSize:15,marginBottom:4}}>
                不可にしました
              </div>
              <div style={{fontSize:13,color:C.g600,fontFamily:SANS,marginBottom:4}}>
                {fmtDs(declineInfo.sr.dateStr)}（{declineInfo.sr.session==="night"?"夜":"昼"}）
                {declineInfo.sr.origEntry && ` ${declineInfo.sr.origEntry.start}〜${declineInfo.sr.origEntry.end}`}
              </div>
              {declineInfo.allDone
                ? <div style={{fontSize:12,color:C.red,fontFamily:SANS}}>
                    全員が不可のため、{declineInfo.sr.fromName}さんに通知しました。
                  </div>
                : <div style={{fontSize:12,color:C.g500,fontFamily:SANS}}>
                    他のスタッフに引き続き代理を募集しています。
                  </div>
              }
              <button onClick={()=>setDeclineInfo(null)}
                style={{marginTop:8,fontSize:12,color:C.g400,background:"none",border:"none",
                  cursor:"pointer",fontFamily:SANS,textDecoration:"underline",padding:0}}>
                閉じる
              </button>
            </div>
          </div>
        )}

        {/* ── 送信完了バナー ── */}
        {sentInfo && (
          <div style={{background:"#F0FDF4",borderRadius:14,padding:"16px",marginBottom:14,
            border:`1px solid ${C.greenLight}`,display:"flex",gap:12,alignItems:"flex-start"}}>
            <Icon name="checkCircle" size={24} color={C.green}/>
            <div style={{flex:1}}>
              <div style={{fontWeight:700,color:C.green,fontFamily:SANS,fontSize:15,marginBottom:4}}>
                {sentInfo.type==="sub"?"代理を募集しました":"申請を送信しました"}
              </div>
              {sentInfo.label&&(
                <div style={{fontSize:13,color:C.g600,fontFamily:SANS}}>{sentInfo.label}</div>
              )}
              {sentInfo.type==="sub"&&(
                <div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginTop:4}}>
                  他のスタッフに通知しました。誰かが引き受け、管理者が承認するとシフトが更新されます。
                </div>
              )}
              <button onClick={()=>setSentInfo(null)}
                style={{marginTop:8,fontSize:12,color:C.g400,background:"none",border:"none",
                  cursor:"pointer",fontFamily:SANS,textDecoration:"underline",padding:0}}>
                閉じる
              </button>
            </div>
          </div>
        )}

        {/* ── 申請フォーム ── */}
        <SectionLabel>申請する</SectionLabel>
        <div style={{background:"#fff",borderRadius:14,padding:"16px",marginBottom:16,border:`1px solid ${C.latte}`}}>
          <div style={{display:"flex",gap:6,marginBottom:12}}>
            {[["sub","欠勤・代理"],["change","時間変更"],["extend","延長"]].map(([v,l])=>(
              <button key={v} onClick={()=>setType(v)} style={{flex:1,padding:"8px 4px",borderRadius:9,cursor:"pointer",
                fontFamily:SANS,fontSize:12,border:`1.5px solid ${type===v?C.caramel:C.latte}`,
                background:type===v?`${C.caramel}15`:"#fff",color:type===v?C.mocha:C.g500,fontWeight:type===v?700:400}}>{l}</button>
            ))}
          </div>
          {type==="sub"&&(
            <div style={{background:C.amberBg,borderRadius:8,padding:"8px 12px",marginBottom:10,
              fontSize:12,color:C.amber,fontFamily:SANS}}>
              他のスタッフに代理を募集します。誰かが引き受けたあと、管理者が承認するとシフトが更新されます。
            </div>
          )}
          <div style={{marginBottom:10}}>
            <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginBottom:4}}>対象シフト</div>
            {myShifts.length===0
              ?<p style={{fontSize:12,color:C.g400,fontFamily:SANS}}>確定シフトがありません</p>
              :<select style={selectSt} value={selKey} onChange={e=>setSelKey(e.target.value)}>
                <option value="">選択してください</option>
                {myShifts.map(({dateStr,session,label})=>(
                  <option key={dateStr+session} value={JSON.stringify({dateStr,session})}>{label}</option>
                ))}
              </select>
            }
          </div>
          {type==="sub"&&selKey&&(()=>{
            const cur = myConfirmed[selObj.dateStr]?.[selObj.session]?.find(e=>String(e.staffId)===String(user.id)) || {start:"OP",end:"CL"};
            const sp = subPart==="part" ? splitShift(cur, {start:spSt,end:spEn}, selObj.session) : null;
            return (<div style={{marginBottom:10}}>
              <Segmented options={[["all","全部の時間"],["part","一部の時間だけ"]]} value={subPart} onChange={v=>{ setSubPart(v); setSubErr(""); }}/>
              {subPart==="part" && <div style={{marginTop:10}}>
                <div style={{fontSize:13,fontWeight:700,color:C.espresso,marginBottom:6}}>代わってほしい時間（{cur.start}〜{cur.end} の最初か最後）</div>
                <TimeRangePicker sess={selObj.session} start={spSt} end={spEn} onChange={(a,b)=>{ setSpSt(a); setSpEn(b); }}/>
                <div style={{fontSize:13,fontWeight:700,marginTop:8,lineHeight:1.5,color:sp&&sp.err?C.red:C.espresso}}>
                  {sp && (sp.err ? sp.err : sp.whole ? "全部の時間を代わってもらいます" : `あなたは ${sp.rest.start}〜${sp.rest.end} に入り、${spSt}〜${spEn} を代わってもらいます`)}</div>
              </div>}
              {subErr && <ErrMsg>{subErr}</ErrMsg>}
            </div>);
          })()}
          {(type==="change"||type==="extend")&&selKey&&(()=>{
            const curEntry=myConfirmed[selObj.dateStr]?.[selObj.session]?.find(e=>String(e.staffId)===String(user.id));
            const sessTimes = selObj.session==="night" ? NIGHT_TIMES : DAY_TIMES;
            const isExtend  = type==="extend";
            // 延長は「いまの終了より後」だけ選べる（開始は変えない）
            const startVal  = isExtend && curEntry ? curEntry.start : newStart;
            let endOpts     = endOptionsFor(startVal, sessTimes);
            if (isExtend && curEntry) {
              if (curEntry.end === "CL") endOpts = [];
              else endOpts = endOpts.filter(t => t === "CL" || t > curEntry.end);
            }
            const endVal = endOpts.includes(newEnd) ? newEnd : (endOpts[0]||"");
            return(<div style={{marginBottom:10}}>
              {curEntry&&<div style={{background:C.paper,borderRadius:8,padding:"8px 10px",marginBottom:8,
                fontSize:12,color:C.g500,fontFamily:SANS}}>現在：{curEntry.start} 〜 {curEntry.end}</div>}
              <div style={{display:"flex",gap:8,alignItems:"flex-end"}}>
                <div style={{flex:1}}>
                  <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginBottom:4}}>{isExtend?"開始（変更なし）":"新開始"}</div>
                  <select style={{...selectSt,opacity:isExtend?0.6:1}} value={startVal} disabled={isExtend}
                    onChange={e=>{
                      const v=e.target.value; setNewStart(v);
                      // 開始を変えたとき、終了が不正になるなら先頭の候補に合わせる
                      const opts=endOptionsFor(v,sessTimes);
                      if(!opts.includes(newEnd)) setNewEnd(opts[0]||"CL");
                    }}>
                    {sessTimes.map(t=><option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div style={{color:C.g400,paddingBottom:12}}>→</div>
                <div style={{flex:1}}>
                  <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginBottom:4}}>{isExtend?"延長後の終了":"新終了"}</div>
                  <select style={selectSt} value={endVal} onChange={e=>setNewEnd(e.target.value)}>
                    {endOpts.length===0
                      ? <option value="">選べる時間がありません</option>
                      : endOpts.map(t=><option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
              </div>
              {isExtend && endOpts.length===0 && (
                <div style={{fontSize:12,color:C.amber,fontFamily:SANS,marginTop:6}}>
                  終了が「CL（閉店）」のため、これ以上は延長できません。
                </div>
              )}
            </div>);
          })()}
          <div style={{marginBottom:12}}>
            <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginBottom:4}}>
              理由・メモ（必須）
            </div>
            <textarea rows={2} aria-label="理由・メモ" style={{...inputSt,width:"100%",boxSizing:"border-box",minHeight:64,resize:"vertical",fontSize:15,lineHeight:1.5}}
              placeholder={type==="sub"?"例：体調不良のため代理をお願いします":type==="extend"?"例：閉店作業があるため":"例：通院のため開始を遅らせたいです"}
              value={reason} onChange={e=>setReason(e.target.value)}/>
            <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginTop:4}}>{type==="sub"?"他のスタッフと管理者に表示されます":"管理者に表示されます"}</div>
          </div>

          <Btn variant="primary" full onClick={submitRequest} disabled={!selKey||!reason.trim()}
            style={{justifyContent:"center"}}>
            {type==="sub"?"代理を募集する":"申請を送信する"}
          </Btn>
        </div>

        {/* ── 自分の代理募集状況 ── */}
        {mySubReqs.length>0&&(<>
          <SectionLabel>代理募集の状況</SectionLabel>
          {mySubReqs.map(sr=>(
            <div key={sr.id} style={{background:"#fff",borderRadius:12,padding:"11px 14px",marginBottom:8,border:`1px solid ${C.latte}`}}>
              <div style={{display:"flex",alignItems:"center",gap:6}}>
                <Icon name="sos" size={18} color={C.red}/>
                <span style={{fontWeight:700,fontSize:13,fontFamily:SANS,color:C.espresso,flex:1}}>
                  {fmtDs(sr.dateStr)}（{sr.session==="night"?"夜":"昼"}）代理募集
                </span>
                {sr.status==="awaiting_admin"?<span style={SBadge.amber}>管理者の承認待ち</span>
                 :sr.status==="rejected"?<span style={SBadge.red}>承認されず</span>
                 :sr.status==="accepted"?<span style={SBadge.green}>代理確定</span>
                  :sr.status==="cancelled"?<span style={SBadge.amber}>取消</span>
                  :sr.status==="allDeclined"?<span style={SBadge.red}>全員不可</span>
                  :sr.status==="absenceSent"?<span style={SBadge.amber}>欠勤申請済</span>
                  :<span style={SBadge.amber}>募集中</span>}
              </div>
              {sr.acceptedByName&&<div style={{fontSize:12,color:C.green,fontFamily:SANS,marginTop:3}}>
                {sr.acceptedByName}が引き受けました
              </div>}
              {sr.status==="allDeclined"&&(
                <div style={{marginTop:8,background:C.redBg,borderRadius:10,padding:"10px 12px",border:`1px solid ${C.redLight}`}}>
                  <div style={{fontSize:13,color:C.red,fontFamily:SANS,marginBottom:8}}>
                    全員が不可でした。
                    管理者に欠勤申請を送りますか？
                  </div>
                  <div style={{display:"flex",gap:8}}>
                    <Btn variant="primary" onClick={()=>sendAbsenceToAdmin(sr)}
                      style={{flex:1,justifyContent:"center",fontSize:12,padding:"8px",
                        background:`${C.red}`}}>
                      はい、送信する
                    </Btn>
                    <Btn variant="outline" onClick={()=>setSubReqs(prev=>prev.map(r=>r.id===sr.id?{...r,status:"closed"}:r))}
                      style={{flex:1,justifyContent:"center",fontSize:12,padding:"8px",color:C.g500}}>
                      いいえ
                    </Btn>
                  </div>
                </div>
              )}
            </div>
          ))}
        </>)}

        {/* ── 変更・延長申請履歴 ── */}
        {myCh.length>0&&(<>
          <SectionLabel>変更・延長申請の履歴</SectionLabel>
          {myCh.map(r=>(
            <div key={r.id} style={{background:"#fff",borderRadius:12,padding:"11px 14px",marginBottom:8,border:`1px solid ${C.latte}`}}>
              <div style={{display:"flex",alignItems:"center",gap:6}}>
                <Icon name={r.reqType==="extend"?"clock":"swap"} size={18} color={C.g500}/>
                <span style={{fontWeight:700,fontSize:13,fontFamily:SANS,color:C.espresso,flex:1}}>
                  {fmtDs(r.dateStr)} {r.reqType==="extend"?"延長":"変更"}申請</span>
                {sbadge(r.status)}
              </div>
              <div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginTop:3}}>
                {r.newEntry.start}〜{r.newEntry.end}　{r.reason}</div>
            </div>
          ))}
        </>)}
      </div>

    </div>
  );
}

/* ─── Admin: 申請管理 ─── */
function AdminRequestsView({ ctx, embedded }) {
  const { staff, absences, setAbsences, changeReqs, setChangeReqs,
          extReqs, setExtReqs, subReqs, setSubReqs,
          confirmed, setConfirmed, monthKey, year, month, prevM, nextM } = ctx;

  const pendingAb  = (absences||[]).filter(a=>a.status==="pending");
  const pendingCh  = (changeReqs||[]).filter(r=>r.status==="pending");
  // extReqs awaiting admin action (accepted/countered/rejected by staff)
  const respondedExt = (extReqs||[]).filter(e=>["accepted","countered","rejected"].includes(e.status));
  const histAll = [...(absences||[]).filter(a=>a.status!=="pending"),
                   ...(changeReqs||[]).filter(r=>r.status!=="pending")]
                  .sort((a,b)=>b.id-a.id);

  function confirmAccepted(er) {
    setConfirmed(prev=>{
      const c=JSON.parse(JSON.stringify(prev));
      const sess=c[monthKey]?.[er.dateStr]?.[er.session];
      if(sess){const idx=sess.findIndex(e=>String(e.staffId)===String(er.staffId));
        if(idx>=0)sess[idx]={...sess[idx],end:er.reqEnd};}
      return c;
    });
    setExtReqs(prev=>prev.map(e=>e.id===er.id?{...e,status:"confirmed"}:e));
    // Sync open sub requests for this staff/date: update origEntry with new end time
    setSubReqs(prev=>prev.map(r=>
      String(r.fromStaffId)===String(er.staffId) &&
      r.dateStr===er.dateStr && r.session===er.session &&
      (r.status==="open"||r.status==="allDeclined")
        ? {...r, origEntry:{...r.origEntry, end:er.reqEnd}}
        : r
    ));
    ctx.pushNotif(String(er.staffId),"confirmed",`✅ ${fmtDs(er.dateStr)}の延長（〜${er.reqEnd}）がシフトに反映されました`);
  }
  function confirmCounter(er) {
    setConfirmed(prev=>{
      const c=JSON.parse(JSON.stringify(prev));
      const sess=c[monthKey]?.[er.dateStr]?.[er.session];
      if(sess){const idx=sess.findIndex(e=>String(e.staffId)===String(er.staffId));
        if(idx>=0)sess[idx]={...sess[idx],end:er.counterEnd};}
      return c;
    });
    setExtReqs(prev=>prev.map(e=>e.id===er.id?{...e,status:"confirmed"}:e));
    // Sync open sub requests
    setSubReqs(prev=>prev.map(r=>
      String(r.fromStaffId)===String(er.staffId) &&
      r.dateStr===er.dateStr && r.session===er.session &&
      (r.status==="open"||r.status==="allDeclined")
        ? {...r, origEntry:{...r.origEntry, end:er.counterEnd}}
        : r
    ));
    ctx.pushNotif(String(er.staffId),"confirmed",`✅ カウンター提案（〜${er.counterEnd}）が確定しました`);
  }
  function rejectExt(er) {
    setExtReqs(prev=>prev.map(e=>e.id===er.id?{...e,status:"confirmed"}:e));
  }
  function approveAbsence(ab, memo) {
    editConfSlot(setConfirmed, ab.dateStr, ab.session, arr => arr.filter(e=>String(e.staffId)!==String(ab.staffId)));
    setAbsences(prev=>prev.map(a=>a.id===ab.id?{...a,status:"approved",adminMemo:memo||""}:a));
    ctx.pushNotif(String(ab.staffId),"confirmed",withMemo(`${fmtDs(ab.dateStr)} 欠勤が承認されました`, memo));
  }
  function rejectReq(id,staffId,dateStr,isAb,memo) {
    if(isAb) setAbsences(prev=>prev.map(a=>a.id===id?{...a,status:"rejected",adminMemo:memo||""}:a));
    else     setChangeReqs(prev=>prev.map(r=>r.id===id?{...r,status:"rejected",adminMemo:memo||""}:r));
    ctx.pushNotif(String(staffId),"confirmed",withMemo(`${fmtDs(dateStr)} の申請は承認されませんでした`, memo));
  }
  function approveChange(cr, memo) {
    editConfSlot(setConfirmed, cr.dateStr, cr.session, arr => arr.map(e => String(e.staffId)===String(cr.staffId)
      ? {...e,start:cr.newEntry.start,end:cr.newEntry.end} : e));
    setChangeReqs(prev=>prev.map(r=>r.id===cr.id?{...r,status:"approved",adminMemo:memo||""}:r));
    // Sync open sub requests with updated start/end
    setSubReqs(prev=>prev.map(r=>
      String(r.fromStaffId)===String(cr.staffId) &&
      r.dateStr===cr.dateStr && r.session===cr.session &&
      (r.status==="open"||r.status==="allDeclined")
        ? {...r, origEntry:{start:cr.newEntry.start, end:cr.newEntry.end}}
        : r
    ));
    ctx.pushNotif(String(cr.staffId),"confirmed",withMemo(`${fmtDs(cr.dateStr)} ${cr.reqType==="extend"?"延長":"変更"}が承認されました`, memo));
  }

  const sbadge=s=>s==="approved"||s==="accepted"||s==="confirmed"?<span style={SBadge.green}>承認</span>:s==="rejected"?<span style={SBadge.red}>却下</span>:<span style={SBadge.amber}>審査中</span>;
  const hasAnything = pendingAb.length||pendingCh.length||respondedExt.filter(e=>e.status!=="confirmed").length;

  return(
    <div style={{padding:embedded?"4px 16px 0":"0 16px 60px"}}>
      {embedded
        ? <SectionLabel>対応が必要なこと</SectionLabel>
        : <MonthNav year={year} month={month} onPrev={prevM} onNext={nextM}/>}

      {/* ── 延長依頼への返答 ── */}
      {respondedExt.filter(e=>e.status!=="confirmed").length>0&&(<>
        <SectionLabel>延長依頼への返答</SectionLabel>
        {respondedExt.filter(e=>e.status!=="confirmed").map(er=>(
          <div key={er.id} style={{background:"#fff",borderRadius:14,padding:"14px 16px",marginBottom:10,
            border:`1.5px solid ${er.status==="accepted"?C.greenLight:er.status==="countered"?C.amberLight:C.redLight}`}}>
            <div style={{fontWeight:700,color:C.espresso,fontFamily:SANS,marginBottom:8}}>
              {er.name}　{fmtDs(er.dateStr)}（{er.session==="night"?"夜":"昼"}）
            </div>
            {er.status==="accepted"&&(
              <div style={{background:C.greenBg,borderRadius:8,padding:"8px 12px",marginBottom:10,
                fontSize:12,color:C.green,fontFamily:SANS}}>〜{er.reqEnd}まで承認</div>
            )}
            {er.status==="countered"&&(
              <div style={{background:C.amberBg,borderRadius:8,padding:"8px 12px",marginBottom:10,
                fontSize:12,color:C.amber,fontFamily:SANS}}>
                カウンター：〜{er.counterEnd}（依頼：〜{er.reqEnd}）
              </div>
            )}
            {er.status==="rejected"&&(
              <div style={{background:C.redBg,borderRadius:8,padding:"8px 12px",marginBottom:10,
                fontSize:12,color:C.red,fontFamily:SANS}}>断られました</div>
            )}
            {er.status==="accepted"&&(
              <Btn variant="primary" onClick={()=>confirmAccepted(er)} full
                style={{justifyContent:"center",fontSize:12,background:`${C.green}`}}>
                シフトを〜{er.reqEnd}に確定
              </Btn>
            )}
            {er.status==="countered"&&(
              <div style={{display:"flex",gap:8}}>
                <Btn variant="primary" onClick={()=>confirmCounter(er)}
                  style={{flex:1,justifyContent:"center",fontSize:12,background:`${C.green}`}}>
                  〜{er.counterEnd}で確定
                </Btn>
                <Btn variant="outline" onClick={()=>rejectExt(er)}
                  style={{flex:1,justifyContent:"center",fontSize:12,color:C.red,borderColor:C.redLight}}>
                  却下
                </Btn>
              </div>
            )}
            {er.status==="rejected"&&(
              <Btn variant="outline" onClick={()=>rejectExt(er)} full
                style={{justifyContent:"center",fontSize:12,color:C.g400}}>閉じる</Btn>
            )}
          </div>
        ))}
      </>)}

      {/* ── 欠勤申請（管理者への直接申請がある場合のみ） ── */}
      {pendingAb.map(ab=>{
        const si=staff.findIndex(s=>String(s.id)===String(ab.staffId));
        return(
          <div key={ab.id} style={{background:"#fff",borderRadius:14,padding:"14px 16px",marginBottom:10,border:`1.5px solid ${C.redLight}`}}>
            <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}>
              <Avatar name={ab.name} idx={si} size={34}/>
              <div style={{flex:1}}>
                <div style={{fontWeight:700,color:C.espresso,fontFamily:SANS}}>欠勤申請</div>
                <div style={{fontSize:12,color:C.g500,fontFamily:SANS}}>{ab.name}　{fmtDs(ab.dateStr)}（{ab.session==="night"?"夜":"昼"}）</div>
              </div>
            </div>
            <div style={{background:C.redBg,borderRadius:8,padding:"8px 12px",marginBottom:10,fontSize:12,color:C.red,fontFamily:SANS}}>
              理由：{ab.reason}</div>
            <ApproveBar approveLabel="承認（シフトから外す）" onApprove={m=>approveAbsence(ab,m)} onReject={m=>rejectReq(ab.id,ab.staffId,ab.dateStr,true,m)}/>
          </div>
        );
      })}

      {/* ── 変更・延長申請 ── */}
      {pendingCh.map(cr=>{
        const si=staff.findIndex(s=>String(s.id)===String(cr.staffId));
        const curEntry=confirmed[monthKey]?.[cr.dateStr]?.[cr.session]?.find(e=>String(e.staffId)===String(cr.staffId));
        return(
          <div key={cr.id} style={{background:"#fff",borderRadius:14,padding:"14px 16px",marginBottom:10,border:`1.5px solid ${C.nightAcc}60`}}>
            <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:8}}>
              <Avatar name={cr.name} idx={si} size={34}/>
              <div style={{flex:1}}>
                <div style={{fontWeight:700,color:C.espresso,fontFamily:SANS}}>{cr.reqType==="extend"?"延長申請":"変更申請"}</div>
                <div style={{fontSize:12,color:C.g500,fontFamily:SANS}}>{cr.name}　{fmtDs(cr.dateStr)}（{cr.session==="night"?"夜":"昼"}）</div>
              </div>
            </div>
            <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}>
              {curEntry&&<div style={{flex:1,background:C.paper,borderRadius:8,padding:"8px 10px",fontSize:12,fontFamily:SANS}}>
                <div style={{color:C.g400,fontSize:12}}>現在</div>
                <div style={{fontWeight:600}}>{curEntry.start} 〜 {curEntry.end}</div>
              </div>}
              <div style={{color:C.caramel,fontSize:16}}>→</div>
              <div style={{flex:1,background:"#EEF0FF",borderRadius:8,padding:"8px 10px",fontSize:12,fontFamily:SANS}}>
                <div style={{color:C.nightAcc,fontSize:12}}>希望</div>
                <div style={{fontWeight:700}}>{cr.newEntry.start} 〜 {cr.newEntry.end}</div>
              </div>
            </div>
            <div style={{background:C.paper,borderRadius:8,padding:"8px 10px",marginBottom:10,fontSize:12,color:C.g500,fontFamily:SANS}}>
              理由：{cr.reason}</div>
            <ApproveBar approveLabel="承認して反映" onApprove={m=>approveChange(cr,m)} onReject={m=>rejectReq(cr.id,cr.staffId,cr.dateStr,false,m)}/>
          </div>
        );
      })}

      {!hasAnything&&!embedded&&<EmptyMsg>未処理の申請はありません<br/><span style={{fontSize:12,color:C.g400}}>延長依頼はシフト作成タブの確定済みシフトから送れます</span></EmptyMsg>}

      {histAll.length>0&&!embedded&&(
        <details style={{marginTop:16}}>
          <summary style={{fontSize:13,color:C.g500,fontFamily:SANS,cursor:"pointer",marginBottom:8}}>
            処理済み（{histAll.length}件）
          </summary>
          {histAll.map(item=>(
            <div key={item.id} style={{background:"#fff",borderRadius:10,padding:"10px 12px",marginBottom:6,
              border:`1px solid ${C.latte}`,display:"flex",alignItems:"center",gap:8}}>
              <Icon name={!item.reqType?"alert":item.reqType==="extend"?"clock":"swap"} size={18} color={C.g500}/>
              <div style={{flex:1,fontFamily:SANS}}>
                <span style={{fontSize:13,fontWeight:600}}>{item.name}</span>
                <span style={{fontSize:12,color:C.g500,marginLeft:6}}>{fmtDs(item.dateStr)}</span>
              </div>
              {sbadge(item.status)}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

// Badge style constants
const SBadge = {
  green: {display:"inline-block",fontSize:12,borderRadius:6,padding:"1px 7px",
    background:C.greenBg,color:C.green,border:`1px solid ${C.greenLight}`,fontFamily:SANS,fontWeight:700},
  red:   {display:"inline-block",fontSize:12,borderRadius:6,padding:"1px 7px",
    background:C.redBg,color:C.red,border:`1px solid ${C.redLight}`,fontFamily:SANS,fontWeight:700},
  amber: {display:"inline-block",fontSize:12,borderRadius:6,padding:"1px 7px",
    background:C.amberBg,color:C.amber,border:`1px solid ${C.amberLight}`,fontFamily:SANS,fontWeight:700},
};

/* ─── Admin Settings ─── */
function AdminSettings({ ctx }) {
  const { staff, setStaff, messages, setMessages,
          shifts, confirmed, notifs, helpReqs, absences, changeReqs, extReqs, subReqs,
          setShifts, setConfirmed, setHelpReqs, setNotifs,
          setAbsences, setChangeReqs, setExtReqs, setSubReqs,
          setNightDays, setDeadlines, setExtensions,
          testMode, setTestMode } = ctx;
  const [resetResult, setResetResult] = useState(null); // {at, where, lines[], empty}
  const resultRef = useRef(null);
  const [newFamily, setNewFamily] = useState(""); // 姓
  const [newGiven,  setNewGiven]  = useState(""); // 名
  const [editId,    setEditId]    = useState(null);
  const [editVal,   setEditVal]   = useState("");
  const [resetConfirm,  setResetConfirm]  = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(null); // {id, name} of staff to delete
  const [manage, setManage] = useState(null);               // 管理シートを開いているスタッフ
  const unlockReqs = messages.filter(m=>m.isUnlockReq&&!m.resolved);

  function resolveUnlock(m) {
    setStaff(prev=>prev.map(s=>s.id===m.staffId
      ?{...s,pin:null,recoveryAnswer:null,recoveryQuestion:null}:s));
    setMessages(prev=>prev.map(msg=>msg.id===m.id?{...msg,resolved:true}:msg));
  }
  function addStaff() {
    const family = newFamily.trim();
    const given  = newGiven.trim();
    if (!family && !given) return;
    const name = family && given ? `${family} ${given}` : family || given;
    const id = Date.now(); // 同時に追加しても番号がかぶらない
    setStaff(prev=>[...prev,{id,name,pin:null,recoveryAnswer:null,recoveryQuestion:null}]);
    setNewFamily(""); setNewGiven("");
  }
  // 件数を数える（リセット結果の表示用）
  const countStats = () => {
    const nz = o => (o && typeof o === "object") ? Object.values(o) : [];
    const shiftN = nz(shifts).reduce((n, mo) => n + nz(mo).reduce((m, st) => m + Object.keys(st || {}).length, 0), 0);
    const confN  = nz(confirmed).reduce((n, mo) => n + nz(mo).filter(d => ((d && d.day) || []).length + ((d && d.night) || []).length > 0).length, 0);
    return [
      ["シフト希望", shiftN, "件"], ["確定シフト", confN, "日"], ["チャット", (messages||[]).length, "件"],
      ["通知", (notifs||[]).length, "件"],
      ["申請・代理", (absences||[]).length + (changeReqs||[]).length + (extReqs||[]).length + (subReqs||[]).length, "件"],
      ["ヘルプ依頼", (helpReqs||[]).length, "件"],
    ];
  };
  // includeAll=true（テストモード）: スタッフ・期限・夜の部まで空に戻す
  function doReset(includeAll) {
    const stats = countStats();
    const lines = stats.filter(x => x[1] > 0).map(x => `${x[0]} ${x[1]}${x[2]}`);
    if (includeAll) lines.unshift(`スタッフ ${staff.length}名`);
    setShifts({}); setConfirmed({}); setMessages([]); setHelpReqs([]); setNotifs([]);
    setAbsences([]); setChangeReqs([]); setExtReqs([]); setSubReqs([]);
    if (includeAll) { setStaff([]); setNightDays({}); setDeadlines({}); setExtensions({}); }
    const at = new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    setResetResult({ at, where: includeAll ? "test" : "prod", lines, empty: lines.length === 0 });
    setResetConfirm(false);
    try { window.dispatchEvent(new CustomEvent("cafe-toast", { detail: { icon: "✅", text: lines.length ? "データをリセットしました" : "リセットしました（すでに空でした）" } })); } catch {}
    setTimeout(() => { try { resultRef.current && resultRef.current.scrollIntoView({ behavior: "smooth", block: "center" }); } catch {} }, 120);
  }
  const ResetCard = ({ where }) => (resetResult && resetResult.where === where) ? (
    <div ref={resultRef} style={{background:C.greenBg,border:`1.5px solid ${C.green}`,borderRadius:12,padding:"12px 14px",marginTop:10}}>
      <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:4}}>
        <Icon name="checkCircle" size={22} color={C.green}/>
        <span style={{fontWeight:700,color:C.green,fontSize:14,fontFamily:SANS,flex:1}}>リセットしました</span>
        <span style={{fontSize:12,color:C.g400,fontFamily:SANS}}>{resetResult.at}</span>
      </div>
      <div style={{fontSize:12,color:C.g600,fontFamily:SANS,lineHeight:1.7}}>
        {resetResult.empty ? "消すデータはありませんでした（すでに空の状態です）。" : "削除：" + resetResult.lines.join("・")}
      </div>
      <button onClick={()=>setResetResult(null)}
        style={{marginTop:6,fontSize:12,color:C.g400,background:"none",border:"none",cursor:"pointer",fontFamily:SANS,textDecoration:"underline",padding:0}}>閉じる</button>
    </div>
  ) : null;
  function startEdit(s) { setEditId(s.id); setEditVal(s.name); }
  function saveEdit(id) {
    if (!editVal.trim()) return;
    setStaff(prev=>prev.map(s=>s.id===id?{...s,name:editVal.trim()}:s));
    setEditId(null); setEditVal("");
  }

  return (
    <div style={{padding:"16px 16px 40px"}}>
      <StaffManageSheet target={manage} onClose={()=>setManage(null)} setStaff={setStaff}
        onDelete={t=>{ setManage(null); setDeleteConfirm({id:t.id,name:t.name}); }}/>
      <StaffingSettings ctx={ctx}/>
      <SecuritySettings/>

      {/* PIN unlock requests */}
      {unlockReqs.length>0 && (
        <div style={{marginBottom:18}}>
          <SectionLabel>PIN解除依頼（{unlockReqs.length}件）</SectionLabel>
          {unlockReqs.map(m=>(
            <div key={m.id} style={{background:C.redBg,borderRadius:14,padding:"14px 16px",marginBottom:8,
              border:`1px solid ${C.redLight}`,display:"flex",alignItems:"center",gap:12}}>
              <Icon name="lock" size={24} color={C.amber}/>
              <div style={{flex:1,fontFamily:SANS}}>
                <div style={{fontWeight:700,color:C.red,fontSize:14}}>
                  {staff.find(s=>s.id===m.staffId)?.name} さん
                </div>
                <div style={{fontSize:12,color:C.g500,marginTop:2}}>PINを忘れたため解除を依頼しています</div>
              </div>
              <Btn variant="primary" onClick={()=>resolveUnlock(m)}
                style={{fontSize:12,padding:"8px 14px",background:`${C.green}`}}>
                初期化
              </Btn>
            </div>
          ))}
        </div>
      )}

      <SectionLabel>スタッフ管理</SectionLabel>
      <div style={{background:C.paper,borderRadius:12,padding:"10px 14px",marginBottom:14,
        fontSize:12,color:C.g500,fontFamily:SANS,lineHeight:1.6}}>
        PINは本人が設定するか、「管理」から管理者が設定できます。PINは暗号化して保存され、管理者にも見えません。忘れた場合は「解除依頼」が届きます。
      </div>

      {staff.map((s,i) => (
        <div key={s.id} style={{background:"#fff",borderRadius:12,padding:"12px 14px",marginBottom:8,
          border:`1px solid ${editId===s.id?C.caramel:C.latte}`,transition:"border 0.15s"}}>
          {editId===s.id ? (
            /* 編集モード */
            <div style={{display:"flex",gap:8,alignItems:"center"}}>
              <Avatar name={s.name} idx={i} size={34}/>
              <input style={{...inputSt,flex:1,fontSize:15}} autoFocus
                value={editVal} onChange={e=>setEditVal(e.target.value)}
                onKeyDown={e=>{ if(e.key==="Enter") saveEdit(s.id); if(e.key==="Escape"){setEditId(null);setEditVal("");} }}/>
              <Btn variant="primary" onClick={()=>saveEdit(s.id)}
                style={{fontSize:12,padding:"7px 12px",flexShrink:0}}>保存</Btn>
              <button onClick={()=>{setEditId(null);setEditVal("");}}
                style={{fontSize:12,color:C.g400,background:"none",border:"none",cursor:"pointer",fontFamily:SANS,flexShrink:0,display:"flex"}} aria-label="閉じる"><Icon name="x" size={16}/></button>
            </div>
          ) : (
            /* 通常表示 */
            <div style={{display:"flex",alignItems:"center",gap:12}}>
              <Avatar name={s.name} idx={i} size={34}/>
              <div style={{flex:1}}>
                <div style={{fontWeight:600,fontFamily:SANS,color:C.espresso,fontSize:14}}>{s.name}</div>
                <div style={{fontSize:12,color:s.pin?C.green:C.amber,fontFamily:SANS,marginTop:2}}>
                  {s.pin?"PIN設定済み":"未設定"}
                </div>
              </div>
              <Btn variant="outline" onClick={()=>setManage(s)}
                style={{fontSize:13,minHeight:38,padding:"0 14px",flexShrink:0}}>管理</Btn>
            </div>
          )}
        </div>
      ))}

      {/* 新規スタッフ追加 */}
      <SectionLabel>スタッフを追加</SectionLabel>
      <div style={{background:"#fff",borderRadius:12,padding:"14px",border:`1px solid ${C.latte}`}}>
        <div style={{display:"flex",gap:8,marginBottom:10}}>
          <div style={{flex:1}}>
            <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginBottom:4}}>姓（苗字）</div>
            <input style={{...inputSt,width:"100%",boxSizing:"border-box"}}
              placeholder="例：田中"
              value={newFamily} onChange={e=>setNewFamily(e.target.value)}
              onKeyDown={e=>e.key==="Enter"&&document.getElementById("givenInput")?.focus()}/>
          </div>
          <div style={{flex:1}}>
            <div style={{fontSize:12,color:C.g400,fontFamily:SANS,marginBottom:4}}>名（名前）</div>
            <input id="givenInput" style={{...inputSt,width:"100%",boxSizing:"border-box"}}
              placeholder="例：葵"
              value={newGiven} onChange={e=>setNewGiven(e.target.value)}
              onKeyDown={e=>e.key==="Enter"&&addStaff()}/>
          </div>
        </div>
        {(newFamily||newGiven)&&(
          <div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginBottom:8}}>
            表示名：<strong style={{color:C.espresso}}>{[newFamily,newGiven].filter(Boolean).join(" ")}</strong>
          </div>
        )}
        <Btn variant="primary" full onClick={addStaff}
          disabled={!newFamily.trim()&&!newGiven.trim()}
          style={{justifyContent:"center"}}>
          追加する
        </Btn>
      </div>

      {/* ── スタッフ削除確認モーダル ── */}
      {deleteConfirm && (
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:9999,
          display:"flex",alignItems:"center",justifyContent:"center",padding:24}}>
          <div style={{background:"#fff",borderRadius:22,padding:"28px 24px",
            width:"100%",maxWidth:360,boxShadow:"0 20px 60px rgba(0,0,0,0.35)",textAlign:"center"}}>
            <div style={{width:64,height:64,borderRadius:20,background:C.paper,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 12px"}}><Icon name="trash" size={30} color={C.red}/></div>
            <div style={{fontFamily:SERIF,fontSize:20,color:C.espresso,marginBottom:8}}>
              本当に削除しますか？
            </div>
            <div style={{background:C.paper,borderRadius:12,padding:"12px 16px",marginBottom:12,
              fontSize:15,fontWeight:700,color:C.espresso,fontFamily:SANS}}>
              {deleteConfirm.name}
            </div>
            <div style={{fontSize:12,color:C.g500,fontFamily:SANS,lineHeight:1.7,marginBottom:20}}>
              削除するとこのスタッフはログインできなくなります。<br/>
              シフトデータは残ります。<br/>
              この操作は取り消せません。
            </div>
            <div style={{display:"flex",gap:10}}>
              <button onClick={()=>setDeleteConfirm(null)}
                style={{flex:1,padding:"13px",borderRadius:12,
                  border:`1px solid ${C.latte}`,background:"#fff",
                  color:C.g500,fontSize:14,cursor:"pointer",fontFamily:SANS}}>
                キャンセル
              </button>
              <button onClick={()=>{
                setStaff(prev=>prev.filter(x=>x.id!==deleteConfirm.id));
                fetch(`${FB_URL}/${NS()}/pushSubs/${pushKey(deleteConfirm.id)}.json`,{method:"DELETE"}).catch(()=>{});
                setDeleteConfirm(null);
              }}
                style={{flex:1,padding:"13px",borderRadius:12,border:"none",
                  background:`${C.red}`,
                  color:"#fff",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>
                削除する
              </button>
            </div>
          </div>
        </div>
      )}

      {/* テストモード */}
      <div style={{marginTop:24}}>
        <SectionLabel>テストモード</SectionLabel>
        <div style={{background:testMode?"#FFF7ED":C.paper,borderRadius:12,padding:"14px 16px",
          border:`1px solid ${testMode?"#F97316":C.latte}`,marginBottom:8}}>
          <div style={{fontSize:13,color:C.g600,fontFamily:SANS,lineHeight:1.7,marginBottom:12}}>
            {testMode
              ? "テストモード中です。操作は本番データに影響しません。"
              : "本番データに影響せず、機能を試せるテスト環境に切り替えられます。"}
          </div>
          {testMode ? (
            <div style={{display:"flex",gap:8}}>
              <Btn variant="primary" onClick={()=>doReset(true)} style={{flex:1,justifyContent:"center",fontSize:12,
                background:"#C2570C"}}>
                テストデータをリセット
              </Btn>
              <Btn variant="outline" onClick={()=>setTestMode(false)}
                style={{flex:1,justifyContent:"center",fontSize:12,color:"#F97316",borderColor:"#F97316"}}>
                本番に戻る
              </Btn>
            </div>
          ) : (
            <Btn variant="outline" onClick={()=>setTestMode(true)} full
              style={{justifyContent:"center",color:"#F97316",borderColor:"#F97316"}}>
              テストモードに切り替える
            </Btn>
          )}
          {testMode && <div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginTop:8,lineHeight:1.6}}>
            「リセット」でテスト用のスタッフ登録・シフトなどがすべて空に戻り、新規登録からやり直せます。
          </div>}
          <ResetCard where="test"/>
        </div>
      </div>

      {/* データリセット */}
      <div style={{marginTop:24}}>
        <SectionLabel>データ管理</SectionLabel>
        {!resetConfirm ? (
          <Btn variant="outline" onClick={()=>setResetConfirm(true)}
            style={{color:C.red,borderColor:C.redLight,fontSize:12}}>
            シフト・チャット・通知データをリセット
          </Btn>
        ) : (
          <div style={{background:C.redBg,borderRadius:12,padding:"14px 16px",border:`1px solid ${C.redLight}`}}>
            <div style={{fontWeight:700,color:C.red,fontFamily:SANS,marginBottom:4}}>本当にリセットしますか？</div>
            <div style={{fontSize:12,color:C.g500,fontFamily:SANS,marginBottom:12}}>
              シフト希望・確定シフト・チャット・通知・申請データがすべて消去されます。<br/>
              スタッフ名とPINは保持されます。
            </div>
            <div style={{display:"flex",gap:8}}>
              <Btn variant="primary" onClick={()=>doReset(false)}
                style={{flex:1,justifyContent:"center",fontSize:12,
                  background:`${C.red}`}}>
                リセットする
              </Btn>
              <Btn variant="outline" onClick={()=>setResetConfirm(false)}
                style={{flex:1,justifyContent:"center",fontSize:12}}>
                キャンセル
              </Btn>
            </div>
          </div>
        )}
        <ResetCard where="prod"/>
      </div>
    </div>
  );
}

/* ─── Admin Chat：スタッフ一覧 → 個別トーク ─── */
// チャット：管理者 ⇄ スタッフ、スタッフ ⇄ スタッフ。開いた会話は相手側に「既読」と表示される
function ChatHub({ ctx, me, meName, isAdmin }) {
  const { staff, messages, setMessages, setNotifs } = ctx;
  const [target, setTarget] = useState(null);
  const [input, setInput] = useState("");
  const same = (a,b) => String(a)===String(b);
  const contacts = isAdmin
    ? staff.map((s,i)=>({id:s.id,name:s.name,idx:i}))
    : [{id:0,name:"管理者",idx:-1,admin:true}, ...staff.map((s,i)=>({id:s.id,name:s.name,idx:i})).filter(c=>!same(c.id,me))];
  // 開いている会話の未読を既読にする（画面が見えているときだけ）
  useEffect(()=>{
    if (target===null) return;
    const mark = () => {
      if (document.visibilityState !== "visible") return;
      if (messages.some(m=>same(m.from,target)&&same(m.to,me)&&!m.read))
        setMessages(prev=>prev.map(m=>(same(m.from,target)&&same(m.to,me)&&!m.read)?{...m,read:true,readAt:Date.now()}:m));
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  },[target,messages.length,messages.filter(m=>same(m.to,me)&&!m.read).length]);
  function send() {
    const text = input.trim();
    if (!text || target===null) return;
    const id = Date.now();
    setInput("");
    setMessages(prev=>[...prev,{id,from:me,to:target,text,ts:nowTime(),read:false}]);
    ctx.pushNotif(String(target),"chat",`${meName}：${text.slice(0,80)}${text.length>80?"…":""}`,{msgId:id,from:String(me)});
  }
  function cancel(id) {
    const m = messages.find(x=>x.id===id);
    setMessages(prev=>prev.map(x=>x.id===id?{...x,cancelled:true,text:""}:x));   // 本文も消す
    setNotifs(prev=>prev.filter(n=>n.msgId!==id));                              // 相手の通知からも消す
    if (m) sendPush(String(m.to), `${meName}：メッセージの送信が取り消されました`, "cafe-msg-"+id);   // ロック画面の表示も上書き
  }
  if (target!==null) {
    const c = contacts.find(x=>same(x.id,target));
    return <ChatPane myId={me} toId={target} toName={c?c.name:""} messages={messages}
      input={input} setInput={setInput} onSend={send} onCancel={cancel} onBack={()=>setTarget(null)}/>;
  }
  const rows = contacts.map(c=>{
    const th = messages.filter(m=>(same(m.from,c.id)&&same(m.to,me))||(same(m.from,me)&&same(m.to,c.id)));
    const last = th.reduce((a,m)=>!a||m.id>a.id?m:a,null);
    const unread = th.filter(m=>same(m.from,c.id)&&!m.read&&!m.cancelled).length;
    return {c,last,unread};
  }).sort((a,b)=>(b.unread>0)-(a.unread>0) || (b.last?b.last.id:0)-(a.last?a.last.id:0) || (a.c.admin?-1:0));
  return (
    <div style={{padding:16}}>
      {contacts.length===0 && <EmptyMsg>スタッフが登録されると、ここから個別にやり取りできます。</EmptyMsg>}
      {contacts.length>0 && <div style={{...cardSt,overflow:"hidden"}}>
        {rows.map(({c,last,unread},k)=>(
          <button key={c.id} onClick={()=>setTarget(c.id)}
            style={{display:"flex",alignItems:"center",gap:12,width:"100%",padding:"12px 14px",border:"none",minHeight:68,
              borderTop:k?`1px solid ${C.g100}`:"none",background:"#fff",cursor:"pointer",textAlign:"left",fontFamily:SANS}}>
            {c.admin
              ? <span style={{width:44,height:44,borderRadius:"50%",background:C.espresso,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}><Icon name="lock" size={20} color="#fff"/></span>
              : <Avatar name={c.name} idx={c.idx} size={44}/>}
            <span style={{flex:1,minWidth:0}}>
              <span style={{display:"flex",alignItems:"baseline",gap:8}}>
                <span style={{flex:1,fontSize:16,fontWeight:700,color:C.espresso}}>{c.name}</span>
                {last && <span style={{fontSize:12,color:C.g400}}>{last.ts}</span>}
              </span>
              <span style={{display:"block",fontSize:14,color:unread?C.espresso:C.g500,fontWeight:unread?600:400,marginTop:2,
                whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>
                {last ? (last.cancelled ? "送信が取り消されました" : (same(last.from,me)?"あなた：":"")+last.text) : "メッセージを送る"}
              </span>
            </span>
            {unread>0 && <Badge>{unread}</Badge>}
          </button>
        ))}
      </div>}
      {!isAdmin && <div style={{fontSize:12,color:C.g500,margin:"10px 4px 0",lineHeight:1.6}}>スタッフ同士の会話は、やり取りしている2人だけが見られます。</div>}
    </div>
  );
}
function ChatPane({ myId, toId, toName, messages, input, setInput, onSend, onCancel, onBack }) {
  const same = (a,b) => String(a)===String(b);
  const thread = messages.filter(m=>(same(m.from,myId)&&same(m.to,toId))||(same(m.from,toId)&&same(m.to,myId))).sort((a,b)=>a.id-b.id);
  const endRef = useRef(null);
  const composing = useRef(false);
  const [confirmId, setConfirmId] = useState(null);
  useEffect(()=>{ try { endRef.current && endRef.current.scrollIntoView({block:"end"}); } catch {} }, [thread.length]);
  const dayLabel = id => { const d=new Date(Math.floor(id)); return isNaN(d)?"":`${d.getMonth()+1}月${d.getDate()}日（${jpW(d.getDay())}）`; };
  let prevDay = "";
  // 日本語入力の変換確定(Enter)では送らない。PCのEnterのみ送信（Shift+Enterは改行）
  const onKeyDown = e => {
    if (e.key !== "Enter" || e.shiftKey) return;
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault(); onSend();
  };
  return (
    <div style={{display:"flex",flexDirection:"column",minHeight:"calc(100vh - 56px - 84px - env(safe-area-inset-top) - env(safe-area-inset-bottom))"}}>
      <div style={{display:"flex",alignItems:"center",gap:8,padding:"10px 12px",background:"#fff",borderBottom:`1px solid ${C.latte}`}}>
        {onBack && <button aria-label="一覧に戻る" onClick={onBack} style={{width:36,height:36,border:"none",background:"none",padding:0,color:C.espresso,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}><Icon name="left" size={22}/></button>}
        <div style={{fontFamily:SANS,fontSize:15,fontWeight:700,color:C.espresso,paddingLeft:onBack?0:6}}>{toName}</div>
      </div>
      <div style={{flex:1,padding:"12px 14px 8px",display:"flex",flexDirection:"column",gap:6}}>
        {thread.length===0 && <EmptyMsg>{toName}さんへの最初のメッセージを送りましょう。</EmptyMsg>}
        {thread.map(m=>{
          const isMe = same(m.from,myId);
          const dl = dayLabel(m.id); const showDay = dl && dl!==prevDay; prevDay = dl || prevDay;
          return (
            <div key={m.id}>
              {showDay && <div style={{textAlign:"center",margin:"10px 0 6px"}}><span style={{fontSize:12,color:C.g500,background:C.paper,borderRadius:999,padding:"3px 10px",fontFamily:SANS}}>{dl}</span></div>}
              <div style={{display:"flex",flexDirection:"column",alignItems:isMe?"flex-end":"flex-start"}}>
                {m.cancelled ? (
                  <div style={{fontSize:12,color:C.g400,fontFamily:SANS,padding:"6px 2px"}}>{isMe?"送信を取り消しました":"メッセージが取り消されました"}</div>
                ) : (
                  <div style={{display:"flex",alignItems:"flex-end",gap:6,flexDirection:isMe?"row-reverse":"row",maxWidth:"86%"}}>
                    <div style={{fontFamily:SANS,fontSize:15,lineHeight:1.6,wordBreak:"break-word",whiteSpace:"pre-wrap",padding:"9px 13px",
                      borderRadius:18,borderBottomRightRadius:isMe?6:18,borderBottomLeftRadius:isMe?18:6,
                      background:isMe?C.espresso:m.isHelp?C.redBg:"#fff",color:isMe?"#fff":m.isHelp?C.red:C.espresso,
                      border:isMe?"none":`1px solid ${m.isHelp?C.redLight:C.latte}`}}>{m.text}</div>
                    <span style={{display:"flex",flexDirection:"column",alignItems:isMe?"flex-end":"flex-start",fontSize:12,color:C.g400,fontFamily:SANS,whiteSpace:"nowrap",paddingBottom:2,lineHeight:1.3}}>
                      {isMe && m.read && <span style={{color:C.mocha,fontWeight:600}}>既読</span>}
                      <span>{m.ts}</span>
                    </span>
                  </div>
                )}
                {isMe && !m.cancelled && onCancel && (
                  confirmId===m.id
                    ? <div style={{display:"flex",gap:8,marginTop:4,fontFamily:SANS}}>
                        <button onClick={()=>setConfirmId(null)} style={{fontSize:12,border:`1px solid ${C.latte}`,background:"#fff",borderRadius:999,padding:"4px 12px",color:C.g600,cursor:"pointer"}}>やめる</button>
                        <button onClick={()=>{ onCancel(m.id); setConfirmId(null); }} style={{fontSize:12,border:"none",background:C.red,color:"#fff",borderRadius:999,padding:"4px 12px",fontWeight:700,cursor:"pointer"}}>送信を取り消す</button>
                      </div>
                    : <button onClick={()=>setConfirmId(m.id)} style={{fontSize:12,color:C.g400,background:"none",border:"none",cursor:"pointer",fontFamily:SANS,padding:"3px 2px"}}>取り消す</button>
                )}
              </div>
            </div>
          );
        })}
        <div ref={endRef}/>
      </div>
      <div className="cafe-composer" style={{position:"sticky",bottom:"calc(58px + env(safe-area-inset-bottom))",display:"flex",gap:8,alignItems:"flex-end",padding:"10px 12px",
        borderTop:`1px solid ${C.latte}`,background:"#fff"}}>
        <textarea rows={1} aria-label="メッセージ" placeholder="メッセージを入力"
          value={input} onChange={e=>setInput(e.target.value)} onKeyDown={onKeyDown}
          onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
          style={{...inputSt,flex:1,resize:"none",lineHeight:1.5,maxHeight:120,borderRadius:22,padding:"11px 16px",fontFamily:SANS}}/>
        <button aria-label="送信" onClick={onSend} disabled={!input.trim()}
          style={{width:46,height:46,borderRadius:23,border:"none",background:input.trim()?C.espresso:C.g200,color:"#fff",
            cursor:input.trim()?"pointer":"default",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
          <Icon name="send" size={20}/>
        </button>
      </div>
    </div>
  );
}

/* ─── アイコン（線画SVG・currentColor） ─── */
const ICON_PATHS = {
  calendar:   "M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1z",
  check:      "M5 12.5l4.5 4.5L19 7.5",
  checkCircle:"M8 12.5l3 3 5-6M12 21a9 9 0 100-18 9 9 0 000 18z",
  swap:       "M7 7h12l-3-3M17 17H5l3 3",
  chat:       "M20 12a8 8 0 01-11.6 7.1L4 20l1-4.2A8 8 0 1120 12z",
  bell:       "M18 16V11a6 6 0 10-12 0v5l-1.5 2h15L18 16zM10 20.5a2 2 0 004 0",
  home:       "M4 10.5L12 4l8 6.5V19a1 1 0 01-1 1h-4.5v-5.5h-5V20H5a1 1 0 01-1-1v-8.5z",
  grid:       "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  table:      "M4 5h16v14H4zM4 10h16M9 10v9",
  more:       "M5 12h.01M12 12h.01M19 12h.01",
  menu:       "M4 7h16M4 12h16M4 17h16",
  users:      "M16 19v-1.5a3.5 3.5 0 00-3.5-3.5h-5A3.5 3.5 0 004 17.5V19M10 10.5a3.25 3.25 0 100-6.5 3.25 3.25 0 000 6.5zM20 19v-1.5a3.5 3.5 0 00-2.5-3.35M15.5 4.2a3.25 3.25 0 010 6.1",
  clock:      "M12 7v5l3 2M12 21a9 9 0 100-18 9 9 0 000 18z",
  moon:       "M20 14.5A8 8 0 119.5 4a6.5 6.5 0 0010.5 10.5z",
  sun:        "M12 4V2.5M12 21.5V20M4 12H2.5M21.5 12H20M6.3 6.3L5.2 5.2M18.8 18.8l-1.1-1.1M6.3 17.7l-1.1 1.1M18.8 5.2l-1.1 1.1M12 16a4 4 0 100-8 4 4 0 000 8z",
  settings:   "M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z",
  logout:     "M15 17l5-5-5-5M20 12H9M12 20H5a1 1 0 01-1-1V5a1 1 0 011-1h7",
  left:       "M15 5l-7 7 7 7",
  right:      "M9 5l7 7-7 7",
  down:       "M6 9l6 6 6-6",
  plus:       "M12 5v14M5 12h14",
  x:          "M6 6l12 12M18 6L6 18",
  send:       "M5 12l15-7-5 15-3-6-7-2z",
  alert:      "M12 9v4M12 17h.01M10.3 4.2L2.6 18a2 2 0 001.7 3h15.4a2 2 0 001.7-3L13.7 4.2a2 2 0 00-3.4 0z",
  offline:    "M3 3l18 18M8.5 16.5a5 5 0 017 0M5 13a10 10 0 015.2-2.7M19 13a10 10 0 00-2.4-1.7M2 8.8a15 15 0 014.3-2.6M22 8.8A15 15 0 0011 5.1M12 20h.01",
  lock:       "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3",
  edit:       "M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4",
  trash:      "M5 7h14M10 11v6M14 11v6M6 7l1 12a1 1 0 001 1h8a1 1 0 001-1l1-12M9 7V4h6v3",
  timer:      "M12 8v5l2.5 1.5M9 2h6M12 21a8 8 0 100-16 8 8 0 000 16z",
  flask:      "M9 3h6M10 3v6L4.5 18.2A1.8 1.8 0 006 21h12a1.8 1.8 0 001.5-2.8L14 9V3M7 15h10",
  sos:        "M12 9v4M12 17h.01M12 21a9 9 0 100-18 9 9 0 000 18z",
  external:   "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5",
  inbox:      "M4 13l2.5-8h11L20 13M4 13v6a1 1 0 001 1h14a1 1 0 001-1v-6M4 13h5l1 2h4l1-2h5",
};
function Icon({ name, size=20, color="currentColor", stroke=1.8, style }) {
  const d = ICON_PATHS[name] || ICON_PATHS.more;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{flexShrink:0,display:"block",...style}}>
      <path d={d}/>
    </svg>
  );
}

function MonthNav({ year, month, onPrev, onNext }) {
  const navBtn = {width:40,height:40,borderRadius:12,border:`1px solid ${C.latte}`,background:"#fff",color:C.espresso,
    display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",padding:0};
  return (
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,padding:"14px 16px 10px"}}>
      <button aria-label="前の月" onClick={onPrev} style={navBtn}><Icon name="left" size={18}/></button>
      <div style={{fontFamily:SANS,fontSize:18,fontWeight:700,color:C.espresso,letterSpacing:0.3,fontVariantNumeric:"tabular-nums"}}>
        {year}年<span style={{fontSize:22,margin:"0 2px 0 6px"}}>{month+1}</span>月
      </div>
      <button aria-label="次の月" onClick={onNext} style={navBtn}><Icon name="right" size={18}/></button>
    </div>
  );
}

function Avatar({ name, idx, size=32 }) {
  return (
    <span style={{width:size,height:size,borderRadius:"50%",background:sBg(idx<0?0:idx),color:sColor(idx<0?0:idx),
      display:"flex",alignItems:"center",justifyContent:"center",
      fontWeight:700,fontSize:size*0.42,flexShrink:0,fontFamily:SANS}}>
      {(name||"?")[0]}
    </span>
  );
}

function Badge({ children }) {
  return (
    <span style={{background:C.red,color:"#fff",fontSize:12,fontWeight:700,minWidth:16,height:16,
      borderRadius:8,padding:"0 4px",fontFamily:SANS,lineHeight:"16px",textAlign:"center",display:"inline-block"}}>{children}</span>
  );
}
// アイコンの右上に付ける数字
function DotBadge({ n }) {
  if (!n) return null;
  return (
    <span style={{position:"absolute",top:-4,right:-8,minWidth:17,height:17,padding:"0 4px",borderRadius:9,
      background:C.red,color:"#fff",fontSize:12,fontWeight:700,lineHeight:"17px",textAlign:"center",
      fontFamily:SANS,border:"2px solid #fff",boxSizing:"content-box"}}>{n > 99 ? "99+" : n}</span>
  );
}

function Chip({ children, color, bg }) {
  return (
    <span style={{fontSize:12,borderRadius:999,padding:"3px 9px",background:bg,color,fontWeight:600,
      border:`1px solid ${color}33`,fontFamily:SANS,whiteSpace:"nowrap"}}>{children}</span>
  );
}

function Btn({ variant="primary", children, onClick, full, disabled, style={} }) {
  const base = {display:"flex",alignItems:"center",justifyContent:"center",gap:6,cursor:disabled?"not-allowed":"pointer",
    fontFamily:SANS,borderRadius:12,padding:"11px 18px",minHeight:44,fontSize:14,fontWeight:700,
    opacity:disabled?0.45:1,border:"none",transition:"opacity .15s, transform .05s",boxSizing:"border-box",
    ...(full?{width:"100%"}:{})};
  const variants = {
    primary:{background:C.espresso,color:"#fff"},
    outline:{background:"#fff",border:`1px solid ${C.latte}`,color:C.espresso},
    ghost:{background:"transparent",border:`1px solid ${C.latte}`,color:C.g600,padding:"6px 12px",minHeight:34,fontSize:12,fontWeight:600},
  };
  return <button onClick={onClick} disabled={disabled} style={{...base,...variants[variant],...style}}>{children}</button>;
}

function Divider({ label }) {
  return (
    <div style={{display:"flex",alignItems:"center",gap:10}}>
      <div style={{flex:1,height:1,background:C.latte}}/>
      <span style={{fontSize:12,color:C.g400,fontFamily:SANS}}>{label}</span>
      <div style={{flex:1,height:1,background:C.latte}}/>
    </div>
  );
}

function SectionLabel({ children, right }) {
  return (
    <div style={{display:"flex",alignItems:"baseline",justifyContent:"space-between",gap:8,
      fontFamily:SANS,fontSize:15,fontWeight:700,color:C.espresso,margin:"18px 2px 10px"}}>
      <span>{children}</span>{right}
    </div>
  );
}

function EmptyMsg({ children, style }) {
  return <div style={{textAlign:"center",color:C.g400,fontSize:13,lineHeight:1.7,fontFamily:SANS,padding:"28px 12px",...style}}>{children}</div>;
}
function ErrMsg({ children }) {
  return <div role="alert" style={{textAlign:"center",color:C.red,fontSize:13,fontWeight:600,fontFamily:SANS,margin:"6px 0 2px"}}>{children}</div>;
}
const backBtn = {display:"inline-flex",alignItems:"center",gap:4,background:"none",border:"none",color:C.g500,fontSize:14,
  cursor:"pointer",fontFamily:SANS,marginBottom:14,padding:"4px 0"};

/* ─── 画面の骨組み：上部ヘッダー + 下部タブバー ─── */
function AppHeader({ title, sub, left, right }) {
  return (
    <header style={{position:"sticky",top:0,zIndex:30,background:"rgba(255,255,255,0.94)",
      backdropFilter:"saturate(180%) blur(12px)",WebkitBackdropFilter:"saturate(180%) blur(12px)",
      borderBottom:`1px solid ${C.latte}`,paddingTop:"env(safe-area-inset-top)"}}>
      <div className="cafe-header-inner" style={{height:56,display:"flex",alignItems:"center",gap:10,padding:"0 12px 0 16px"}}>
        {left}
        <div style={{flex:1,minWidth:0}}>
          <div className="cafe-title" style={{fontFamily:SANS,fontSize:17,fontWeight:700,color:C.espresso,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{title}</div>
          {sub && <div style={{fontFamily:SANS,fontSize:12,color:C.g500,marginTop:1,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{sub}</div>}
        </div>
        <div style={{display:"flex",alignItems:"center",gap:4}}>{right}</div>
      </div>
    </header>
  );
}
function HeaderIconBtn({ icon, label, onClick, badge, active }) {
  return (
    <button aria-label={label} onClick={onClick}
      style={{position:"relative",width:42,height:42,borderRadius:12,border:"none",cursor:"pointer",padding:0,
        background:active?C.paper:"transparent",color:C.espresso,display:"flex",alignItems:"center",justifyContent:"center"}}>
      <Icon name={icon} size={22}/><DotBadge n={badge}/>
    </button>
  );
}
function TabBar({ tabs, active, onChange, who, role }) {
  return (
    <>
    <nav aria-label="メインメニュー" className="cafe-tabbar" style={{position:"fixed",left:0,right:0,bottom:0,zIndex:40,background:"rgba(255,255,255,0.97)",
      backdropFilter:"saturate(180%) blur(12px)",WebkitBackdropFilter:"saturate(180%) blur(12px)",
      borderTop:`1px solid ${C.latte}`,paddingBottom:"env(safe-area-inset-bottom)"}}>
      <div style={{maxWidth:480,margin:"0 auto",display:"flex"}}>
        {tabs.map(t => {
          const on = active === t.k;
          return (
            <button key={t.k} onClick={()=>onChange(t.k)} aria-current={on?"page":undefined}
              style={{flex:1,height:58,border:"none",background:"none",cursor:"pointer",padding:"6px 0 4px",
                display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:3,
                color:on?C.espresso:C.g400,fontFamily:SANS}}>
              <span style={{position:"relative"}}>
                <Icon name={t.icon} size={23} stroke={on?2.1:1.7}/><DotBadge n={t.badge}/>
              </span>
              <span style={{fontSize:12,fontWeight:on?700:500,letterSpacing:0.2}}>{t.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
    {/* パソコンでは左側のメニュー */}
    <aside className="cafe-sidebar" aria-label="メインメニュー" style={{position:"fixed",left:0,top:0,bottom:0,width:248,zIndex:40,background:"#fff",
      borderRight:`1px solid ${C.latte}`,flexDirection:"column",padding:"20px 14px",boxSizing:"border-box",fontFamily:SANS}}>
      <div style={{display:"flex",alignItems:"center",gap:10,padding:"4px 8px 22px"}}>
        <span style={{width:38,height:38,borderRadius:11,background:C.espresso,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9z"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8 3c0 1.2 1 1.4 1 2.6M12 3c0 1.2 1 1.4 1 2.6"/>
          </svg></span>
        <span>
          <span style={{display:"block",fontFamily:BRAND,fontSize:20,fontWeight:600,color:C.espresso,lineHeight:1.1}}>Café Shift</span>
          <span style={{display:"block",fontSize:12,color:C.g500,marginTop:2}}>{role==="admin"?"管理者メニュー":"スタッフメニュー"}</span>
        </span>
      </div>
      <nav style={{display:"flex",flexDirection:"column",gap:2}}>
        {tabs.map(t => {
          const on = active === t.k;
          return (
            <button key={t.k} onClick={()=>onChange(t.k)} aria-current={on?"page":undefined}
              style={{display:"flex",alignItems:"center",gap:12,height:46,padding:"0 12px",borderRadius:12,border:"none",cursor:"pointer",
                background:on?C.paper:"transparent",color:on?C.espresso:C.g600,fontFamily:SANS,fontSize:15,fontWeight:on?700:500,textAlign:"left"}}>
              <Icon name={t.icon} size={21} stroke={on?2.1:1.7}/>
              <span style={{flex:1}}>{t.label}</span>
              {t.badge > 0 && <Badge>{t.badge}</Badge>}
            </button>
          );
        })}
      </nav>
      <div style={{marginTop:"auto",display:"flex",alignItems:"center",gap:10,padding:"12px 8px 0",borderTop:`1px solid ${C.g100}`}}>
        <Avatar name={who||""} idx={0} size={32}/>
        <span style={{fontSize:14,fontWeight:600,color:C.espresso,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{who}</span>
      </div>
    </aside>
    </>
  );
}
// 下から出るシート（確認・編集用）
function Sheet({ open, onClose, title, children, footer }) {
  if (!open) return null;
  // ヘッダー（背景ぼかし）の中から開いても画面全体に表示されるよう body 直下に描画
  return createPortal(
    <div onClick={e=>{ if(e.target===e.currentTarget) onClose&&onClose(); }}
      className="cafe-sheet-wrap"
      style={{position:"fixed",inset:0,zIndex:9000,background:"rgba(20,14,10,0.45)",display:"flex",alignItems:"flex-end",justifyContent:"center"}}>
      <div role="dialog" aria-modal="true" aria-label={title} className="cafe-sheet"
        style={{background:"#fff",width:"100%",maxWidth:480,borderRadius:"20px 20px 0 0",maxHeight:"88vh",display:"flex",flexDirection:"column",
          paddingBottom:"env(safe-area-inset-bottom)",animation:"sheetIn .22s ease-out"}}>
        <style>{`@keyframes sheetIn{from{transform:translateY(40px);opacity:.4}to{transform:none;opacity:1}}`}</style>
        <div className="cafe-grab" style={{width:36,height:4,borderRadius:2,background:C.g200,margin:"8px auto 0"}}/>
        <div style={{display:"flex",alignItems:"center",padding:"10px 12px 6px 20px"}}>
          <div style={{flex:1,fontFamily:SANS,fontSize:17,fontWeight:700,color:C.espresso}}>{title}</div>
          {onClose && <button aria-label="閉じる" onClick={onClose} style={{width:40,height:40,border:"none",background:"none",color:C.g500,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}><Icon name="x"/></button>}
        </div>
        <div style={{overflowY:"auto",padding:"4px 20px 16px"}}>{children}</div>
        {footer && <div style={{padding:"10px 20px 16px",borderTop:`1px solid ${C.g100}`,display:"flex",gap:10}}>{footer}</div>}
      </div>
    </div>, document.body
  );
}
// 保存・通信の状態バナー
function SyncBanner({ state, queued, isAdmin }) {
  const denied = state === "denied";
  return (
    <div role="alert" style={{position:"fixed",left:12,right:12,top:"calc(64px + env(safe-area-inset-top))",zIndex:10001,maxWidth:456,margin:"0 auto",
      background:denied?C.red:C.espresso,color:"#fff",borderRadius:14,padding:"11px 14px",display:"flex",gap:10,alignItems:"flex-start",
      fontFamily:SANS,boxShadow:"0 8px 24px rgba(0,0,0,0.22)"}}>
      <Icon name={denied?"lock":"offline"} size={20} style={{marginTop:1}}/>
      <div style={{flex:1,fontSize:12.5,lineHeight:1.6}}>
        {denied ? (<>
          <b style={{fontSize:13}}>データを保存できません</b><br/>
          {isAdmin
            ? "データベースのアクセス権限（Firebaseのルール）が無効になっています。ルールを更新すると自動で再開します。"
            : "管理者の設定が必要な状態です。管理者に連絡してください。"}
        </>) : (<>
          <b style={{fontSize:13}}>オフラインです</b><br/>
          {queued > 0 ? `${queued}件の変更が送信待ちです。電波が戻ると自動で送信します。` : "電波の良い場所で開き直すと最新の内容になります。"}
        </>)}
        {queued > 0 && <div style={{opacity:0.85,marginTop:2}}>この画面を閉じると送信待ちの変更は消えます。</div>}
      </div>
    </div>
  );
}
// 選択肢の切り替え（セグメント）
function Segmented({ options, value, onChange }) {
  return (
    <div role="tablist" style={{display:"flex",background:C.paper,borderRadius:12,padding:3,gap:2}}>
      {options.map(([v,l]) => {
        const on = value === v;
        return (
          <button key={String(v)} role="tab" aria-selected={on} onClick={()=>onChange(v)}
            style={{flex:1,minHeight:36,border:"none",borderRadius:10,cursor:"pointer",fontFamily:SANS,fontSize:13,
              fontWeight:on?700:500,background:on?"#fff":"transparent",color:on?C.espresso:C.g500,
              boxShadow:on?"0 1px 3px rgba(0,0,0,0.08)":"none",padding:"0 8px",whiteSpace:"nowrap"}}>{l}</button>
        );
      })}
    </div>
  );
}
// カード
const cardSt = {background:"#fff",borderRadius:16,border:`1px solid ${C.latte}`,overflow:"hidden"};
/* ─── 通知ベル + 通知一覧 ─── */
// 通知の種類 → 移動先タブ（スタッフ側のタブ名。管理者側は AdminApp で読み替え）
const NOTIF_NAV = {
  submitted: "overview",
  unlock:    "settings",
  chat:      "chat",
  confirmed: "confirmed",
  sos:       "chat",
  absence:   "request",
  change:    "request",
  extreq:    "request",
  subreq:    "request",
  swap:      "request",
  shiftedit: "confirmed",
  offer:     "home",
  open:      "request",
  announce:  "home",
  remind:    "calendar",
  extask:    "deadline",
};
const NOTIF_META = {
  chat:      { icon:"chat",        color:C.blue,  bg:C.blueBg },
  sos:       { icon:"sos",         color:C.red,   bg:C.redBg },
  submitted: { icon:"calendar",    color:C.amber, bg:C.amberBg },
  confirmed: { icon:"checkCircle", color:C.green, bg:C.greenBg },
  unlock:    { icon:"lock",        color:C.red,   bg:C.redBg },
  absence:   { icon:"alert",       color:C.red,   bg:C.redBg },
  change:    { icon:"clock",       color:C.amber, bg:C.amberBg },
  extreq:    { icon:"clock",       color:C.amber, bg:C.amberBg },
  subreq:    { icon:"swap",        color:C.nightAcc, bg:"#EEF0F8" },
  swap:      { icon:"swap",        color:C.nightAcc, bg:"#EEF0F8" },
  shiftedit: { icon:"edit",        color:C.amber, bg:C.amberBg },
  offer:     { icon:"calendar",    color:C.caramel, bg:C.amberBg },
  open:      { icon:"users",       color:C.green, bg:C.greenBg },
  announce:  { icon:"bell",        color:C.espresso, bg:C.paper },
  remind:    { icon:"clock",       color:C.amber, bg:C.amberBg },
  extask:    { icon:"clock",       color:C.amber, bg:C.amberBg },
};
// 先頭の絵文字を取り除く（アイコンは種類から付けるため）
const stripEmoji = t => String(t||"").replace(/^(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2190}-\u{21FF}\u{FE0F}\u{200D}]+\s*)+/u, "");
// 通知の時刻表示：今日なら時刻、それ以外は日付つき
function notifWhen(n) {
  const t = Math.floor(Number(n.id));
  if (!t || t < 1e12) return n.ts || "";
  const d = new Date(t), now = new Date();
  const hm = d.toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit"});
  return d.toDateString() === now.toDateString() ? hm : `${d.getMonth()+1}/${d.getDate()} ${hm}`;
}

function NotifBell({ myId, notifs, setNotifs, onNavigate, isAdmin, onSettings }) {
  const [open, setOpen] = useState(false);
  const myNotifs = notifs.filter(n => String(n.to)===String(myId)).sort((a,b)=>b.id-a.id);
  const unread = myNotifs.filter(n=>!n.read).length;
  const mine = n => String(n.to)===String(myId);
  // 開いている間は未読の印を見せ、閉じたときに既読にする
  function close() { setOpen(false); if (unread) setNotifs(prev=>prev.map(n=>mine(n)&&!n.read?{...n,read:true}:n)); }
  function clearAll() { setNotifs(prev=>prev.filter(n=>!mine(n))); }
  function tap(n) {
    const dest = NOTIF_NAV[n.type];
    setOpen(false);
    setNotifs(prev=>prev.map(x=>mine(x)&&!x.read?{...x,read:true}:x));
    if (dest && onNavigate) onNavigate(dest);
  }
  return (
    <>
      <HeaderIconBtn icon="bell" label={`通知${unread?`（未読${unread}件）`:""}`} onClick={()=>setOpen(true)} badge={unread}/>
      <Sheet open={open} onClose={close} title="通知"
        footer={<>
          {onSettings && <Btn variant="outline" onClick={()=>{ close(); onSettings(); }} style={{flex:1,fontSize:13}}><Icon name="settings" size={17}/>受け取り設定</Btn>}
          <Btn variant="outline" onClick={clearAll} disabled={myNotifs.length===0} style={{flex:1,fontSize:13,color:C.g600}}><Icon name="trash" size={17}/>すべて消去</Btn>
        </>}>
        {myNotifs.length===0 && <EmptyMsg style={{padding:"36px 0"}}>新しい通知はありません</EmptyMsg>}
        {myNotifs.map(n=>{
          const meta = NOTIF_META[n.type] || {icon:"bell",color:C.g500,bg:C.paper};
          return (
            <button key={n.id} onClick={()=>tap(n)}
              style={{display:"flex",gap:12,alignItems:"flex-start",width:"100%",padding:"12px 2px",border:"none",
                borderBottom:`1px solid ${C.g100}`,background:"none",cursor:"pointer",textAlign:"left",fontFamily:SANS}}>
              <span style={{width:36,height:36,borderRadius:12,background:meta.bg,color:meta.color,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
                <Icon name={meta.icon} size={19}/>
              </span>
              <span style={{flex:1,minWidth:0}}>
                <span style={{display:"block",fontSize:14,lineHeight:1.55,color:C.espresso,fontWeight:n.read?400:700}}>{stripEmoji(n.text)}</span>
                <span style={{display:"block",fontSize:11.5,color:C.g400,marginTop:2}}>{notifWhen(n)}</span>
              </span>
              {!n.read && <span aria-label="未読" style={{width:8,height:8,borderRadius:"50%",background:C.red,marginTop:7,flexShrink:0}}/>}
            </button>
          );
        })}
      </Sheet>
    </>
  );
}

/* ═══════════════════════════════════════════════
   STYLE CONSTANTS
═══════════════════════════════════════════════ */
const pageStyle = {
  maxWidth:480, width:"100%", margin:"0 auto",
  minHeight:"100vh", background:C.cream,
  fontFamily:SANS, paddingBottom:"calc(84px + env(safe-area-inset-bottom))",
  overflowX:"clip", position:"relative", color:C.espresso,
};
const topBarStyle = {background:"#fff",borderBottom:`1px solid ${C.latte}`,padding:"11px 16px",
  display:"flex",justifyContent:"space-between",alignItems:"center",position:"sticky",top:0,zIndex:10};
const pillStyle = {borderRadius:20,padding:"5px 12px",cursor:"pointer",fontFamily:SANS,fontSize:12,
  display:"flex",alignItems:"center",gap:4};
const ghostBtn = {background:"none",border:`1px solid ${C.latte}`,borderRadius:10,padding:"6px 12px",
  fontSize:12,cursor:"pointer",fontFamily:SANS,color:C.g500};
const selectSt = {width:"100%",minHeight:46,padding:"10px 34px 10px 12px",borderRadius:12,border:`1px solid ${C.latte}`,
  fontSize:16,background:"#fff",color:C.espresso,fontFamily:SANS,outline:"none",appearance:"none",WebkitAppearance:"none",
  backgroundImage:`url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1 1.5l5 5 5-5' fill='none' stroke='%234A4540' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
  backgroundRepeat:"no-repeat",backgroundPosition:"right 12px center"};
const inputSt = {minHeight:46,padding:"10px 14px",borderRadius:12,border:`1px solid ${C.latte}`,
  fontSize:16,background:"#fff",color:C.espresso,fontFamily:SANS,outline:"none"};



/* ═══════════════════════════════════════════════
   確定シフトの操作（追加・時間変更・外す・交代）
═══════════════════════════════════════════════ */
const sessJa = s => s === "night" ? "夜" : "昼";
const dsLabel = ds => `${parseInt(ds.slice(5,7))}/${parseInt(ds.slice(8))}（${jpW(new Date(ds+"T00:00:00").getDay())}）`;
const firstName = n => String(n || "").split(" ")[0];
// 確定シフトの1日・1部を書き換える（他の人の行はそのまま）
function editConfSlot(setConfirmed, ds, sess, fn) {
  setConfirmed(prev => {
    const mk = ds.slice(0, 7);
    const mo = { ...(prev[mk] || {}) };
    const day = { ...(mo[ds] || {}) };
    day[sess] = fn(asArr(day[sess]).map(e => ({ ...e })));
    if (!day.day) day.day = [];
    if (!day.night) day.night = [];
    mo[ds] = day;
    return { ...prev, [mk]: mo };
  });
}
function findConf(confirmed, ds, sess, staffId) {
  return asArr(((confirmed[ds.slice(0, 7)] || {})[ds] || {})[sess]).find(e => String(e.staffId) === String(staffId)) || null;
}
// 自分の今日以降の確定シフト（全月）
function upcomingOf(confirmed, staffId) {
  const t = todayStr(); const out = [];
  Object.values(confirmed || {}).forEach(mo => Object.entries(mo || {}).forEach(([ds, v]) => {
    if (ds < t) return;
    ["day", "night"].forEach(sess => asArr(v && v[sess]).forEach(e => { if (String(e.staffId) === String(staffId)) out.push({ ds, sess, e }); }));
  }));
  return out.sort((a, b) => a.ds.localeCompare(b.ds) || (a.sess === "day" ? -1 : 1));
}

// 「追加」「交代」などの目印
function EntryTags({ e, compact }) {
  if (!e) return null;
  const tag = (txt, col, bg, title) => (
    <span title={title} style={{display:"inline-flex",alignItems:"center",gap:3,fontSize:compact?9.5:11,fontWeight:700,borderRadius:999,
      padding:compact?"1px 5px":"2px 8px",background:bg,color:col,fontFamily:SANS,whiteSpace:"nowrap",lineHeight:1.4}}>{txt}</span>
  );
  return (
    <>
      {e.added && tag(e.recruited && !compact ? "募集で追加" : e.offered && !compact ? "依頼で追加" : "追加", C.blue, C.blueBg, e.offered ? "管理者の依頼に本人が応じて追加されたシフト" : "希望の提出なしで管理者が追加したシフト")}
      {e.swap && tag(compact ? (e.swap.kind || "交代") : `${e.swap.kind || "交代"}：${firstName(e.swap.from)}→${firstName(e.swap.to)}`, C.nightAcc, "#EEF0F8",
        `${e.swap.from} から ${e.swap.to} に${e.swap.kind || "交代"}`)}
      {e.edited && !compact && tag("時間変更", C.amber, C.amberBg, "確定後に管理者が時間を変更")}
    </>
  );
}

// 時間の選択（開始・終了）
function TimeRangePicker({ sess, start, end, onChange }) {
  const times = sess === "night" ? NIGHT_TIMES : DAY_TIMES;
  const starts = ["OP", ...times.filter(t => !isSentinel(t))];
  const ends = endOptionsFor(start, times);
  const endVal = ends.includes(end) ? end : ends[0];
  useEffect(() => { if (endVal !== end) onChange(start, endVal); }, [start, endVal]);
  return (
    <div style={{display:"flex",gap:10,alignItems:"flex-end"}}>
      <label style={{flex:1,fontSize:13,color:C.g500,fontFamily:SANS}}>開始
        <select aria-label="開始時間" style={{...selectSt,marginTop:4}} value={start} onChange={e=>onChange(e.target.value, end)}>
          {starts.map(t=><option key={t} value={t}>{t}</option>)}
        </select>
      </label>
      <span style={{paddingBottom:13,color:C.g400}}>〜</span>
      <label style={{flex:1,fontSize:13,color:C.g500,fontFamily:SANS}}>終了
        <select aria-label="終了時間" style={{...selectSt,marginTop:4}} value={endVal} onChange={e=>onChange(start, e.target.value)}>
          {ends.map(t=><option key={t} value={t}>{t}</option>)}
        </select>
      </label>
    </div>
  );
}

// 管理者：確定シフトの時間変更・外す・延長依頼
function ConfirmedEditSheet({ edit, onClose, ctx, onRequestExt }) {
  const [st, setSt] = useState(""); const [en, setEn] = useState(""); const [confirmRemove, setConfirmRemove] = useState(false);
  const [mode, setMode] = useState("time"); const [other, setOther] = useState(""); const [pSt, setPSt] = useState(""); const [pEn, setPEn] = useState(""); const [err, setErr] = useState("");
  useEffect(() => { if (edit) { setSt(edit.entry.start); setEn(edit.entry.end); setConfirmRemove(false); setMode("time"); setOther(""); setPSt(edit.entry.start); setPEn(edit.entry.end); setErr(""); } }, [edit && `${edit.ds}${edit.sess}${edit.entry.staffId}`]);
  if (!edit) return null;
  const { ds, sess, entry } = edit;
  const si = ctx.staff.findIndex(s => String(s.id) === String(entry.staffId));
  function save() {
    editConfSlot(ctx.setConfirmed, ds, sess, arr => arr.map(e => String(e.staffId) === String(entry.staffId)
      ? { ...e, start: st, end: en, edited: true, editedAt: Date.now() } : e));
    ctx.pushNotif(String(entry.staffId), "shiftedit", `${dsLabel(ds)}${sessJa(sess)}のシフトが ${st}〜${en} に変更されました`);
    onClose();
  }
  function remove() {
    editConfSlot(ctx.setConfirmed, ds, sess, arr => arr.filter(e => String(e.staffId) !== String(entry.staffId)));
    ctx.pushNotif(String(entry.staffId), "shiftedit", `${dsLabel(ds)}${sessJa(sess)}（${entry.start}〜${entry.end}）のシフトが取り消されました`);
    onClose();
  }
  const changed = st !== entry.start || en !== entry.end;
  const candidates = ctx.staff.filter(s => String(s.id) !== String(entry.staffId) && !findConf(ctx.confirmed, ds, sess, s.id));
  const sp = splitShift(entry, { start:pSt, end:pEn }, sess);
  function doSplit() {
    const o = ctx.staff.find(s => String(s.id) === String(other));
    if (!o) { setErr("任せる人を選んでください"); return; }
    if (sp.err) { setErr(sp.err); return; }
    const now = Date.now();
    editConfSlot(ctx.setConfirmed, ds, sess, arr => sp.whole
      ? arr.map(e => String(e.staffId) === String(entry.staffId) ? { ...e, staffId:o.id, name:o.name, swap:{ kind:"交代", from:entry.name, to:o.name, at:now } } : e)
      : [...arr.map(e => String(e.staffId) === String(entry.staffId) ? { ...e, start:sp.rest.start, end:sp.rest.end, edited:true, editedAt:now } : e),
         { staffId:o.id, name:o.name, start:pSt, end:pEn, swap:{ kind:"一部交代", from:entry.name, to:o.name, at:now } }]);
    if (sp.whole) {
      ctx.pushNotif(String(entry.staffId), "shiftedit", `${dsLabel(ds)}${sessJa(sess)}のシフト（${entry.start}〜${entry.end}）は${o.name}さんに交代になりました`);
      ctx.pushNotif(String(o.id), "shiftedit", `${dsLabel(ds)}${sessJa(sess)}の部 ${entry.start}〜${entry.end} にシフトが入りました（${entry.name}さんと交代）`);
    } else {
      ctx.pushNotif(String(entry.staffId), "shiftedit", `${dsLabel(ds)}${sessJa(sess)}のシフトが ${sp.rest.start}〜${sp.rest.end} に変わりました（${pSt}〜${pEn} は${o.name}さん）`);
      ctx.pushNotif(String(o.id), "shiftedit", `${dsLabel(ds)}${sessJa(sess)}の部 ${pSt}〜${pEn} にシフトが入りました（${entry.name}さんの一部を交代）`);
    }
    onClose();
  }
  return (
    <Sheet open onClose={onClose} title="確定シフトを変更"
      footer={mode === "split"
        ? <Btn full onClick={doSplit} disabled={!other || !!sp.err}>この内容で分ける</Btn>
        : confirmRemove
        ? <><Btn variant="outline" onClick={()=>setConfirmRemove(false)} style={{flex:1}}>やめる</Btn><Btn onClick={remove} style={{flex:2,background:C.red}}>シフトから外す</Btn></>
        : <><Btn variant="outline" onClick={()=>setConfirmRemove(true)} style={{flex:1,color:C.red,borderColor:C.redLight}}>外す</Btn><Btn onClick={save} disabled={!changed} style={{flex:2}}>この時間に変更</Btn></>}>
      <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:14}}>
        <Avatar name={entry.name} idx={si} size={40}/>
        <div style={{flex:1}}>
          <div style={{fontSize:16,fontWeight:700,fontFamily:SANS}}>{entry.name}</div>
          <div style={{fontSize:13,color:C.g500,fontFamily:SANS}}>{dsLabel(ds)} {sess==="night"?"夜の部":"昼の部"}・今は {entry.start}〜{entry.end}</div>
          <div style={{display:"flex",gap:4,flexWrap:"wrap",marginTop:4}}><EntryTags e={entry}/></div>
        </div>
      </div>
      {!confirmRemove && <div style={{marginBottom:12}}>
        <Segmented options={[["time","時間を変える"],["split","一部を他の人に"]]} value={mode} onChange={v=>{ setMode(v); setErr(""); }}/>
      </div>}
      {mode === "split" && !confirmRemove ? <>
          <label style={{display:"block",fontSize:13,fontWeight:700,color:C.espresso,fontFamily:SANS}}>任せる人
            <select aria-label="任せる人" style={{...selectSt,marginTop:4}} value={other} onChange={e=>{ setOther(e.target.value); setErr(""); }}>
              <option value="">{candidates.length ? "選んでください" : "この時間帯に入れる人がいません"}</option>
              {candidates.map(s=><option key={s.id} value={String(s.id)}>{s.name}</option>)}
            </select></label>
          <div style={{fontSize:13,fontWeight:700,color:C.espresso,margin:"12px 0 6px"}}>任せる時間（{entry.start}〜{entry.end} の最初か最後）</div>
          <TimeRangePicker sess={sess} start={pSt} end={pEn} onChange={(a,b)=>{ setPSt(a); setPEn(b); setErr(""); }}/>
          <div style={{fontSize:14,fontWeight:700,marginTop:10,lineHeight:1.6,color:sp.err?C.red:C.espresso}}>
            {sp.err ? sp.err : sp.whole ? "全部の時間を交代します"
              : `${firstName(entry.name)}さん ${sp.rest.start}〜${sp.rest.end}／${other ? firstName((ctx.staff.find(s=>String(s.id)===String(other))||{}).name) + "さん" : "任せる人"} ${pSt}〜${pEn}`}</div>
          <div style={{fontSize:13,color:C.espresso,marginTop:6,lineHeight:1.6}}>すぐ確定シフトに反映され、2人に通知が届きます。</div>
          {err && <ErrMsg>{err}</ErrMsg>}
        </>
      : confirmRemove
        ? <div style={{background:C.redBg,color:C.red,borderRadius:12,padding:"12px 14px",fontSize:14,lineHeight:1.6}}>{entry.name}さんをこの日のシフトから外します。本人に通知が届きます。</div>
        : <>
          <TimeRangePicker sess={sess} start={st} end={en} onChange={(a,b)=>{ setSt(a); setEn(b); }}/>
          <div style={{fontSize:12,color:C.g500,marginTop:10,lineHeight:1.6}}>変更するとすぐ確定シフトに反映され、本人に通知が届きます。</div>
          {onRequestExt && (
            <button onClick={()=>{ onClose(); onRequestExt(ds, sess, entry); }}
              style={{marginTop:12,minHeight:44,border:"none",background:"none",color:C.mocha,fontWeight:700,fontSize:14,cursor:"pointer",padding:0,fontFamily:SANS}}>
              本人に延長をお願いする（同意をもらってから反映）</button>
          )}
        </>}
    </Sheet>
  );
}

// 管理者：希望の提出がなくてもシフトを追加する
function AddShiftSheet({ open, onClose, ctx, defaultDate, defaultSess, defaultHow }) {
  const { staff, nightDays, setNightDays, confirmed } = ctx;
  const [sid, setSid] = useState(""); const [ds, setDs] = useState(""); const [sess, setSess] = useState("day");
  const [st, setSt] = useState("OP"); const [en, setEn] = useState("CL"); const [err, setErr] = useState("");
  const [how, setHow] = useState("ask"); const [note, setNote] = useState(""); const [need, setNeed] = useState(1);
  useEffect(() => { if (open) { setSid(staff[0] ? String(staff[0].id) : ""); setDs(defaultDate || todayStr()); setSess(defaultSess || "day"); setSt("OP"); setEn("CL"); setErr(""); setHow(defaultHow || "ask"); setNote(""); setNeed(1); } }, [open]);
  if (!open) return null;
  function save() {
    if (how === "open") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) { setErr("日付を選んでください"); return; }
      const o = { id: Date.now(), ds, sess, start: st, end: en, need, note: note.trim(), applicants: [], filled: [], status: "open", createdAt: Date.now() };
      ctx.setOpenShifts(prev => [...asArr(prev), o].slice(-200));
      staff.filter(x => !findConf(confirmed, ds, sess, x.id)).forEach(x =>
        ctx.pushNotif(String(x.id), "open", `シフトの募集：${offerSlot(o)}（${need}人）入れる人は立候補してください${o.note?`。${o.note}`:""}`));
      onClose("open"); return;
    }
    const s = staff.find(x => String(x.id) === String(sid));
    if (!s) { setErr("スタッフを選んでください"); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) { setErr("日付を選んでください"); return; }
    if (findConf(confirmed, ds, sess, s.id)) { setErr(`${s.name}さんはこの日の${sessJa(sess)}の部にすでに入っています。時間を変える場合は確定シフトをタップしてください`); return; }
    if (how === "ask") {
      if (asArr(ctx.offers).some(o => o.status==="pending" && String(o.staffId)===String(s.id) && o.ds===ds && o.sess===sess)) { setErr("同じ日の依頼をすでに送っています（返事待ち）"); return; }
      const o = { id: Date.now(), staffId: s.id, name: s.name, ds, sess, start: st, end: en, note: note.trim(), status: "pending", createdAt: Date.now() };
      ctx.setOffers(prev => [...asArr(prev), o].slice(-300));
      ctx.pushNotif(String(s.id), "offer", `管理者からシフトの依頼：${offerSlot(o)} に入れますか？${o.note?`（${o.note}）`:""}`);
      onClose("ask"); return;
    }
    if (sess === "night" && !nightDays[ds]) setNightDays(prev => ({ ...prev, [ds]: true }));
    editConfSlot(ctx.setConfirmed, ds, sess, arr => [...arr, { staffId: s.id, name: s.name, start: st, end: en, added: true, addedAt: Date.now() }]);
    ctx.pushNotif(String(s.id), "shiftedit", `${dsLabel(ds)}${sessJa(sess)}の部 ${st}〜${en} にシフトが追加されました`);
    onClose(true);
  }
  return (
    <Sheet open onClose={()=>onClose(false)} title="シフトを追加・依頼" footer={<Btn full onClick={save}>{how==="ask"?"依頼を送る":how==="open"?"全員に募集する":"追加して確定する"}</Btn>}>
      <Segmented options={[["ask","本人に依頼"],["open","全員に募集"],["direct","すぐ確定"]]} value={how} onChange={setHow}/>
      <div style={{fontSize:13,color:C.g500,lineHeight:1.6,margin:"8px 0 12px"}}>{how==="ask"
        ? "本人に「入れますか？」と依頼します。「入れます」と答えると確定シフトに入り、入れない場合は理由が届きます。"
        : how==="open" ? "その日に入っていない全員に通知します。立候補した人の中から、ホームで決められます。"
        : "希望の提出がない日でも、すぐ確定シフトに入れます。本人に通知が届きます。"}</div>
      {how!=="open" && <label style={{display:"block",fontSize:13,color:C.g500,fontFamily:SANS}}>スタッフ
        <select aria-label="スタッフ" style={{...selectSt,marginTop:4}} value={sid} onChange={e=>setSid(e.target.value)}>
          {staff.map(s=><option key={s.id} value={String(s.id)}>{s.name}</option>)}
        </select>
      </label>}
      {how==="open" && <label style={{display:"block",fontSize:13,color:C.g500,fontFamily:SANS}}>募集する人数
        <select aria-label="募集する人数" style={{...selectSt,marginTop:4}} value={need} onChange={e=>setNeed(Number(e.target.value))}>
          {[1,2,3,4,5].map(n=><option key={n} value={n}>{n}人</option>)}
        </select></label>}
      <label style={{display:"block",fontSize:13,color:C.g500,fontFamily:SANS,marginTop:12}}>日付
        <input aria-label="日付" type="date" value={ds} onChange={e=>setDs(e.target.value)} style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:4}}/>
      </label>
      <div style={{marginTop:12}}>
        <Segmented options={[["day","昼の部"],["night","夜の部"]]} value={sess}
          onChange={v=>{ setSess(v); setSt("OP"); setEn("CL"); }}/>
      </div>
      {sess==="night" && ds && !nightDays[ds] && <div style={{fontSize:12,color:C.amber,marginTop:6}}>この日は夜の部が開いていません。追加すると夜の部も開きます。</div>}
      <div style={{marginTop:12}}><TimeRangePicker sess={sess} start={st} end={en} onChange={(a,b)=>{ setSt(a); setEn(b); }}/></div>
      {how!=="direct" && <label style={{display:"block",fontSize:13,color:C.g500,fontFamily:SANS,marginTop:12}}>メッセージ（任意）
        <textarea aria-label="依頼メッセージ" rows={2} value={note} onChange={e=>setNote(e.target.value)} placeholder="例：団体予約が入ったので、もし入れたらお願いします"
          style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:4,minHeight:60,resize:"vertical",fontSize:15,lineHeight:1.5}}/></label>}
      {err && <ErrMsg>{err}</ErrMsg>}
    </Sheet>
  );
}

// 確定シフトの一覧表：誰が・いつ・誰と重なっているか
function ConfirmedTable({ ctx, staffView, userId, dates, onCell }) {
  const { staff, confirmed, nightDays, monthKey } = ctx;
  const mConf = confirmed[monthKey] || {};
  const me = staffView ? String(userId) : null;
  const short = n => { const f = firstName(n); return f.length > 4 ? f.slice(0, 4) : f; };
  const cols = staffView ? [...staff.filter(s=>String(s.id)===me), ...staff.filter(s=>String(s.id)!==me)] : staff;
  const th = { position:"sticky", top:0, zIndex:2, background:"#FAFAF8", padding:"8px 4px", fontSize:12, color:C.g600, fontFamily:SANS,
               fontWeight:700, borderBottom:`1px solid ${C.latte}`, textAlign:"center" };
  // 一緒に入る人のまとめ（スタッフ画面）
  const together = {};
  if (me) dates.forEach(ds => ["day","night"].forEach(sess => {
    if (sess==="night" && !nightDays[ds]) return;
    const arr = asArr(mConf[ds] && mConf[ds][sess]); const mine = arr.find(e=>String(e.staffId)===me);
    if (!mine) return;
    arr.forEach(e => { if (String(e.staffId)===me) return; const ov = overlapLabel(mine, e, sess);
      if (ov) (together[e.staffId] = together[e.staffId] || { name:e.name, items:[] }).items.push(`${parseInt(ds.slice(8))}日${sess==="night"?"夜":""} ${ov}`); });
  }));
  if (dates.length === 0) return <EmptyMsg>この月の確定シフトはまだありません。</EmptyMsg>;
  return (<>
    <div className="cafe-grid-wrap" style={{margin:"0 12px",border:`1px solid ${C.latte}`,borderRadius:16,overflow:"auto",maxHeight:"calc(100vh - 260px)",minHeight:160,background:"#fff",WebkitOverflowScrolling:"touch"}}>
      <table style={{borderCollapse:"separate",borderSpacing:0,minWidth:"100%"}}>
        <thead><tr>
          <th style={{...th,left:0,zIndex:4,minWidth:62,textAlign:"left",paddingLeft:12}}>日付</th>
          {cols.map(s=>{ const i = staff.findIndex(x=>x.id===s.id); const isMe = me && String(s.id)===me;
            return <th key={s.id} style={{...th,minWidth:78,background:isMe?"#FBF3E6":"#FAFAF8"}}>
              <div style={{display:"flex",justifyContent:"center"}}><Avatar name={s.name} idx={i} size={24}/></div>
              <div style={{marginTop:3,whiteSpace:"nowrap",color:isMe?C.caramel:C.g600}}>{isMe?"あなた":short(s.name)}</div></th>; })}
          <th style={{...th,minWidth:40}}>人数</th>
        </tr></thead>
        <tbody>
          {dates.map(ds => {
            const dow = new Date(ds+"T00:00:00").getDay();
            const sessions = nightDays[ds] ? ["day","night"] : ["day"];
            const lists = Object.fromEntries(sessions.map(s=>[s, asArr(mConf[ds] && mConf[ds][s])]));
            const n = new Set(sessions.flatMap(s=>lists[s].map(e=>String(e.staffId)))).size;
            const td = { padding:"5px 4px", borderBottom:`1px solid ${C.g100}`, verticalAlign:"middle", textAlign:"center", background:"#fff" };
            return (
              <tr key={ds}>
                <td style={{...td,position:"sticky",left:0,zIndex:1,textAlign:"left",paddingLeft:12,borderRight:`1px solid ${C.g100}`}}>
                  <div style={{fontFamily:SANS,fontSize:14,fontWeight:700,whiteSpace:"nowrap",fontVariantNumeric:"tabular-nums",
                    color:dow===0?C.red:dow===6?C.nightAcc:C.espresso}}>{parseInt(ds.slice(8))}<span style={{fontSize:12,fontWeight:500,marginLeft:2}}>{jpW(dow)}</span></div>
                </td>
                {cols.map(s => {
                  const isMe = me && String(s.id)===me;
                  return (
                    <td key={s.id} style={{...td,background:isMe?"#FFFBF4":"#fff"}}>
                      {sessions.map(sess => {
                        const e = lists[sess].find(x=>String(x.staffId)===String(s.id));
                        if (!e) return <span key={sess} style={{display:"block",color:C.g300,fontSize:12,margin:"6px 0"}}>–</span>;
                        const mine = me ? lists[sess].find(x=>String(x.staffId)===me) : null;
                        const ov = mine && !isMe ? overlapLabel(mine, e, sess) : null;
                        const tone = isMe ? { b:C.caramel, bg:C.caramel, c:"#fff" } : ov ? { b:C.green, bg:C.greenBg, c:C.green } : { b:C.g200, bg:"#fff", c:C.espresso };
                        const Tag = onCell ? "button" : "div";
                        return (
                          <Tag key={sess} onClick={onCell ? ()=>onCell(ds, sess, e) : undefined}
                            aria-label={`${e.name} ${ds} ${sessJa(sess)} ${e.start}-${e.end}${ov?`、あなたと${ov}が重なる`:""}`}
                            style={{display:"flex",flexDirection:"column",alignItems:"center",gap:1,width:"100%",boxSizing:"border-box",margin:"2px 0",padding:"4px 3px",
                              borderRadius:9,border:`1.5px solid ${tone.b}`,background:tone.bg,color:tone.c,fontSize:12,fontWeight:700,fontFamily:SANS,
                              lineHeight:1.2,fontVariantNumeric:"tabular-nums",cursor:onCell?"pointer":"default"}}>
                            {nightDays[ds] && <span style={{fontSize:12,opacity:0.75}}>{sess==="night"?"夜":"昼"}</span>}
                            <span>{e.start}</span><span>–{e.end}</span>
                            {(e.added || e.swap) && <span style={{display:"flex",gap:2,marginTop:1}}><EntryTags e={e} compact/></span>}
                          </Tag>
                        );
                      })}
                    </td>
                  );
                })}
                {(() => { const need = sessions.reduce((a,se)=>a+needOf(ctx.staffing,ds,se),0); const short = !staffView && need>0 && n<need;
                  return <td style={{...td,fontFamily:SANS,fontSize:15,fontWeight:700,color:short?C.red:C.espresso,background:short?C.redBg:"#fff"}}>{n}
                    {short && <div style={{fontSize:12}}>必要{need}</div>}</td>; })()}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    <div style={{display:"flex",flexWrap:"wrap",gap:12,margin:"10px 16px 0",fontSize:12,color:C.g500,fontFamily:SANS}}>
      {me && <span style={{display:"inline-flex",alignItems:"center",gap:5}}><span style={{width:12,height:12,borderRadius:4,background:C.caramel}}/>あなた</span>}
      {me && <span style={{display:"inline-flex",alignItems:"center",gap:5}}><span style={{width:12,height:12,borderRadius:4,background:C.greenBg,border:`1.5px solid ${C.green}`}}/>あなたと時間が重なる人</span>}
      {onCell && <span>マスをタップすると時間を変更できます</span>}
    </div>
    {me && (
      <div style={{margin:"14px 16px 0"}}>
        <SectionLabel>一緒に入る人</SectionLabel>
        {Object.keys(together).length === 0
          ? <div style={{fontSize:13,color:C.g500}}>この月は、時間が重なる人はいません。</div>
          : <div style={{...cardSt,overflow:"hidden"}}>
              {Object.entries(together).sort((a,b)=>b[1].items.length-a[1].items.length).map(([id,v],k)=>(
                <div key={id} style={{display:"flex",gap:12,padding:"12px 14px",borderTop:k?`1px solid ${C.g100}`:"none",alignItems:"flex-start"}}>
                  <Avatar name={v.name} idx={staff.findIndex(s=>String(s.id)===String(id))} size={34}/>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:15,fontWeight:700,color:C.espresso}}>{v.name}<span style={{fontSize:13,color:C.green,fontWeight:700,marginLeft:8}}>{v.items.length}回</span></div>
                    <div style={{fontSize:13,color:C.g500,marginTop:2,lineHeight:1.6,fontVariantNumeric:"tabular-nums"}}>{v.items.join("、")}</div>
                  </div>
                </div>
              ))}
            </div>}
      </div>
    )}
  </>);
}

/* ─── スタッフ同士のシフト交代 ─── */
function SwapCenter({ user, ctx }) {
  const { staff, confirmed, swapReqs, setSwapReqs } = ctx;
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState("");
  const me = String(user.id);
  const incoming = asArr(swapReqs).filter(r => String(r.toId)===me && r.status==="pending");
  const mine = asArr(swapReqs).filter(r => (String(r.fromId)===me || (String(r.toId)===me && r.status!=="pending"))
    && (["pending","awaiting_admin"].includes(r.status) || Date.now() - (r.doneAt||0) < 7*864e5)).slice(-6).reverse();
  const slot = x => x ? `${dsLabel(x.ds)}${sessJa(x.sess)} ${x.part ? `${x.part.start}〜${x.part.end}（${x.start}〜${x.end}の一部）` : `${x.start}〜${x.end}`}` : "";

  function accept(r) {
    const a = findConf(confirmed, r.a.ds, r.a.sess, r.fromId);
    const b = r.b ? findConf(confirmed, r.b.ds, r.b.sess, r.toId) : null;
    if (!a || (r.b && !b)) { setResult("シフトの内容が変わっているため、引き受けられませんでした。依頼した人に確認してください"); return; }
    if (findConf(confirmed, r.a.ds, r.a.sess, r.toId)) { setResult("あなたはその日すでにシフトに入っています"); return; }
    if (r.b && findConf(confirmed, r.b.ds, r.b.sess, r.fromId)) { setResult(`${r.fromName}さんはあなたのシフトの日にすでに入っています`); return; }
    const kind = r.b ? "交換" : "交代";
    setSwapReqs(prev => asArr(prev).map(x => x.id===r.id ? { ...x, status:"awaiting_admin", acceptedAt:Date.now() } : x));
    const detail = r.b ? `${slot(r.a)} ⇄ ${slot(r.b)}` : slot(r.a);
    ctx.pushNotif(String(r.fromId), "swap", `${user.name}さんが${kind}を引き受けました。管理者の承認待ちです：${detail}`);
    ctx.pushNotif("0", "swap", `【承認待ち】シフト${kind}：${r.fromName} → ${user.name}（${detail}）${r.note?` 理由：${r.note}`:""}`);
    setResult("引き受けました。管理者が承認すると確定シフトに反映されます");
  }
  function decline(r) {
    setSwapReqs(prev => asArr(prev).map(x => x.id===r.id ? { ...x, status:"declined", doneAt:Date.now() } : x));
    ctx.pushNotif(String(r.fromId), "swap", `${user.name}さんは交代の依頼（${slot(r.a)}）を受けられませんでした`);
  }
  function cancelReq(r) {
    setSwapReqs(prev => asArr(prev).map(x => x.id===r.id ? { ...x, status:"cancelled", doneAt:Date.now() } : x));
    ctx.pushNotif(String(r.toId), "swap", `${r.fromName}さんが交代の依頼（${slot(r.a)}）を取り消しました`);
    if (r.status==="awaiting_admin") ctx.pushNotif("0", "swap", `${r.fromName}さんが交代の依頼（${slot(r.a)}）を取り消しました`);
  }
  const stat = { pending:["相手の返事待ち",C.amber,C.amberBg], awaiting_admin:["管理者の承認待ち",C.nightAcc,"#EEF0F8"],
    approved:["承認・反映済み",C.green,C.greenBg], accepted:["交代済み",C.green,C.greenBg], rejected:["承認されず",C.red,C.redBg],
    declined:["断られました",C.red,C.redBg], cancelled:["取り消し",C.g500,C.g100] };
  return (
    <div style={{padding:"4px 16px 0"}}>
      {incoming.map(r => (
        <div key={r.id} style={{background:"#fff",border:`1.5px solid ${C.nightAcc}`,borderRadius:16,padding:"14px 16px",marginBottom:10}}>
          <div style={{display:"flex",alignItems:"center",gap:8,fontSize:13,fontWeight:700,color:C.nightAcc}}><Icon name="swap" size={17}/>交代の依頼が届いています</div>
          <div style={{fontSize:16,fontWeight:800,color:C.espresso,marginTop:6}}>{r.fromName}さんから</div>
          <div style={{fontSize:14,color:C.espresso,marginTop:6,lineHeight:1.7}}>
            {r.b ? <>あなたが入る：<b>{slot(r.a)}</b><br/>{r.fromName}さんが入る：<b>{slot(r.b)}</b></>
                 : <>代わりに入ってほしいシフト：<b>{slot(r.a)}</b></>}
          </div>
          {r.note && <div style={{fontSize:13,color:C.g600,background:C.paper,borderRadius:10,padding:"8px 10px",marginTop:8}}>{r.note}</div>}
          <div style={{display:"flex",gap:10,marginTop:12}}>
            <Btn variant="outline" onClick={()=>decline(r)} style={{flex:1}}>今回は無理</Btn>
            <Btn onClick={()=>accept(r)} style={{flex:2,background:C.nightAcc}}>引き受ける</Btn>
          </div>
        </div>
      ))}
      {result && <div role="status" style={{background:C.greenBg,color:C.green,borderRadius:12,padding:"10px 12px",fontSize:14,marginBottom:10,display:"flex",gap:8,alignItems:"center"}}>
        <span style={{flex:1}}>{result}</span><button aria-label="閉じる" onClick={()=>setResult("")} style={{border:"none",background:"none",color:C.green,cursor:"pointer",display:"flex"}}><Icon name="x" size={16}/></button></div>}
      <button onClick={()=>setOpen(true)}
        style={{display:"flex",alignItems:"center",gap:12,width:"100%",minHeight:64,padding:"12px 14px",borderRadius:16,border:`1px solid ${C.g200}`,
          background:"#fff",cursor:"pointer",textAlign:"left",fontFamily:SANS,color:C.espresso}}>
        <span style={{width:42,height:42,borderRadius:12,background:"#EEF0F8",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}><Icon name="swap" size={22} color={C.nightAcc}/></span>
        <span style={{flex:1}}><span style={{display:"block",fontSize:16,fontWeight:700}}>スタッフに交代を頼む</span>
          <span style={{display:"block",fontSize:13,color:C.g500,marginTop:2}}>相手が引き受けたあと、管理者が承認すると確定シフトに反映されます</span></span>
        <Icon name="right" size={18} color={C.g300}/>
      </button>
      {mine.length>0 && (
        <div style={{marginTop:10}}>
          {mine.map(r => { const [t,c,bg] = stat[r.status] || stat.pending; return (
            <div key={r.id} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 12px",background:"#fff",border:`1px solid ${C.g200}`,borderRadius:12,marginBottom:6}}>
              <div style={{flex:1,minWidth:0,fontSize:13,color:C.espresso,lineHeight:1.5}}>
                {String(r.fromId)===me ? <><b>{r.toName}</b>さんへ</> : <><b>{r.fromName}</b>さんから</>}：{slot(r.a)}{r.b && <> ⇄ {slot(r.b)}</>}
                {r.adminMemo && <div style={{fontSize:12,color:C.g500,marginTop:2}}>管理者メモ：{r.adminMemo}</div>}
              </div>
              <span style={{fontSize:12,fontWeight:700,color:c,background:bg,borderRadius:999,padding:"3px 9px",whiteSpace:"nowrap"}}>{t}</span>
              {String(r.fromId)===me && ["pending","awaiting_admin"].includes(r.status) && <button onClick={()=>cancelReq(r)} style={{fontSize:12,border:"none",background:"none",color:C.g500,cursor:"pointer",fontFamily:SANS,minHeight:36}}>取り消す</button>}
            </div>
          ); })}
        </div>
      )}
      {open && <SwapSheet user={user} ctx={ctx} onClose={(msg)=>{ setOpen(false); if (msg) setResult(msg); }}/>}
    </div>
  );
}

function SwapSheet({ user, ctx, onClose }) {
  const { staff, confirmed, swapReqs, setSwapReqs } = ctx;
  const me = String(user.id);
  const pendingKeys = new Set(asArr(swapReqs).filter(r=>r.status==="pending"&&String(r.fromId)===me).map(r=>`${r.a.ds}_${r.a.sess}`));
  const myList = upcomingOf(confirmed, user.id).filter(x => !pendingKeys.has(`${x.ds}_${x.sess}`));
  const [aKey, setAKey] = useState(""); const [to, setTo] = useState(""); const [mode, setMode] = useState("give");
  const [bKey, setBKey] = useState(""); const [note, setNote] = useState(""); const [err, setErr] = useState("");
  const [partOn, setPartOn] = useState("all"); const [pSt, setPSt] = useState("OP"); const [pEn, setPEn] = useState("CL");
  const a = myList.find(x => `${x.ds}_${x.sess}`===aKey);
  const others = staff.filter(s => String(s.id)!==me);
  const partnerList = to ? upcomingOf(confirmed, to) : [];
  const b = partnerList.find(x => `${x.ds}_${x.sess}`===bKey);
  const lab = x => `${dsLabel(x.ds)} ${x.sess==="night"?"夜":"昼"} ${x.e.start}〜${x.e.end}`;
  const busyFor = (sid, x) => x && !!findConf(confirmed, x.ds, x.sess, sid);
  function send() {
    if (!a) { setErr("交代したいシフトを選んでください"); return; }
    const t = staff.find(s => String(s.id)===String(to));
    if (!t) { setErr("相手を選んでください"); return; }
    if (busyFor(t.id, a)) { setErr(`${t.name}さんはその日すでにシフトに入っています`); return; }
    if (mode==="trade" && !b) { setErr("交換する相手のシフトを選んでください"); return; }
    if (mode==="trade" && busyFor(user.id, b)) { setErr("あなたは相手のシフトの日にすでに入っています"); return; }
    let part = null;
    if (mode==="give" && partOn==="part") {
      const sp = splitShift(a.e, { start:pSt, end:pEn }, a.sess);
      if (sp.err) { setErr(sp.err); return; }
      if (!sp.whole) part = { start:pSt, end:pEn };
    }
    if (!note.trim()) { setErr("理由・メモを入力してください"); return; }
    const r = { id:Date.now(), fromId:user.id, fromName:user.name, toId:t.id, toName:t.name,
      a:{ ds:a.ds, sess:a.sess, start:a.e.start, end:a.e.end, ...(part ? { part } : {}) },
      b: mode==="trade" ? { ds:b.ds, sess:b.sess, start:b.e.start, end:b.e.end } : null,
      note: note.trim(), status:"pending", createdAt:Date.now() };
    setSwapReqs(prev => [...asArr(prev), r].slice(-200));
    ctx.pushNotif(String(t.id), "swap", `${user.name}さんから${mode==="trade"?"シフト交換":"交代"}の依頼：${dsLabel(a.ds)}${sessJa(a.sess)} ${part ? `${part.start}〜${part.end}（一部）` : `${a.e.start}〜${a.e.end}`}`);
    onClose(`${t.name}さんに依頼しました。引き受けてもらえると通知が届きます`);
  }
  return (
    <Sheet open onClose={()=>onClose()} title="スタッフに交代を頼む" footer={<Btn full onClick={send} disabled={!myList.length}>依頼を送る</Btn>}>
      {myList.length===0 ? <div style={{fontSize:14,color:C.g500,lineHeight:1.7}}>交代できる確定シフトがありません（今日以降の確定シフトが対象です）。</div> : (<>
        <label style={{display:"block",fontSize:13,color:C.g500,fontFamily:SANS}}>交代したいあなたのシフト
          <select aria-label="交代したいシフト" style={{...selectSt,marginTop:4}} value={aKey} onChange={e=>setAKey(e.target.value)}>
            <option value="">選んでください</option>
            {myList.map(x=><option key={`${x.ds}_${x.sess}`} value={`${x.ds}_${x.sess}`}>{lab(x)}</option>)}
          </select>
        </label>
        <label style={{display:"block",fontSize:13,color:C.g500,fontFamily:SANS,marginTop:12}}>お願いする相手
          <select aria-label="お願いする相手" style={{...selectSt,marginTop:4}} value={to} onChange={e=>{ setTo(e.target.value); setBKey(""); }}>
            <option value="">選んでください</option>
            {others.map(s=><option key={s.id} value={String(s.id)} disabled={busyFor(s.id, a)}>{s.name}{busyFor(s.id, a)?"（この日は出勤）":""}</option>)}
          </select>
        </label>
        <div style={{marginTop:12}}>
          <Segmented options={[["give","代わりに入ってもらう"],["trade","シフトを交換する"]]} value={mode} onChange={setMode}/>
        </div>
        {mode==="give" && a && (
          <div style={{marginTop:12}}>
            <Segmented options={[["all","全部の時間"],["part","一部の時間だけ"]]} value={partOn}
              onChange={v=>{ setPartOn(v); if (v==="part") { setPSt(a.e.start); setPEn(a.e.end); } }}/>
            {partOn==="part" && <div style={{marginTop:10}}>
              <div style={{fontSize:13,fontWeight:700,color:C.espresso,marginBottom:6}}>相手に入ってもらう時間（あなたのシフト {a.e.start}〜{a.e.end} の最初か最後）</div>
              <TimeRangePicker sess={a.sess} start={pSt} end={pEn} onChange={(x,y)=>{ setPSt(x); setPEn(y); }}/>
              {(() => { const sp = splitShift(a.e, { start:pSt, end:pEn }, a.sess);
                return <div style={{fontSize:13,fontWeight:700,marginTop:8,color:sp.err?C.red:C.espresso,lineHeight:1.5}}>
                  {sp.err ? sp.err : sp.whole ? "全部の時間を代わってもらいます" : `あなたは ${sp.rest.start}〜${sp.rest.end}、${to ? firstName((staff.find(x=>String(x.id)===String(to))||{}).name) + "さん" : "相手"}は ${pSt}〜${pEn} になります`}</div>; })()}
            </div>}
          </div>
        )}
        {mode==="trade" && (
          <label style={{display:"block",fontSize:13,color:C.g500,fontFamily:SANS,marginTop:12}}>代わりにあなたが入る、相手のシフト
            <select aria-label="相手のシフト" style={{...selectSt,marginTop:4}} value={bKey} onChange={e=>setBKey(e.target.value)} disabled={!to}>
              <option value="">{to ? (partnerList.length ? "選んでください" : "相手の確定シフトがありません") : "先に相手を選んでください"}</option>
              {partnerList.map(x=><option key={`${x.ds}_${x.sess}`} value={`${x.ds}_${x.sess}`} disabled={busyFor(user.id, x)}>{lab(x)}{busyFor(user.id, x)?"（あなたも出勤）":""}</option>)}
            </select>
          </label>
        )}
        <label style={{display:"block",fontSize:13,color:C.g500,fontFamily:SANS,marginTop:12}}>理由・メモ（必須）
          <textarea aria-label="理由・メモ" rows={2} value={note} onChange={e=>setNote(e.target.value)} placeholder="例：学校の試験と重なってしまいました"
            style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:4,minHeight:64,resize:"vertical",fontSize:15,lineHeight:1.5}}/>
          <span style={{display:"block",fontSize:12,color:C.g400,marginTop:4}}>相手と管理者に表示されます</span>
        </label>
        {err && <ErrMsg>{err}</ErrMsg>}
      </>)}
    </Sheet>
  );
}





// 管理者ホーム上部：今日・明日の出勤者
function AdminToday({ ctx }) {
  const [day, setDay] = useState(0);
  const d = new Date(Date.now() + day * 864e5);
  const ds = mkDs(d.getFullYear(), d.getMonth(), d.getDate());
  const v = (ctx.confirmed[ds.slice(0,7)] || {})[ds] || {};
  const sessions = [["day","昼の部"], ...(ctx.nightDays[ds] ? [["night","夜の部"]] : [])];
  const total = sessions.reduce((a,[k])=>a+asArr(v[k]).length,0);
  return (
    <div style={{padding:"14px 16px 0"}}>
      <div style={{background:"#fff",border:`1px solid ${C.g200}`,borderRadius:18,overflow:"hidden"}}>
        <div style={{display:"flex",alignItems:"center",gap:8,padding:"12px 14px 8px"}}>
          <div style={{flex:1}}>
            <div style={{fontSize:13,color:C.g500}}>{day===0?"今日":"明日"}の出勤</div>
            <div style={{fontSize:19,fontWeight:800,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{dsLabel(ds)}<span style={{fontSize:14,color:C.g500,fontWeight:600,marginLeft:8}}>{total}人</span></div>
          </div>
          <Segmented value={String(day)} onChange={x=>setDay(Number(x))} options={[["0","今日"],["1","明日"]]}/>
        </div>
        {total === 0
          ? <div style={{padding:"4px 14px 14px",fontSize:14,color:C.g500}}>確定したシフトはありません</div>
          : sessions.map(([k,lab]) => asArr(v[k]).length > 0 && (
              <div key={k} style={{padding:"4px 14px 12px"}}>
                {ctx.nightDays[ds] && <div style={{fontSize:12,fontWeight:700,color:k==="night"?C.nightAcc:C.amber,margin:"4px 0"}}>{lab}</div>}
                {asArr(v[k]).slice().sort((a,b)=>String(a.start).localeCompare(String(b.start))).map(e => (
                  <div key={e.staffId} style={{display:"flex",alignItems:"center",gap:10,padding:"5px 0"}}>
                    <Avatar name={e.name} idx={ctx.staff.findIndex(s=>String(s.id)===String(e.staffId))} size={28}/>
                    <span style={{flex:1,fontSize:15,fontWeight:600,color:C.espresso}}>{e.name}</span>
                    <span style={{fontSize:14,fontWeight:700,color:C.mocha,fontVariantNumeric:"tabular-nums"}}>{e.start}〜{e.end}</span>
                  </div>
                ))}
              </div>
            ))}
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════
   スタッフのホーム：今日やることが1画面で分かる
═══════════════════════════════════════════════ */
function StaffHome({ user, ctx, go }) {
  const me = String(user.id);
  const t = todayStr();
  const upcoming = upcomingOf(ctx.confirmed, user.id);
  const next = upcoming[0];
  const rest = upcoming.slice(1, 4);
  const incomingSwaps = asArr(ctx.swapReqs).filter(r => String(r.toId) === me && r.status === "pending").length;
  const openCount = asArr(ctx.openShifts).filter(o => o.status === "open" && o.ds >= t && !asArr(o.applicants).some(a => String(a.id) === me)).length;
  const subCount = asArr(ctx.subReqs).filter(r => r.status === "open" && String(r.fromStaffId) !== me && !(r.decliners || []).map(String).includes(me)).length;
  const unread = asArr(ctx.messages).filter(m => String(m.to) === me && !m.read && !m.cancelled).length;
  // 来月（提出対象）の希望の状況
  const nd = new Date(); const ny = nd.getMonth() === 11 ? nd.getFullYear() + 1 : nd.getFullYear(); const nm = (nd.getMonth() + 1) % 12;
  const nmk = `${ny}-${String(nm + 1).padStart(2, "0")}`;
  const myNext = (ctx.shifts[nmk] || {})[me] || {};
  const submitted = Object.values(myNext).some(v => v && v._submitted);
  const dl = deadlineOf(ctx.deadlines, nmk);
  const dlLeft = dl ? Math.ceil((new Date(dl + "T23:59:59") - new Date()) / 864e5) : null;

  const row = (icon, col, bg, title, sub, onClick, badge) => (
    <button onClick={onClick} style={{display:"flex",alignItems:"center",gap:12,width:"100%",minHeight:64,padding:"10px 14px",border:"none",
      borderTop:`1px solid ${C.g100}`,background:"#fff",cursor:"pointer",textAlign:"left",fontFamily:SANS,color:C.espresso}}>
      <span style={{width:40,height:40,borderRadius:12,background:bg,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}><Icon name={icon} size={21} color={col}/></span>
      <span style={{flex:1,minWidth:0}}>
        <span style={{display:"block",fontSize:15,fontWeight:700}}>{title}</span>
        {sub && <span style={{display:"block",fontSize:13,color:C.g500,marginTop:1}}>{sub}</span>}
      </span>
      {badge > 0 && <Badge>{badge}</Badge>}
      <Icon name="right" size={17} color={C.g300}/>
    </button>
  );
  const myAsks = activeAsks(ctx).filter(a => { const mine = Object.keys((ctx.shifts[a.start.slice(0,7)]||{})[me]||{}).concat(Object.keys((ctx.shifts[a.end.slice(0,7)]||{})[me]||{}));
    return !mine.some(ds => ds >= a.start && ds <= a.end) && !upcoming.some(x => x.ds >= a.start && x.ds <= a.end); });
  const todos = [
    ...myAsks.map(a => row("bell", C.mocha, "#FBF3E7", `管理者からのお願い：${askRange(a)}`, ASK_TEXT, () => go("calendar"))),
    incomingSwaps > 0 && row("swap", C.nightAcc, "#EEF0F8", `交代の依頼が${incomingSwaps}件届いています`, "引き受けるか返事をしましょう", () => go("request"), incomingSwaps),
    subCount > 0 && row("sos", C.red, C.redBg, `代理の募集が${subCount}件あります`, "入れる人を探しています", () => go("request"), subCount),
    openCount > 0 && row("users", C.green, C.greenBg, `募集中のシフトが${openCount}件あります`, "入れそうなら立候補できます", () => go("request"), openCount),
    unread > 0 && row("chat", C.mocha, C.paper, `未読のメッセージが${unread}件あります`, null, () => go("chat"), unread),
  ].filter(Boolean);

  return (
    <div style={{paddingBottom:8}}>
      <NotifOffBanner onOpen={ctx.openNotifGuide}/>
      <div className="cafe-cols"><div className="cafe-col">
      <AnnounceBanner user={user} ctx={ctx}/>
      <OfferInbox user={user} ctx={ctx}/>

      <div style={{padding:"14px 16px 0"}}>
        <div style={{background:C.espresso,color:"#fff",borderRadius:20,padding:"16px 18px"}}>
          <div style={{display:"flex",alignItems:"center",gap:8,fontSize:13,opacity:0.75}}><Icon name="calendar" size={15}/>次のシフト</div>
          {next ? (<>
            <div style={{display:"flex",alignItems:"baseline",gap:8,marginTop:6,flexWrap:"wrap"}}>
              <span style={{fontSize:24,fontWeight:800,fontVariantNumeric:"tabular-nums"}}>{dsLabel(next.ds)}</span>
              {next.ds === t && <span style={{fontSize:12,fontWeight:700,background:"rgba(255,255,255,0.2)",borderRadius:999,padding:"2px 9px"}}>今日</span>}
            </div>
            <div style={{fontSize:17,fontWeight:600,marginTop:2,fontVariantNumeric:"tabular-nums"}}>{next.sess==="night"?"夜の部 ":""}{next.e.start} 〜 {next.e.end}</div>
            {(() => {
              const others = asArr(((ctx.confirmed[next.ds.slice(0,7)]||{})[next.ds]||{})[next.sess]).filter(e=>String(e.staffId)!==me);
              const ov = others.map(e=>({ e, o: overlapLabel(next.e, e, next.sess) })).filter(x=>x.o);
              return (
                <div style={{marginTop:8,display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",fontSize:14,fontWeight:600}}>
                  <Icon name="users" size={15}/>
                  {ov.length
                    ? <>一緒に入る人：{ov.map(x=><span key={x.e.staffId} style={{background:"rgba(255,255,255,0.16)",borderRadius:999,padding:"2px 9px",fontVariantNumeric:"tabular-nums"}}>{firstName(x.e.name)} {x.e.start}〜{x.e.end}</span>)}</>
                    : <span>この時間はあなた1人です</span>}
                </div>
              );
            })()}
            <MemoLines lines={memoLinesFor(ctx, next.ds, me, false)} dark/>
            {rest.length > 0 && <div style={{marginTop:12,paddingTop:10,borderTop:"1px solid rgba(255,255,255,0.15)",display:"flex",flexDirection:"column",gap:4}}>
              {rest.map(x => <div key={x.ds+x.sess} style={{display:"flex",fontSize:14,opacity:0.85,fontVariantNumeric:"tabular-nums"}}>
                <span style={{width:96}}>{dsLabel(x.ds)}</span><span>{x.sess==="night"?"夜 ":""}{x.e.start}〜{x.e.end}</span></div>)}
            </div>}
          </>) : <div style={{fontSize:15,marginTop:6,opacity:0.9}}>確定したシフトはまだありません</div>}
          <button onClick={()=>go("confirmed")} style={{marginTop:12,minHeight:36,padding:"0 12px",borderRadius:10,border:"none",background:"rgba(255,255,255,0.14)",color:"#fff",fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS,display:"inline-flex",alignItems:"center",gap:4}}>
            確定シフトをすべて見る<Icon name="right" size={14}/></button>
        </div>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,padding:"10px 16px 0"}}>
        <a href={TIMECLOCK_URL} target="_blank" rel="noopener noreferrer"
          style={{display:"flex",flexDirection:"column",gap:8,padding:"14px",borderRadius:16,background:C.blue,color:"#fff",textDecoration:"none",fontFamily:SANS,minHeight:92,boxSizing:"border-box"}}>
          <Icon name="timer" size={24}/><span style={{fontSize:16,fontWeight:800}}>打刻する</span>
        </a>
        <button onClick={()=>go("calendar")}
          style={{display:"flex",flexDirection:"column",alignItems:"flex-start",gap:8,padding:"14px",borderRadius:16,border:`1px solid ${submitted?C.g200:C.amberLight}`,
            background:submitted?"#fff":C.amberBg,color:C.espresso,cursor:"pointer",fontFamily:SANS,textAlign:"left",minHeight:92}}>
          <Icon name={submitted?"checkCircle":"edit"} size={24} color={submitted?C.green:C.amber}/>
          <span>
            <span style={{display:"block",fontSize:16,fontWeight:800}}>{nm+1}月の希望</span>
            <span style={{display:"block",fontSize:12,color:submitted?C.green:C.amber,fontWeight:700,marginTop:2}}>
              {(() => { const ex = extOf(ctx.extensions, nmk, me);
                if (ex.active && dlLeft !== null && dlLeft < 0) return submitted ? `提出済み・${ex.until ? md(ex.until) + "まで" : ""}修正できます` : `延長中・${ex.until ? md(ex.until) + "まで" : "今のうちに"}提出できます`;
                return submitted ? "提出済み" : dl ? (dlLeft >= 0 ? `未提出・締め切りまで${dlLeft}日` : ex.requested ? "延長をお願い中" : "未提出・締め切りを過ぎました") : "未提出"; })()}</span>
          </span>
        </button>
      </div>

      </div><div className="cafe-col">
      {todos.length > 0 ? (
        <div style={{padding:"0 16px"}}>
          <SectionLabel>やること</SectionLabel>
          <div style={{...cardSt,overflow:"hidden"}}><div style={{marginTop:-1}}>{todos}</div></div>
        </div>
      ) : (
        <div style={{padding:"0 16px"}}>
          <SectionLabel>やること</SectionLabel>
          <div style={{...cardSt,padding:"16px",display:"flex",alignItems:"center",gap:10,fontSize:14,color:C.espresso}}>
            <Icon name="checkCircle" size={20} color={C.green}/>今やることはありません</div>
        </div>
      )}
      <PeriodView ctx={ctx} staffView userId={user.id} storeKey="staffHome" title="シフトの見通し"/>
      <MyPayCard ctx={ctx} user={user}/>
      </div></div>
    </div>
  );
}

/* ═══════════════════════════════════════════════
   シフトの依頼（打診）：管理者「この日入れる？」→ スタッフが入れる／入れない（理由つき）
═══════════════════════════════════════════════ */
function offerSlot(o) { return `${dsLabel(o.ds)}${sessJa(o.sess)} ${o.start}〜${o.end}`; }

// スタッフ：届いた依頼に答える
function OfferInbox({ user, ctx }) {
  const { offers, setOffers, confirmed } = ctx;
  const mine = asArr(offers).filter(o => String(o.staffId)===String(user.id) && o.status==="pending" && o.ds >= todayStr())
    .sort((a,b)=>a.ds.localeCompare(b.ds));
  const [declining, setDeclining] = useState(null);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState("");
  if (!mine.length && !msg) return null;
  function accept(o) {
    if (findConf(confirmed, o.ds, o.sess, user.id)) {
      setOffers(prev => asArr(prev).map(x => x.id===o.id ? { ...x, status:"accepted", answeredAt:Date.now() } : x));
      setMsg("この日はすでにシフトに入っています"); return;
    }
    if (o.sess==="night" && !ctx.nightDays[o.ds]) ctx.setNightDays(prev => ({ ...prev, [o.ds]: true }));
    editConfSlot(ctx.setConfirmed, o.ds, o.sess, arr => [...arr.filter(e=>String(e.staffId)!==String(user.id)),
      { staffId:user.id, name:user.name, start:o.start, end:o.end, added:true, offered:true, addedAt:Date.now() }]);
    setOffers(prev => asArr(prev).map(x => x.id===o.id ? { ...x, status:"accepted", answeredAt:Date.now() } : x));
    ctx.pushNotif("0", "offer", `${user.name}さんがシフトの依頼を承諾しました：${offerSlot(o)}（確定シフトに反映済み）`);
    setMsg(`${offerSlot(o)} のシフトが確定しました`);
  }
  function decline(o) {
    if (!reason.trim()) return;
    setOffers(prev => asArr(prev).map(x => x.id===o.id ? { ...x, status:"declined", reason:reason.trim(), answeredAt:Date.now() } : x));
    ctx.pushNotif("0", "offer", `${user.name}さんはシフトの依頼（${offerSlot(o)}）に入れません。理由：${reason.trim()}`);
    setDeclining(null); setReason(""); setMsg("管理者に返事を送りました");
  }
  return (
    <div style={{padding:"12px 16px 0"}}>
      {msg && <div role="status" style={{display:"flex",alignItems:"center",gap:8,background:C.greenBg,color:C.green,borderRadius:12,padding:"10px 12px",fontSize:14,marginBottom:10}}>
        <span style={{flex:1}}>{msg}</span><button aria-label="閉じる" onClick={()=>setMsg("")} style={{border:"none",background:"none",color:C.green,cursor:"pointer",display:"flex"}}><Icon name="x" size={16}/></button></div>}
      {mine.map(o => (
        <div key={o.id} style={{background:"#fff",border:`1.5px solid ${C.caramel}`,borderRadius:16,padding:"14px 16px",marginBottom:10}}>
          <div style={{display:"flex",alignItems:"center",gap:6,fontSize:13,fontWeight:700,color:C.caramel}}><Icon name="calendar" size={16}/>管理者からシフトの依頼</div>
          <div style={{fontSize:19,fontWeight:800,color:C.espresso,marginTop:6,fontVariantNumeric:"tabular-nums"}}>{dsLabel(o.ds)} {o.sess==="night"?"夜の部":"昼の部"}</div>
          <div style={{fontSize:16,fontWeight:700,color:C.espresso,marginTop:2,fontVariantNumeric:"tabular-nums"}}>{o.start} 〜 {o.end}</div>
          {o.note && <div style={{fontSize:14,color:C.g600,background:C.paper,borderRadius:10,padding:"8px 10px",marginTop:8,lineHeight:1.6}}>{o.note}</div>}
          {declining===o.id ? (
            <div style={{marginTop:10}}>
              <textarea aria-label="入れない理由" rows={2} value={reason} onChange={e=>setReason(e.target.value)} autoFocus
                placeholder="例：その日は授業があります"
                style={{...inputSt,width:"100%",boxSizing:"border-box",minHeight:64,resize:"vertical",fontSize:15,lineHeight:1.5}}/>
              <div style={{display:"flex",gap:8,marginTop:8}}>
                <Btn variant="outline" onClick={()=>{ setDeclining(null); setReason(""); }} style={{flex:1}}>戻る</Btn>
                <Btn onClick={()=>decline(o)} disabled={!reason.trim()} style={{flex:2,background:C.red}}>理由を送って断る</Btn>
              </div>
            </div>
          ) : (
            <div style={{display:"flex",gap:8,marginTop:12}}>
              <Btn variant="outline" onClick={()=>{ setDeclining(o.id); setReason(""); }} style={{flex:1,color:C.red,borderColor:C.redLight}}>入れない</Btn>
              <Btn onClick={()=>accept(o)} style={{flex:2,background:C.green}}>入れます</Btn>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// 管理者：依頼の返事状況
function OfferStatus({ ctx }) {
  const { offers, setOffers } = ctx;
  const list = asArr(offers).filter(o => o.status==="pending" || ((o.status==="declined"||o.status==="accepted") && Date.now()-(o.answeredAt||0) < 7*864e5))
    .sort((a,b)=>(a.status==="pending"?0:1)-(b.status==="pending"?0:1) || (b.answeredAt||b.id)-(a.answeredAt||a.id)).slice(0,10);
  if (!list.length) return null;
  const st = { pending:["返事待ち",C.amber,C.amberBg], accepted:["入れます",C.green,C.greenBg], declined:["入れない",C.red,C.redBg] };
  function cancel(o) {
    setOffers(prev => asArr(prev).map(x => x.id===o.id ? { ...x, status:"cancelled", answeredAt:Date.now() } : x));
    ctx.pushNotif(String(o.staffId), "offer", `シフトの依頼（${offerSlot(o)}）は取り消されました`);
  }
  return (
    <div style={{padding:"0 16px"}}>
      <SectionLabel>シフトの依頼</SectionLabel>
      <div style={{...cardSt,overflow:"hidden"}}>
        {list.map((o,k)=>{ const [t,c,bg] = st[o.status]; return (
          <div key={o.id} style={{display:"flex",alignItems:"center",gap:10,padding:"12px 14px",borderTop:k?`1px solid ${C.g100}`:"none"}}>
            <Avatar name={o.name} idx={ctx.staff.findIndex(s=>String(s.id)===String(o.staffId))} size={34}/>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:15,fontWeight:700,color:C.espresso}}>{o.name}</div>
              <div style={{fontSize:13,color:C.g500,fontVariantNumeric:"tabular-nums"}}>{offerSlot(o)}</div>
              {o.reason && <div style={{fontSize:13,color:C.red,marginTop:2}}>理由：{o.reason}</div>}
            </div>
            <span style={{fontSize:12,fontWeight:700,color:c,background:bg,borderRadius:999,padding:"3px 9px",whiteSpace:"nowrap"}}>{t}</span>
            {o.status==="pending" && <button onClick={()=>cancel(o)} style={{minHeight:36,fontSize:12,border:"none",background:"none",color:C.g500,cursor:"pointer",fontFamily:SANS}}>取消</button>}
          </div>
        ); })}
      </div>
    </div>
  );
}


/* ═══════════════════════════════════════════════
   必要人数（人手不足の警告）
═══════════════════════════════════════════════ */
/* ═══════════════════════════════════════════════
   祝日（内閣府の規則から計算。振替休日・国民の休日を含む）
═══════════════════════════════════════════════ */
const _holCache = {};
function jpHolidays(y) {
  if (_holCache[y]) return _holCache[y];
  const h = {};
  const put = (m, d, n) => { h[mkDs(y, m - 1, d)] = n; };
  const nthMon = (m, n) => { const f = new Date(y, m - 1, 1).getDay(); return 1 + ((8 - f) % 7) + (n - 1) * 7; };
  const k = y - 1980;
  put(1, 1, "元日"); put(1, nthMon(1, 2), "成人の日"); put(2, 11, "建国記念の日"); put(2, 23, "天皇誕生日");
  put(3, Math.floor(20.8431 + 0.242194 * k - Math.floor(k / 4)), "春分の日");
  put(4, 29, "昭和の日"); put(5, 3, "憲法記念日"); put(5, 4, "みどりの日"); put(5, 5, "こどもの日");
  put(7, nthMon(7, 3), "海の日"); put(8, 11, "山の日"); put(9, nthMon(9, 3), "敬老の日");
  put(9, Math.floor(23.2488 + 0.242194 * k - Math.floor(k / 4)), "秋分の日");
  put(10, nthMon(10, 2), "スポーツの日"); put(11, 3, "文化の日"); put(11, 23, "勤労感謝の日");
  // 国民の休日（祝日にはさまれた平日）
  Object.keys(h).forEach(ds => {
    const mid = addDays(ds, 1), nxt = addDays(ds, 2);
    if (h[nxt] && !h[mid] && dsDow(mid) !== 0) h[mid] = "国民の休日";
  });
  // 振替休日（日曜の祝日の次の平日）
  Object.keys(h).sort().forEach(ds => {
    if (dsDow(ds) !== 0) return;
    let d = addDays(ds, 1); while (h[d]) d = addDays(d, 1);
    h[d] = "振替休日";
  });
  return (_holCache[y] = h);
}
function addDays(ds, n) { const d = new Date(ds + "T00:00:00"); d.setDate(d.getDate() + n); return mkDs(d.getFullYear(), d.getMonth(), d.getDate()); }
function dsDow(ds) { return new Date(ds + "T00:00:00").getDay(); }
function holidayName(ds) { return jpHolidays(Number(ds.slice(0, 4)))[ds] || ""; }
const isRedDay = ds => dsDow(ds) === 0 || !!holidayName(ds);
const isOffDay = ds => dsDow(ds) === 0 || dsDow(ds) === 6 || !!holidayName(ds);   // 土日祝
const dayColor = ds => isRedDay(ds) ? C.red : dsDow(ds) === 6 ? C.nightAcc : C.espresso;

/* ═══════════════════════════════════════════════
   必要人数
   staffing = {
     base:   { weekday:{day,night}, holiday:{day,night} }   … 基本（平日／土日祝）
     months: { "2027-01": { weekday:{day?,night?}, holiday:{…} } } … 月ごとの増減
     dates:  { "2027-01-05": { day?, night? } }               … 日ごとの増減
     closedDow: [2]                                           … 定休日の曜日
     hours:  { dayOp:"09:00", dayCl:"21:00", nightOp:"16:00", nightCl:"22:00" }
   }
═══════════════════════════════════════════════ */
const NEED_DEFAULT = { weekday: { day: 1, night: 1 }, holiday: { day: 2, night: 1 } };
const HOURS_DEFAULT = { dayOp: "09:00", dayCl: "21:00", nightOp: "16:00", nightCl: "22:00" };
function needOf(staffing, ds, sess) {
  const s = staffing || {};
  const o = s.dates && s.dates[ds];
  if (o && o[sess] !== undefined && o[sess] !== null && o[sess] !== "") return Number(o[sess]) || 0;
  if (asArr(s.closedDow).map(Number).includes(dsDow(ds))) return 0;
  const kind = isOffDay(ds) ? "holiday" : "weekday";
  const m = s.months && s.months[ds.slice(0, 7)];
  if (m && m[kind] && m[kind][sess] !== undefined && m[kind][sess] !== null) return Number(m[kind][sess]) || 0;
  const b = (s.base && s.base[kind]) || {};
  return Number(b[sess] !== undefined ? b[sess] : NEED_DEFAULT[kind][sess]) || 0;
}
const hm = v => { const [h, m] = String(v).split(":"); return Number(h) + Number(m || 0) / 60; };
// 営業時間の設定を OP・CL の時刻として使う（バーの位置・合計時間の計算）
function applyHours(staffing) {
  const h = { ...HOURS_DEFAULT, ...((staffing && staffing.hours) || {}) };
  SESS_RANGE.day = [hm(h.dayOp), hm(h.dayCl)];
  SESS_RANGE.night = [hm(h.nightOp), hm(h.nightCl)];
}
function shiftHours(e, sess) { return Math.max(0, toHour(e.end, sess, true) - toHour(e.start, sess)); }
const fmtH = h => (Math.round(h * 10) / 10).toString().replace(/\.0$/, "");
// スタッフ別の合計（日数・時間）。entriesOf(ds) → [{sess, e}]
function totalsFor(dates, entriesOf) {
  const out = {};
  dates.forEach(ds => {
    const seen = new Set();
    entriesOf(ds).forEach(({ sess, e }) => {
      const id = String(e.staffId); const t = out[id] = out[id] || { days: 0, hours: 0 };
      if (!seen.has(id)) { seen.add(id); t.days++; }
      t.hours += shiftHours(e, sess);
    });
  });
  return out;
}
const confEntriesOf = (ctx, ds) => {
  const v = (ctx.confirmed[ds.slice(0, 7)] || {})[ds] || {};
  return [...asArr(v.day).map(e => ({ sess: "day", e })), ...(ctx.nightDays[ds] ? asArr(v.night).map(e => ({ sess: "night", e })) : [])];
};
const monthDates = (y, m) => { const n = daysIn(y, m); const a = []; for (let d = 1; d <= n; d++) a.push(mkDs(y, m, d)); return a; };

/* ═══════════════════════════════════════════════
   希望の締め切りの延長
   extensions[月]["スタッフID"] = true（期限なし・旧形式）
                              | { until:"YYYY-MM-DD" }            … 延長中（この日まで）
                              | { requested:true, reqAt, note }    … スタッフからのお願い（返事待ち）
                              | { declined:true, at }              … 見送り
═══════════════════════════════════════════════ */
function extOf(extensions, mk, id) {
  const v = ((extensions || {})[mk] || {})[String(id)];
  if (!v) return { active: false };
  if (v === true) return { active: true, until: "" };
  const t = todayStr();
  return { active: !!v.until && t <= v.until, until: v.until || "", expired: !!v.until && t > v.until,
    requested: !!v.requested && !v.until, declined: !!v.declined, note: v.note || "", reqAt: v.reqAt };
}
const monthJa = mk => `${+mk.slice(5)}月`;
function grantExtension(ctx, mk, id, until) {
  ctx.setExtensions(prev => ({ ...prev, [mk]: { ...((prev || {})[mk] || {}), [String(id)]: { until, grantedAt: Date.now() } } }));
  ctx.pushNotif(String(id), "remind", `${monthJa(mk)}の希望の締め切りを${md(until)}まで延長しました。この日までに提出・修正してください`);
}
function revokeExtension(ctx, mk, id) {
  ctx.setExtensions(prev => { const c = { ...(prev || {}) }; if (c[mk]) { const r = { ...c[mk] }; delete r[String(id)]; c[mk] = r; } return c; });
}
function declineExtension(ctx, mk, id) {
  ctx.setExtensions(prev => ({ ...prev, [mk]: { ...((prev || {})[mk] || {}), [String(id)]: { declined: true, at: Date.now() } } }));
  ctx.pushNotif(String(id), "remind", `${monthJa(mk)}の希望の締め切りの延長は見送りになりました。管理者に確認してください`);
}
// スタッフからのお願い（全月）
function extRequests(ctx) {
  const out = [];
  Object.entries(ctx.extensions || {}).forEach(([mk, m]) => Object.entries(m || {}).forEach(([id, v]) => {
    if (v && v.requested && !v.until) { const s = ctx.staff.find(x => String(x.id) === String(id)); if (s) out.push({ mk, id, name: s.name, note: v.note || "", reqAt: v.reqAt }); }
  }));
  return out.sort((a, b) => (a.reqAt || 0) - (b.reqAt || 0));
}

// 管理者：延長を設定する（申請がなくても、対象の人を選んで設定できる）
function ExtendSheet({ ctx, mk, staffId, onClose }) {
  const [sid, setSid] = useState(staffId ? String(staffId) : "");
  const [until, setUntil] = useState(addDays(todayStr(), 3));
  const [err, setErr] = useState("");
  const cur = sid ? extOf(ctx.extensions, mk, sid) : null;
  const dl = deadlineOf(ctx.deadlines, mk);
  function save() {
    if (!sid) { setErr("延長する人を選んでください"); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until < todayStr()) { setErr("今日以降の日付を選んでください"); return; }
    grantExtension(ctx, mk, sid, until); onClose(true);
  }
  return (
    <Sheet open onClose={() => onClose(false)} title={`${monthJa(mk)}の締め切りを延長`} footer={<Btn full onClick={save}>{until ? `${md(until)}まで延長する` : "延長する"}</Btn>}>
      <div style={{fontSize:14,color:C.espresso,lineHeight:1.6,marginBottom:12}}>
        {dl ? `この月の締め切りは${fmtDs(dl)}です。` : ""}選んだ人だけ、延長した日まで希望の提出・修正ができます。本人に通知が届きます。</div>
      <label style={{display:"block",fontSize:13,fontWeight:700,color:C.espresso,fontFamily:SANS}}>延長する人
        <select aria-label="延長する人" value={sid} onChange={e => { setSid(e.target.value); setErr(""); }} style={{...selectSt,marginTop:4}} disabled={!!staffId}>
          <option value="">選んでください</option>
          {ctx.staff.map(s => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
        </select></label>
      {cur && cur.requested && <div style={{fontSize:14,color:C.espresso,background:C.paper,borderRadius:10,padding:"8px 10px",marginTop:10,lineHeight:1.5}}>本人からのお願い{cur.note ? `：${cur.note}` : "（理由なし）"}</div>}
      {cur && cur.active && cur.until && <div style={{fontSize:14,fontWeight:700,color:C.amber,marginTop:10}}>今は{md(cur.until)}まで延長中です。日付を変えて保存できます。</div>}
      <label style={{display:"block",fontSize:13,fontWeight:700,color:C.espresso,fontFamily:SANS,marginTop:12}}>いつまで延長するか
        <input type="date" aria-label="延長する日" value={until} min={todayStr()} onChange={e => { setUntil(e.target.value); setErr(""); }} style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:4}}/></label>
      <div style={{display:"flex",gap:6,marginTop:8}}>
        {[1, 3, 7].map(n => <button key={n} onClick={() => setUntil(addDays(todayStr(), n))}
          style={{flex:1,minHeight:38,borderRadius:10,border:`1px solid ${until === addDays(todayStr(), n) ? C.espresso : C.g200}`,background:until === addDays(todayStr(), n) ? C.espresso : "#fff",
            color:until === addDays(todayStr(), n) ? "#fff" : C.espresso,fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>{n === 1 ? "明日まで" : `${n}日後まで`}</button>)}
      </div>
      {err && <ErrMsg>{err}</ErrMsg>}
    </Sheet>
  );
}

// 管理者ホーム：延長のお願い
function ExtRequestList({ ctx }) {
  const list = extRequests(ctx);
  const [sheet, setSheet] = useState(null);
  if (!list.length) return null;
  const def = addDays(todayStr(), 3);
  return (
    <div style={{padding:"0 16px"}}>
      <SectionLabel>締め切り延長のお願い（{list.length}）</SectionLabel>
      {list.map(x => (
        <div key={x.mk + x.id} style={{...cardSt,padding:"12px 14px",marginBottom:8,border:`1.5px solid ${C.amber}`}}>
          <div style={{fontSize:15,fontWeight:800,color:C.espresso}}>{x.name}さん・{monthJa(x.mk)}の希望</div>
          <div style={{fontSize:14,color:C.espresso,marginTop:4,lineHeight:1.5}}>{x.note ? `理由：${x.note}` : "理由の記入はありません"}</div>
          <div style={{display:"flex",gap:8,marginTop:10}}>
            <Btn onClick={() => grantExtension(ctx, x.mk, x.id, def)} style={{flex:2,minHeight:42,fontSize:14}}>{md(def)}まで延長</Btn>
            <Btn variant="outline" onClick={() => setSheet(x)} style={{flex:1,minHeight:42,fontSize:13}}>日付を選ぶ</Btn>
            <Btn variant="outline" onClick={() => declineExtension(ctx, x.mk, x.id)} style={{flex:1,minHeight:42,fontSize:13,color:C.red,borderColor:C.redLight}}>見送る</Btn>
          </div>
        </div>
      ))}
      {sheet && <ExtendSheet ctx={ctx} mk={sheet.mk} staffId={sheet.id} onClose={() => setSheet(null)}/>}
    </div>
  );
}

// スタッフ：締め切り後に延長をお願いする
function ExtRequestBox({ ctx, user, mk }) {
  const e = extOf(ctx.extensions, mk, user.id);
  const [note, setNote] = useState(""); const [open, setOpen] = useState(false);
  if (e.active) return null;
  if (e.requested) return <div style={{marginTop:8,fontSize:14,fontWeight:700,color:C.espresso}}>延長をお願いしました。管理者の返事を待っています。</div>;
  function send() {
    ctx.setExtensions(prev => ({ ...prev, [mk]: { ...((prev || {})[mk] || {}), [String(user.id)]: { requested: true, reqAt: Date.now(), note: note.trim() } } }));
    ctx.pushNotif("0", "extask", `${user.name}さんから${monthJa(mk)}の希望の締め切り延長のお願い${note.trim() ? `：${note.trim()}` : ""}`);
    setOpen(false);
  }
  return (
    <div style={{marginTop:10}}>
      {e.declined && <div style={{fontSize:13,fontWeight:700,color:C.red,marginBottom:6}}>前回のお願いは見送りになりました。</div>}
      {!open
        ? <Btn onClick={() => setOpen(true)} style={{minHeight:42,fontSize:14}}>管理者に延長をお願いする</Btn>
        : <div>
            <textarea aria-label="延長のお願いの理由" rows={2} value={note} onChange={ev => setNote(ev.target.value)} placeholder="例：試験の日程が決まらず遅れました（任意）"
              style={{...inputSt,width:"100%",boxSizing:"border-box",minHeight:60,resize:"vertical",fontSize:15,lineHeight:1.5,color:C.espresso}}/>
            <div style={{display:"flex",gap:8,marginTop:8}}>
              <Btn variant="outline" onClick={() => setOpen(false)} style={{flex:1,minHeight:42}}>やめる</Btn>
              <Btn onClick={send} style={{flex:2,minHeight:42}}>お願いを送る</Btn>
            </div>
          </div>}
    </div>
  );
}

/* ═══════════════════════════════════════════════
   管理者だけの休み（スタッフの端末には送らない）
   保存先はサーバー（/api/private）だけが知っている。管理者PINを確かめて受け取った合言葉で読み書きする
═══════════════════════════════════════════════ */
const _aoff = { days: null, need: false, loading: false, subs: new Set() };
const aoffKey = () => `cafeAdminTok:${NS()}`;
const aoffEmit = () => _aoff.subs.forEach(f => f());
const privPost = body => fetch("/api/private", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ns: NS(), ...body }) });
async function aoffLoad(force) {
  if (!_store || _aoff.loading || (_aoff.days && !force)) return;
  let tok = null; try { tok = localStorage.getItem(aoffKey()); } catch {}
  if (!tok) { _aoff.need = true; aoffEmit(); return; }
  _aoff.loading = true;
  try {
    const r = await privPost({ action: "get", token: tok });
    if (r.status === 401) { try { localStorage.removeItem(aoffKey()); } catch {} _aoff.need = true; }
    else if (r.ok) { _aoff.days = (await r.json()).offDays || {}; _aoff.need = false; }
  } catch {}
  _aoff.loading = false; aoffEmit();
}
// 管理者PINで合言葉を受け取る（ログイン時に自動で呼ぶ）。戻り値はHTTPの状態
async function privateLogin(pin) {
  try {
    const r = await privPost({ action: "login", pin: String(pin) });
    if (!r.ok) return r.status;
    const { token } = await r.json();
    try { localStorage.setItem(aoffKey(), token); } catch {}
    _aoff.need = false; await aoffLoad(true); return 200;
  } catch { return 0; }
}
function aoffForget() { try { localStorage.removeItem(aoffKey()); } catch {} _aoff.days = null; _aoff.need = false; }
async function aoffSave(days) {
  const prev = _aoff.days; _aoff.days = days; aoffEmit();
  let tok = null; try { tok = localStorage.getItem(aoffKey()); } catch {}
  try { const r = await privPost({ action: "put", token: tok, offDays: days }); if (r.ok) return true; } catch {}
  _aoff.days = prev; aoffEmit(); return false;
}
// 管理者の予定を1日分だけ変える（kind: "off"=休み / "bo"=バックオフィス / ""=なし）
function setAdminDay(ds, kind) {
  const n = { ...(_aoff.days || {}) };
  if (kind) n[ds] = { note: "", kind }; else delete n[ds];
  return aoffSave(n);
}
const adminDayKind = v => v ? (v.kind === "bo" ? "bo" : "off") : "";
function useAdminOff(enabled = true) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const f = () => tick(x => x + 1); _aoff.subs.add(f); aoffLoad();
    return () => { _aoff.subs.delete(f); };
  }, [enabled]);
  return enabled ? { days: _aoff.days || {}, ready: !!_aoff.days, need: _aoff.need } : { days: {}, ready: false, need: false };
}


// シフト作成の表から：その日の自分（管理者）の予定を選ぶ
function AdminDaySheet({ ds, onClose }) {
  const { days, ready, need } = useAdminOff();
  const [err, setErr] = useState("");
  const cur = adminDayKind(days[ds]);
  async function pick(k) { setErr(""); if (await setAdminDay(ds, k)) onClose(); else setErr("保存できませんでした。もう一度押してください"); }
  const opt = (k, label, col) => (
    <button key={k || "none"} onClick={()=>pick(k)} aria-pressed={cur===k}
      style={{flex:1,minHeight:56,borderRadius:12,cursor:"pointer",fontFamily:SANS,fontSize:15,fontWeight:800,
        border:`2px solid ${cur===k ? col : C.g200}`,background:cur===k ? col : "#fff",color:cur===k ? "#fff" : C.espresso}}>{label}</button>
  );
  return (
    <Sheet open onClose={onClose} title={`${dsLabel(ds)} の自分の予定`}>
      <div style={{fontSize:14,color:C.espresso,lineHeight:1.6,marginBottom:12}}>管理者だけが見られます。スタッフには表示されず、通知もされません。</div>
      {need && !ready ? <PinUnlock/> : !ready ? <div style={{fontSize:14,color:C.espresso}}>読み込み中…</div> : (
        <div style={{display:"flex",gap:8}}>{opt("", "なし", C.espresso)}{opt("off", "休み", C.espresso)}{opt("bo", "バックオフィス", C.blue)}</div>
      )}
      {err && <ErrMsg>{err}</ErrMsg>}
    </Sheet>
  );
}
function PinUnlock() {
  const [pin, setPin] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  async function unlock() {
    if (pin.length < 4) { setErr("4桁のPINを入れてください"); return; }
    setBusy(true); setErr("");
    const st = await privateLogin(pin);
    setBusy(false); setPin("");
    if (st !== 200) setErr(st === 403 ? "PINが違います" : st === 429 ? "まちがいが続いたため、5分ほど待ってからお試しください" : "うまく開けませんでした。もう一度お試しください");
  }
  return (
    <div>
      <div style={{fontSize:15,fontWeight:800,color:C.espresso,marginBottom:8}}>管理者PINを入れて開く</div>
      <div style={{display:"flex",gap:8}}>
        <input type="password" inputMode="numeric" autoComplete="off" maxLength={4} aria-label="管理者PIN" value={pin}
          onChange={e => { setPin(e.target.value.replace(/\D/g, "").slice(0, 4)); setErr(""); }} onKeyDown={e => e.key === "Enter" && unlock()}
          style={{...inputSt,flex:1,minWidth:0,fontSize:20,letterSpacing:8,textAlign:"center"}}/>
        <Btn onClick={unlock} disabled={busy}>開く</Btn>
      </div>
      {err && <ErrMsg>{err}</ErrMsg>}
    </div>
  );
}

function AdminOffSettings({ ctx }) {
  const [askFor, setAskFor] = useState(null);
  const { days, ready, need } = useAdminOff();
  const off = {}, bo = {}; Object.entries(days).forEach(([ds, v]) => { if (v && v.kind === "bo") bo[ds] = true; else off[ds] = true; });
  const [mode, setMode] = useState("off");
  const t = todayStr();
  const [ym, setYm] = useState(() => t.slice(0, 7));
  const [saveErr, setSaveErr] = useState("");
  const y = +ym.slice(0, 4), m = +ym.slice(5) - 1;
  const dates = monthDates(y, m);
  const move = d => { const x = new Date(y, m + d, 1); setYm(mkDs(x.getFullYear(), x.getMonth(), 1).slice(0, 7)); };
  // 押した日を、選んでいる種類にする（もう一度押すと外れる）。休みとバックオフィスは同じ日に重ねない
  async function toggle(ds, kind = mode) {
    const cur = days[ds] ? (days[ds].kind === "bo" ? "bo" : "off") : "";
    setSaveErr(""); if (!(await setAdminDay(ds, cur === kind ? "" : kind))) setSaveErr("保存できませんでした。電波の良いところでもう一度押してください");
  }

  const upcoming = Object.keys(days).filter(ds => ds >= t).sort();
  const monthCount = dates.filter(ds => off[ds]).length, boCount = dates.filter(ds => bo[ds]).length;
  return (
    <div style={{padding:"16px 16px 32px"}}>
      <div style={{...cardSt,padding:"12px 14px",display:"flex",gap:10,alignItems:"flex-start",marginBottom:14}}>
        <Icon name="lock" size={20} color={C.espresso}/>
        <div style={{fontSize:14,color:C.espresso,lineHeight:1.6}}>休みとバックオフィスの日は<b>管理者だけ</b>が見られます。スタッフの画面には出ず、スタッフの端末にも送られません。シフト作成の表からも選べます。</div>
      </div>
      {need && !ready ? (
        <div style={{...cardSt,padding:"16px"}}><PinUnlock/></div>
      ) : !ready ? (
        <div style={{fontSize:14,color:C.espresso,padding:"12px 4px"}}>読み込み中…</div>
      ) : (<>
        <div style={{...cardSt,padding:"12px 12px 14px"}}>
          <div style={{display:"flex",alignItems:"center",gap:8}}>
            <button aria-label="前の月" onClick={() => move(-1)} style={{width:40,height:40,borderRadius:12,border:`1px solid ${C.g200}`,background:"#fff",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",color:C.espresso}}><Icon name="left" size={18}/></button>
            <div style={{flex:1,textAlign:"center"}}>
              <div style={{fontSize:16,fontWeight:800,color:C.espresso}}>{y}年{m + 1}月</div>
              <div style={{fontSize:13,fontWeight:700,color:C.espresso}}>休み {monthCount}日・バックオフィス {boCount}日</div>
            </div>
            <button aria-label="次の月" onClick={() => move(1)} style={{width:40,height:40,borderRadius:12,border:`1px solid ${C.g200}`,background:"#fff",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",color:C.espresso}}><Icon name="right" size={18}/></button>
          </div>
          <div style={{marginTop:10}}>
            <Segmented value={mode} onChange={setMode} options={[["off","休みを入れる"],["bo","バックオフィスを入れる"]]}/>
          </div>
          <div style={{display:"flex",gap:14,flexWrap:"wrap",marginTop:8,fontSize:13,fontWeight:700,color:C.espresso}}>
            <span style={{display:"inline-flex",alignItems:"center",gap:5}}><span style={{width:14,height:14,borderRadius:4,background:C.espresso}}/>休み</span>
            <span style={{display:"inline-flex",alignItems:"center",gap:5}}><span style={{width:14,height:14,borderRadius:4,background:C.blue}}/>BO＝バックオフィス</span>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:4,marginTop:10}}>
            {["日","月","火","水","木","金","土"].map((w, i) => <div key={w} style={{textAlign:"center",fontSize:12,fontWeight:700,color:i === 0 ? C.red : i === 6 ? C.nightAcc : C.espresso}}>{w}</div>)}
            {Array.from({ length: dsDow(dates[0]) }).map((_, i) => <div key={"e" + i}/>)}
            {dates.map(ds => { const isOff = !!off[ds], isBo = !!bo[ds]; const today = ds === t; const fill = isOff ? C.espresso : isBo ? C.blue : "#fff"; return (
              <button key={ds} onClick={() => toggle(ds)} aria-pressed={isOff || isBo}
                aria-label={`${md(ds)}：${isOff ? "休み" : isBo ? "バックオフィス" : "予定なし"}（押すと${mode === "bo" ? (isBo ? "バックオフィスを外す" : "バックオフィスにする") : (isOff ? "休みを外す" : "休みにする")}）`}
                style={{minHeight:54,borderRadius:10,cursor:"pointer",fontFamily:SANS,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:2,padding:0,
                  border:today ? `2px solid ${C.caramel}` : `1px solid ${isOff || isBo ? fill : C.g200}`,background:fill}}>
                <span style={{fontSize:15,fontWeight:800,color:isOff || isBo ? "#fff" : dayColor(ds),fontVariantNumeric:"tabular-nums"}}>{+ds.slice(8)}</span>
                {isOff && <span style={{fontSize:11,fontWeight:800,color:"#fff"}}>休み</span>}
                {isBo && <span style={{fontSize:11,fontWeight:800,color:"#fff"}}>BO</span>}
                {!isOff && !isBo && holidayName(ds) && <span style={{fontSize:10,fontWeight:700,color:C.red}}>祝</span>}
              </button>
            ); })}
          </div>
          <div style={{fontSize:13,color:C.espresso,marginTop:8}}>上で選んだ種類が、押した日に入ります。もう一度押すと外れます。</div>
          {saveErr && <ErrMsg>{saveErr}</ErrMsg>}
        </div>
        <SectionLabel>これからの休み・バックオフィス（{upcoming.length}日）</SectionLabel>
        <div style={{...cardSt}}>
          {upcoming.length === 0 && <div style={{padding:"14px",fontSize:14,color:C.espresso}}>まだありません</div>}
          {upcoming.map((ds, k) => (
            <div key={ds} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 14px",borderTop:k ? `1px solid ${C.g100}` : "none"}}>
              <span style={{fontSize:12,fontWeight:800,color:"#fff",background:off[ds] ? C.espresso : C.blue,borderRadius:999,padding:"2px 9px",whiteSpace:"nowrap"}}>{off[ds] ? "休み" : "バックオフィス"}</span>
              <span style={{flex:1,fontSize:15,fontWeight:700,color:dayColor(ds),fontVariantNumeric:"tabular-nums"}}>{dsLabel(ds)}{holidayName(ds) ? ` ${holidayName(ds)}` : ""}{ds === t ? "・今日" : ""}</span>
              {!askOf(ctx, ds)
                ? <button onClick={() => setAskFor(ds)} aria-label={`${md(ds)}の希望をスタッフにお願いする`} style={{minHeight:36,padding:"0 10px",border:`1px solid ${C.caramel}`,borderRadius:10,background:"#fff",color:C.mocha,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS,whiteSpace:"nowrap"}}>希望をお願い</button>
                : <span style={{fontSize:12,fontWeight:800,color:C.mocha,whiteSpace:"nowrap"}}>お願い中</span>}
              <button onClick={() => toggle(ds, off[ds] ? "off" : "bo")} aria-label={`${md(ds)}の${off[ds] ? "休み" : "バックオフィス"}を外す`} style={{minHeight:36,minWidth:48,border:`1px solid ${C.redLight}`,borderRadius:10,background:"#fff",color:C.red,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>外す</button>
            </div>
          ))}
        </div>
      </>)}
      {askFor && <WishAskSheet ctx={ctx} defStart={askFor} defEnd={askFor} onClose={() => setAskFor(null)}/>}
    </div>
  );
}

/* ═══════════════════════════════════════════════
   希望のお願い：管理者が「この日に入れる人がいると助かります」をスタッフに伝える
   wishAsks = [{ id, start, end, note, createdAt }]  … スタッフにも見える（管理者の休みの内容は入れない）
═══════════════════════════════════════════════ */
const ASK_TEXT = "この期間の希望を募集しています";
const askRange = a => a.start === a.end ? dsLabel(a.start) : `${dsLabel(a.start)}〜${dsLabel(a.end)}`;
const activeAsks = ctx => asArr(ctx.wishAsks).filter(a => a && a.end >= todayStr()).sort((a, b) => a.start.localeCompare(b.start));
const askOf = (ctx, ds) => activeAsks(ctx).find(a => a.start <= ds && ds <= a.end) || null;

function WishAskSheet({ ctx, onClose, defStart, defEnd }) {
  const [st, setSt] = useState(defStart || addDays(todayStr(), 7));
  const [en, setEn] = useState(defEnd || defStart || addDays(todayStr(), 7));
  const [notify, setNotify] = useState(true); const [err, setErr] = useState("");
  function save() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(st) || !/^\d{4}-\d{2}-\d{2}$/.test(en)) { setErr("日付を選んでください"); return; }
    if (en < st) { setErr("終わりの日は、始まりの日より後にしてください"); return; }
    if (en < todayStr()) { setErr("今日以降の日付を選んでください"); return; }
    const a = { id: Date.now(), start: st, end: en, createdAt: Date.now() };
    ctx.setWishAsks(prev => [...asArr(prev).filter(x => x && x.end >= addDays(todayStr(), -60)), a]);
    if (notify) ctx.staff.forEach(s => ctx.pushNotif(String(s.id), "remind", `管理者からのお願い：${askRange(a)} の希望を募集しています`));
    onClose(true);
  }
  return (
    <Sheet open onClose={() => onClose(false)} title="希望をお願いする" footer={<Btn full onClick={save}>{notify ? "スタッフに伝える（通知する）" : "スタッフに伝える"}</Btn>}>
      <div style={{fontSize:14,color:C.espresso,lineHeight:1.6,marginBottom:12}}>スタッフの希望提出の画面に「管理者からのお願い」と表示され、その日に印がつきます。</div>
      <div style={{display:"flex",gap:10}}>
        <label style={{flex:1,fontSize:13,fontWeight:700,color:C.espresso,fontFamily:SANS}}>始まりの日
          <input type="date" aria-label="お願いの始まりの日" value={st} onChange={e => { setSt(e.target.value); if (en < e.target.value) setEn(e.target.value); setErr(""); }} style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:4}}/></label>
        <label style={{flex:1,fontSize:13,fontWeight:700,color:C.espresso,fontFamily:SANS}}>終わりの日
          <input type="date" aria-label="お願いの終わりの日" value={en} min={st} onChange={e => { setEn(e.target.value); setErr(""); }} style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:4}}/></label>
      </div>
      <label style={{display:"flex",alignItems:"center",gap:10,marginTop:12,fontSize:15,fontWeight:700,color:C.espresso,cursor:"pointer",minHeight:44}}>
        <input type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)} style={{width:22,height:22}}/>全員に通知する</label>
      {err && <ErrMsg>{err}</ErrMsg>}
    </Sheet>
  );
}

// 管理者：出しているお願いの一覧（シフト作成の画面の上）
function WishAskAdmin({ ctx }) {
  const [open, setOpen] = useState(false);
  const list = activeAsks(ctx);
  const cnt = a => ctx.staff.filter(s => Object.keys(((ctx.shifts[a.start.slice(0, 7)] || {})[String(s.id)]) || {}).concat(Object.keys(((ctx.shifts[a.end.slice(0, 7)] || {})[String(s.id)]) || {}))
    .some(ds => ds >= a.start && ds <= a.end)).length;
  return (
    <div style={{padding:"0 16px 10px"}}>
      <div style={{...cardSt,padding:"10px 14px",border:`1.5px solid ${list.length ? C.caramel : C.latte}`}}>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <Icon name="bell" size={18} color={C.caramel}/>
          <div style={{flex:1,fontSize:15,fontWeight:800,color:C.espresso}}>希望のお願い{list.length ? `（${list.length}）` : ""}</div>
          <Btn variant="outline" onClick={() => setOpen(true)} style={{minHeight:38,fontSize:13,padding:"0 12px",gap:4}}><Icon name="plus" size={15}/>お願いする</Btn>
        </div>
        {list.length === 0 && <div style={{fontSize:13,color:C.espresso,marginTop:6,lineHeight:1.5}}>希望を募集したい期間を、希望提出の画面でスタッフに伝えられます。</div>}
        {list.map(a => (
          <div key={a.id} style={{display:"flex",alignItems:"center",gap:8,padding:"8px 0 2px",borderTop:`1px solid ${C.g100}`,marginTop:8}}>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:14,fontWeight:800,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{askRange(a)}</div>
              <div style={{fontSize:12,fontWeight:700,color:C.green}}>この期間に希望を出した人：{cnt(a)}人</div>
            </div>
            <button onClick={() => ctx.setWishAsks(prev => asArr(prev).filter(x => x && x.id !== a.id))} aria-label={`${askRange(a)}のお願いを取り下げる`}
              style={{minHeight:36,padding:"0 10px",border:`1px solid ${C.redLight}`,borderRadius:10,background:"#fff",color:C.red,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS,whiteSpace:"nowrap"}}>取り下げる</button>
          </div>
        ))}
      </div>
      {open && <WishAskSheet ctx={ctx} onClose={() => setOpen(false)}/>}
    </div>
  );
}

// スタッフ：希望提出の画面に出すお願い
function WishAskBanner({ ctx, mk }) {
  const list = activeAsks(ctx).filter(a => a.start.slice(0, 7) <= mk && a.end.slice(0, 7) >= mk);
  if (!list.length) return null;
  return (
    <div style={{margin:"0 16px 12px",padding:"12px 14px",borderRadius:14,background:"#FBF3E7",border:`1.5px solid ${C.caramel}`}}>
      {list.map((a, i) => (
        <div key={a.id} style={{marginTop:i ? 10 : 0}}>
          <div style={{display:"flex",alignItems:"center",gap:6,fontSize:13,fontWeight:800,color:C.mocha}}><Icon name="bell" size={15}/>管理者からのお願い</div>
          <div style={{fontSize:16,fontWeight:800,color:C.espresso,marginTop:2,fontVariantNumeric:"tabular-nums"}}>{askRange(a)}</div>
          <div style={{fontSize:14,color:C.espresso,lineHeight:1.6}}>{ASK_TEXT}</div>
        </div>
      ))}
    </div>
  );
}

/* ═══════════════════════════════════════════════
   時間帯ごとの必要人数
   staffing.slots = [{ id, days:"all"|"weekday"|"holiday", from:"11:00", to:"14:00", need:2 }]
═══════════════════════════════════════════════ */
function slotsFor(staffing, ds) {
  const s = staffing || {};
  if (needOf(s, ds, "day") === 0 && needOf(s, ds, "night") === 0) return [];   // お休みの日
  const kind = isOffDay(ds) ? "holiday" : "weekday";
  return asArr(s.slots).filter(x => x && (x.days === "all" || x.days === kind) && hm(x.to) > hm(x.from) && Number(x.need) > 0);
}
function needByHalfHour(staffing, ds) {
  const need = {};
  slotsFor(staffing, ds).forEach(sl => { for (let h = hm(sl.from); h < hm(sl.to) - 1e-6; h += 0.5) need[h] = Math.max(need[h] || 0, Number(sl.need)); });
  return need;
}
const coverAt = (entries, h) => entries.filter(({ sess, e }) => toHour(e.start, sess) <= h && h < toHour(e.end, sess, true)).length;
// 足りない時間帯 [{from,to,need,have}]（entries = [{sess, e}]）
function hourGaps(staffing, ds, entries) {
  const need = needByHalfHour(staffing, ds);
  const gaps = [];
  Object.keys(need).map(Number).sort((a, b) => a - b).forEach(h => {
    const have = coverAt(entries, h + 0.25);
    if (have >= need[h]) return;
    const last = gaps[gaps.length - 1];
    if (last && Math.abs(last.to - h) < 1e-6 && last.need === need[h] && last.have === have) last.to = h + 0.5;
    else gaps.push({ from: h, to: h + 0.5, need: need[h], have });
  });
  return gaps;
}
const hhmm = h => `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;
const gapText = g => `${hhmm(g.from)}〜${hhmm(g.to)} あと${g.need - g.have}人`;
// 時間帯の充足を色の帯で：赤＝足りない、緑＝足りている（必要人数を決めた時間だけ）
function CoverStrip({ staffing, ds, entries, lo, hi, height = 8, label }) {
  const need = needByHalfHour(staffing, ds);
  const keys = Object.keys(need).map(Number);
  if (!keys.length) return null;
  const L = lo !== undefined ? lo : Math.min(SESS_RANGE.day[0], SESS_RANGE.night[0]);
  const H = hi !== undefined ? hi : Math.max(SESS_RANGE.day[1], SESS_RANGE.night[1]);
  return (
    <div role="img" aria-label={label || "時間帯ごとの人数"} style={{position:"relative",height,borderRadius:3,background:C.g100,marginTop:4,overflow:"hidden"}}>
      {keys.map(h => { const ok = coverAt(entries, h + 0.25) >= need[h]; return (
        <span key={h} style={{position:"absolute",top:0,bottom:0,left:`${((h - L) / (H - L)) * 100}%`,width:`${(0.5 / (H - L)) * 100}%`,background:ok ? C.green : C.red,
          borderRight:"1px solid #fff"}}/>); })}
    </div>
  );
}

/* ─── 時給と人件費 ─── */
const WAGE_DEFAULT = 1200;
const baseWage = staffing => Number((staffing || {}).defaultWage) || WAGE_DEFAULT;
const wageOf = (ctx, id) => { const s = ctx.staff.find(x => String(x.id) === String(id)); return Number(s && s.wage) || baseWage(ctx.staffing); };
const yen = n => "¥" + Math.round(n).toLocaleString("ja-JP");

/* ═══════════════════════════════════════════════
   日ごとのメモ（管理者 → 全員／個人）
   dayMemos = { "2027-01-10": { all:"…", to:{ "スタッフID":"…" } } }
═══════════════════════════════════════════════ */
const memoOf = (ctx, ds) => (ctx.dayMemos || {})[ds] || null;
function memoLinesFor(ctx, ds, viewerId, isAdmin) {
  const m = memoOf(ctx, ds); if (!m) return [];
  const out = [];
  if (m.all) out.push({ who: "全員へ", text: m.all });
  Object.entries(m.to || {}).forEach(([id, t]) => {
    if (!t) return;
    if (isAdmin) out.push({ who: `${firstName((ctx.staff.find(s => String(s.id) === id) || {}).name || "")}さんへ`, text: t });
    else if (String(id) === String(viewerId)) out.push({ who: "あなたへ", text: t });
  });
  return out;
}
function DayMemoSheet({ ctx, ds, onClose }) {
  const cur = memoOf(ctx, ds) || {};
  const [all, setAll] = useState(cur.all || "");
  const [to, setTo] = useState({ ...(cur.to || {}) });
  const [pick, setPick] = useState("");
  const [notify, setNotify] = useState(true);
  const onDay = new Set(confEntriesOf(ctx, ds).map(x => String(x.e.staffId)));
  const staffSorted = [...ctx.staff].sort((a, b) => (onDay.has(String(b.id)) ? 1 : 0) - (onDay.has(String(a.id)) ? 1 : 0));
  function save() {
    const clean = {}; Object.entries(to).forEach(([id, t]) => { if (String(t || "").trim()) clean[id] = String(t).trim(); });
    const v = { all: all.trim(), to: clean };
    ctx.setDayMemos(prev => { const c = { ...(prev || {}) }; if (!v.all && !Object.keys(clean).length) delete c[ds]; else c[ds] = v; return c; });
    if (notify) {
      if (v.all && v.all !== (cur.all || "")) ctx.staff.forEach(s => ctx.pushNotif(String(s.id), "announce", `${dsLabel(ds)}のメモ：${v.all}`));
      Object.entries(clean).forEach(([id, t]) => { if (t !== ((cur.to || {})[id] || "")) ctx.pushNotif(String(id), "announce", `${dsLabel(ds)}のメモ（あなたへ）：${t}`); });
    }
    onClose();
  }
  return (
    <Sheet open onClose={onClose} title={`${dsLabel(ds)} のメモ`} footer={<Btn full onClick={save}>保存する</Btn>}>
      <label style={{display:"block",fontSize:13,fontWeight:700,color:C.espresso,fontFamily:SANS}}>全員へ
        <textarea aria-label="全員へのメモ" rows={2} value={all} onChange={e => setAll(e.target.value)} placeholder="例：15時から打ち合わせ"
          style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:4,minHeight:60,resize:"vertical",fontSize:15,lineHeight:1.5,color:C.espresso}}/></label>
      <div style={{fontSize:13,fontWeight:700,color:C.espresso,marginTop:12}}>個人へ（その人にだけ表示）</div>
      {Object.keys(to).map(id => { const s = ctx.staff.find(x => String(x.id) === id); if (!s) return null; return (
        <div key={id} style={{marginTop:6}}>
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between"}}>
            <span style={{fontSize:14,fontWeight:700,color:C.espresso}}>{s.name}</span>
            <button onClick={() => setTo(p => { const c = { ...p }; delete c[id]; return c; })} aria-label={`${s.name}へのメモを消す`} style={{minHeight:32,border:"none",background:"none",color:C.red,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>消す</button>
          </div>
          <textarea aria-label={`${s.name}へのメモ`} rows={2} value={to[id]} onChange={e => setTo(p => ({ ...p, [id]: e.target.value }))}
            style={{...inputSt,width:"100%",boxSizing:"border-box",minHeight:52,resize:"vertical",fontSize:15,lineHeight:1.5,color:C.espresso}}/>
        </div>); })}
      <select aria-label="メモを送る人を追加" value={pick} onChange={e => { const v = e.target.value; if (v) { setTo(p => ({ ...p, [v]: p[v] || "" })); setPick(""); } }} style={{...selectSt,marginTop:8}}>
        <option value="">個人へのメモを追加…</option>
        {staffSorted.filter(s => to[String(s.id)] === undefined).map(s => <option key={s.id} value={String(s.id)}>{s.name}{onDay.has(String(s.id)) ? "（この日出勤）" : ""}</option>)}
      </select>
      <label style={{display:"flex",alignItems:"center",gap:10,marginTop:12,fontSize:15,fontWeight:700,color:C.espresso,cursor:"pointer",minHeight:44}}>
        <input type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)} style={{width:22,height:22}}/>相手に通知する</label>
    </Sheet>
  );
}
function MemoLines({ lines, dark }) {
  if (!lines.length) return null;
  return (
    <div style={{display:"flex",flexDirection:"column",gap:3,marginTop:4}}>
      {lines.map((l, i) => (
        <div key={i} style={{position:"relative",fontSize:13,lineHeight:1.45,color:dark ? "#fff" : C.espresso,background:dark ? "rgba(255,255,255,0.14)" : "#FFF6D9",
          borderRadius:6,padding:"3px 8px",borderLeft:`3px solid ${C.caramel}`}}>
          <b style={{marginRight:6}}>{l.who}</b>{l.text}</div>
      ))}
    </div>
  );
}
const WISH_NOTE_PRESETS = ["他にいなければ入れます", "短い時間ならOK", "途中から入れます"];

/* ─── 給料・人件費（毎月◯日締め。初期値は20日締め＝21日〜翌月20日） ─── */
const payClose = staffing => Math.min(28, Math.max(1, Number((staffing || {}).payClose) || 20));
const transportOf = (ctx, id) => { const s = ctx.staff.find(x => String(x.id) === String(id)); return Math.max(0, Number(s && s.transport) || 0); };
function payPeriod(ds, close) {
  const y = +ds.slice(0, 4), m = +ds.slice(5, 7) - 1, d = +ds.slice(8);
  const endM = d <= close ? new Date(y, m, 1) : new Date(y, m + 1, 1);
  const startM = new Date(endM.getFullYear(), endM.getMonth() - 1, 1);
  const end = mkDs(endM.getFullYear(), endM.getMonth(), Math.min(close, daysIn(endM.getFullYear(), endM.getMonth())));
  const start = addDays(mkDs(startM.getFullYear(), startM.getMonth(), Math.min(close, daysIn(startM.getFullYear(), startM.getMonth()))), 1);
  return { start, end, label: `${md(start)}〜${md(end)}（${+end.slice(5, 7)}月${close}日締め）` };
}
const rangeDates = (a, b) => { const out = []; for (let d = a; d <= b && out.length < 62; d = addDays(d, 1)) out.push(d); return out; };
const costOf = (ctx, id, t) => (t ? t.hours * wageOf(ctx, id) + t.days * transportOf(ctx, id) : 0);
function payFor(ctx, id, dates) {
  const t = totalsFor(dates, ds => confEntriesOf(ctx, ds))[String(id)] || { days: 0, hours: 0 };
  const wage = wageOf(ctx, id), tr = transportOf(ctx, id);
  return { ...t, wage, tr, pay: t.hours * wage, trTotal: t.days * tr, total: t.hours * wage + t.days * tr };
}

// スタッフ：自分の給料の目安（締めの期間ごと）
function MyPayCard({ ctx, user }) {
  const close = payClose(ctx.staffing);
  const [base, setBase] = useState(todayStr());
  const per = payPeriod(base, close);
  const p = payFor(ctx, user.id, rangeDates(per.start, per.end));
  const nav = dir => setBase(dir < 0 ? addDays(per.start, -1) : addDays(per.end, 1));
  return (
    <div style={{padding:"0 16px"}}>
      <SectionLabel>給料の目安</SectionLabel>
      <div style={{...cardSt,padding:"12px 14px"}}>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <button aria-label="前の締め" onClick={() => nav(-1)} style={{width:36,height:36,borderRadius:10,border:`1px solid ${C.g200}`,background:"#fff",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",color:C.espresso}}><Icon name="left" size={16}/></button>
          <div style={{flex:1,textAlign:"center",fontSize:13,fontWeight:800,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{per.label}</div>
          <button aria-label="次の締め" onClick={() => nav(1)} style={{width:36,height:36,borderRadius:10,border:`1px solid ${C.g200}`,background:"#fff",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",color:C.espresso}}><Icon name="right" size={16}/></button>
        </div>
        <div style={{fontSize:28,fontWeight:800,color:C.espresso,textAlign:"center",marginTop:6,fontVariantNumeric:"tabular-nums"}}>約 {yen(p.total)}</div>
        <div style={{fontSize:13,fontWeight:700,color:C.espresso,textAlign:"center",marginTop:2,lineHeight:1.6,fontVariantNumeric:"tabular-nums"}}>
          {p.days}日・{fmtH(p.hours)}時間 × 時給{yen(p.wage)}{p.tr > 0 ? ` ＋ 交通費 ${yen(p.tr)}×${p.days}日` : ""}</div>
        <div style={{fontSize:12,color:C.espresso,textAlign:"center",marginTop:4}}>確定シフトからの計算です。休憩・税金などは引いていません。</div>
      </div>
    </div>
  );
}

// 管理者：締めの期間ごとの人件費の概算
function LaborCostCard({ ctx }) {
  const close = payClose(ctx.staffing);
  const [base, setBase] = useState(todayStr());
  const [open, setOpen] = useState(false);
  const per = payPeriod(base, close);
  const dates = rangeDates(per.start, per.end);
  const rows = ctx.staff.map(s => ({ s, p: payFor(ctx, s.id, dates) })).filter(r => r.p.days > 0);
  const total = rows.reduce((a, r) => a + r.p.total, 0), trTotal = rows.reduce((a, r) => a + r.p.trTotal, 0), hours = rows.reduce((a, r) => a + r.p.hours, 0);
  const nav = dir => setBase(dir < 0 ? addDays(per.start, -1) : addDays(per.end, 1));
  return (
    <div style={{padding:"0 16px"}}>
      <SectionLabel>人件費の概算</SectionLabel>
      <div style={{...cardSt,padding:"12px 14px"}}>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <button aria-label="前の締め" onClick={() => nav(-1)} style={{width:36,height:36,borderRadius:10,border:`1px solid ${C.g200}`,background:"#fff",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",color:C.espresso}}><Icon name="left" size={16}/></button>
          <div style={{flex:1,textAlign:"center",fontSize:13,fontWeight:800,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{per.label}</div>
          <button aria-label="次の締め" onClick={() => nav(1)} style={{width:36,height:36,borderRadius:10,border:`1px solid ${C.g200}`,background:"#fff",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",color:C.espresso}}><Icon name="right" size={16}/></button>
        </div>
        <div style={{fontSize:28,fontWeight:800,color:C.espresso,textAlign:"center",marginTop:6,fontVariantNumeric:"tabular-nums"}}>約 {yen(total)}</div>
        <div style={{fontSize:13,fontWeight:700,color:C.espresso,textAlign:"center",fontVariantNumeric:"tabular-nums"}}>{fmtH(hours)}時間{trTotal > 0 ? `・うち交通費 ${yen(trTotal)}` : ""}</div>
        <button onClick={() => setOpen(o => !o)} aria-expanded={open} style={{display:"block",margin:"8px auto 0",minHeight:36,border:"none",background:"none",color:C.mocha,fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>{open ? "内訳を閉じる" : "スタッフ別の内訳"}</button>
        {open && rows.map(({ s, p }) => (
          <div key={s.id} style={{display:"flex",alignItems:"center",gap:8,padding:"8px 0",borderTop:`1px solid ${C.g100}`,fontVariantNumeric:"tabular-nums"}}>
            <span style={{flex:1,fontSize:14,fontWeight:700,color:C.espresso}}>{s.name}</span>
            <span style={{fontSize:13,color:C.espresso}}>{p.days}日・{fmtH(p.hours)}h{p.tr > 0 ? `・交通費${yen(p.trTotal)}` : ""}</span>
            <span style={{fontSize:14,fontWeight:800,color:C.espresso,minWidth:80,textAlign:"right"}}>{yen(p.total)}</span>
          </div>
        ))}
        {open && !rows.length && <div style={{fontSize:13,color:C.espresso,textAlign:"center",padding:"6px 0"}}>この期間の確定シフトはまだありません</div>}
        <div style={{fontSize:12,color:C.espresso,textAlign:"center",marginTop:4}}>確定シフト × 時給 ＋ 出勤日数 × 交通費。休憩は引いていません。</div>
      </div>
    </div>
  );
}

/* ─── 提出の締め切り：月ごとに決めた日、なければ「毎月のルール（前月の◯日）」 ─── */
function deadlineOf(deadlines, mk) {
  const d = deadlines || {};
  if (d[mk]) return d[mk];
  const r = Number(d._rule);
  if (!r) return "";
  const y = Number(mk.slice(0, 4)), m = Number(mk.slice(5, 7)) - 1;
  const p = new Date(y, m - 1, 1);
  return mkDs(p.getFullYear(), p.getMonth(), Math.min(r, daysIn(p.getFullYear(), p.getMonth())));
}

/* ─── シフトの一部だけを任せる：残りの時間を求める ─── */
function splitShift(entry, part, sess) {
  const s = toHour(entry.start, sess), e = toHour(entry.end, sess, true);
  const ps = toHour(part.start, sess), pe = toHour(part.end, sess, true);
  const eq = (a, b) => Math.abs(a - b) < 1e-6;
  if (!(pe > ps)) return { err: "終わりの時間は、始まりより後にしてください" };
  if (ps < s - 1e-6 || pe > e + 1e-6) return { err: `今のシフト（${entry.start}〜${entry.end}）の中の時間を選んでください` };
  if (eq(ps, s) && eq(pe, e)) return { whole: true };
  if (eq(ps, s)) return { rest: { start: part.end, end: entry.end } };
  if (eq(pe, e)) return { rest: { start: entry.start, end: part.start } };
  return { err: "任せる時間は、シフトの最初か最後につながるように選んでください（途中の時間だけは選べません）" };
}
const partLabel = (x) => x && x.part ? `のうち ${x.part.start}〜${x.part.end}` : "";

/* ─── 今日・明日の変更（交代・時間変更・追加・未対応の申請） ─── */
function changesFor(ctx, dates) {
  const out = [];
  dates.forEach(ds => {
    confEntriesOf(ctx, ds).forEach(({ sess, e }) => {
      if (e.swap) out.push({ ds, sess, kind: e.swap.kind || "交代", text: `${firstName(e.swap.from)} → ${firstName(e.swap.to)}（${e.start}〜${e.end}）`, col: C.nightAcc });
      else if (e.edited) out.push({ ds, sess, kind: "時間変更", text: `${firstName(e.name)}：${e.start}〜${e.end} に変更`, col: C.amber });
      else if (e.added) out.push({ ds, sess, kind: "追加", text: `${firstName(e.name)}：${e.start}〜${e.end}`, col: C.blue });
    });
    asArr(ctx.subReqs).filter(r => r.dateStr === ds && ["open", "allDeclined", "awaiting_admin"].includes(r.status)).forEach(r =>
      out.push({ ds, sess: r.session, kind: r.status === "awaiting_admin" ? "代理（承認待ち）" : "代理募集中", text: `${firstName(r.fromName)}${r.acceptedByName ? ` → ${firstName(r.acceptedByName)}` : ""}`, col: C.red }));
    asArr(ctx.absences).filter(a => a.dateStr === ds && a.status === "pending").forEach(a =>
      out.push({ ds, sess: a.session, kind: "欠勤申請", text: `${firstName(a.name)}（未対応）`, col: C.red }));
    asArr(ctx.changeReqs).filter(r => r.dateStr === ds && r.status === "pending").forEach(r =>
      out.push({ ds, sess: r.session, kind: "時間変更の申請", text: `${firstName(r.name)}（未対応）`, col: C.red }));
  });
  return out;
}

function TodayChanges({ ctx }) {
  const t = todayStr(); const list = changesFor(ctx, [t, addDays(t, 1)]);
  if (!list.length) return null;
  return (
    <div style={{padding:"0 16px"}}>
      <SectionLabel>今日・明日の変更（{list.length}）</SectionLabel>
      <div style={{...cardSt}}>
        {list.map((x, k) => (
          <div key={k} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 14px",borderTop:k?`1px solid ${C.g100}`:"none"}}>
            <span style={{width:6,alignSelf:"stretch",borderRadius:3,background:x.col,flexShrink:0}}/>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:13,fontWeight:700,color:x.col}}>{x.ds === t ? "今日" : "明日"}{sessJa(x.sess)}・{x.kind}</div>
              <div style={{fontSize:15,fontWeight:600,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{x.text}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ─── 管理者ホーム上部：対応が必要な件数（押すとその場所へ） ─── */
function AdminCounts({ ctx, unsubCount }) {
  const t = todayStr();
  const approvals = asArr(ctx.swapReqs).filter(r => r.status === "awaiting_admin").length + asArr(ctx.subReqs).filter(r => r.status === "awaiting_admin").length;
  const reqs = asArr(ctx.absences).filter(a => a.status === "pending").length + asArr(ctx.changeReqs).filter(r => r.status === "pending").length
    + asArr(ctx.extReqs).filter(e => ["accepted", "countered", "rejected"].includes(e.status)).length + extRequests(ctx).length;
  const waiting = asArr(ctx.offers).filter(o => o.status === "pending" && o.ds >= t).length + asArr(ctx.openShifts).filter(o => o.status === "open" && o.ds >= t).length;
  const mConf = ctx.confirmed[ctx.monthKey] || {};
  const short = shortageDays(ctx).filter(x => { const d = mConf[x.ds]; return d && (asArr(d.day).length || asArr(d.night).length); }).length;
  const items = [
    ["承認待ち", approvals, "sec-approvals"], ["申請", reqs, "sec-requests"], ["返事待ち", waiting, "sec-offers"],
    ["人手不足", short, "sec-shortage"], ["未提出", unsubCount, "sec-overview"],
  ];
  const jump = id => { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); };
  return (
    <div style={{display:"grid",gridTemplateColumns:"repeat(5,1fr)",gap:6,padding:"14px 16px 0"}}>
      {items.map(([l, n, id]) => (
        <button key={l} onClick={() => n > 0 && jump(id)} aria-label={`${l} ${n}件`}
          style={{minHeight:62,borderRadius:14,border:`1.5px solid ${n > 0 ? C.red : C.g200}`,background:n > 0 ? C.redBg : "#fff",
            cursor:n > 0 ? "pointer" : "default",fontFamily:SANS,padding:"6px 2px",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:2}}>
          <span style={{fontSize:21,fontWeight:800,color:n > 0 ? C.red : C.espresso,fontVariantNumeric:"tabular-nums",lineHeight:1.1}}>{n}</span>
          <span style={{fontSize:12,fontWeight:700,color:n > 0 ? C.red : C.espresso,whiteSpace:"nowrap"}}>{l}</span>
        </button>
      ))}
    </div>
  );
}

/* ═══════════════════════════════════════════════
   見通し：1週間・半月・1か月を選んで、誰が何時から何時まで入るかを並べる
   シフトが決まっていない日は「未確定」
═══════════════════════════════════════════════ */
function periodDates(range, anchor) {
  if (range === "week") { const s = addDays(anchor, -dsDow(anchor)); return [0,1,2,3,4,5,6].map(i => addDays(s, i)); }
  const y = +anchor.slice(0, 4), m = +anchor.slice(5, 7) - 1, d = +anchor.slice(8);
  const n = daysIn(y, m);
  if (range === "half") { const a = d <= 15 ? 1 : 16, b = d <= 15 ? 15 : n; const out = []; for (let i = a; i <= b; i++) out.push(mkDs(y, m, i)); return out; }
  return monthDates(y, m);
}
function moveAnchor(range, anchor, dir) {
  if (range === "week") return addDays(anchor, 7 * dir);
  const y = +anchor.slice(0, 4), m = +anchor.slice(5, 7) - 1, d = +anchor.slice(8);
  if (range === "half") {
    if (dir > 0) return d <= 15 ? mkDs(y, m, 16) : addDays(mkDs(y, m, daysIn(y, m)), 1);
    return d <= 15 ? addDays(mkDs(y, m, 1), -1) : mkDs(y, m, 1);
  }
  const nm = new Date(y, m + dir, 1); return mkDs(nm.getFullYear(), nm.getMonth(), 1);
}
const md = ds => `${parseInt(ds.slice(5, 7))}/${parseInt(ds.slice(8))}`;

function PeriodView({ ctx, staffView, userId, onEdit, storeKey, title }) {
  const rkey = "cafeRange:" + (storeKey || (staffView ? "staff" : "admin"));
  const [range, setRangeS] = useState(() => { try { return localStorage.getItem(rkey) || "week"; } catch { return "week"; } });
  const setRange = v => { setRangeS(v); try { localStorage.setItem(rkey, v); } catch {} };
  const t = todayStr();
  const [anchor, setAnchor] = useState(t);
  const dates = periodDates(range, anchor);
  const me = String(userId);
  const aoff = useAdminOff(!staffView).days;   // 管理者の休み（管理者の画面だけ）
  const lo = Math.min(SESS_RANGE.day[0], SESS_RANGE.night[0]), hi = Math.max(SESS_RANGE.day[1], SESS_RANGE.night[1]);
  const pct = h => `${((h - lo) / (hi - lo)) * 100}%`;
  const ticks = []; for (let h = Math.ceil(lo); h <= Math.floor(hi); h += 3) ticks.push(h);

  const info = ds => {
    const v = (ctx.confirmed[ds.slice(0, 7)] || {})[ds] || {};
    const nightOpen = !!ctx.nightDays[ds];
    const day = asArr(v.day), night = nightOpen ? asArr(v.night) : [];
    const needD = needOf(ctx.staffing, ds, "day"), needN = nightOpen ? needOf(ctx.staffing, ds, "night") : 0;
    const closed = !day.length && !night.length && needD === 0 && needN === 0;
    const future = ds >= t;
    const dayUndecided = future && !closed && !day.length && needD > 0;
    const nightUndecided = future && nightOpen && !night.length && needN > 0;
    const wishes = ctx.staff.filter(s => { const w = ((ctx.shifts[ds.slice(0, 7)] || {})[String(s.id)] || {})[ds]; return w && (w.day || w.night); }).length;
    return { day, night, nightOpen, needD, needN, closed, future, dayUndecided, nightUndecided, wishes,
      mine: [...day, ...night].some(e => String(e.staffId) === me),
      gaps: future && (day.length + night.length) > 0 ? hourGaps(ctx.staffing, ds, confEntriesOf(ctx, ds)) : [] };
  };
  const label = range === "week" ? `${md(dates[0])}（日）〜 ${md(dates[6])}（土）`
    : range === "half" ? `${+anchor.slice(5, 7)}月 ${+anchor.slice(8) <= 15 ? "前半（1〜15日）" : "後半（16日〜）"}`
    : `${anchor.slice(0, 4)}年${+anchor.slice(5, 7)}月`;
  const hasToday = dates.includes(t);
  // この期間の合計
  const tot = totalsFor(dates, ds => confEntriesOf(ctx, ds));
  const myTot = tot[me] || { days: 0, hours: 0 };
  const undecidedN = dates.filter(ds => { const x = info(ds); return x.dayUndecided || x.nightUndecided; }).length;
  const shortN = dates.filter(ds => { const x = info(ds); return x.future && (x.day.length + x.night.length) > 0 && (x.day.length < x.needD || x.night.length < x.needN || x.gaps.length > 0); }).length;
  const [memoDs, setMemoDs] = useState(null);

  const navBtn = (dir, lab) => (
    <button aria-label={lab} onClick={() => setAnchor(moveAnchor(range, anchor, dir))}
      style={{width:40,height:40,borderRadius:12,border:`1px solid ${C.g200}`,background:"#fff",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",color:C.espresso,flexShrink:0}}>
      <Icon name={dir < 0 ? "left" : "right"} size={18}/></button>
  );
  const bar = (ds, sess, e) => {
    const isMe = staffView && String(e.staffId) === me;
    const st = toHour(e.start, sess), en = toHour(e.end, sess, true);
    const night = sess === "night";
    const rightSide = (st - lo) / (hi - lo) > 0.45;
    const tag = e.swap ? (e.swap.kind || "交代") : e.edited ? "変更" : e.added ? "追加" : "";
    const inner = (
      <>
        <span style={{position:"absolute",left:pct(st),width:`calc(${((en - st) / (hi - lo)) * 100}% )`,top:2,bottom:2,borderRadius:6,
          background:isMe ? "#F3DFC4" : night ? "#DDE0F2" : "#D9E2F0",border:`1.5px solid ${isMe ? C.caramel : night ? C.nightAcc : C.mocha}`}}/>
        <span style={{position:"absolute",top:0,...(rightSide ? { right:`calc(${100 - ((en - lo) / (hi - lo)) * 100}% + 6px)` } : { left:`calc(${pct(st)} + 6px)` }),
          fontSize:12,fontWeight:isMe ? 800 : 600,color:C.espresso,whiteSpace:"nowrap",lineHeight:"26px",fontVariantNumeric:"tabular-nums"}}>
          {night ? "夜 " : ""}{isMe ? "あなた" : firstName(e.name)} {e.start}〜{e.end}
          {tag && <span style={{marginLeft:4,fontSize:11,fontWeight:700,color:"#fff",background:e.swap ? C.nightAcc : e.edited ? C.amber : C.blue,borderRadius:999,padding:"0 6px"}}>{tag}</span>}
        </span>
      </>
    );
    const box = { position:"relative",display:"block",width:"100%",height:26,padding:0,border:"none",background:"none",textAlign:"left",fontFamily:SANS };
    return onEdit
      ? <button key={sess + e.staffId} onClick={() => onEdit(ds, sess, e)} aria-label={`${e.name} ${e.start}〜${e.end} を変更`} style={{...box,cursor:"pointer"}}>{inner}</button>
      : <div key={sess + e.staffId} style={box}>{inner}</div>;
  };
  const undecidedBox = (txt, sub) => (
    <div style={{position:"relative",border:`1.5px dashed ${C.amber}`,background:C.amberBg,borderRadius:8,padding:"4px 10px",fontSize:13,fontWeight:700,color:C.amber,display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
      <span>{txt}</span>{sub && <span style={{fontSize:12,fontWeight:600,color:C.espresso}}>{sub}</span>}
    </div>
  );

  return (
    <div style={{padding:"0 16px"}}>
      {title && <SectionLabel>{title}</SectionLabel>}
      <div style={{...cardSt,overflow:"visible",padding:"12px 12px 10px"}}>
        <Segmented value={range} onChange={setRange} options={RANGE_OPTS}/>
        <div style={{display:"flex",alignItems:"center",gap:8,marginTop:10}}>
          {navBtn(-1, "前へ")}
          <div style={{flex:1,textAlign:"center",fontSize:15,fontWeight:800,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{label}</div>
          {navBtn(1, "次へ")}
        </div>
        <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",marginTop:8,fontSize:13,color:C.espresso,fontWeight:600}}>
          {staffView
            ? <span>この期間のあなた：<b>{myTot.days}日・{fmtH(myTot.hours)}時間・約{yen(costOf(ctx, me, myTot))}</b></span>
            : <>{undecidedN > 0 && <span style={{color:C.amber,fontWeight:700}}>未確定 {undecidedN}日</span>}
                {shortN > 0 && <span style={{color:C.red,fontWeight:700}}>人手不足 {shortN}日</span>}
                {!undecidedN && !shortN && <span style={{color:C.green,fontWeight:700}}>この期間はすべて確定済み</span>}</>}
          {!hasToday && <button onClick={() => setAnchor(t)} style={{marginLeft:"auto",minHeight:32,padding:"0 12px",borderRadius:999,border:`1px solid ${C.espresso}`,background:"#fff",color:C.espresso,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>今日へ</button>}
        </div>

        {range !== "month" ? (
          <div style={{marginTop:10}}>
            <div style={{display:"grid",gridTemplateColumns:"62px 1fr",gap:8}}>
              <span/>
              <div style={{position:"relative",height:16}}>
                {ticks.map(h => <span key={h} style={{position:"absolute",left:pct(h),transform:hi - h < 1.5 ? "translateX(-100%)" : h - lo < 0.5 ? "none" : "translateX(-50%)",whiteSpace:"nowrap",fontSize:11,fontWeight:600,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{h}時</span>)}
              </div>
            </div>
            {dates.map(ds => {
              const x = info(ds); const hol = holidayName(ds); const today = ds === t;
              return (
                <div key={ds} data-ds={ds} style={{display:"grid",gridTemplateColumns:"62px 1fr",gap:8,padding:"7px 0",borderTop:`1px solid ${C.g100}`,
                  background:today ? "#FFF8EB" : "transparent",boxShadow:today ? `inset 3px 0 0 ${C.caramel}` : "none",borderRadius:today ? 8 : 0}}>
                  <div style={{paddingLeft:today ? 8 : 2,color:dayColor(ds),fontFamily:SANS}}>
                    <div style={{fontSize:16,fontWeight:800,fontVariantNumeric:"tabular-nums",lineHeight:1.2}}>{md(ds)}</div>
                    <div style={{fontSize:12,fontWeight:700}}>{jpW(dsDow(ds))}{today ? "・今日" : ""}</div>
                    {hol && <div style={{fontSize:11,fontWeight:700,lineHeight:1.2}}>{hol}</div>}
                    {adminDayKind(aoff[ds]) === "off" && <div style={{display:"inline-block",marginTop:2,fontSize:11,fontWeight:800,color:"#fff",background:C.espresso,borderRadius:999,padding:"0 6px"}}>自分休み</div>}
                    {adminDayKind(aoff[ds]) === "bo" && <div style={{display:"inline-block",marginTop:2,fontSize:11,fontWeight:800,color:"#fff",background:C.blue,borderRadius:999,padding:"0 6px"}} title="自分のバックオフィスの日">BO</div>}
                    {!staffView && <button onClick={() => setMemoDs(ds)} aria-label={`${md(ds)}のメモを書く`}
                      style={{display:"block",marginTop:4,minHeight:26,padding:"0 7px",borderRadius:6,border:`1px ${memoOf(ctx, ds) ? "solid" : "dashed"} ${C.caramel}`,background:memoOf(ctx, ds) ? "#FFF6D9" : "#fff",
                        color:C.espresso,fontSize:11,fontWeight:800,cursor:"pointer",fontFamily:SANS}}>メモ</button>}
                  </div>
                  <div style={{position:"relative",minWidth:0,overflow:"hidden"}}>
                    {ticks.map(h => <span key={h} style={{position:"absolute",left:pct(h),top:0,bottom:0,width:1,background:C.g100}}/>)}
                    {x.day.slice().sort((a, b) => toHour(a.start, "day") - toHour(b.start, "day")).map(e => bar(ds, "day", e))}
                    {x.night.slice().sort((a, b) => toHour(a.start, "night") - toHour(b.start, "night")).map(e => bar(ds, "night", e))}
                    {x.dayUndecided && undecidedBox("未確定", staffView ? (askOf(ctx, ds) ? "管理者が希望を募集中です" : "シフトはまだ決まっていません") : `希望 ${x.wishes}人・必要 ${x.needD}人${askOf(ctx, ds) ? "・お願い中" : ""}`)}
                    {!x.dayUndecided && x.nightUndecided && <div style={{marginTop:4}}>{undecidedBox("夜の部 未確定", staffView ? "" : `必要 ${x.needN}人`)}</div>}
                    {x.closed && <div style={{position:"relative",display:"inline-block",background:C.paper,borderRadius:8,fontSize:13,fontWeight:700,color:C.espresso,padding:"4px 10px"}}>お休み</div>}
                    {!x.closed && !x.future && !x.day.length && !x.night.length && <div style={{position:"relative",display:"inline-block",background:"#fff",fontSize:13,color:C.espresso,padding:"4px 6px"}}>シフトなし</div>}
                    {x.future && (x.day.length + x.night.length) > 0 && <div style={{position:"relative"}}><CoverStrip staffing={ctx.staffing} ds={ds} entries={confEntriesOf(ctx, ds)} lo={lo} hi={hi} label="時間帯ごとの人数。赤は足りない時間"/></div>}
                    {!staffView && x.future && (x.day.length + x.night.length) > 0 && (x.day.length < x.needD || x.night.length < x.needN) &&
                      <div style={{position:"relative",fontSize:12,fontWeight:700,color:C.red,marginTop:2}}>人手不足：{x.day.length < x.needD ? `昼 あと${x.needD - x.day.length}人` : ""}{x.night.length < x.needN ? ` 夜 あと${x.needN - x.night.length}人` : ""}</div>}
                    {x.gaps.length > 0 && <div style={{position:"relative",fontSize:12,fontWeight:700,color:C.red,marginTop:2}}>{staffView ? "人が足りない時間：" : "足りない時間："}{x.gaps.map(g => staffView ? `${hhmm(g.from)}〜${hhmm(g.to)}` : gapText(g)).join("、")}</div>}
                    <div style={{position:"relative"}}><MemoLines lines={memoLinesFor(ctx, ds, me, !staffView)}/></div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{marginTop:10}}>
            <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:3}}>
              {["日","月","火","水","木","金","土"].map((w, i) => <div key={w} style={{textAlign:"center",fontSize:12,fontWeight:700,color:i === 0 ? C.red : i === 6 ? C.nightAcc : C.espresso}}>{w}</div>)}
              {Array.from({ length: dsDow(dates[0]) }).map((_, i) => <div key={"e" + i}/>)}
              {dates.map(ds => {
                const x = info(ds); const today = ds === t; const all = [...x.day, ...x.night];
                const short = !staffView && x.future && all.length > 0 && (x.day.length < x.needD || x.night.length < x.needN || x.gaps.length > 0);
                const mineHere = staffView && x.mine;
                return (
                  <button key={ds} onClick={() => { setRange("week"); setAnchor(ds); }} aria-label={`${md(ds)}の週を見る`}
                    style={{minHeight:72,padding:"4px 3px",borderRadius:9,cursor:"pointer",fontFamily:SANS,textAlign:"left",display:"flex",flexDirection:"column",gap:1,minWidth:0,
                      border:(x.dayUndecided || x.nightUndecided) ? `1.5px dashed ${C.amber}` : today ? `2px solid ${C.caramel}` : `1px solid ${C.g200}`,
                      background:mineHere ? "#F3DFC4" : (x.dayUndecided || x.nightUndecided) ? C.amberBg : short ? C.redBg : "#fff"}}>
                    <span style={{fontSize:13,fontWeight:800,color:dayColor(ds),fontVariantNumeric:"tabular-nums"}}>{+ds.slice(8)}{adminDayKind(aoff[ds]) === "off" && <span style={{marginLeft:3,fontSize:10,fontWeight:800,color:"#fff",background:C.espresso,borderRadius:4,padding:"0 3px"}}>休</span>}{adminDayKind(aoff[ds]) === "bo" && <span style={{marginLeft:3,fontSize:10,fontWeight:800,color:"#fff",background:C.blue,borderRadius:4,padding:"0 3px"}}>BO</span>}</span>
                    {(x.dayUndecided || x.nightUndecided) && <span style={{fontSize:11,fontWeight:800,color:C.amber}}>未確定</span>}
                    {x.closed && <span style={{fontSize:11,fontWeight:700,color:C.espresso}}>休み</span>}
                    {all.slice(0, 3).map((e, i) => <span key={i} style={{fontSize:11,fontWeight:String(e.staffId) === me ? 800 : 600,color:C.espresso,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"clip"}}>
                      {String(e.staffId) === me && staffView ? "あなた" : firstName(e.name).slice(0, 3)}</span>)}
                    {all.length > 3 && <span style={{fontSize:11,fontWeight:700,color:C.espresso}}>+{all.length - 3}</span>}
                    {memoLinesFor(ctx, ds, me, !staffView).length > 0 && <span style={{fontSize:10,fontWeight:800,color:C.espresso,background:"#FFF6D9",borderLeft:`3px solid ${C.caramel}`,borderRadius:3,padding:"0 3px"}}>メモ</span>}
                    {short && <span style={{fontSize:11,fontWeight:800,color:C.red}}>不足</span>}
                  </button>
                );
              })}
            </div>
            <div style={{fontSize:12,color:C.espresso,marginTop:8}}>日付を押すと、その週の時間帯が見られます。{!staffView && dates.some(ds => adminDayKind(aoff[ds]) === "bo") ? "BO＝自分のバックオフィスの日（管理者だけに表示）。" : ""}</div>
          </div>
        )}
      </div>
      {memoDs && <DayMemoSheet ctx={ctx} ds={memoDs} onClose={() => setMemoDs(null)}/>}
    </div>
  );
}
const RANGE_OPTS = [["week","1週間"],["half","半月"],["month","1か月"]];

/* ─── 確定シフトをカレンダーアプリに追加（購読URL。自動で更新される） ─── */
async function calendarFeed(staffId) {
  const k = `cafeIcs:${NS()}:${staffId}`;
  let tok = null; try { tok = localStorage.getItem(k); } catch {}
  if (!tok) {
    const r = await fetch("/api/ics", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ns: NS(), staffId: String(staffId) }) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    tok = (await r.json()).token;
    try { localStorage.setItem(k, tok); } catch {}
  }
  return `${location.host}/api/ics?t=${tok}`;
}
function CalendarLink({ staffId, forAll }) {
  const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  async function run(copy) {
    setBusy(true); setMsg("");
    try {
      const u = await calendarFeed(staffId);
      if (copy) { await navigator.clipboard.writeText("https://" + u); setMsg("URLをコピーしました。Googleカレンダーの「URLで追加」に貼り付けてください"); }
      else { location.href = "webcal://" + u; setMsg("カレンダーの画面で「照会」を押すと追加されます"); }
    } catch { setMsg("うまく作れませんでした。電波の良いところでもう一度お試しください"); }
    setBusy(false);
  }
  return (
    <div style={{padding:"0 16px 10px"}}>
      <div style={{...cardSt,padding:"12px 14px"}}>
        <div style={{display:"flex",alignItems:"center",gap:10}}>
          <span style={{width:38,height:38,borderRadius:11,background:C.blueBg,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}><Icon name="calendar" size={20} color={C.blue}/></span>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontSize:15,fontWeight:700,color:C.espresso}}>{forAll ? "全員の確定シフトをカレンダーに追加" : "確定シフトをカレンダーに追加"}</div>
            <div style={{fontSize:12,color:C.espresso,marginTop:2,lineHeight:1.5}}>一度追加すると、確定・変更が自動で反映されます（数時間ごとに更新）</div>
          </div>
        </div>
        <div style={{display:"flex",gap:8,marginTop:10}}>
          <Btn onClick={()=>run(false)} disabled={busy} style={{flex:2,minHeight:42,fontSize:14}}>iPhoneのカレンダーに追加</Btn>
          <Btn variant="outline" onClick={()=>run(true)} disabled={busy} style={{flex:1,minHeight:42,fontSize:13}}>URLをコピー</Btn>
        </div>
        {msg && <div role="status" style={{fontSize:13,color:C.espresso,marginTop:8,lineHeight:1.5}}>{msg}</div>}
      </div>
    </div>
  );
}

/* ─── 日ごとの必要人数（シフト作成の表の「人数」から開く） ─── */
function NeedSheet({ ds, ctx, onClose }) {
  const o = (ctx.staffing && ctx.staffing.dates && ctx.staffing.dates[ds]) || {};
  const [d, setD] = useState(o.day !== undefined ? String(o.day) : "");
  const [n, setN] = useState(o.night !== undefined ? String(o.night) : "");
  if (!ds) return null;
  const baseOf = sess => { const c = { ...ctx.staffing, dates: { ...((ctx.staffing || {}).dates || {}) } }; delete c.dates[ds]; return needOf(c, ds, sess); };
  function save() {
    ctx.setStaffing(prev => {
      const p = JSON.parse(JSON.stringify(prev || {})); p.dates = p.dates || {};
      const v = {}; if (d !== "") v.day = Number(d); if (n !== "") v.night = Number(n);
      if (Object.keys(v).length) p.dates[ds] = v; else delete p.dates[ds];
      return p;
    });
    onClose();
  }
  const sel = (val, set, sess) => (
    <label style={{flex:1,fontSize:13,color:C.espresso,fontFamily:SANS,fontWeight:700}}>{sess === "night" ? "夜の部" : "昼の部"}
      <select aria-label={`${sess === "night" ? "夜" : "昼"}の必要人数`} value={val} onChange={e => set(e.target.value)} style={{...selectSt,marginTop:4}}>
        <option value="">いつもどおり（{baseOf(sess)}人）</option>
        {[0,1,2,3,4,5,6,7,8].map(k => <option key={k} value={String(k)}>{k === 0 ? "0人（お休み）" : `${k}人`}</option>)}
      </select></label>
  );
  return (
    <Sheet open onClose={onClose} title={`${dsLabel(ds)} の必要人数`} footer={<Btn full onClick={save}>この日の人数を保存</Btn>}>
      <div style={{fontSize:14,color:C.espresso,lineHeight:1.6,marginBottom:12}}>この日だけ人数を変えられます。「いつもどおり」は、平日・土日祝と月ごとの設定に従います。</div>
      <div style={{display:"flex",gap:10}}>{sel(d, setD, "day")}{ctx.nightDays[ds] && sel(n, setN, "night")}</div>
    </Sheet>
  );
}

function countConf(confirmed, ds, sess) {
  return asArr(((confirmed[ds.slice(0,7)] || {})[ds] || {})[sess]).length;
}
// 人手不足の日（今日以降・表示中の月）
function shortageDays(ctx) {
  const { staffing, confirmed, nightDays, year, month } = ctx;
  const out = []; const t = todayStr(); const days = daysIn(year, month);
  for (let d = 1; d <= days; d++) {
    const ds = mkDs(year, month, d); if (ds < t) continue;
    ["day", "night"].forEach(sess => {
      if (sess === "night" && !nightDays[ds]) return;
      const need = needOf(staffing, ds, sess); if (!need) return;
      const have = countConf(confirmed, ds, sess);
      if (have < need) out.push({ ds, sess, need, have });
    });
    const ents = confEntriesOf(ctx, ds);
    if (ents.length) {
      const gaps = hourGaps(staffing, ds, ents);
      if (gaps.length) { const f = out.find(x => x.ds === ds && x.sess === "day"); if (f) f.gaps = gaps; else out.push({ ds, sess:"day", need:0, have:0, gaps }); }
    }
  }
  return out;
}

// 数字の入力（打ち終わったときに保存）
function NumInput({ value, onCommit, label, placeholder }) {
  const [v, setV] = useState(String(value ?? ""));
  useEffect(() => { setV(String(value ?? "")); }, [value]);
  const commit = () => { const n = Math.max(0, Math.round(Number(String(v).replace(/[^0-9]/g, "")) || 0)); if (String(n || "") !== String(value || "")) onCommit(n); };
  return <input aria-label={label} inputMode="numeric" value={v} placeholder={placeholder} onChange={e => setV(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
    onBlur={commit} onKeyDown={e => e.key === "Enter" && e.currentTarget.blur()}
    style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:4,minHeight:42,padding:"8px 10px",fontSize:15,textAlign:"right",fontVariantNumeric:"tabular-nums",color:C.espresso}}/>;
}

function StaffingSettings({ ctx }) {
  const { staffing, setStaffing } = ctx;
  const s = staffing || {};
  const upd = fn => setStaffing(prev => fn(JSON.parse(JSON.stringify(prev || {}))));
  const baseVal = (k, sess) => { const b = (s.base || {})[k] || {}; return b[sess] !== undefined ? Number(b[sess]) : NEED_DEFAULT[k][sess]; };
  const setBase = (k, sess, v) => upd(p => { p.base = p.base || {}; p.base[k] = { ...NEED_DEFAULT[k], ...(p.base[k] || {}), [sess]: v }; return p; });
  const mVal = (mk, k, sess) => { const v = (((s.months || {})[mk] || {})[k] || {})[sess]; return v === undefined || v === null ? "" : String(v); };
  const setM = (mk, k, sess, v) => upd(p => {
    p.months = p.months || {}; const m = p.months[mk] = p.months[mk] || {}; m[k] = m[k] || {};
    if (v === "") { delete m[k][sess]; if (!Object.keys(m[k]).length) delete m[k]; if (!Object.keys(m).length) delete p.months[mk]; }
    else m[k][sess] = Number(v);
    return p;
  });
  const closed = asArr(s.closedDow).map(Number);
  const setSlot = (i, v) => upd(p => { const a = asArr(p.slots).slice(); a[i] = { ...a[i], ...v }; p.slots = a; return p; });
  const delSlot = i => upd(p => { const a = asArr(p.slots).slice(); a.splice(i, 1); p.slots = a; return p; });
  const addSlot = () => upd(p => { p.slots = [...asArr(p.slots), { id: Date.now(), days: "all", from: "11:00", to: "14:00", need: 2 }]; return p; });
  const toggleClosed = i => upd(p => { const c = asArr(p.closedDow).map(Number); p.closedDow = c.includes(i) ? c.filter(x => x !== i) : [...c, i].sort(); return p; });
  const hours = { ...HOURS_DEFAULT, ...(s.hours || {}) };
  const setHour = (k, v) => upd(p => { p.hours = { ...HOURS_DEFAULT, ...(p.hours || {}), [k]: v }; return p; });
  const t = todayStr();
  const months = []; { const d = new Date(); for (let i = 0; i < 12; i++) { const x = new Date(d.getFullYear(), d.getMonth() + i, 1); months.push(mkDs(x.getFullYear(), x.getMonth(), 1).slice(0, 7)); } }
  const dateOv = Object.entries(s.dates || {}).filter(([ds]) => ds >= t).sort(([a], [b]) => a.localeCompare(b));
  const [nd, setNd] = useState(""); const [ndD, setNdD] = useState(""); const [ndN, setNdN] = useState("");
  const addDate = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nd) || (ndD === "" && ndN === "")) return;
    upd(p => { p.dates = p.dates || {}; const v = {}; if (ndD !== "") v.day = Number(ndD); if (ndN !== "") v.night = Number(ndN); p.dates[nd] = v; return p; });
    setNd(""); setNdD(""); setNdN("");
  };
  const delDate = ds => upd(p => { if (p.dates) delete p.dates[ds]; return p; });
  const W = ["日","月","火","水","木","金","土"];
  const small = { minHeight:40,borderRadius:10,border:`1px solid ${C.g200}`,background:"#fff",fontSize:15,textAlign:"center",textAlignLast:"center",
    fontFamily:SANS,color:C.espresso,padding:0,width:"100%",WebkitAppearance:"none",appearance:"none" };
  const numSel = (val, onChange, label, withBase, baseN) => (
    <select aria-label={label} value={val} onChange={e => onChange(e.target.value)}
      style={{...small,border:`1.5px solid ${withBase && val !== "" ? C.caramel : C.g200}`,fontWeight:withBase && val !== "" ? 800 : 500,background:withBase && val !== "" ? "#FBF3E7" : "#fff"}}>
      {withBase && <option value="">{baseN}</option>}
      {[0,1,2,3,4,5,6,7,8].map(n => <option key={n} value={String(n)}>{n}</option>)}
    </select>
  );
  const timeSel = (k, from, to, label) => (
    <label style={{flex:1,fontSize:13,fontWeight:700,color:C.espresso,fontFamily:SANS}}>{label}
      <select aria-label={label} value={hours[k]} onChange={e => setHour(k, e.target.value)} style={{...selectSt,marginTop:4}}>
        {genTimes(from, to).map(x => <option key={x} value={x}>{x}</option>)}
      </select></label>
  );
  const head = { fontSize:12,fontWeight:700,color:C.espresso,textAlign:"center",lineHeight:1.3 };
  return (
    <>
      <SectionLabel>人数・時給の設定</SectionLabel>
      <div style={{...cardSt,padding:"12px 14px 14px"}}>
        <div style={{fontSize:13,color:C.espresso,lineHeight:1.6}}>
          足りない日は、シフト作成の表とホームに赤く出ます。日ごとの人数は、シフト作成の表の「人数」を押しても変えられます。</div>

        <div style={{fontSize:14,fontWeight:800,color:C.espresso,margin:"14px 0 6px"}}>いつもの人数</div>
        <div style={{display:"grid",gridTemplateColumns:"72px 1fr 1fr",gap:6,alignItems:"center"}}>
          <span/><span style={head}>昼の部</span><span style={head}>夜の部</span>
          <span style={{fontSize:14,fontWeight:700,color:C.espresso}}>平日</span>
          {numSel(String(baseVal("weekday","day")), v => setBase("weekday","day",Number(v)), "平日 昼の部の必要人数")}
          {numSel(String(baseVal("weekday","night")), v => setBase("weekday","night",Number(v)), "平日 夜の部の必要人数")}
          <span style={{fontSize:14,fontWeight:700,color:C.red}}>土日祝</span>
          {numSel(String(baseVal("holiday","day")), v => setBase("holiday","day",Number(v)), "土日祝 昼の部の必要人数")}
          {numSel(String(baseVal("holiday","night")), v => setBase("holiday","night",Number(v)), "土日祝 夜の部の必要人数")}
        </div>

        <div style={{fontSize:14,fontWeight:800,color:C.espresso,margin:"16px 0 4px"}}>月ごとに増やす・減らす</div>
        <div style={{fontSize:12,color:C.espresso,lineHeight:1.5,marginBottom:6}}>数字を選んだ月だけ、いつもの人数の代わりに使います。色のついたマスが変更した月です。</div>
        <div style={{display:"grid",gridTemplateColumns:"58px repeat(4,1fr)",gap:4,alignItems:"center"}}>
          <span/><span style={head}>平日<br/>昼</span><span style={head}>平日<br/>夜</span><span style={{...head,color:C.red}}>土日祝<br/>昼</span><span style={{...head,color:C.red}}>土日祝<br/>夜</span>
          {months.map(mk => (
            <Fragment key={mk}>
              <span style={{fontSize:14,fontWeight:700,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{+mk.slice(5)}月{mk.slice(5) === "01" ? <span style={{fontSize:11,display:"block"}}>{mk.slice(0,4)}</span> : null}</span>
              {numSel(mVal(mk,"weekday","day"), v => setM(mk,"weekday","day",v), `${+mk.slice(5)}月 平日 昼`, true, baseVal("weekday","day"))}
              {numSel(mVal(mk,"weekday","night"), v => setM(mk,"weekday","night",v), `${+mk.slice(5)}月 平日 夜`, true, baseVal("weekday","night"))}
              {numSel(mVal(mk,"holiday","day"), v => setM(mk,"holiday","day",v), `${+mk.slice(5)}月 土日祝 昼`, true, baseVal("holiday","day"))}
              {numSel(mVal(mk,"holiday","night"), v => setM(mk,"holiday","night",v), `${+mk.slice(5)}月 土日祝 夜`, true, baseVal("holiday","night"))}
            </Fragment>
          ))}
        </div>

        <div style={{fontSize:14,fontWeight:800,color:C.espresso,margin:"16px 0 4px"}}>日にちを指定して変える</div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 64px 64px",gap:6,alignItems:"end"}}>
          <label style={{fontSize:12,fontWeight:700,color:C.espresso}}>日付
            <input type="date" aria-label="人数を変える日" value={nd} onChange={e=>setNd(e.target.value)} style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:4}}/></label>
          <label style={{...head,textAlign:"left"}}>昼{numSel(ndD, setNdD, "指定日 昼の人数", true, "–")}</label>
          <label style={{...head,textAlign:"left"}}>夜{numSel(ndN, setNdN, "指定日 夜の人数", true, "–")}</label>
        </div>
        <Btn variant="outline" full onClick={addDate} disabled={!nd || (ndD === "" && ndN === "")} style={{marginTop:8,minHeight:42}}>この日の人数を追加</Btn>
        {dateOv.length > 0 && <div style={{marginTop:8}}>
          {dateOv.map(([ds, v]) => (
            <div key={ds} style={{display:"flex",alignItems:"center",gap:8,padding:"8px 0",borderTop:`1px solid ${C.g100}`}}>
              <span style={{flex:1,fontSize:14,fontWeight:700,color:dayColor(ds),fontVariantNumeric:"tabular-nums"}}>{dsLabel(ds)}{holidayName(ds) ? ` ${holidayName(ds)}` : ""}</span>
              <span style={{fontSize:14,color:C.espresso,fontWeight:600}}>{v.day !== undefined ? `昼 ${v.day}人` : ""}{v.night !== undefined ? ` 夜 ${v.night}人` : ""}</span>
              <button onClick={()=>delDate(ds)} aria-label={`${dsLabel(ds)}の指定を消す`} style={{minHeight:36,minWidth:44,border:`1px solid ${C.redLight}`,borderRadius:10,background:"#fff",color:C.red,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>消す</button>
            </div>
          ))}
        </div>}

        <div style={{fontSize:14,fontWeight:800,color:C.espresso,margin:"16px 0 4px"}}>時間帯ごとの必要人数</div>
        <div style={{fontSize:12,color:C.espresso,lineHeight:1.5,marginBottom:6}}>例：昼のピーク 11:00〜14:00 は2人。足りない時間は、シフト作成の表と見通しに赤い帯で出ます。</div>
        {asArr(s.slots).map((sl, i) => (
          <div key={sl.id || i} style={{display:"grid",gridTemplateColumns:"1.1fr 1fr 1fr 0.8fr 44px",gap:4,alignItems:"center",marginBottom:6}}>
            <select aria-label="曜日の区分" value={sl.days} onChange={e=>setSlot(i,{days:e.target.value})} style={small}>
              <option value="all">毎日</option><option value="weekday">平日</option><option value="holiday">土日祝</option></select>
            <select aria-label="始まり" value={sl.from} onChange={e=>setSlot(i,{from:e.target.value})} style={small}>{genTimes(6,23).map(x=><option key={x} value={x}>{x}</option>)}</select>
            <select aria-label="終わり" value={sl.to} onChange={e=>setSlot(i,{to:e.target.value})} style={small}>{genTimes(6,24).map(x=><option key={x} value={x}>{x}</option>)}</select>
            <select aria-label="人数" value={String(sl.need)} onChange={e=>setSlot(i,{need:Number(e.target.value)})} style={small}>{[1,2,3,4,5,6].map(n=><option key={n} value={String(n)}>{n}人</option>)}</select>
            <button onClick={()=>delSlot(i)} aria-label="この時間帯を消す" style={{minHeight:40,border:`1px solid ${C.redLight}`,borderRadius:10,background:"#fff",color:C.red,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS}}>消す</button>
          </div>
        ))}
        <Btn variant="outline" full onClick={addSlot} style={{minHeight:42}}>時間帯を追加</Btn>

        <div style={{fontSize:14,fontWeight:800,color:C.espresso,margin:"16px 0 6px"}}>時給・交通費・締め日</div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
          <label style={{fontSize:13,fontWeight:700,color:C.espresso}}>基本の時給（円）
            <NumInput label="基本の時給" value={baseWage(s)} onCommit={v=>upd(p=>{ p.defaultWage = v || WAGE_DEFAULT; return p; })}/></label>
          <label style={{fontSize:13,fontWeight:700,color:C.espresso}}>締め日
            <select aria-label="締め日" value={payClose(s)} onChange={e=>upd(p=>{ p.payClose = Number(e.target.value); return p; })} style={{...selectSt,marginTop:4}}>
              {Array.from({length:28},(_,i)=>i+1).map(n=><option key={n} value={n}>毎月{n}日</option>)}</select></label>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 96px 96px",gap:6,alignItems:"center",marginTop:10}}>
          <span style={head}/><span style={head}>時給（円）</span><span style={head}>交通費/日</span>
          {ctx.staff.map(st => (
            <Fragment key={st.id}>
              <span style={{fontSize:14,fontWeight:700,color:C.espresso}}>{st.name}</span>
              <NumInput label={`${st.name}の時給`} value={st.wage || ""} placeholder={String(baseWage(s))} onCommit={v=>ctx.setStaff(prev=>prev.map(x=>String(x.id)===String(st.id)?{...x,wage:v||null}:x))}/>
              <NumInput label={`${st.name}の交通費（1日）`} value={st.transport || ""} placeholder="なし" onCommit={v=>ctx.setStaff(prev=>prev.map(x=>String(x.id)===String(st.id)?{...x,transport:v||null}:x))}/>
            </Fragment>
          ))}
        </div>
        <div style={{fontSize:12,color:C.espresso,marginTop:6,lineHeight:1.5}}>時給が空欄の人は基本の時給、交通費が空欄の人は交通費なしで計算します。スタッフの画面には、本人の給料の目安だけが出ます。</div>

        <div style={{fontSize:14,fontWeight:800,color:C.espresso,margin:"16px 0 6px"}}>定休日</div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:4}}>
          {W.map((w, i) => { const on = closed.includes(i); return (
            <button key={w} onClick={()=>toggleClosed(i)} aria-pressed={on} aria-label={`${w}曜を定休日にする`}
              style={{minHeight:40,borderRadius:10,cursor:"pointer",fontFamily:SANS,fontSize:15,fontWeight:on?800:600,
                border:`1.5px solid ${on?C.espresso:C.g200}`,background:on?C.espresso:"#fff",color:on?"#fff":i===0?C.red:i===6?C.nightAcc:C.espresso}}>{w}</button>
          ); })}
        </div>
        <div style={{fontSize:12,color:C.espresso,marginTop:6,lineHeight:1.5}}>定休日は必要人数0人として扱い、「未確定」や「人手不足」を出しません。</div>

        <div style={{fontSize:14,fontWeight:800,color:C.espresso,margin:"16px 0 6px"}}>営業時間（OP・CLの時刻）</div>
        <div style={{display:"flex",gap:10}}>{timeSel("dayOp",6,13,"昼 OP")}{timeSel("dayCl",13,24,"昼 CL")}</div>
        <div style={{display:"flex",gap:10,marginTop:8}}>{timeSel("nightOp",14,21,"夜 OP")}{timeSel("nightCl",18,24,"夜 CL")}</div>
        <div style={{fontSize:12,color:C.espresso,marginTop:6,lineHeight:1.5}}>見通しの時間帯バーと、合計時間の計算に使います。</div>
      </div>
    </>
  );
}

// 管理者ホーム：人手が足りない日
function ShortageList({ ctx, onRecruit }) {
  // シフトを確定済みの日だけを対象にする（定休日などを誤って警告しないため）
  const mConf = ctx.confirmed[ctx.monthKey] || {};
  const list = shortageDays(ctx).filter(x => { const d = mConf[x.ds]; return d && (asArr(d.day).length || asArr(d.night).length); });
  if (!list.length) return null;
  return (
    <div style={{padding:"0 16px"}}>
      <SectionLabel>人手が足りない日（{list.length}）</SectionLabel>
      <div style={{...cardSt,overflow:"hidden"}}>
        {list.slice(0, 8).map((x,k)=>(
          <div key={x.ds+x.sess} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 14px",borderTop:k?`1px solid ${C.g100}`:"none"}}>
            <span style={{width:36,height:36,borderRadius:10,background:C.redBg,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}><Icon name="alert" size={18} color={C.red}/></span>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:15,fontWeight:700,color:C.espresso}}>{dsLabel(x.ds)} {x.sess==="night"?"夜":"昼"}</div>
              {x.need > x.have && <div style={{fontSize:13,color:C.red,fontWeight:600}}>{x.have}人 / 必要{x.need}人（あと{x.need-x.have}人）</div>}
              {x.gaps && <div style={{fontSize:13,color:C.red,fontWeight:600}}>{x.gaps.map(gapText).join("、")}</div>}
            </div>
            <Btn variant="outline" onClick={()=>onRecruit(x)} style={{minHeight:38,fontSize:13,padding:"0 12px"}}>募集・依頼</Btn>
          </div>
        ))}
      </div>
      {list.length>8 && <div style={{fontSize:12,color:C.g500,margin:"6px 4px 0"}}>ほか{list.length-8}件。シフト作成の表で赤い日を確認できます。</div>}
    </div>
  );
}

/* ═══════════════════════════════════════════════
   お知らせ（全員への一斉連絡・既読確認）
═══════════════════════════════════════════════ */
// 通知（ロック画面）を受け取れる状態のスタッフ。登録がある人のIDを読む
function usePushOnIds() {
  const [ids, setIds] = useState(null);
  useEffect(() => {
    if (!_store) return;
    let alive = true;
    const load = () => fetch(`${FB_URL}/${NS()}/pushSubs.json?shallow=true`, { cache: "no-store" })
      .then(r => r.ok ? r.json() : null).then(j => { if (alive) setIds(new Set(Object.keys(j || {}))); }).catch(() => {});
    load(); const t = setInterval(load, 60000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return ids;
}
function PushReach({ staff, pushOnIds }) {
  if (!pushOnIds || !staff.length) return null;
  const off = staff.filter(s => !pushOnIds.has(pushKey(s.id)));
  const on = staff.length - off.length;
  return (
    <div style={{...cardSt,padding:"12px 14px",marginTop:14,display:"flex",gap:10,alignItems:"flex-start",border:`1px solid ${off.length?C.amberLight:C.greenLight}`}}>
      <Icon name="bell" size={20} color={off.length?C.amber:C.green}/>
      <div style={{flex:1,fontSize:14,color:C.espresso,lineHeight:1.6}}>
        <div style={{fontWeight:800}}>ロック画面に通知が届く人：{on}/{staff.length}人</div>
        {off.length > 0
          ? <div style={{fontSize:13}}>通知がオフ：{off.map(s=>firstName(s.name)).join("、")}。この人たちには、アプリを開いたときに表示されます。ホーム画面に追加して「通知をオンにする」を押すよう伝えてください。</div>
          : <div style={{fontSize:13}}>お知らせ・チャット・依頼は、全員のロック画面に届きます。</div>}
      </div>
    </div>
  );
}

function AnnounceAdmin({ ctx }) {
  const { announces, setAnnounces, staff } = ctx;
  const [open, setOpen] = useState(false); const [text, setText] = useState(""); const [detail, setDetail] = useState(null);
  const list = asArr(announces).slice(-5).reverse();
  function post() {
    const t = text.trim(); if (!t) return;
    const a = { id: Date.now(), text: t, at: Date.now(), readBy: {} };
    setAnnounces(prev => [...asArr(prev), a].slice(-50));
    staff.forEach(s => ctx.pushNotif(String(s.id), "announce", `お知らせ：${t.slice(0, 60)}${t.length > 60 ? "…" : ""}`));
    setText(""); setOpen(false);
  }
  const d = detail && asArr(announces).find(a => a.id === detail);
  const pushOnIds = usePushOnIds();
  return (
    <div style={{padding:"0 16px"}}>
      <PushReach staff={staff} pushOnIds={pushOnIds}/>
      <SectionLabel right={<button onClick={()=>setOpen(true)} style={{display:"flex",alignItems:"center",gap:4,minHeight:36,border:"none",background:"none",color:C.mocha,fontWeight:700,fontSize:14,cursor:"pointer",fontFamily:SANS}}><Icon name="plus" size={16}/>お知らせを送る</button>}>お知らせ</SectionLabel>
      {list.length === 0
        ? <div style={{fontSize:13,color:C.g500,margin:"0 4px"}}>全員に一斉に連絡できます。誰が読んだかも確認できます。</div>
        : <div style={{...cardSt,overflow:"hidden"}}>
            {list.map((a,k)=>{ const n = Object.keys(a.readBy||{}).filter(id=>staff.some(s=>String(s.id)===id)).length; return (
              <button key={a.id} onClick={()=>setDetail(a.id)} style={{display:"flex",alignItems:"center",gap:10,width:"100%",padding:"12px 14px",border:"none",borderTop:k?`1px solid ${C.g100}`:"none",background:"#fff",cursor:"pointer",textAlign:"left",fontFamily:SANS}}>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{fontSize:14,color:C.espresso,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{a.text}</div>
                  <div style={{fontSize:12,color:C.g400,marginTop:2}}>{new Date(a.at).getMonth()+1}/{new Date(a.at).getDate()} {String(new Date(a.at).getHours()).padStart(2,"0")}:{String(new Date(a.at).getMinutes()).padStart(2,"0")}</div>
                </div>
                <span style={{fontSize:12,fontWeight:700,color:n>=staff.length?C.green:C.amber,background:n>=staff.length?C.greenBg:C.amberBg,borderRadius:999,padding:"3px 9px",whiteSpace:"nowrap"}}>既読 {n}/{staff.length}</span>
              </button>
            ); })}
          </div>}
      <Sheet open={open} onClose={()=>setOpen(false)} title="全員にお知らせ" footer={<Btn full onClick={post} disabled={!text.trim()}>{staff.length}人に送る</Btn>}>
        <textarea aria-label="お知らせの内容" rows={4} value={text} onChange={e=>setText(e.target.value)} autoFocus placeholder="例：12/10は棚卸しのため、閉店後30分残れる方は教えてください"
          style={{...inputSt,width:"100%",boxSizing:"border-box",minHeight:110,resize:"vertical",fontSize:15,lineHeight:1.6}}/>
        <div style={{fontSize:12,color:C.g500,marginTop:6}}>全員に通知が届き、アプリの上部に表示されます。「確認しました」を押した人が既読になります。</div>
      </Sheet>
      <Sheet open={!!d} onClose={()=>setDetail(null)} title="お知らせの既読">
        {d && (<>
          <div style={{fontSize:15,color:C.espresso,lineHeight:1.7,whiteSpace:"pre-wrap",background:C.paper,borderRadius:12,padding:"10px 12px"}}>{d.text}</div>
          {[["既読", staff.filter(s=>(d.readBy||{})[String(s.id)])], ["まだ読んでいない", staff.filter(s=>!(d.readBy||{})[String(s.id)])]].map(([lab, arr])=>(
            <div key={lab} style={{marginTop:14}}>
              <div style={{fontSize:13,fontWeight:700,color:lab==="既読"?C.green:C.amber,marginBottom:6}}>{lab}（{arr.length}人）</div>
              <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
                {arr.length ? arr.map(s=><span key={s.id} style={{fontSize:13,background:"#fff",border:`1px solid ${C.g200}`,borderRadius:999,padding:"4px 10px"}}>{s.name}</span>) : <span style={{fontSize:13,color:C.g400}}>なし</span>}
              </div>
            </div>
          ))}
          <Btn variant="outline" full onClick={()=>{ setAnnounces(prev=>asArr(prev).filter(a=>a.id!==d.id)); setDetail(null); }} style={{marginTop:18,color:C.red,borderColor:C.redLight}}>このお知らせを削除</Btn>
        </>)}
      </Sheet>
    </div>
  );
}

function AnnounceBanner({ user, ctx }) {
  const { announces, setAnnounces } = ctx;
  const unread = asArr(announces).filter(a => !(a.readBy || {})[String(user.id)]).slice(-3);
  if (!unread.length) return null;
  const markRead = id => setAnnounces(prev => asArr(prev).map(a => a.id === id ? { ...a, readBy: { ...(a.readBy || {}), [String(user.id)]: Date.now() } } : a));
  return (
    <div style={{padding:"12px 16px 0"}}>
      {unread.map(a => (
        <div key={a.id} style={{background:C.espresso,color:"#fff",borderRadius:16,padding:"14px 16px",marginBottom:10}}>
          <div style={{display:"flex",alignItems:"center",gap:6,fontSize:13,fontWeight:700,opacity:0.8}}><Icon name="bell" size={15}/>管理者からのお知らせ</div>
          <div style={{fontSize:15,lineHeight:1.7,marginTop:6,whiteSpace:"pre-wrap"}}>{a.text}</div>
          <button onClick={()=>markRead(a.id)} style={{marginTop:10,minHeight:40,padding:"0 16px",borderRadius:10,border:"none",background:"#fff",color:C.espresso,fontWeight:700,fontSize:14,cursor:"pointer",fontFamily:SANS,display:"inline-flex",alignItems:"center",gap:6}}>
            <Icon name="check" size={16}/>確認しました</button>
        </div>
      ))}
    </div>
  );
}

/* ═══════════════════════════════════════════════
   空きシフトの募集（立候補）
═══════════════════════════════════════════════ */
function OpenShiftBoard({ user, ctx }) {
  const { openShifts, setOpenShifts, confirmed } = ctx;
  const me = String(user.id);
  const list = asArr(openShifts).filter(o => o.status === "open" && o.ds >= todayStr()).sort((a,b)=>a.ds.localeCompare(b.ds));
  if (!list.length) return null;
  function toggle(o) {
    const applied = asArr(o.applicants).some(a => String(a.id) === me);
    setOpenShifts(prev => asArr(prev).map(x => x.id !== o.id ? x : { ...x, applicants: applied
      ? asArr(x.applicants).filter(a => String(a.id) !== me)
      : [...asArr(x.applicants), { id: user.id, name: user.name, at: Date.now() }] }));
    ctx.pushNotif("0", "open", applied ? `${user.name}さんが ${offerSlot(o)} の立候補を取り消しました` : `${user.name}さんが ${offerSlot(o)} の募集に立候補しました`);
  }
  return (
    <div style={{padding:"12px 16px 0"}}>
      <SectionLabel>募集中のシフト（{list.length}）</SectionLabel>
      {list.map(o => {
        const applied = asArr(o.applicants).some(a => String(a.id) === me);
        const busy = !!findConf(confirmed, o.ds, o.sess, user.id);
        const left = Math.max(0, (o.need || 1) - asArr(o.filled).length);
        return (
          <div key={o.id} style={{background:"#fff",border:`1.5px solid ${applied?C.green:C.g200}`,borderRadius:16,padding:"14px 16px",marginBottom:10}}>
            <div style={{display:"flex",alignItems:"baseline",gap:8}}>
              <div style={{flex:1,fontSize:17,fontWeight:800,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>{dsLabel(o.ds)} {o.sess==="night"?"夜":"昼"} {o.start}〜{o.end}</div>
              <span style={{fontSize:12,fontWeight:700,color:C.caramel}}>あと{left}人</span>
            </div>
            {o.note && <div style={{fontSize:14,color:C.g600,marginTop:6,lineHeight:1.6}}>{o.note}</div>}
            <div style={{fontSize:12,color:C.g500,marginTop:6}}>立候補 {asArr(o.applicants).length}人</div>
            {busy ? <div style={{fontSize:13,color:C.g500,marginTop:8}}>この日はすでにシフトに入っています</div>
              : <Btn onClick={()=>toggle(o)} variant={applied?"outline":undefined} full style={{marginTop:10,...(applied?{}:{background:C.green})}}>
                  {applied ? "立候補を取り消す" : "立候補する"}</Btn>}
            {applied && <div style={{fontSize:13,color:C.green,marginTop:6,fontWeight:600}}>立候補済みです。管理者が決めると通知が届きます。</div>}
          </div>
        );
      })}
    </div>
  );
}

function OpenShiftAdmin({ ctx }) {
  const { openShifts, setOpenShifts, confirmed, staff } = ctx;
  const list = asArr(openShifts).filter(o => o.status === "open").sort((a,b)=>a.ds.localeCompare(b.ds));
  if (!list.length) return null;
  function choose(o, a) {
    if (findConf(confirmed, o.ds, o.sess, a.id)) return;
    if (o.sess === "night" && !ctx.nightDays[o.ds]) ctx.setNightDays(prev => ({ ...prev, [o.ds]: true }));
    editConfSlot(ctx.setConfirmed, o.ds, o.sess, arr => [...arr, { staffId: a.id, name: a.name, start: o.start, end: o.end, added: true, recruited: true, addedAt: Date.now() }]);
    const filled = [...asArr(o.filled), String(a.id)];
    const done = filled.length >= (o.need || 1);
    setOpenShifts(prev => asArr(prev).map(x => x.id === o.id ? { ...x, filled, status: done ? "closed" : "open" } : x));
    ctx.pushNotif(String(a.id), "open", `募集していた ${offerSlot(o)} はあなたに決まりました。確定シフトに反映済みです`);
    if (done) asArr(o.applicants).filter(x => !filled.includes(String(x.id))).forEach(x =>
      ctx.pushNotif(String(x.id), "open", `${offerSlot(o)} の募集は締め切りました。立候補ありがとうございました`));
  }
  function close(o) { setOpenShifts(prev => asArr(prev).map(x => x.id === o.id ? { ...x, status: "closed" } : x)); }
  return (
    <div style={{padding:"0 16px"}}>
      <SectionLabel>募集中のシフト</SectionLabel>
      {list.map(o => (
        <div key={o.id} style={{...cardSt,padding:"12px 14px",marginBottom:10}}>
          <div style={{display:"flex",alignItems:"baseline",gap:8}}>
            <div style={{flex:1,fontSize:15,fontWeight:800,color:C.espresso}}>{offerSlot(o)}</div>
            <span style={{fontSize:12,color:C.g500}}>決定 {asArr(o.filled).length}/{o.need||1}人</span>
          </div>
          {asArr(o.applicants).length === 0
            ? <div style={{fontSize:13,color:C.g500,marginTop:6}}>まだ立候補はありません</div>
            : asArr(o.applicants).map(a => { const chosen = asArr(o.filled).includes(String(a.id)); return (
                <div key={a.id} style={{display:"flex",alignItems:"center",gap:10,marginTop:8}}>
                  <Avatar name={a.name} idx={staff.findIndex(s=>String(s.id)===String(a.id))} size={30}/>
                  <span style={{flex:1,fontSize:14,fontWeight:600}}>{a.name}</span>
                  {chosen ? <span style={{fontSize:12,fontWeight:700,color:C.green}}>決定</span>
                    : <Btn onClick={()=>choose(o,a)} style={{minHeight:36,fontSize:13,padding:"0 14px",background:C.green}}>この人に決める</Btn>}
                </div>
              ); })}
          <button onClick={()=>close(o)} style={{marginTop:8,minHeight:36,border:"none",background:"none",color:C.g500,fontSize:13,cursor:"pointer",fontFamily:SANS,padding:0}}>募集を締め切る</button>
        </div>
      ))}
    </div>
  );
}

// 管理者：未提出の人にリマインド（ワンタップ）
function RemindButton({ ctx }) {
  const { staff, shifts, monthKey, month } = ctx;
  const [sent, setSent] = useState("");
  const unsub = staff.filter(s => !Object.values((shifts[monthKey] || {})[String(s.id)] || {}).some(v => v && v._submitted));
  if (!unsub.length) return null;
  function send() {
    const dl = deadlineOf(ctx.deadlines, monthKey);
    unsub.forEach(s => ctx.pushNotif(String(s.id), "remind", `${month+1}月のシフト希望がまだ提出されていません${dl?`（締め切り ${parseInt(dl.slice(5,7))}/${parseInt(dl.slice(8))}）`:""}。提出をお願いします`));
    setSent(`${unsub.length}人に送りました`);
  }
  return (
    <div style={{display:"flex",alignItems:"center",gap:10,margin:"0 16px 10px",padding:"10px 12px",borderRadius:12,background:C.amberBg}}>
      <div style={{flex:1,fontSize:13,color:C.amber,fontWeight:600}}>{sent || `未提出 ${unsub.length}人：${unsub.slice(0,3).map(s=>firstName(s.name)).join("、")}${unsub.length>3?" ほか":""}`}</div>
      {!sent && <Btn onClick={send} style={{minHeight:36,fontSize:13,padding:"0 12px",background:C.amber}}>リマインドを送る</Btn>}
    </div>
  );
}

/* ─── 承認バー：ワンタップで承認。必要ならメモを添えて送れる ─── */
function ApproveBar({ approveLabel = "承認する", rejectLabel = "却下", onApprove, onReject }) {
  const [memoOpen, setMemoOpen] = useState(false);
  const [memo, setMemo] = useState("");
  const m = memo.trim();
  return (
    <div>
      {memoOpen ? (
        <textarea aria-label="管理者メモ" rows={2} value={memo} onChange={e=>setMemo(e.target.value)} autoFocus
          placeholder="例：了解です。当日の引き継ぎをお願いします"
          style={{...inputSt,width:"100%",boxSizing:"border-box",minHeight:64,resize:"vertical",fontSize:15,lineHeight:1.5,marginBottom:8}}/>
      ) : (
        <button onClick={()=>setMemoOpen(true)}
          style={{display:"inline-flex",alignItems:"center",gap:5,minHeight:36,padding:"0 2px",marginBottom:6,border:"none",background:"none",
            color:C.mocha,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:SANS}}><Icon name="edit" size={15}/>メモを添える</button>
      )}
      <div style={{display:"flex",gap:8}}>
        <Btn variant="outline" onClick={()=>onReject(m)} style={{flex:1,color:C.red,borderColor:C.redLight}}>{rejectLabel}</Btn>
        <Btn onClick={()=>onApprove(m)} style={{flex:2,background:C.green}}>{approveLabel}</Btn>
      </div>
    </div>
  );
}
const withMemo = (text, memo) => memo ? `${text}（管理者メモ：${memo}）` : text;

// 交代を確定シフトに反映（管理者の承認時）。反映できたら true
function applySwap(ctx, r) {
  const { confirmed } = ctx;
  const a = findConf(confirmed, r.a.ds, r.a.sess, r.fromId);
  const b = r.b ? findConf(confirmed, r.b.ds, r.b.sess, r.toId) : null;
  if (!a || (r.b && !b)) return "シフトの内容が変わっているため反映できませんでした";
  if (findConf(confirmed, r.a.ds, r.a.sess, r.toId)) return `${r.toName}さんはその日すでにシフトに入っています`;
  if (r.b && findConf(confirmed, r.b.ds, r.b.sess, r.fromId)) return `${r.fromName}さんは交換先の日にすでに入っています`;
  const kind = r.b ? "交換" : r.a.part ? "一部交代" : "交代"; const now = Date.now();
  if (r.a.part) {
    const sp = splitShift(a, r.a.part, r.a.sess);
    if (sp.err) return "シフトの時間が変わっているため反映できませんでした";
    if (!sp.whole) {
      editConfSlot(ctx.setConfirmed, r.a.ds, r.a.sess, arr => [
        ...arr.map(e => String(e.staffId)===String(r.fromId) ? { ...e, start:sp.rest.start, end:sp.rest.end, edited:true, editedAt:now } : e),
        { staffId:r.toId, name:r.toName, start:r.a.part.start, end:r.a.part.end, swap:{ kind, from:r.fromName, to:r.toName, at:now, id:r.id } }]);
      return true;
    }
  }
  editConfSlot(ctx.setConfirmed, r.a.ds, r.a.sess, arr => arr.map(e => String(e.staffId)===String(r.fromId)
    ? { ...e, staffId:r.toId, name:r.toName, swap:{ kind, from:r.fromName, to:r.toName, at:now, id:r.id } } : e));
  if (r.b) editConfSlot(ctx.setConfirmed, r.b.ds, r.b.sess, arr => arr.map(e => String(e.staffId)===String(r.toId)
    ? { ...e, staffId:r.fromId, name:r.fromName, swap:{ kind, from:r.toName, to:r.fromName, at:now, id:r.id } } : e));
  return true;
}
// 代理を確定シフトに反映（管理者の承認時）
function applySub(ctx, sr) {
  const toId = sr.acceptedBy, toName = sr.acceptedByName;
  if (findConf(ctx.confirmed, sr.dateStr, sr.session, toId)) return `${toName}さんはその日すでにシフトに入っています`;
  const cur = findConf(ctx.confirmed, sr.dateStr, sr.session, sr.fromStaffId);
  if (sr.part && cur) {
    const sp = splitShift(cur, sr.part, sr.session);
    if (sp.err) return "シフトの時間が変わっているため反映できませんでした";
    if (!sp.whole) {
      const now = Date.now();
      editConfSlot(ctx.setConfirmed, sr.dateStr, sr.session, arr => [
        ...arr.map(e => String(e.staffId)===String(sr.fromStaffId) ? { ...e, start:sp.rest.start, end:sp.rest.end, edited:true, editedAt:now } : e),
        { staffId:toId, name:toName, start:sr.part.start, end:sr.part.end, swap:{ kind:"一部代理", from:sr.fromName, to:toName, at:now } }]);
      return true;
    }
  }
  editConfSlot(ctx.setConfirmed, sr.dateStr, sr.session, arr => {
    const rest = arr.filter(e => String(e.staffId)!==String(sr.fromStaffId));
    return [...rest, { staffId:toId, name:toName, start:(cur||sr.origEntry||{}).start||"OP", end:(cur||sr.origEntry||{}).end||"CL",
      swap:{ kind:"代理", from:sr.fromName, to:toName, at:Date.now() } }];
  });
  return true;
}

// 管理者：交代・代理の承認待ち
function SwapApprovals({ ctx }) {
  const { staff, swapReqs, setSwapReqs, subReqs, setSubReqs } = ctx;
  const [msg, setMsg] = useState("");
  const swaps = asArr(swapReqs).filter(r => r.status==="awaiting_admin");
  const subs = asArr(subReqs).filter(r => r.status==="awaiting_admin");
  if (!swaps.length && !subs.length && !msg) return null;
  const slot = x => `${dsLabel(x.ds)}${sessJa(x.sess)} ${x.part ? `${x.part.start}〜${x.part.end}（${x.start}〜${x.end}の一部）` : `${x.start}〜${x.end}`}`;
  const idx = id => staff.findIndex(s => String(s.id)===String(id));
  function approveSwap(r, memo) {
    const ok = applySwap(ctx, r);
    if (ok !== true) { setMsg(ok); return; }
    const kind = r.b ? "交換" : "交代";
    setSwapReqs(prev => asArr(prev).map(x => x.id===r.id ? { ...x, status:"approved", doneAt:Date.now(), adminMemo:memo||"" } : x));
    const t = withMemo(`シフトの${kind}が承認されました：${slot(r.a)}${r.b?` ⇄ ${slot(r.b)}`:""}`, memo);
    ctx.pushNotif(String(r.fromId), "swap", t); ctx.pushNotif(String(r.toId), "swap", t);
    setMsg("");
  }
  function rejectSwap(r, memo) {
    setSwapReqs(prev => asArr(prev).map(x => x.id===r.id ? { ...x, status:"rejected", doneAt:Date.now(), adminMemo:memo||"" } : x));
    const t = withMemo(`シフト交代（${slot(r.a)}）は承認されませんでした。シフトは元のままです`, memo);
    ctx.pushNotif(String(r.fromId), "swap", t); ctx.pushNotif(String(r.toId), "swap", t);
  }
  function approveSub(sr, memo) {
    const ok = applySub(ctx, sr);
    if (ok !== true) { setMsg(ok); return; }
    setSubReqs(prev => asArr(prev).map(x => x.id===sr.id ? { ...x, status:"accepted", adminMemo:memo||"" }
      : (x.dateStr===sr.dateStr && x.session===sr.session && x.status==="open" ? { ...x, status:"cancelled" } : x)));
    const t = withMemo(`${dsLabel(sr.dateStr)}${sessJa(sr.session)}の代理（${sr.fromName}→${sr.acceptedByName}）が承認されました`, memo);
    ctx.pushNotif(String(sr.fromStaffId), "subreq", t); ctx.pushNotif(String(sr.acceptedBy), "subreq", t);
    setMsg("");
  }
  function rejectSub(sr, memo) {
    setSubReqs(prev => asArr(prev).map(x => x.id===sr.id ? { ...x, status:"rejected", adminMemo:memo||"" } : x));
    const t = withMemo(`${dsLabel(sr.dateStr)}${sessJa(sr.session)}の代理は承認されませんでした。シフトは元のままです`, memo);
    ctx.pushNotif(String(sr.fromStaffId), "subreq", t); ctx.pushNotif(String(sr.acceptedBy), "subreq", t);
  }
  const card = (key, title, from, to, lines, reason, onA, onR) => (
    <div key={key} style={{background:"#fff",borderRadius:16,padding:"14px 16px",marginBottom:10,border:`1.5px solid ${C.nightAcc}`}}>
      <div style={{display:"flex",alignItems:"center",gap:6,fontSize:13,fontWeight:700,color:C.nightAcc}}><Icon name="swap" size={16}/>{title}</div>
      <div style={{display:"flex",alignItems:"center",gap:8,marginTop:8}}>
        <Avatar name={from.name} idx={idx(from.id)} size={30}/><span style={{fontSize:15,fontWeight:700}}>{firstName(from.name)}</span>
        <Icon name="right" size={16} color={C.g400}/>
        <Avatar name={to.name} idx={idx(to.id)} size={30}/><span style={{fontSize:15,fontWeight:700}}>{firstName(to.name)}</span>
      </div>
      <div style={{fontSize:14,color:C.espresso,marginTop:8,lineHeight:1.7,fontVariantNumeric:"tabular-nums"}}>{lines}</div>
      {reason && <div style={{fontSize:13,color:C.g600,background:C.paper,borderRadius:10,padding:"8px 10px",margin:"8px 0 0"}}>理由：{reason}</div>}
      <div style={{marginTop:10}}><ApproveBar approveLabel="承認して反映" onApprove={onA} onReject={onR}/></div>
    </div>
  );
  return (
    <div style={{padding:"0 16px"}}>
      <SectionLabel>交代の承認待ち（{swaps.length + subs.length}件）</SectionLabel>
      {msg && <ErrMsg>{msg}</ErrMsg>}
      {swaps.map(r => card(r.id, r.b ? "シフト交換" : "シフト交代", {id:r.fromId,name:r.fromName}, {id:r.toId,name:r.toName},
        r.b ? <>{firstName(r.toName)}さんが入る：<b>{slot(r.a)}</b><br/>{firstName(r.fromName)}さんが入る：<b>{slot(r.b)}</b></>
            : <>{firstName(r.toName)}さんが代わりに入る：<b>{slot(r.a)}</b></>,
        r.note, m=>approveSwap(r,m), m=>rejectSwap(r,m)))}
      {subs.map(sr => card("s"+sr.id, "代理（欠勤の穴埋め）", {id:sr.fromStaffId,name:sr.fromName}, {id:sr.acceptedBy,name:sr.acceptedByName},
        <>{firstName(sr.acceptedByName)}さんが代わりに入る：<b>{dsLabel(sr.dateStr)}{sessJa(sr.session)} {sr.part ? `${sr.part.start}〜${sr.part.end}（一部）` : `${(sr.origEntry||{}).start||"OP"}〜${(sr.origEntry||{}).end||"CL"}`}</b></>,
        sr.reason, m=>approveSub(sr,m), m=>rejectSub(sr,m)))}
    </div>
  );
}

// 管理者：最近の交代・代理の記録
function SwapLog({ ctx }) {
  const { swapReqs, subReqs } = ctx;
  const items = [
    ...asArr(swapReqs).filter(r=>r.status==="approved"||r.status==="accepted").map(r=>({ id:r.id, at:r.doneAt||r.id, kind:r.b?"交換":"交代", from:r.fromName, to:r.toName,
      text: r.b ? `${dsLabel(r.a.ds)}${sessJa(r.a.sess)} ⇄ ${dsLabel(r.b.ds)}${sessJa(r.b.sess)}` : `${dsLabel(r.a.ds)}${sessJa(r.a.sess)} ${r.a.start}〜${r.a.end}` })),
    ...asArr(subReqs).filter(r=>r.status==="accepted").map(r=>({ id:"s"+r.id, at:r.id, kind:"代理", from:r.fromName, to:r.acceptedByName,
      text:`${dsLabel(r.dateStr)}${sessJa(r.session)}` })),
  ].sort((a,b)=>b.at-a.at).slice(0, 8);
  if (!items.length) return null;
  return (
    <div style={{padding:"0 16px"}}>
      <SectionLabel>シフト交代の記録</SectionLabel>
      <div style={{...cardSt,overflow:"hidden"}}>
        {items.map((x,k)=>(
          <div key={x.id} style={{display:"flex",alignItems:"center",gap:12,padding:"12px 14px",borderTop:k?`1px solid ${C.g100}`:"none"}}>
            <span style={{width:36,height:36,borderRadius:10,background:"#EEF0F8",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}><Icon name="swap" size={18} color={C.nightAcc}/></span>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:15,fontWeight:700,color:C.espresso}}>{x.from} <span style={{color:C.g400}}>→</span> {x.to}</div>
              <div style={{fontSize:13,color:C.g500,marginTop:1}}>{x.kind}・{x.text}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ─── セキュリティ設定（管理者） ─── */
function SecuritySettings() {
  const code = _store ? fmtStoreCode(_store.code) : "";
  const [show, setShow] = useState(false);
  const [toast, setToast] = useState("");
  const [sheet, setSheet] = useState(null);          // "pin" | "code"
  const [cur, setCur] = useState(""); const [n1, setN1] = useState(""); const [n2, setN2] = useState("");
  const [newCode, setNewCode] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const invite = `${location.origin}/#store=${encodeURIComponent(normStoreCode(code))}`;
  const flash = t => { setToast(t); setTimeout(() => setToast(""), 3000); };
  async function shareInvite() {
    const text = "Café Shift の招待リンクです。開くと店舗コードが自動で入ります。";
    try { if (navigator.share) { await navigator.share({ title: "Café Shift", text, url: invite }); return; } } catch { return; }
    try { await navigator.clipboard.writeText(invite); flash("招待リンクをコピーしました"); } catch { flash("コピーできませんでした。リンクを長押ししてコピーしてください"); }
  }
  const open = k => { setSheet(k); setErr(""); setCur(""); setN1(""); setN2(""); setNewCode(genStoreCode()); };
  async function changePin() {
    if (!/^\d{4}$/.test(n1)) { setErr("新しいPINは数字4桁です"); return; }
    if (n1 !== n2) { setErr("新しいPINが一致しません"); return; }
    if (n1 === "0000") { setErr("0000以外の番号にしてください"); return; }
    setBusy(true); setErr("");
    try {
      const m = await getMeta();
      const ok = m && m.adminPin ? await checkSecret(cur, m.adminPin) : cur === "0000";
      if (!ok) { setErr("今のPINが違います"); setBusy(false); return; }
      await patchMeta({ adminPin: await hashSecret(n1), adminPinChangedAt: new Date().toISOString() });
      setSheet(null); flash("管理者PINを変更しました");
    } catch { setErr("保存できませんでした。通信状態を確認してください"); }
    setBusy(false);
  }
  async function changeCode() {
    const v = normStoreCode(newCode);
    if (v.length < 8) { setErr("店舗コードは8文字以上にしてください"); return; }
    if (v === normStoreCode(code)) { setErr("今と同じコードです"); return; }
    setBusy(true); setErr("");
    try {
      const m = await getMeta();
      const ok = m && m.adminPin ? await checkSecret(cur, m.adminPin) : cur === "0000";
      if (!ok) { setErr("管理者PINが違います"); setBusy(false); return; }
      const h = await storeHash(v);
      const ex = await (await fetch(`${FB_URL}/cs_${h}/meta.json`)).json();
      if (ex) { setErr("このコードは使えません。別のコードにしてください"); setBusy(false); return; }
      const oldH = _store.hash;
      for (const sfx of ["", "_test"]) {
        const r = await fetch(`${FB_URL}/cs_${oldH}${sfx}.json`);
        const data = r.ok ? await r.json() : null;
        if (data) { const w = await fetch(`${FB_URL}/cs_${h}${sfx}.json`, { method: "PUT", body: JSON.stringify(data) }); if (!w.ok) throw new Error("copy"); }
      }
      for (const sfx of ["", "_test"]) { try { await fetch(`${FB_URL}/cs_${oldH}${sfx}.json`, { method: "DELETE" }); } catch {} }
      saveStore(v, h);
      location.reload();
    } catch { setErr("変更できませんでした。通信状態を確認して、もう一度お試しください"); setBusy(false); }
  }
  const pinField = (val, set, label) => (
    <label style={{display:"block",fontSize:13,color:C.g500,marginTop:10}}>{label}
      <input type="password" inputMode="numeric" autoComplete="off" maxLength={4} value={val}
        onChange={e=>set(e.target.value.replace(/\D/g,"").slice(0,4))}
        style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:6,fontSize:20,letterSpacing:8,textAlign:"center"}}/>
    </label>
  );
  const row = { display:"flex",alignItems:"center",gap:12,width:"100%",minHeight:56,padding:"10px 14px",border:"none",
    borderTop:`1px solid ${C.g100}`,background:"#fff",cursor:"pointer",textAlign:"left",fontFamily:SANS,color:C.espresso,fontSize:15 };
  return (
    <>
      <SectionLabel>セキュリティ</SectionLabel>
      <div style={{...cardSt,overflow:"hidden"}}>
        <div style={{padding:"14px 16px"}}>
          <div style={{fontSize:13,color:C.g500}}>店舗コード</div>
          <div style={{display:"flex",alignItems:"center",gap:10,marginTop:4}}>
            <div style={{flex:1,fontSize:20,fontWeight:800,letterSpacing:1.5,color:C.espresso,fontVariantNumeric:"tabular-nums"}}>
              {show ? code : code.replace(/[A-Z0-9]/g,"•")}</div>
            <button onClick={()=>setShow(v=>!v)} style={{minHeight:36,padding:"0 12px",borderRadius:999,border:`1px solid ${C.g200}`,background:"#fff",color:C.g600,fontSize:13,fontWeight:600,cursor:"pointer",fontFamily:SANS}}>{show?"隠す":"表示"}</button>
          </div>
          <div style={{fontSize:12,color:C.g500,marginTop:6,lineHeight:1.6}}>このコードを知っている人だけがアプリのデータを見られます。スタッフには招待リンクで渡すと簡単です。</div>
        </div>
        <button onClick={shareInvite} style={row}><Icon name="send" size={19} color={C.mocha}/><span style={{flex:1}}>スタッフに招待リンクを送る</span><Icon name="right" size={16} color={C.g300}/></button>
        <button onClick={()=>open("pin")} style={row}><Icon name="lock" size={19} color={C.mocha}/><span style={{flex:1}}>管理者PINを変更</span><Icon name="right" size={16} color={C.g300}/></button>
        <button onClick={()=>open("code")} style={row}><Icon name="edit" size={19} color={C.mocha}/><span style={{flex:1}}>店舗コードを変更</span><Icon name="right" size={16} color={C.g300}/></button>
      </div>
      {toast && <div role="status" style={{marginTop:8,fontSize:13,color:C.green,fontWeight:600}}>{toast}</div>}

      <Sheet open={sheet==="pin"} onClose={()=>setSheet(null)} title="管理者PINを変更"
        footer={<Btn full onClick={changePin} disabled={busy}>{busy?"保存しています…":"変更する"}</Btn>}>
        {pinField(cur, setCur, "今のPIN")}
        {pinField(n1, setN1, "新しいPIN（数字4桁）")}
        {pinField(n2, setN2, "新しいPIN（確認）")}
        {err && <ErrMsg>{err}</ErrMsg>}
      </Sheet>
      <Sheet open={sheet==="code"} onClose={()=>setSheet(null)} title="店舗コードを変更"
        footer={<Btn full onClick={changeCode} disabled={busy} style={{background:C.red}}>{busy?"変更しています…":"変更する"}</Btn>}>
        <div style={{background:C.amberBg,color:C.amber,borderRadius:12,padding:"10px 12px",fontSize:13,lineHeight:1.6}}>
          変更すると、スタッフ全員の端末で新しいコード（または新しい招待リンク）の入力が必要になります。データはそのまま引き継がれます。
        </div>
        <label style={{display:"block",fontSize:13,color:C.g500,marginTop:12}}>新しい店舗コード
          <div style={{display:"flex",gap:8,marginTop:6}}>
            <input value={newCode} onChange={e=>setNewCode(e.target.value)} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
              style={{...inputSt,flex:1,minWidth:0,fontSize:17,letterSpacing:1}}/>
            <Btn variant="outline" onClick={()=>setNewCode(genStoreCode())} style={{flexShrink:0}}>作り直す</Btn>
          </div>
        </label>
        {pinField(cur, setCur, "管理者PIN（確認のため）")}
        {err && <ErrMsg>{err}</ErrMsg>}
      </Sheet>
    </>
  );
}

/* ─── スタッフ1人分の管理（名前・PIN・削除） ─── */
function StaffManageSheet({ target, onClose, setStaff, onDelete }) {
  const [mode, setMode] = useState("menu");          // menu | name | pin | reset
  const [name, setName] = useState(""); const [pin, setPin] = useState("");
  const [err, setErr] = useState(""); const [done, setDone] = useState("");
  useEffect(() => { if (target) { setMode("menu"); setName(target.name); setPin(""); setErr(""); setDone(""); } }, [target && target.id]);
  if (!target) return null;
  const row = { display:"flex",alignItems:"center",gap:12,width:"100%",minHeight:54,padding:"8px 4px",border:"none",
    borderTop:`1px solid ${C.g100}`,background:"#fff",cursor:"pointer",textAlign:"left",fontFamily:SANS,color:C.espresso,fontSize:15 };
  async function savePin() {
    if (!/^\d{4}$/.test(pin)) { setErr("数字4桁で入力してください"); return; }
    const hp = await hashSecret(pin);
    setStaff(prev => prev.map(s => s.id===target.id ? {...s, pin:hp} : s));
    setDone(`${target.name}さんのPINを設定しました。本人に直接伝えてください。`); setMode("menu");
  }
  return (
    <Sheet open onClose={onClose} title={target.name}>
      {done && <div role="status" style={{background:C.greenBg,color:C.green,borderRadius:12,padding:"10px 12px",fontSize:13,marginBottom:8}}>{done}</div>}
      {mode==="menu" && (<div>
        <button style={{...row,borderTop:"none"}} onClick={()=>setMode("name")}><Icon name="edit" size={19} color={C.mocha}/><span style={{flex:1}}>名前を変更</span><Icon name="right" size={16} color={C.g300}/></button>
        <button style={row} onClick={()=>{ setMode("pin"); setPin(""); setErr(""); }}><Icon name="lock" size={19} color={C.mocha}/><span style={{flex:1}}>PINを設定する<span style={{display:"block",fontSize:12,color:C.g500}}>管理者が決めた番号を本人に伝えます</span></span><Icon name="right" size={16} color={C.g300}/></button>
        <button style={row} onClick={()=>setMode("reset")}><Icon name="swap" size={19} color={C.mocha}/><span style={{flex:1}}>PINをリセット<span style={{display:"block",fontSize:12,color:C.g500}}>次のログインで本人が設定し直します</span></span><Icon name="right" size={16} color={C.g300}/></button>
        <button style={{...row,color:C.red}} onClick={()=>onDelete(target)}><Icon name="trash" size={19}/><span style={{flex:1}}>スタッフを削除</span></button>
      </div>)}
      {mode==="name" && (<div>
        <input aria-label="名前" value={name} onChange={e=>setName(e.target.value)} style={{...inputSt,width:"100%",boxSizing:"border-box"}}/>
        <div style={{display:"flex",gap:10,marginTop:12}}>
          <Btn variant="outline" onClick={()=>setMode("menu")} style={{flex:1}}>戻る</Btn>
          <Btn onClick={()=>{ if(!name.trim()) return; setStaff(prev=>prev.map(s=>s.id===target.id?{...s,name:name.trim()}:s)); setDone("名前を変更しました"); setMode("menu"); }} style={{flex:2}}>保存</Btn>
        </div>
      </div>)}
      {mode==="pin" && (<div>
        <label style={{display:"block",fontSize:13,color:C.g500}}>新しいPIN（数字4桁）
          <input type="password" inputMode="numeric" autoComplete="off" maxLength={4} value={pin}
            onChange={e=>setPin(e.target.value.replace(/\D/g,"").slice(0,4))}
            style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:6,fontSize:22,letterSpacing:8,textAlign:"center"}}/>
        </label>
        {err && <ErrMsg>{err}</ErrMsg>}
        <div style={{display:"flex",gap:10,marginTop:12}}>
          <Btn variant="outline" onClick={()=>setMode("menu")} style={{flex:1}}>戻る</Btn>
          <Btn onClick={savePin} style={{flex:2}}>このPINにする</Btn>
        </div>
      </div>)}
      {mode==="reset" && (<div>
        <div style={{fontSize:14,color:C.g600,lineHeight:1.7}}>{target.name}さんのPINと秘密の質問を消します。次にログインするとき、本人が新しいPINを設定します。</div>
        <div style={{display:"flex",gap:10,marginTop:14}}>
          <Btn variant="outline" onClick={()=>setMode("menu")} style={{flex:1}}>戻る</Btn>
          <Btn onClick={()=>{ setStaff(prev=>prev.map(s=>s.id===target.id?{...s,pin:null,recoveryAnswer:null,recoveryQuestion:null}:s)); setDone("PINをリセットしました"); setMode("menu"); }} style={{flex:2,background:C.red}}>リセットする</Btn>
        </div>
      </div>)}
    </Sheet>
  );
}

/* ═══════════════════════════════════════════════
   入口：店舗コードがまだ無い端末は、コード入力（または管理者の初期設定）から
═══════════════════════════════════════════════ */
export default function App() {
  return _store ? <CafeApp/> : <StoreGate/>;
}

function StoreGate() {
  const [mode, setMode] = useState("enter");            // enter | setup
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(() => { try { const m = sessionStorage.getItem("cafeStoreMsg"); sessionStorage.removeItem("cafeStoreMsg"); return m || ""; } catch { return ""; } });
  const [newCode, setNewCode] = useState(() => genStoreCode());
  const [pin1, setPin1] = useState(""); const [pin2, setPin2] = useState("");

  // 招待リンク（…/#store=コード）から開いたら自動で入る
  useEffect(() => {
    const m = (location.hash || "").match(/store=([^&]+)/);
    if (m) { const c = decodeURIComponent(m[1]); history.replaceState(null, "", location.pathname); setCode(c); enter(c); }
  }, []);

  async function metaOf(hash) {
    const r = await fetch(`${FB_URL}/cs_${hash}/meta.json`);
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }
  async function enter(c) {
    const v = normStoreCode(c);
    if (v.length < 8) { setErr("店舗コードは8文字以上です"); return; }
    setBusy(true); setErr("");
    try {
      const h = await storeHash(v);
      const meta = await metaOf(h);
      if (!meta) { setErr("店舗コードが違います。管理者に確認してください"); setBusy(false); return; }
      saveStore(v, h); location.replace("/");
    } catch { setErr("通信できませんでした。電波の良い場所でもう一度お試しください"); setBusy(false); }
  }
  async function setup() {
    const v = normStoreCode(newCode);
    if (v.length < 8) { setErr("店舗コードは8文字以上にしてください"); return; }
    if (!/^\d{4}$/.test(pin1)) { setErr("管理者PINは数字4桁で入力してください"); return; }
    if (pin1 !== pin2) { setErr("管理者PINが一致しません"); return; }
    if (pin1 === "0000") { setErr("0000以外の番号にしてください"); return; }
    setBusy(true); setErr("");
    try {
      const h = await storeHash(v);
      if (await metaOf(h)) { setErr("この店舗コードはすでに使われています。別のコードにしてください"); setBusy(false); return; }
      // これまでのデータ（保護前の保存先）を新しい保存先へ移す
      for (const [from, to] of [["cafeshift", `cs_${h}`], ["cafeshift_test", `cs_${h}_test`]]) {
        let old = null;
        try { const r = await fetch(`${FB_URL}/${from}.json`); if (r.ok) old = await r.json(); } catch {}
        if (old && typeof old === "object") {
          const r2 = await fetch(`${FB_URL}/${to}.json`, { method: "PUT", body: JSON.stringify(old) });
          if (!r2.ok) throw new Error("copy failed");
          try { await fetch(`${FB_URL}/${from}.json`, { method: "DELETE" }); } catch {}
        }
      }
      const meta = { createdAt: new Date().toISOString(), adminPin: await hashSecret(pin1) };
      const r3 = await fetch(`${FB_URL}/cs_${h}/meta.json`, { method: "PUT", body: JSON.stringify(meta) });
      if (!r3.ok) throw new Error("meta failed");
      saveStore(v, h); location.replace("/");
    } catch { setErr("設定できませんでした。通信状態を確認して、もう一度お試しください"); setBusy(false); }
  }

  const wrap = { position:"fixed",inset:0,background:C.cream,fontFamily:SANS,overflowY:"auto" };
  const inner = { maxWidth:420,margin:"0 auto",padding:"calc(env(safe-area-inset-top) + 28px) 20px calc(env(safe-area-inset-bottom) + 24px)" };
  const innerCls = "cafe-auth";
  const pinInput = (val, set, label) => (
    <label style={{display:"block",fontSize:13,color:C.g500,marginTop:12}}>{label}
      <input type="password" inputMode="numeric" autoComplete="off" maxLength={4} value={val}
        onChange={e=>set(e.target.value.replace(/\D/g,"").slice(0,4))}
        style={{...inputSt,width:"100%",boxSizing:"border-box",marginTop:6,fontSize:22,letterSpacing:8,textAlign:"center"}}/>
    </label>
  );
  return (
    <div style={wrap}><div style={inner} className={innerCls}>
      <div style={{display:"flex",alignItems:"center",gap:12,margin:"8px 4px 28px"}}>
        <div style={{width:48,height:48,borderRadius:14,background:C.espresso,display:"flex",alignItems:"center",justifyContent:"center"}}>
          <Icon name="lock" size={24} color="#fff"/></div>
        <div>
          <div style={{fontFamily:BRAND,fontSize:26,fontWeight:600,color:C.espresso,lineHeight:1.1}}>Café Shift</div>
          <div style={{fontSize:13,color:C.g500,marginTop:3}}>お店のメンバーだけが使えるシフトアプリ</div>
        </div>
      </div>
      {mode === "enter" ? (<>
        <div style={{fontSize:22,fontWeight:800,color:C.espresso,margin:"0 4px 6px"}}>店舗コードを入力</div>
        <div style={{fontSize:14,color:C.g500,margin:"0 4px 16px",lineHeight:1.6}}>管理者から受け取ったコードを入れてください。招待リンクから開いた場合は自動で入ります。この端末では次から入力不要です。</div>
        <input aria-label="店舗コード" value={code} onChange={e=>setCode(e.target.value)} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          placeholder="例：KR7F-92QX-M4TB" onKeyDown={e=>{ if(e.key==="Enter" && !e.nativeEvent.isComposing) enter(code); }}
          style={{...inputSt,width:"100%",boxSizing:"border-box",fontSize:18,letterSpacing:1,textAlign:"center"}}/>
        {err && <ErrMsg>{err}</ErrMsg>}
        <Btn full onClick={()=>enter(code)} disabled={busy || !code.trim()} style={{marginTop:12,minHeight:52,fontSize:16}}>{busy?"確認しています…":"はじめる"}</Btn>
        <button onClick={()=>{ setMode("setup"); setErr(""); }}
          style={{display:"block",margin:"28px auto 0",minHeight:44,border:"none",background:"none",color:C.mocha,fontSize:14,fontWeight:600,cursor:"pointer",fontFamily:SANS}}>
          管理者の方：お店をはじめて設定する</button>
      </>) : (<>
        <button onClick={()=>{ setMode("enter"); setErr(""); }} style={backBtn}><Icon name="left" size={18}/> 戻る</button>
        <div style={{fontSize:22,fontWeight:800,color:C.espresso,margin:"0 4px 6px"}}>お店の初期設定</div>
        <div style={{fontSize:14,color:C.g500,margin:"0 4px 16px",lineHeight:1.6}}>店舗コードはスタッフ全員に共有するコードです。管理者PINは管理者だけが知る番号です。どちらも後から変更できます。</div>
        <div style={{background:"#fff",border:`1px solid ${C.g200}`,borderRadius:16,padding:"14px 16px"}}>
          <label style={{display:"block",fontSize:13,color:C.g500}}>店舗コード（8文字以上）
            <div style={{display:"flex",gap:8,marginTop:6}}>
              <input aria-label="新しい店舗コード" value={newCode} onChange={e=>setNewCode(e.target.value)} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                style={{...inputSt,flex:1,minWidth:0,fontSize:17,letterSpacing:1}}/>
              <Btn variant="outline" onClick={()=>setNewCode(genStoreCode())} style={{flexShrink:0}}>作り直す</Btn>
            </div>
          </label>
          {pinInput(pin1, setPin1, "管理者PIN（数字4桁）")}
          {pinInput(pin2, setPin2, "管理者PIN（確認）")}
        </div>
        <div style={{fontSize:12,color:C.g500,margin:"10px 4px 0",lineHeight:1.6}}>これまでのデータがあれば、新しい保存先へ自動で移します。</div>
        {err && <ErrMsg>{err}</ErrMsg>}
        <Btn full onClick={setup} disabled={busy} style={{marginTop:14,minHeight:52,fontSize:16}}>{busy?"設定しています…":"この内容で設定する"}</Btn>
      </>)}
    </div></div>
  );
}
