// Public VAPID key (safe to share; the private key stays on the laptop).
const VAPID_PUBLIC_KEY = "BCw69mMtS2gckHI0voqwM4uR0eupiXHxpfijl5sU0IrPSgD6SYNlcgKPKvkgH24NCACK8-TbzvuH6D1QHfVzGuI";

const $ = (id) => document.getElementById(id);
// Never run inside someone else's page (stops click-tricking; GitHub Pages can't send the header that does this).
if (window.top !== window.self) { try { window.top.location = location.href; } catch { document.documentElement.hidden = true; } }
const LABELS = { on_sale: "Tickets on Sale", on_sale_soon: "On Sale Soon", check: "Check Manually", problem: "Watcher Problem", test: "Test Notification",
  back_on_sale: "Returned Tickets", too_late: "Sold Out First", lookout: "Lookout Found" };

// ---- IndexedDB (alert history, shared with sw.js) ----
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("alerts", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("alerts", { keyPath: "id", autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function allAlerts() {
  const db = await openDb();
  return new Promise((resolve) => {
    const req = db.transaction("alerts").objectStore("alerts").getAll();
    req.onsuccess = () => resolve(req.result.reverse());
    req.onerror = () => resolve([]);
  });
}
async function clearAlerts() {
  const db = await openDb();
  db.transaction("alerts", "readwrite").objectStore("alerts").clear();
}

// ---- Alerts screen ----
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// FIXR, plus the other ticket sites the admin's Lookouts watch (lookouts.py on the server).
function safeUrl(u) {
  return /^https:\/\/([a-z0-9-]+\.)*(fixr\.co|fatsoma\.com|skiddle\.com|tickitup\.co)\//i.test(u || "") ? u : "";
}
const siteName = (u) => ({ fatsoma: "Fatsoma", skiddle: "Skiddle", tickitup: "TickItUp" })[(/(fatsoma|skiddle|tickitup)\./i.exec(u) || [])[1]?.toLowerCase()] || "FIXR";
// The dial on the empty screen shows this phone's own local time (the seconds hand is synced when it is drawn).
function setClock() {
  const h = $("clk-h"), m = $("clk-m");
  if (!h) return;
  const d = new Date(), min = d.getMinutes() + d.getSeconds() / 60;
  m.setAttribute("transform", `rotate(${min * 6} 60 60)`);
  h.setAttribute("transform", `rotate(${((d.getHours() % 12) + min / 60) * 30} 60 60)`);
  // Safari (and Chrome when the window is covered) pauses the seconds sweep while the app is out of sight,
  // so it came back behind and then jumped. Put it on the real second every time the hands are drawn.
  const sweep = document.querySelector(".sweep");
  if (sweep && sweep.getAnimations) sweep.getAnimations().forEach((a) => { a.currentTime = d.getSeconds() * 1000 + d.getMilliseconds() + a.effect.getTiming().delay; });
}
setInterval(setClock, 10000);
window.addEventListener("focus", setClock);   // a Mac window that was only behind others never fires visibilitychange

// Alerts the server sent to this person that never reached this phone (it was off, the push expired, ...).
async function fetchMissed(local) {
  if (!session || !profile || profile.status !== "approved") return [];
  try {
    const since = new Date(Math.max(store.get("tp-since") || 0, Date.now() - 864e5)).toISOString();
    const rows = await Promise.race([
      api(`alert_log?select=created_at,type,event_name,event_day,event_date,url&user_ids=cs.{${session.user.id}}&type=in.(on_sale,on_sale_soon,check,problem,back_on_sale)`
        + `&created_at=gte.${encodeURIComponent(since)}&order=created_at.desc&limit=20`),
      new Promise((r) => setTimeout(() => r([]), 1500)),
    ]);
    return rows.map((r) => ({ type: r.type === "back_on_sale" ? "on_sale" : r.type, name: r.event_name || "", day: r.event_day || "", date: r.event_date || "", url: r.url || "",
      received: Date.parse(r.created_at), missed: true }))
      .filter((m) => !local.some((a) => a.type === m.type && a.name === m.name && Math.abs(a.received - m.received) < 15 * 60e3))
      .filter((m) => !(store.get("tp-dismissed") || []).some((d) => d.type === m.type && d.name === m.name && Math.abs(d.t - m.received) < 15 * 60e3));
  } catch { return []; }
}

// ---- Lists that move smoothly: after a redraw, each item that moved glides from where it was to where it is now
// (FLIP), and new items fade in, so nothing jumps. Items are matched by data-k (or data-id / data-menu).
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function flip(box, change) {
  const key = (el) => el.dataset.k || el.dataset.id || el.dataset.menu;
  const was = new Map();
  if (!still() && box.offsetParent) for (const el of box.children) if (key(el)) was.set(key(el), el.getBoundingClientRect());
  change();
  if (!was.size) return;   // first draw, or the list isn't on screen
  for (const el of box.children) {
    const b = was.get(key(el));
    if (!b) { if (!el.matches(".arrive, :has(.arrive)")) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" }); continue; }
    const a = el.getBoundingClientRect(), dx = b.left - a.left, dy = b.top - a.top;
    if (Math.abs(dx) + Math.abs(dy) > 0.5) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 340, easing: "cubic-bezier(.2, .8, .2, 1)" });
  }
}

// ---- Swipe a row left to delete it, like an Apple notification (the Alerts list and the Admin "Recent Alerts Sent" list) ----
const REVEAL = 96;   // width of the red Delete area
function slide(s, x, animate) {
  const c = s.querySelector(".alert");
  c.classList.toggle("dragging", !animate);
  c.style.transform = x ? `translateX(${x}px)` : "";
  const go = s.parentElement.querySelector(":scope > .tfoot");   // a ticket's bottom half fades as the top is torn off
  if (go) go.style.opacity = x ? String(1 - 0.6 * Math.min(1, Math.abs(x) / s.offsetWidth)) : "";
}
// box: the list holding `.swipe` rows. onDelete(row) forgets the data; onDone(group) runs after the row has left the screen.
function makeSwipeable(box, onDelete, onDone) {
  let swipe = null, swiped = false;
  const closeOthers = (except) => box.querySelectorAll(".swipe.open").forEach((s) => { if (s !== except) { slide(s, 0, true); s.classList.remove("open"); } });
  async function remove(s) {
    const group = s.closest(".tgroup") || s;   // a ticket and its buttons leave together
    slide(s, -s.offsetWidth, true);
    const go = group.querySelector(":scope > .tfoot");
    if (go) go.classList.add("pop");   // the bottom half pops like a bubble
    await onDelete(s);
    // Once it has slid away it fades, then onDone takes it out and the rest glide into its place (flip).
    if (!still()) await group.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, delay: go ? 130 : 90, easing: "ease-in", fill: "forwards" }).finished;
    onDone(group);
  }
  box.addEventListener("pointerdown", (e) => {
    const s = e.target.closest(".swipe");
    closeOthers(s);
    if (!s || e.target.closest(".del")) return;
    const x = s.classList.contains("open") ? -REVEAL : 0;
    swipe = { s, id: e.pointerId, x0: e.clientX, y0: e.clientY, lock: null, base: x, x, w: s.offsetWidth, cap: false };
  });
  box.addEventListener("pointermove", (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dx = e.clientX - swipe.x0, dy = e.clientY - swipe.y0;
    if (!swipe.lock && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) swipe.lock = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    if (swipe.lock !== "x") return;
    if (!swipe.cap) { try { swipe.s.setPointerCapture(e.pointerId); } catch {} swipe.cap = true; }
    swipe.x = Math.min(0, Math.max(-swipe.w, swipe.base + dx));
    slide(swipe.s, swipe.x, false);
  });
  const end = (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const { s, x, w, lock } = swipe; swipe = null;
    if (lock !== "x") return;
    swiped = true; setTimeout(() => { swiped = false; }, 60);   // a drag must not count as a tap on a link
    if (x < -w * 0.55) return remove(s);
    const open = x < -REVEAL / 2;
    slide(s, open ? -REVEAL : 0, true); s.classList.toggle("open", open);
  };
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);
  box.addEventListener("click", (e) => {
    if (swiped) { e.preventDefault(); e.stopPropagation(); return; }
    const d = e.target.closest(".del");
    if (d) remove(d.closest(".swipe"));
  }, true);
}
makeSwipeable($("list"), async (s) => {
  // Remember it, so the server's copy doesn't come back as a "Missed" alert.
  store.set("tp-dismissed", [...(store.get("tp-dismissed") || []), { type: s.dataset.type, name: s.dataset.name, t: Number(s.dataset.t) }].slice(-200));
  if (s.dataset.id) { try { (await openDb()).transaction("alerts", "readwrite").objectStore("alerts").delete(Number(s.dataset.id)); } catch {} }
}, (group) => {
  const box = $("list");
  if (!box.querySelector(`.swipe:not([data-k="${CSS.escape(group.dataset.k)}"])`)) return renderAlerts();   // the last one: the empty clock fades in
  flip(box, () => {
    const h = group.previousElementSibling, n = group.nextElementSibling;
    group.remove();
    if (h && h.matches(".day") && (!n || n.matches(".day"))) h.remove();   // its day has no alerts left
  });
});
makeSwipeable($("alert-log"), (s) => {   // the admin's sent-alerts list: hidden on this device
  store.set("tp-log-dismissed", [...(store.get("tp-log-dismissed") || []), s.dataset.id].slice(-200));
}, (group) => flip($("alert-log"), () => {
  group.remove();
  const left = $("alert-log").querySelectorAll(".swipe").length;
  $("log-count").textContent = left ? `Last ${left}` : "";
  if (!left) $("alert-log").innerHTML = '<p class="muted empty">No alerts sent yet.</p>';
}));
const ICONS = {
  bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4"/></svg>',
  warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/></svg>',
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
};
// A small calendar tile: day, date and month, in the same order as the ticket stub ("Fri 13 Nov").
const dateTile = (day, d) => `<div class="tile">${day ? `<span>${esc(day.slice(0, 3))}</span>` : ""}<b>${esc(d[1])}</b><span>${esc(d[2].slice(0, 3))}</span></div>`;
// Each event's latest status from the watcher ("on", "soon", "off" = sold out), so old on-sale cards don't stay "On Sale Now",
// plus when it went on sale and sold out (for "Sold out within 14 minutes of going on sale").
async function eventStatuses(items) {
  const urls = [...new Set(items.filter((a) => a.type === "on_sale" && safeUrl(a.url)).map((a) => a.url))];
  if (!urls.length || !session) return {};
  try {
    const rows = await Promise.race([
      api(`event_status?select=url,status,on_sale_at,sold_out_at,first_sold_out_at&url=in.(${urls.map((u) => encodeURIComponent(`"${u}"`)).join(",")})`),
      new Promise((r) => setTimeout(() => r([]), 1500)),
    ]);
    return Object.fromEntries(rows.map((r) => [r.url, r]));
  } catch { return {}; }
}
// "Sold out within 14 minutes of going on sale", or "" when the watcher didn't see both moments.
// How long tickets lasted, short enough for a table cell ("58 min"), or a dash while they haven't sold out.
// The first sell-out counts: returned tickets can put a night back on sale for a minute later on.
function soldMins(e) {
  const out = e && (e.first_sold_out_at || e.sold_out_at);
  return e && e.on_sale_at && out ? (Date.parse(out) - Date.parse(e.on_sale_at)) / 60e3 : -1;
}
function lastedFor(e) {
  const mins = soldMins(e);
  return !(mins > 0) ? "–" : mins < 1 ? "<1 min" : mins < 90 ? `${Math.round(mins)} min` : mins < 48 * 60 ? `${Math.round(mins / 60)} h` : `${Math.round(mins / 1440)} d`;
}
function soldOutIn(e) {
  const mins = soldMins(e);
  if (!(mins > 0)) return "";
  const n = (v, w) => `${v} ${w}${v === 1 ? "" : "s"}`;
  return `Sold out ${mins < 1 ? "in under a minute" : `within ${mins < 90 ? n(Math.ceil(mins), "minute")
    : mins < 48 * 60 ? n(Math.round(mins / 60), "hour") : n(Math.round(mins / 1440), "day")} of going on sale`}.`;
}
// "Did you get a ticket?" answers, per event. A yes offers Add to Calendar for the night. The answer is also saved to
// Supabase: the watcher sends each person one ping per event, and keeps pinging only people who answered No.
// MyNightOut is only linked, never checked automatically (their terms forbid scraping). Empty = mention it without a link.
const MYNIGHTOUT_URL = "https://mynightout.app/events/in/exeter";   // event pages end in a random MyNightOut id, so the Exeter list is the closest link without scraping
function gotItHtml(a, url) {
  const ans = (store.get("tp-got") || {})[url];
  if (ans === "yes") {
    const cal = calendarUrl(a, url);
    const share = `<button class="secondary" type="button" data-share="${esc(JSON.stringify({ name: a.name, day: a.day, date: a.date, url, status: "got" }))}">Share</button>`;
    return `<div class="gotit"><span class="long">Nice one. Have a great night.</span>${cal ? `<a class="pillbtn" href="${esc(cal)}" target="_blank" rel="noopener">Add to Calendar</a>` : ""}${share}</div>`;
  }
  if (ans === "no") return `<div class="gotit" data-url="${esc(url)}"><span class="long">No luck? We'll ping you if it's listed as on sale again. Or check ${MYNIGHTOUT_URL ? `<a href="${esc(MYNIGHTOUT_URL)}" target="_blank" rel="noopener">MyNightOut</a>` : "MyNightOut"} for resale tickets under £10.</span>
    <button class="secondary" type="button" data-got="yes">I Got One</button></div>`;
  return `<div class="gotit" data-url="${esc(url)}"><span>Did you get a ticket?</span>
    <button class="secondary" type="button" data-got="yes">Yes</button><button class="secondary" type="button" data-got="no">No</button></div>`;
}
// Add to Calendar: an all-day event for the night, made by a small Supabase function (iPhone opens it straight in Calendar).
function saveGot(url, ans) {
  store.set("tp-got", { ...(store.get("tp-got") || {}), [url]: ans });
  store.set("tp-got-pending", { ...(store.get("tp-got-pending") || {}), [url]: ans });
  sendGot();
}
// The watcher reads answers from Supabase, so each one waits here until it's saved (no signal, signed out, or from before v62).
function sendGot() {
  if (!session) return;
  Object.entries(store.get("tp-got-pending") || {}).forEach(([url, ans]) => {
    const done = () => { const p = store.get("tp-got-pending") || {}; if (p[url] === ans) { delete p[url]; store.set("tp-got-pending", p); } };
    if (!/^https:\/\/fixr\.co\//.test(url) || url.length > 500) return done();   // Supabase only accepts FIXR event links
    api("ticket_answers?on_conflict=user_id,url", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: session.user.id, url, got: ans === "yes", updated_at: new Date().toISOString() }) }).then(done, () => {});
  });
}
window.addEventListener("online", sendGot);
function calendarUrl(a, url) {
  const d = eventDate(a);
  if (!d) return "";
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  return `${SB_URL}/functions/v1/calendar?${new URLSearchParams({ d: ymd, n: a.name || "Timepiece", u: url })}`;
}
// Counts a tap on "Open on FIXR" for the owner's dashboard: one number per event, never who tapped. Fire and forget.
function countTap(url) {
  if (!safeUrl(url)) return;
  fetch(`${SB_URL}/rest/v1/rpc/tap`, { method: "POST", keepalive: true, headers: { apikey: SB_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ u: url }) }).catch(() => {});
}
// Share an event to a group chat, with this person's invite link (a friend who signs up with it gets an extra free week).
function inviteLink() {
  return profile && profile.ref_code ? `${SITE_URL}?ref=${encodeURIComponent(profile.ref_code)}` : SITE_URL;
}
async function shareEvent(ev) {
  const when = [ev.day, ev.date].filter(Boolean).join(" ");
  const name = `${ev.name}${when ? ` (${when})` : ""}`;
  // A sold-out night or a ticket you got is the best advert: say so, and skip the FIXR link nobody can use.
  const text = ev.status === "got" ? `Got my ticket for ${name} thanks to TP Notify. It pings me the second Timepiece tickets go on sale.\n\nFirst month free: ${inviteLink()}`
    : ev.status === "off" ? `${name} ${ev.out ? ev.out.replace(/^Sold/, "sold").replace(/\.$/, "") : "sold out"}. TP Notify pinged me the second it went on sale.\n\nFirst month free: ${inviteLink()}`
    : `${name} ${ev.status === "soon" ? "goes on sale soon" : "is listed as on sale"} on FIXR: ${ev.url}\n\nI get Timepiece ticket alerts from TP Notify. Try it free: ${inviteLink()}`;
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
    await navigator.clipboard.writeText(text);
    toast("Copied. Paste it into a chat.");
  } catch (e) { if (e && e.name !== "AbortError") toast("Couldn't share. Try again."); }
}
let toastTimer = 0;
function toast(text) {
  const t = $("toast");
  t.textContent = text; t.hidden = false; t.classList.remove("out");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.classList.add("out"); toastTimer = setTimeout(() => { t.hidden = true; }, still() ? 0 : 200); }, 4000);
}
// Share and Open on FIXR, on alert cards and on the Events tab.
function eventActions(ev, opts = {}) {
  const url = safeUrl(ev.url);
  if (!url) return "";
  const share = opts.share ? `<button class="secondary share" type="button" data-share="${esc(JSON.stringify({ name: ev.name, day: ev.day, date: ev.date, url, status: ev.status, out: ev.out || "" }))}">Share</button>` : "";
  const quiet = ["off", "soon", "unknown"].includes(ev.status) ? " secondary" : "";   // violet only while tickets are on sale
  return `<div class="acts"><a class="go${quiet}" href="${esc(url)}" target="_blank" rel="noopener" data-tap="${esc(url)}">Open on ${siteName(url)}</a>${share}</div>`;
}
function onEventClick(e) {
  const t = e.target.closest("[data-tap]");
  if (t) countTap(t.dataset.tap);
  const s = e.target.closest("[data-share]");
  if (s) { try { shareEvent(JSON.parse(s.dataset.share)); } catch {} }
}
$("list").addEventListener("click", (e) => {
  onEventClick(e);
  const b = e.target.closest("[data-got]");
  if (!b) return;
  saveGot(b.closest(".gotit").dataset.url, b.dataset.got);
  renderAlerts();
});
let knownIds = null;   // alerts already on screen, so a brand-new one can animate in
async function renderAlerts() {
  const stored = await allAlerts();
  const all = [...stored, ...(await fetchMissed(stored))];
  const over = all.filter((a) => eventOver(a));
  if (over.some((a) => a.id)) {   // finished events clear themselves (and stop counting in the icon badge)
    try { const os = (await openDb()).transaction("alerts", "readwrite").objectStore("alerts"); over.forEach((a) => a.id && os.delete(a.id)); } catch {}
  }
  const items = all.filter((a) => !over.includes(a)).sort((a, b) => b.received - a.received);
  const statuses = await eventStatuses(items);
  const fresh = new Set(knownIds ? items.filter((a) => a.id && !knownIds.has(a.id)).map((a) => a.id) : []);
  knownIds = new Set(items.filter((a) => a.id).map((a) => a.id));
  $("clear").hidden = $("swipe-hint").hidden = !items.length;
  if (!items.length) {
    flip($("list"), () => { $("list").innerHTML = `<div class="empty">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle class="ring" cx="60" cy="60" r="54" stroke-width="3"/>
        ${Array.from({ length: 12 }, (_, i) => `<line class="tick" x1="60" y1="10" x2="60" y2="${i % 3 ? 16 : 20}" stroke-width="${i % 3 ? 2 : 3}" transform="rotate(${i * 30} 60 60)"/>`).join("")}
        <line id="clk-h" class="hand" x1="60" y1="60" x2="60" y2="36" stroke-width="4"/>
        <line id="clk-m" class="hand" x1="60" y1="60" x2="60" y2="24" stroke-width="3"/>
        <g class="sweep" style="animation-delay:-${new Date().getSeconds() + new Date().getMilliseconds() / 1000}s"><line class="sweepline" x1="60" y1="70" x2="60" y2="14" stroke-width="1.5"/></g>
        <circle class="hub" cx="60" cy="60" r="3.5"/>
      </svg>
      <h2>Nothing on Sale Yet</h2>
      <p class="muted">When your watcher finds tickets, they show up here and on your lock screen.</p>
    </div>`; });
    setClock();
    return;
  }
  const dayKey = (t) => new Date(t).toDateString();
  const dayName = (t) => {
    const d = new Date(t), today = new Date();
    if (dayKey(t) === today.toDateString()) return "Today";
    if (dayKey(t) === new Date(today - 864e5).toDateString()) return "Yesterday";
    return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  };
  let lastDay = "";
  const html = items.map((a) => {
    const type = LABELS[a.type] ? a.type : "check";
    const url = safeUrl(a.url);
    const time = new Date(a.received).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
    const heading = dayKey(a.received) !== lastDay ? `<h2 class="day" data-k="d${esc(dayKey(a.received))}">${esc(dayName(a.received))}</h2>` : "";
    lastDay = dayKey(a.received);
    const d = /^(\d{1,2})\S*\s+([A-Za-z]+)/.exec(a.date || "");   // "10th January" -> a calendar tile
    const when = [a.day, a.date].filter(Boolean).join(" ");
    const tag = a.missed ? '<span class="new missed">Missed</span>' : a.seen === false ? '<span class="new">New</span>' : "";
    const st = statuses[a.url] || {}, status = st.status;
    const cls = `alert ${type}${status === "off" && type === "on_sale" ? " sold" : ""}${fresh.has(a.id) ? " arrive" : ""}`;
    // Every alert sits in a swipe holder: drag it left to reveal Delete, or all the way to delete it.
    const k = esc(`${a.type}|${a.name}|${a.received}`);   // which alert this is, so it can glide when the list changes (flip)
    const wrap = (extra, inner) => `<div class="swipe${extra}" data-k="${k}" data-id="${a.id ?? ""}" data-type="${esc(a.type)}" data-name="${esc(a.name)}" data-t="${a.received}"><button class="del" type="button" aria-label="Delete this alert">Delete</button>${inner}</div>`;
    if (type === "on_sale") {   // the one memorable element: a ticket
      const foot = eventActions({ ...a, status, out: status === "off" ? soldOutIn(st) : "" }, { share: true }) + (url ? gotItHtml(a, url) : "");
      // Only the top half slides when swiped; the bottom half stays put and pops away when the ticket is deleted.
      return `${heading}<div class="tgroup" data-k="${k}">${wrap(" tk", `<article class="${cls}">
        <div class="ticket">
          <div class="line1">${status === "off" ? '<span class="pill">Now Sold Out</span>' : status === "soon" ? '<span class="pill soon">On Sale Soon</span>' : '<span class="pill on">On Sale Now</span>'}${tag}<time class="at">${esc(time)}</time></div>
          <h3>${esc(a.name)}</h3>
          ${when ? `<p class="when">${esc(when)}</p>` : ""}
          <p class="rec">${status === "off" ? `FIXR now lists this event as sold out.${soldOutIn(st) ? ` ${esc(soldOutIn(st))}` : ""}` : status === "soon" ? "FIXR now lists this as not on sale yet." : a.late ? `Sent ${esc(a.late)} minutes after it went on sale (free month). Check the tickets on FIXR.` : "Listed as on sale. Check the tickets on FIXR."}</p>
        </div>
      </article>`)}${foot ? `<div class="tfoot">${foot}</div>` : ""}</div>`;
    }
    const tile = d ? dateTile(a.day, d) : `<div class="tile icon">${type === "test" ? ICONS.bell : type === "on_sale_soon" ? ICONS.clock : ICONS.warn}</div>`;
    const url2 = ["on_sale_soon", "lookout"].includes(type) ? safeUrl(a.url) : "";
    return heading + wrap("", `<article class="${cls} row">
      ${tile}
      <div>
        <div class="line1"><span class="pill ${type === "problem" ? "problem" : type === "on_sale_soon" ? "soon" : ""}">${LABELS[type]}</span>${tag}</div>
        <h3>${esc(a.name)}</h3>
        ${when && !d ? `<p class="when">${esc(when)}</p>` : ""}
        ${type === "on_sale_soon" ? (url2 ? eventActions({ ...a, url: url2, status: "soon" }) : '<p class="when">Check it on FIXR.</p>') : ""}
        ${type === "lookout" && url2 ? eventActions({ ...a, url: url2, status: "soon" }) : ""}
      </div>
      <time class="at">${esc(time)}</time>
    </article>`);
  }).join("");
  flip($("list"), () => { $("list").innerHTML = html; });   // after a delete, a Yes/No answer or a new alert, the others glide into place
  // Once the person is looking at the list, those alerts count as seen and the icon badge clears.
  if (!$("tabs").hidden && $("alerts").classList.contains("active") && !document.hidden) markSeen(items);
}
async function markSeen(items) {
  try {
    const unseen = items.filter((a) => a.seen === false);
    if (unseen.length) {
      const store = (await openDb()).transaction("alerts", "readwrite").objectStore("alerts");
      unseen.forEach((a) => store.put({ ...a, seen: true }));
    }
    if (navigator.clearAppBadge) await navigator.clearAppBadge();
  } catch {}
}

// ---- Tabs ----
// The violet pill lives inside the open tab's button; on a change it moves there and glides over from where it was.
const pill = Object.assign(document.createElement("i"), { id: "tab-pill" });
function glidePill(b) {
  const a = pill.getBoundingClientRect();
  if (pill.parentElement === b) return;
  b.prepend(pill);
  const z = pill.getBoundingClientRect();
  if (a.width && z.width && !still()) pill.animate([{ transform: `translate(${a.left - z.left}px, ${a.top - z.top}px)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.2, .8, .2, 1)" });
}
document.querySelectorAll("nav button").forEach((b) => {
  b.onclick = () => {
    glidePill(b);
    document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === b.dataset.tab));
    if (b.dataset.tab === "alerts") { setClock(); renderAlerts(); }   // the sweep restarts when the page is shown again
    if (b.dataset.tab === "events") renderEvents();
    if (b.dataset.tab === "setup") renderChecklist();
    if (b.dataset.tab === "admin") renderAdmin();
  };
});
$("clear").onclick = async () => {
  await clearAlerts(); store.set("tp-since", Date.now());
  const fade = still() ? null : $("list").animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: "ease-in", fill: "forwards" });
  if (fade) await fade.finished;
  await renderAlerts(); if (fade) fade.cancel();   // the empty clock then fades in
};

// ---- Events: every Timepiece event FIXR lists right now, with its live ticket status (saved by the watcher on every check) ----
const EVENT_PILLS = { on: ["on", "On Sale Now"], soon: ["soon", "On Sale Soon"], off: ["", "Sold Out"], unknown: ["", "Check FIXR"] };
async function renderEvents() {
  const box = $("event-list");
  if (!session) return;
  let rows;
  try {
    // Listed = seen on FIXR in the last 30 minutes (the watcher checks about once a minute; this rides out a short outage).
    rows = await api(`event_status?select=url,status,name,day,date,seen_at,on_sale_at,sold_out_at,first_sold_out_at&name=not.is.null`
      + `&seen_at=gte.${encodeURIComponent(new Date(Date.now() - 30 * 60e3).toISOString())}`);
  } catch (e) { if (!box.children.length) box.innerHTML = `<p class="msg error">${esc(e.message)}</p>`; return; }
  const list = rows.map((r) => ({ ...r, when: eventDate({ date: r.date, received: Date.parse(r.seen_at) }) }))
    .filter((r) => safeUrl(r.url) && !eventOver({ date: r.date, received: Date.parse(r.seen_at) }))
    .sort((x, y) => (x.when ? +x.when : Infinity) - (y.when ? +y.when : Infinity) || x.name.localeCompare(y.name));
  if (!list.length) {
    box.innerHTML = '<p class="muted empty-line">No events are listed on FIXR right now. New ones show up here within a minute or two.</p>';
    return;
  }
  box.innerHTML = list.map((r) => {
    const [cls, label] = EVENT_PILLS[r.status] || EVENT_PILLS.unknown;
    const d = /^(\d{1,2})\S*\s+([A-Za-z]+)/.exec(r.date || "");
    const tile = d ? dateTile(r.day, d) : `<div class="tile icon">${ICONS.clock}</div>`;
    const sold = r.status === "off" ? soldOutIn(r) : "";
    return `<article class="alert row event ${esc(r.status)}">
      ${tile}
      <div>
        <div class="line1"><span class="pill ${cls}">${label}</span></div>
        <h3>${esc(r.name)}</h3>
        ${sold ? `<p class="meta">${esc(sold)}</p>` : ""}
        ${eventActions(r, { share: r.status === "on" || r.status === "soon" })}
      </div>
    </article>`;
  }).join("");
}
$("event-list").addEventListener("click", onEventClick);

// ---- Setup screen ----
const standalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function currentSub() {
  if (!supported()) return null;
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 3000))]);
  return reg ? reg.pushManager.getSubscription() : null;
}
// The three setup steps on this device. Installing is optional on a computer.
async function setupSteps() {
  const sub = await currentSub(), { ios, android } = device(), phone = ios || android;
  const steps = [standalone(), "Notification" in window && Notification.permission === "granted", !!sub && store.get("tp-linked") === sub.endpoint];
  return { phone, steps, done: (steps[0] || !phone) && steps[1] && steps[2] };
}
// The Setup tab hides itself once every step is done, and comes back if notifications stop working (it stays put while open).
async function checkSetupTab() {
  if (!session) return;
  const done = (await setupSteps()).done, tab = document.querySelector('#tabs [data-tab="setup"]');
  store.set("tp-setup-done", done);
  if (!done || !tab.classList.contains("active")) tab.hidden = done;
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkSetupTab(); });
async function renderChecklist() {
  const { phone, steps } = await setupSteps();
  const row = (n, ok, text) => `<li class="${ok ? "done" : ""}"><span class="mark">${ok ? "\u2713" : n}</span><span>${text}${ok ? " (Done)" : ""}</span></li>`;
  $("download-pc").hidden = phone || standalone();   // laptops always see the download button until it's installed
  $("checklist").innerHTML =
    row(1, steps[0], phone ? "Open the app from its Home Screen icon" : "Install the app on this computer (optional)") +
    row(2, steps[1], "Allow notifications") +
    row(3, steps[2], `Link this ${phone ? "phone" : "computer"} to your account`);
  if (!supported()) {
    $("setup-msg").textContent = "Push isn't available here. On iPhone, add this app to the Home Screen first (iOS 16.4 or newer) and open it from there.";
  }
}
function keyBytes(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
// Asks for permission and links this phone to the account. Must run from a tap. True when notifications are on.
async function enableNotifications(msgEl) {
  msgEl.textContent = "";
  try {
    if (!supported()) return false;
    const perm = await Notification.requestPermission();
    if (perm !== "granted") {
      msgEl.textContent = thisDevice() === "phone" ? "Notifications were not allowed. Allow them in the phone's Settings, then try again."
        : "Notifications were not allowed. Allow them for TP Notify in your browser's site settings, then try again.";
      return false;
    }
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, no) => setTimeout(() => no({ name: "The app isn't ready yet. Close it and open it again" }), 10000)),
    ]);
    const sub = (await reg.pushManager.getSubscription()) ||
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) }));
    await saveSubscription(sub);
    msgEl.textContent = `Done. This ${thisDevice()} is linked to your account.`;
    return true;
  } catch (e) {
    msgEl.textContent = "Couldn't finish setup. " + (e.message || e.name) + ".";
    return false;
  }
}
$("enable").onclick = async () => { await enableNotifications($("setup-msg")); renderChecklist(); };

// ---- Notification prompt: after approval, phones without notifications get a full-screen step until they turn them on ----
let notifyLater = false;   // "Maybe Later" skips it for this launch only
function notifyGate() {
  const { ios, android } = device();
  if (notifyLater || !(ios || android)) return null;   // phones only
  if (ios && !standalone()) return "install";          // iPhone push only works from the Home Screen app
  if (!supported() || Notification.permission === "granted") return null;
  return Notification.permission === "denied" ? "blocked" : "ask";
}
function showNotifyGate(kind) {
  $("notify-ask").hidden = kind !== "ask";
  $("notify-blocked").hidden = kind !== "blocked";
  $("notify-install").hidden = kind !== "install";
  showGate("gate-notify");
}
$("notify-go").onclick = async () => {
  if (await enableNotifications($("notify-msg"))) showApp();
  else if (Notification.permission === "denied") showNotifyGate("blocked");
};
$("notify-recheck").onclick = () => loadProfile();
document.querySelectorAll(".later").forEach((b) => { b.onclick = () => { notifyLater = true; showApp(); }; });

// Saves this phone's push subscription to the signed-in account (the watcher reads it from there).
const deviceLabel = () => (device().ios ? "iPhone" : device().android ? "Android" : "Computer");
const thisDevice = () => (device().ios || device().android ? "phone" : "computer");
async function saveSubscription(sub) {
  await api("subscriptions?on_conflict=endpoint", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ user_id: session.user.id, endpoint: sub.endpoint, subscription: sub.toJSON(), device_label: deviceLabel(), active: true }),
  });
  store.set("tp-linked", sub.endpoint);
}
async function syncSubscription() {   // quietly keep the saved copy fresh on each launch
  try {
    if (!supported() || Notification.permission !== "granted") return;
    const sub = await currentSub();
    if (sub) await saveSubscription(sub);
  } catch {}
}

// ---- Settings screen ----
$("test").onclick = async () => {
  if (!supported() || Notification.permission !== "granted") {
    toast("Turn on notifications first, on the Setup tab.");
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  reg.showNotification("Test Notification", { body: `This ${thisDevice()} can show TP Notify alerts.`, icon: "icon-192.png" });
};

// ---- Update notice: friends who never close the app still find out when a new version is ready ----
const APP_VERSION = 102;   // keep equal to the number in CACHE ("timepiece-vNN") in sw.js; bump both on every release
async function checkForUpdate() {   // the newest version number, or null when offline
  try {
    const m = /timepiece-v(\d+)/.exec(await (await fetch("sw.js", { cache: "no-store" })).text());
    if (m) $("update-bar").hidden = Number(m[1]) <= APP_VERSION;
    return m ? Number(m[1]) : null;
  } catch { return null; /* offline: leave the notice as it is */ }
}
$("update-now").onclick = () => { flushSaves(); location.reload(); };
// Settings > Help > Check for Updates: updates straight away if there's a newer version.
const updateVal = $("update-val");
updateVal.textContent = `Version ${APP_VERSION}`;
$("check-update").onclick = async () => {
  updateVal.textContent = "Checking...";
  const v = await checkForUpdate();
  if (v > APP_VERSION) { updateVal.textContent = "Updating..."; flushSaves(); location.reload(); }
  else updateVal.textContent = v ? `Up to Date (Version ${APP_VERSION})` : "Couldn't check. Are you online?";
};
checkForUpdate();
setInterval(checkForUpdate, 15 * 60e3);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });

// ---- Short-page fix: a Home Screen app whose page is a little shorter than the screen (seen on an iOS beta) ----
function checkStrip() {
  const gap = screen.height - innerHeight;
  document.documentElement.classList.toggle("strip", standalone() && innerWidth === screen.width && gap > 0 && gap <= 100);
}
checkStrip();
addEventListener("resize", checkStrip);
addEventListener("orientationchange", checkStrip);

// ---- Your name (shown to the admin in place of your email). Settings save themselves as you change them. ----
$("my-name").onchange = async () => {
  const msg = $("name-msg"), name = $("my-name").value.trim();
  msg.className = "msg muted foot";
  try {
    await patchProfile(session.user.id, { display_name: name || null });
    if (!profile) return;   // signed out meanwhile
    profile.display_name = name || null; store.set("tp-profile", profile);
    msg.textContent = name ? "Name saved." : "Name removed.";
  } catch (e) { msg.className = "msg error foot"; msg.textContent = e.message; if (profile) $("my-name").value = profile.display_name || ""; }
};

// ---- Quiet hours (each person's own; the watcher skips alerts in this window, using their time zone) ----
function fillQuiet() {
  const on = !!(profile && profile.quiet_start && profile.quiet_end);
  $("quiet-on").checked = on;
  if (on) { $("quiet-start").value = profile.quiet_start; $("quiet-end").value = profile.quiet_end; }
  quietVal();
}
const quietVal = () => { $("quiet-val").textContent = profile && profile.quiet_start && profile.quiet_end ? `${profile.quiet_start.slice(0, 5)} to ${profile.quiet_end.slice(0, 5)}` : "Off"; };
const inQuiet = (start, end) => {
  const t = new Date().toTimeString().slice(0, 5);
  return start <= end ? start <= t && t < end : t >= start || t < end;
};
const saveQuiet = async () => {
  const msg = $("quiet-msg"), on = $("quiet-on").checked;
  const fields = on
    ? { quiet_start: $("quiet-start").value, quiet_end: $("quiet-end").value, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }
    : { quiet_start: null, quiet_end: null };
  msg.className = "msg muted foot";
  if (on && (!fields.quiet_start || !fields.quiet_end)) { msg.className = "msg error foot"; msg.textContent = "Choose both times."; return; }
  try {
    await patchProfile(session.user.id, fields);
    if (!profile) return;
    Object.assign(profile, fields); store.set("tp-profile", profile); quietVal();
    msg.textContent = on ? "Quiet hours saved." : "Quiet hours are off.";
  } catch (e) { msg.className = "msg error foot"; msg.textContent = e.message; if (profile) fillQuiet(); }
};
["quiet-on", "quiet-start", "quiet-end"].forEach((id) => { $(id).onchange = saveQuiet; });

// ---- Your Alerts: which alert types, which nights and which words (the watcher matches the words to each event's
// name, day and date, so a night is just its day name as a keyword) ----
const NIGHTS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
function fillMyAlerts() {
  if (!profile || !profile.alert_types) return;
  const kw = (profile.keywords || []).map((k) => k.toLowerCase());
  document.querySelectorAll("#my-types input").forEach((i) => { i.checked = profile.alert_types.includes(i.dataset.type); });
  $("my-back").checked = !!profile.back_on_sale;
  $("back-group").hidden = !["paid", "comped"].includes(profile.access);   // the watcher only sends these to instant members
  $("my-nights").innerHTML = NIGHTS.map((n) => `<button type="button" data-night="${n.toLowerCase()}" aria-label="${n}" aria-pressed="${kw.includes(n.toLowerCase())}">${n.slice(0, 3)}</button>`).join("");
  $("my-words").value = (profile.keywords || []).filter((k) => !NIGHTS.some((n) => n.toLowerCase() === k.toLowerCase())).join(", ");
}
$("my-nights").onclick = (e) => {
  const b = e.target.closest("button[data-night]");
  if (b) { b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")); saveAlertsSoon(); }
};
$("my-types").onchange = () => saveAlertsSoon();
$("my-back").onchange = () => saveAlertsSoon();
$("my-words").onchange = () => saveAlertsSoon();
let alertsTimer = 0;   // a few quick taps on the nights become one save
const saveAlertsSoon = () => { clearTimeout(alertsTimer); alertsTimer = setTimeout(saveAlerts, 600); };
const saveAlerts = async () => {
  alertsTimer = 0;
  const msg = $("alerts-msg");
  const types = [...document.querySelectorAll("#my-types input")].filter((i) => i.checked).map((i) => i.dataset.type);
  const nights = [...document.querySelectorAll("#my-nights button[aria-pressed=true]")].map((b) => b.dataset.night);
  const words = $("my-words").value.split(",").map((w) => w.trim().toLowerCase().slice(0, 30)).filter(Boolean);
  const keywords = [...new Set([...nights, ...words])];
  msg.className = "msg muted foot";
  if (keywords.length > 10) { msg.className = "msg error foot"; msg.textContent = "Use 10 nights and words at most."; return; }
  const fields = { alert_types: types, keywords, back_on_sale: $("my-back").checked };
  try {
    await patchProfile(session.user.id, fields);
    if (!profile) return;
    Object.assign(profile, fields); store.set("tp-profile", profile);
    msg.textContent = !types.length ? "Saved. You won't get any alerts until you turn one back on."
      : keywords.length ? "Saved. You'll only hear about events that match." : "Saved. You'll hear about every event.";
  } catch (e) { msg.className = "msg error foot"; msg.textContent = e.message; fillMyAlerts(); }   // show what is really saved
};
// Leaving the app, updating or signing out: save anything still waiting (a box saves its text when it loses focus).
function flushSaves() {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  if (alertsTimer) { clearTimeout(alertsTimer); saveAlerts(); }
}
document.addEventListener("visibilitychange", () => { if (document.hidden) flushSaves(); });

// ---- Invite friends: a friend who signs up with your link gets an extra free week, and so do you while you're on free time ----
function fillInvite() {
  const code = profile && profile.ref_code;
  $("invite-box").hidden = $("invite-open").hidden = !code;
  if (!code) return;
  const rewarded = profile.access === "free" || profile.access === "lapsed" || (profile.access === "comped" && profile.comped_until);
  $("invite-text").textContent = profile.access === "lapsed"
    ? "Send your link to friends. When one signs up with it, they get an extra free week, and you get a free week of alerts (up to 5 weeks)."
    : rewarded
    ? "Send your link to friends. When one signs up with it, you both get an extra free week (up to 5 weeks for you)."
    : "Send your link to friends. When one signs up with it, they get an extra free week on top of their free month.";
  $("invite-link").textContent = inviteLink();
  const n = profile.referrals || 0;
  $("invite-count").textContent = n ? `${n} ${n === 1 ? "friend has" : "friends have"} joined with your link.` : "";
  $("invite-val").textContent = n ? `${n} Joined` : "";
}
$("invite-share").onclick = async () => {
  const text = `I get Timepiece ticket alerts from TP Notify. Sign up with my link and your free month gets an extra week: ${inviteLink()}`;
  try {
    if (navigator.share) await navigator.share({ text });
    else { await navigator.clipboard.writeText(text); toast("Invite copied. Paste it into a chat."); }
  } catch (e) { if (e && e.name !== "AbortError") toast("Couldn't share. Try again."); }
};

// ---- Install gate: on a phone, nobody reaches the sign-in page until the app is on their Home Screen ----
const device = () => {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const inApp = /FBAN|FBAV|Instagram|Line\/|MicroMessenger|Twitter|Snapchat|musical_ly|BytedanceWebview/.test(ua);
  const iosBrowser = !ios || inApp ? "" : /CriOS/.test(ua) ? "Chrome" : /EdgiOS/.test(ua) ? "Edge" : /FxiOS/.test(ua) ? "Firefox" : "";
  const v = ios && /OS (\d+)_(\d+)/.exec(ua);
  const appName = /Snapchat/.test(ua) ? "Snapchat" : /Instagram/.test(ua) ? "Instagram" : /FBAN|FBAV/.test(ua) ? "Facebook" : /musical_ly|BytedanceWebview/.test(ua) ? "TikTok"
    : /GSA\//.test(ua) ? "the Google app" : /Twitter/.test(ua) ? "X" : /MicroMessenger/.test(ua) ? "WeChat" : /Line\//.test(ua) ? "LINE" : "this app";
  return {
    ios, android: /Android/.test(ua), ipad: ios && !/iPhone|iPod/.test(ua),
    samsung: /SamsungBrowser/.test(ua), firefox: /Android/.test(ua) && /Firefox\//.test(ua),   // Android browsers whose menu differs from Chrome's
    safari: ios && /Safari/.test(ua) && !inApp && !iosBrowser && !/GSA\/|OPiOS/.test(ua),   // GSA is the Google app, whose browser says "Safari" but can't add apps
    iosBrowser,   // since iOS 16.4, Chrome, Edge and Firefox on iPhone can add web apps to the Home Screen too
    inApp, appName, oldIos: !!v && (+v[1] < 16 || (+v[1] === 16 && +v[2] < 4)),   // iPhone alerts need iOS 16.4 or newer
  };
};
let installPrompt = null;   // Android Chrome can add the app with one tap
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); installPrompt = e;
  if ($("gate-install").classList.contains("active")) showInstallGate();
  const { ios, android } = device();
  if (!ios && !android) pcButtons(false);   // a computer (Chrome or Edge) can install the app too
});
addEventListener("appinstalled", () => {
  installPrompt = null; pcButtons(true);
  $("install-msg").className = "msg"; $("install-msg").textContent = "Added. Now open TP Notify from your Home Screen.";
  $("install-go").hidden = true;
});
function installNeeded() {
  const d = device();
  if (standalone() || !(d.ios || d.android)) return false;   // already installed, or not a phone
  try {
    if (new URLSearchParams(location.search).get("install") === "skip") sessionStorage.setItem("tp-skip-install", "1");   // an escape hatch for the owner
    if (sessionStorage.getItem("tp-skip-install")) return false;
  } catch {}
  return true;
}
const SHARE_GLYPH = '<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M8.5 7.5L12 4l3.5 3.5"/><path d="M7 10H5v10h14V10h-2"/></svg>';
const DOTS_GLYPH = '<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';
function showInstallGate() {
  const d = device();
  let steps, arrow = "", label = "", copy = false;
  const stuck = !d.oldIos && (d.inApp || (d.ios && !d.safari && !d.iosBrowser));   // another app's built-in browser, which can't add apps
  $("install-title").textContent = stuck ? `Open TP Notify in ${d.ios ? "Safari" : "Chrome"}` : "Add TP Notify to Your Home Screen";
  $("install-sub").textContent = stuck ? `You're inside ${d.appName}, which can't add TP Notify to your Home Screen. Open it in your phone's browser first.`
    : "Alerts only work from the Home Screen app. It takes a few seconds, then you can sign in.";
  if (d.ios && d.oldIos) {
    steps = ["Alerts on iPhone need iOS 16.4 or newer, and this iPhone has an older version.", "Update it in Settings, then General, then Software Update.", "Then open this page again and add TP Notify to your Home Screen."];
  } else if (stuck) {
    const where = d.ios ? "Safari or Chrome" : "Chrome";
    steps = [d.ios ? "Tap Open in Safari above. No Safari? Tap Open in Chrome." : "Tap Open in Chrome above.",
      `Didn't open? Tap the menu (${DOTS_GLYPH}) in ${d.appName} and choose Open in Browser, or tap Copy Link below and paste it into ${where}.`,
      "Then add TP Notify to your Home Screen from there."];
    copy = true;
  } else if (d.iosBrowser === "Chrome") {
    arrow = "top"; label = "Tap Share";
    steps = [`Tap the Share button ${SHARE_GLYPH} at the right end of Chrome's address bar. Can't see it? Tap ${DOTS_GLYPH}, then Share.`,
      "Scroll down and tap Add to Home Screen. Not there? Update Chrome in the App Store.", "Tap Add, then open TP Notify from your Home Screen."];
  } else if (d.iosBrowser) {
    steps = [`Tap the menu at the bottom of ${d.iosBrowser}, then tap Share ${SHARE_GLYPH}.`,
      `Scroll down and tap Add to Home Screen. Not there? Update ${d.iosBrowser} in the App Store.`, "Tap Add, then open TP Notify from your Home Screen."];
  } else if (d.ios) {
    arrow = d.ipad ? "top" : "bottom"; label = "Tap Share";
    steps = [d.ipad ? `Tap the Share button ${SHARE_GLYPH} at the top right of Safari.` : `Tap the Share button ${SHARE_GLYPH} at the bottom of Safari. Can't see it? Tap ${DOTS_GLYPH} first.`,
      "Scroll down and tap Add to Home Screen.", "Tap Add, then open TP Notify from your Home Screen."];
  } else if (installPrompt) {
    steps = ["Tap Add to Home Screen above and confirm.", "Open TP Notify from your Home Screen."];
  } else if (d.samsung) {
    arrow = "bottom"; label = "Open the menu";
    steps = ["Tap the menu (three lines) at the bottom right of Samsung Internet.", "Choose Add Page To, then Home Screen, then tap Add.", "Open TP Notify from your Home Screen."];
  } else {
    arrow = "top"; label = "Open the menu";
    steps = [`Tap the menu ${DOTS_GLYPH} at the top right of ${d.firefox ? "Firefox" : "Chrome"}.`, `Choose ${d.firefox ? "Install" : "Install App"} (or Add to Home Screen), then tap Add.`, "Open TP Notify from your Home Screen."];
  }
  $("install-steps").innerHTML = steps.map((s) => `<li><span>${s}</span></li>`).join("");
  $("install-go").hidden = !installPrompt; $("install-copy").hidden = !copy;
  $("install-link").hidden = !copy; $("install-link").textContent = appLink();
  $("install-tip").hidden = !d.iosBrowser;   // iPhone Chrome, Edge or Firefox: Safari is simpler, but they work when Safari can't be used
  $("open-safari").hidden = !(stuck && d.ios); $("open-chrome").hidden = !stuck;
  $("open-chrome").classList.toggle("secondary", d.ios);   // on Android, Chrome is the main way out
  $("open-safari").href = "x-safari-" + appLink();
  $("open-chrome").href = d.ios ? appLink().replace(/^https?/, "googlechromes")
    : `intent://${appLink().replace(/^https?:\/\//, "")}#Intent;scheme=https;package=com.android.chrome;end`;
  if (stuck && d.ios) {   // try once by itself: iPhone apps often block it without a tap, so the buttons stay
    try {
      if (!sessionStorage.getItem("tp-escape")) {
        sessionStorage.setItem("tp-escape", "1");
        const go = () => { location.href = $("open-safari").href; };   // after the page has loaded, so a failed try can't stop it loading
        document.readyState === "complete" ? go() : addEventListener("load", go, { once: true });
      }
    } catch {}
  }
  $("install-msg").textContent = "";
  showGate("gate-install");
  const a = $("install-arrow");
  a.hidden = !arrow; a.className = `arrow ${arrow}`; $("arrow-label").textContent = label;
}
$("install-go").onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  const choice = await installPrompt.userChoice;
  if (choice.outcome !== "accepted") { $("install-msg").className = "msg"; $("install-msg").textContent = "No problem. Tap Add to Home Screen when you're ready."; }
  installPrompt = null; $("install-go").hidden = true;
};
const pcButtons = (hide) => { document.querySelectorAll(".install-pc").forEach((b) => { b.hidden = hide; }); if (hide) $("download-pc-group").hidden = true; };
{ const { ios, android } = device(); $("download-pc-group").hidden = ios || android || standalone(); }   // Settings keeps a download button on computers after Setup hides itself
document.querySelectorAll(".install-pc").forEach((b) => b.onclick = async () => {
  if (!installPrompt) {   // the browser hasn't offered one-click install: say how to do it by hand
    const ua = navigator.userAgent, edge = /Edg\//.test(ua), mac = /Macintosh/.test(ua), other = /Firefox\//.test(ua) ? "Firefox" : /OPR\//.test(ua) ? "Opera" : "";
    $(b.dataset.msg || "setup-msg").textContent = other ? `${other} can't install apps. Open TP Notify in ${mac ? "Safari or Chrome" : "Microsoft Edge (it comes with Windows) or Chrome"}, then click Download again.`
      : /Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua) ? "In Safari's menu bar, choose File, then Add to Dock."
      : `Click the install icon at the right end of the address bar, or open the menu ${edge ? "(\u2026)" : "(\u22ee)"} and choose ${edge ? "Apps, then Install this site as an app" : "Cast, Save and Share, then Install Page as App"}. Already installed? Open TP Notify from your ${mac ? "Dock or Launchpad" : "desktop or Start menu"}.`;
    return;
  }
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null; pcButtons(true);
});
const appLink = () => new URL("./", location.href).href;
["open-safari", "open-chrome"].forEach((id) => $(id).addEventListener("click", () => setTimeout(() => {
  if (document.hidden) return;   // the browser opened
  $("install-msg").className = "msg"; $("install-msg").textContent = `Nothing happened? Use the menu in ${device().appName}, or Copy Link below.`;
}, 1500)));
$("install-copy").onclick = async () => {
  const where = device().ios ? "Chrome or Safari" : "Chrome";
  try { await navigator.clipboard.writeText(appLink()); $("install-msg").className = "msg"; $("install-msg").textContent = `Link copied. Paste it into ${where}.`; }
  catch { $("install-msg").className = "msg error"; $("install-msg").textContent = `Couldn't copy. Press and hold the link above, copy it, then paste it into ${where}.`; }
};

// ---- Fix My Alerts: checks each link in the chain and says how to repair the broken one ----
async function runCheck() {
  const rows = [], add = (ok, label, fix) => rows.push({ ok, label, fix });
  $("diag").innerHTML = '<li class="muted">Checking...</li>'; $("diag-note").textContent = "";
  const what = thisDevice(), phone = what === "phone";
  if (phone) add(standalone(), "Opened from the Home Screen icon", "Add the app to your Home Screen and open it from there.");   // optional on a computer
  add("Notification" in window && Notification.permission === "granted", "Notifications allowed",
    phone ? "Allow them in your phone's Settings, then tap Turn On Notifications on the Setup tab."
      : "Allow them for TP Notify in your browser's site settings, then click Turn On Notifications on the Setup tab.");
  let sub = null, note = "";
  try { sub = await currentSub(); } catch {}
  add(!!sub, `This ${what} can receive alerts`, `${phone ? "Tap" : "Click"} Turn On Notifications on the Setup tab.`);
  try {
    const p = (await api(`profiles?id=eq.${session.user.id}&select=*`))[0];
    add(p && p.status === "approved", "Account approved", "Ask the admin to approve you.");
    if (p && p.quiet_start && p.quiet_end) add(!inQuiet(p.quiet_start, p.quiet_end), "Outside your quiet hours", "Alerts sent during quiet hours are skipped. Change them in Settings.");
    add(p && !p.paused, "Alerts not paused", "Ask the admin to resume your alerts.");
    add(p && p.alert_types.length > 0, "At least one alert type is on", "Turn one on in Settings, under Your Alerts.");
    if (sub) {
      const d = (await api(`subscriptions?endpoint=eq.${encodeURIComponent(sub.endpoint)}&select=active,last_ok_at`))[0];
      add(d && d.active, `This ${what} is linked to your account`, `${phone ? "Tap" : "Click"} Turn On Notifications on the Setup tab to link it again.`);
      if (!(d && d.active)) { store.set("tp-linked", null); checkSetupTab(); }   // brings the Setup tab back to fix it
      note = d && d.last_ok_at ? `The last alert reached this ${what} ${ago(d.last_ok_at)}.` : `No alert has reached this ${what} yet.`;
    }
    const w = (await api("watcher_status?select=last_check_at"))[0];
    add(w && w.last_check_at && Date.now() - new Date(w.last_check_at) < 5 * 60e3, "Watcher is running",
      "The watcher isn't checking FIXR right now. Alerts start again as soon as it's back.");
  } catch (e) { add(false, "Couldn't reach the server", e.message); }
  $("diag").innerHTML = rows.map((r) => `<li class="${r.ok ? "done" : "bad"}"><span class="mark">${r.ok ? "\u2713" : "!"}</span>
    <span>${esc(r.label)}${r.ok ? "" : `<span class="fix">${esc(r.fix)}</span>`}</span></li>`).join("");
  $("diag-note").textContent = note;
}
$("diagnose").addEventListener("click", runCheck);
$("diag-again").onclick = runCheck;

// ---- Pages opened from a row (data-page), with Back (data-back) and a swipe from the left edge, like iPhone apps.
// The tab they came from stays lit; any tab button leaves them. ----
document.getElementById("to-top").onclick = () => document.querySelector("main").scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
const scrollMemo = {};   // where each page was scrolled to when a sub-page opened over it
function showScreen(id) {
  const main = document.querySelector("main"), from = document.querySelector(".screen.active");
  const back = from?.dataset.back === id;   // leaving a sub-page for the page it came from
  if (from && !back) scrollMemo[from.id] = main.scrollTop;
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
  main.scrollTop = back ? scrollMemo[id] || 0 : 0;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-page], button.back[data-back]");
  if (b) showScreen(b.dataset.page || b.dataset.back);
});
let edge = null;   // a swipe that started at the left edge of a page
const mainEl = document.querySelector("main");
mainEl.addEventListener("touchstart", (e) => {
  const page = document.querySelector(".screen.sub.active");
  edge = page && e.touches.length === 1 && e.touches[0].clientX < 30 ? { page, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, on: false } : null;
}, { passive: true });
mainEl.addEventListener("touchmove", (e) => {
  if (!edge) return;
  const dx = e.touches[0].clientX - edge.x, dy = e.touches[0].clientY - edge.y;
  if (!edge.on) {
    if (Math.abs(dy) > 10 && Math.abs(dy) > dx) { edge = null; return; }   // scrolling, not swiping
    if (dx < 10) return;
    edge.on = true; edge.page.style.transition = "none";
  }
  edge.dx = Math.max(0, dx);
  edge.page.style.transform = `translateX(${edge.dx}px)`;
  edge.page.style.opacity = String(1 - edge.dx / innerWidth / 2);
}, { passive: true });
const edgeEnd = () => {
  if (!edge) return;
  const { page, dx, on } = edge;
  edge = null;
  if (!on) return;
  const back = dx > innerWidth / 3;
  page.style.transition = "transform .2s ease-out, opacity .2s ease-out";
  page.style.transform = back ? `translateX(${innerWidth}px)` : "";
  page.style.opacity = back ? "0" : "";
  setTimeout(() => { page.style.transition = page.style.transform = page.style.opacity = ""; if (back) showScreen(page.dataset.back); }, 200);
};
mainEl.addEventListener("touchend", edgeEnd);
mainEl.addEventListener("touchcancel", edgeEnd);

// ---- Theme (Auto / Light / Dark; default Auto, because the iPhone status bar always follows the phone) ----
function savedMode() { try { return localStorage.getItem("tp-theme") || "auto"; } catch { return "auto"; } }
function applyTheme(mode) {
  const dark = mode === "dark" || (mode === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#0c0916" : "#f6f3fb";
  document.querySelectorAll("#theme button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
}
document.querySelectorAll("#theme button").forEach((b) => {
  b.onclick = () => {
    try { localStorage.setItem("tp-theme", b.dataset.mode); } catch {}
    applyTheme(b.dataset.mode);
  };
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(savedMode()));
applyTheme(savedMode());

// ---- Accounts (Supabase; the publishable key is public by design, the database rules do the locking) ----
const SB_URL = "https://ddeapflekaecxqetayil.supabase.co";
const SB_KEY = "sb_publishable_3Y_Na0OOoVnveCA6iBgwtg_3xnII6fu";
const SITE_URL = "https://lowballing-coding.github.io/tp-notify-site/";   // the website: invite links send friends to its sign-up
let session = null, profile = null, signUpMode = false, codeMode = false, codeSent = false;

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
async function call(url, opts) {
  let r;
  try { r = await fetch(url, opts); } catch { const e = new Error("No connection. Check your internet and try again."); e.network = true; throw e; }
  const j = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) {
    const raw = (j && (j.msg || j.error_description || j.message)) || "";
    const text = friendlyError(r.status, raw);
    const e = new Error(text.charAt(0).toUpperCase() + text.slice(1));
    e.status = r.status; e.raw = raw; throw e;
  }
  return j;
}
// Sign-in messages from Supabase are readable; database errors are not, so those become plain English.
function friendlyError(status, raw) {
  if (raw && !/violates|constraint|PGRST|JWT|relation|column|syntax|uuid|row-level|Not allowed/i.test(raw)) return raw;
  if (status === 401 || status === 403 || /JWT|row-level|Not allowed/i.test(raw || "")) return "You're not allowed to do that, or you've been signed out. Try signing in again.";
  if (status === 429) return "Too many tries in a row. Wait a minute, then try again.";
  if (status >= 500) return "Our server is having a problem. Please try again in a minute.";
  return "Something went wrong. Please try again, or email tpnotifyupdates@gmail.com if it keeps happening.";
}
const authCall = (path, body) => call(`${SB_URL}/auth/v1/${path}`, {
  method: "POST", headers: { apikey: SB_KEY, "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const toSession = (j) => ({
  access_token: j.access_token, refresh_token: j.refresh_token,
  expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600), user: { id: j.user.id, email: j.user.email },
});
async function token() {
  if (!session) return null;
  if (session.expires_at - 60 < Date.now() / 1000) {
    try {
      session = toSession(await authCall("token?grant_type=refresh_token", { refresh_token: session.refresh_token }));
      store.set("tp-session", session);
    } catch (e) {
      if (!e.network) { session = null; store.set("tp-session", null); return null; }
    }
  }
  return session && session.access_token;
}
async function api(path, opts = {}) {
  const t = await token();
  if (!t) throw Object.assign(new Error("Signed out."), { status: 401 });
  return call(`${SB_URL}/rest/v1/${path}`, {
    ...opts, headers: { apikey: SB_KEY, Authorization: `Bearer ${t}`, "Content-Type": "application/json", ...(opts.headers || {}) },
  });
}

// ---- Payments (Stripe) ----
// PUBLIC links only (the same ones as the website's config.js). The Stripe secret key lives only in Supabase.
// Empty = not set up yet; the buttons say so instead of breaking.
// Made by the stripe-setup function (same links as the website's config.js). LIVE links (8 Nov 2026).
// Passes are one payment and never renew; the webhook sets paid_until to the pass's last day.
const PAY_TERM = "https://buy.stripe.com/8x2cN4fWz0Zn25j6FT6wE01";      // Term Pass, £11.99 once, until 26 March 2027
const PAY_YEAR = "https://buy.stripe.com/14AeVcbGjazXaBP7JX6wE02";      // Year Pass, £24.99 once, until 11 June 2027
const PAY_MONTHLY = "https://buy.stripe.com/14A4gycKngYldO1d4h6wE00";   // £4.99 a month
const PROMO_MONTHLY = "FIRSTMONTH";        // makes the first month £3.99 (new customers only)
const PROMO_TERM = "EARLYSPRING", PROMO_TERM_UNTIL = Date.parse("2026-12-11T23:59:59Z");   // early-bird Term Pass £9.99; a real deadline Stripe enforces
const earlyBird = () => Date.now() < PROMO_TERM_UNTIL;
const termPrice = () => (earlyBird() ? "£9.99" : "£11.99");
const PLAN_NAMES = { monthly: "Monthly", quarterly: "3 Months", term: "Term Pass", year: "Year Pass" };
const isPass = (p) => p && (p.plan === "term" || p.plan === "year") && !p.stripe_subscription_id;
const shortDate = (iso) => (iso ? new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" }) : "");
// A payment link tied to one account, so the Stripe webhook knows exactly who paid. intro = apply the first-month offer.
function payLink(plan, who, intro) {
  const base = { term: PAY_TERM, quarterly: PAY_TERM, year: PAY_YEAR, monthly: PAY_MONTHLY }[plan];
  if (!base) return "";
  const q = new URLSearchParams({ client_reference_id: who.id, locked_prefilled_email: who.email });
  if (intro && plan === "monthly" && PROMO_MONTHLY) q.set("prefilled_promo_code", PROMO_MONTHLY);
  if (plan !== "monthly" && plan !== "year" && earlyBird()) q.set("prefilled_promo_code", PROMO_TERM);
  return `${base}${base.includes("?") ? "&" : "?"}${q}`;
}
// [pill class, label, detail] for someone's payment state. Colours only mean status and always come with words.
function accessText(p) {
  return {
    paid: ["on", "Paid", p.paid_until ? `${PLAN_NAMES[p.plan] || "Paid"}, ${isPass(p) ? "until" : "renews"} ${shortDate(p.paid_until)}` : ""],
    comped: ["", "Exempt", !p.comped_until ? "" : new Date(p.comped_until) > new Date() ? `Free until ${shortDate(p.comped_until)}` : "Free period ended"],
    free: ["", "Free Month", p.comped_until ? `Ends ${shortDate(p.comped_until)}. After the first, on-sale alerts come 30 minutes late.` : "After the first, on-sale alerts come 30 minutes late."],
    lapsed: ["problem", "Lapsed", "Alerts stopped"],
    none: ["", "Not Paid", ""],
  }[p.access || "none"] || ["", String(p.access), ""];
}
// Stripe's billing page for this person's own subscription (cancel, change card, invoices), via the billing-portal function.
async function openBilling() {
  const w = window.open("", "_blank");   // opened now, while the tap still counts, or Safari blocks it
  try {
    const r = await fetch(`${SB_URL}/functions/v1/billing-portal`, { method: "POST",
      headers: { apikey: SB_KEY, Authorization: `Bearer ${await token()}` } });
    const j = await r.json();
    if (!j.url) throw new Error(j.error || "no link");
    if (w) w.location = j.url; else location.href = j.url;
  } catch (e) {
    if (w) w.close();
    alert("Couldn't open your billing page. Try again, or email tpnotifyupdates@gmail.com.");
  }
}
$("manage-sub").onclick = $("delete-billing").onclick = openBilling;
$("ended-billing").onclick = openBilling;
// How long the admin can make someone Exempt (free). null = indefinitely.
const FREE_PERIODS = [["1 Week", { days: 7 }], ["2 Weeks", { days: 14 }], ["1 Month", { months: 1 }], ["2 Months", { months: 2 }],
  ["3 Months", { months: 3 }], ["Indefinitely", null]];
function freeUntil(period) {
  if (!period) return null;
  const d = new Date();
  if (period.days) d.setDate(d.getDate() + period.days); else d.setMonth(d.getMonth() + period.months);
  return d.toISOString();
}
const neverPaid = () => !profile.stripe_customer_id;   // the first-month offer is for new customers only
// Opens the right payment page for the signed-in person, or says payments aren't set up yet.
function payNow(plan, msgEl) {
  const link = payLink(plan, { id: session.user.id, email: session.user.email }, neverPaid());
  if (link) { window.open(link, "_blank", "noopener"); return; }
  msgEl.className = "msg error"; msgEl.textContent = "Paying isn't set up yet. Email tpnotifyupdates@gmail.com.";
}
$("ended-renew").onclick = () => payNow(profile.plan === "monthly" && profile.stripe_subscription_id ? "monthly" : "term", $("ended-msg"));
$("ended-year").onclick = () => payNow("year", $("ended-msg"));
$("upgrade-term").onclick = () => payNow("term", $("upgrade-msg"));
$("upgrade-year").onclick = () => payNow("year", $("upgrade-msg"));
$("upgrade-monthly").onclick = () => payNow("monthly", $("upgrade-msg"));

// ---- Selling moments: one small window, shown at most once per moment ----
// Every number in it is real: the event's own sell-out time, the person's own free-month end date.
function sell({ kicker, title, text, go, plan, alt, altPlan, onAlt }) {
  const d = $("sell");
  $("sell-kicker").textContent = kicker; $("sell-title").textContent = title; $("sell-text").textContent = text;
  $("sell-go").textContent = go; $("sell-go").onclick = () => { d.close(); if (plan) payNow(plan, $("sell-msg")); };
  $("sell-alt").hidden = !alt; $("sell-alt").textContent = alt || "";
  $("sell-alt").onclick = () => { d.close(); if (onAlt) onAlt(); else payNow(altPlan, $("sell-msg")); };
  $("sell-msg").textContent = "";
  if (!d.open) d.showModal();
}
$("sell-close").onclick = () => $("sell").close();
const today = () => new Date().toISOString().slice(0, 10);
async function sellingMoment() {
  const acc = profile && profile.access, was = store.get("tp-last-access");
  store.set("tp-last-access", acc);
  if (acc === "paid" && was && was !== "paid") {   // they've just paid: end on a high, and the best time to ask for a friend
    return sell({ kicker: "You're in", title: `${PLAN_NAMES[profile.plan] || "Instant alerts"} is on`,
      text: `Every alert now reaches you the moment tickets go on sale${profile.paid_until && isPass(profile) ? `, until ${shortDate(profile.paid_until)}` : ""}. Going out with friends? Send them your invite so the whole group hears first.`,
      go: "Done", plan: null, alt: "Invite Friends", onAlt: () => $("invite-open").click() });
  }
  if (acc !== "free") return;
  // 1. A night sold out before their late free alert was due: the moment the 30-minute delay really costs something.
  try {
    const [m] = await api(`alert_log?select=id,event_name,url&type=eq.too_late&user_ids=cs.{${session.user.id}}&order=id.desc&limit=1`);
    if (m && m.id > (store.get("tp-missed-seen") || 0)) {
      store.set("tp-missed-seen", m.id);
      const [e] = m.url ? await api(`event_status?select=on_sale_at,sold_out_at,first_sold_out_at&url=eq.${encodeURIComponent(m.url)}`) : [];
      const mins = soldMins(e);
      return sell({ kicker: "Sold out first", title: mins > 0 && mins < 30 ? `Gone in ${Math.max(1, Math.ceil(mins))} ${Math.ceil(mins) <= 1 ? "minute" : "minutes"}` : "This one sold out first",
        text: `${m.event_name || "A Timepiece night"} sold out before your free alert was due, 30 minutes after it went on sale. Pass members got that alert the moment tickets went on sale.`,
        go: `Get the Term Pass: ${termPrice()}`, plan: "term", alt: "Year Pass: £24.99", altPlan: "year" });
    }
  } catch (e) { /* offline: try next time */ }
  // 2. The free month is nearly over: keep what they already have.
  const days = profile.comped_until ? Math.ceil((Date.parse(profile.comped_until) - Date.now()) / 864e5) : 99;
  if (days <= 3 && store.get("tp-ending-nudge") !== today()) {
    store.set("tp-ending-nudge", today());
    sell({ kicker: "Free month ending", title: "Keep your alerts",
      text: `Your free month ends ${days <= 1 ? "within a day" : `in ${days} days`}, on ${shortDate(profile.comped_until)}. After that, alerts stop. A Term Pass keeps every alert coming, instantly, until 26 March. One payment, nothing to cancel.`,
      go: `Get the Term Pass: ${termPrice()}`, plan: "term", alt: "Year Pass: £24.99", altPlan: "year" });
  }
}

// ---- Which screen to show ----
const hideSplash = () => $("splash").classList.add("gone");
setTimeout(hideSplash, 4000);   // never leave the launch screen up if the network is slow
function showGate(id) {
  hideSplash();
  $("install-arrow").hidden = true;
  $("tabs").hidden = true; document.body.classList.remove("app");
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
}
function showApp() {
  hideSplash();
  if (store.get("tp-got-pending") === null) store.set("tp-got-pending", store.get("tp-got") || {});   // answers from before v62 lived only on the phone
  sendGot();
  $("invite-page").append($("invite-box"));   // back on its page, if the ended screen borrowed it
  $("tabs").hidden = false; document.body.classList.add("app");   // computers show the tabs as a sidebar
  $("admin-tab").hidden = !(profile && profile.role === "admin");
  $("acct-email").textContent = session ? session.user.email : "";
  const acc = profile && profile.access;
  $("plan-row").hidden = !acc || acc === "none";
  $("acct-plan").textContent = acc === "paid" ? accessText(profile)[2] || "Paid"
    : acc === "comped" ? accessText(profile)[2] || "Free (Exempt)" : acc === "free" ? `Free Month. ${accessText(profile)[2]}`
    : acc === "lapsed" ? "Ended" : "";
  // Free-month users see what they're missing, and how to get instant alerts.
  $("upgrade-card").hidden = acc !== "free";
  if (acc === "free") {
    const days = profile.comped_until ? Math.ceil((Date.parse(profile.comped_until) - Date.now()) / 864e5) : 99;
    $("upgrade-text").textContent = (days <= 3
      ? `Your free month ends ${days <= 1 ? "within a day" : `in ${days} days`} (${shortDate(profile.comped_until)}). After that, alerts stop until you choose a pass. `
      : `Free month${profile.comped_until ? ` until ${shortDate(profile.comped_until)}` : ""}: `)
      + "Your first Tickets on Sale alert comes instantly; after that they reach you 30 minutes late. Pass members get every one the moment tickets go on sale.";
    $("upgrade-term").textContent = `Get the Term Pass: ${termPrice()}`;
    // Nights that sold out before this person's late alert was due (the watcher sends a short note instead of the alert).
    const base = $("upgrade-text").textContent;
    api(`alert_log?select=id&type=eq.too_late&user_ids=cs.{${session.user.id}}`).then((rows) => {
      if (rows.length && profile && profile.access === "free") $("upgrade-text").textContent = `${base} Since you joined, ${rows.length} ${rows.length === 1 ? "night" : "nights"} sold out before your free alert arrived.`;
    }, () => {});
  }
  $("manage-sub").hidden = !(profile && profile.stripe_subscription_id);   // passes have nothing to manage or cancel
  fillDelete();
  $("my-name").value = (profile && profile.display_name) || "";
  if (!store.get("tp-since")) store.set("tp-since", Date.now());   // only alerts after this phone first signed in can count as missed
  fillQuiet();
  fillMyAlerts();
  fillInvite();
  document.querySelector('#tabs [data-tab="setup"]').hidden = store.get("tp-setup-done") === true;   // last known, checked again just below
  syncSubscription().then(checkSetupTab);
  renderWatcher();
  let tab = document.querySelector("#tabs button.active");
  const wanted = new URLSearchParams(location.search).get("tab");   // a notification can open straight on the Admin tab
  if (wanted) { history.replaceState(null, "", location.pathname); tab = document.querySelector(`#tabs [data-tab="${wanted === "admin" ? "admin" : "alerts"}"]`); }
  if (!tab || tab.hidden) tab = document.querySelector('#tabs [data-tab="alerts"]');
  tab.click();
  sellingMoment();
}
async function loadProfile() {
  try {
    const rows = await api(`profiles?id=eq.${session.user.id}&select=*`);
    profile = rows[0] || { status: "removed" };
    store.set("tp-profile", profile);
  } catch (e) {
    if (e.status === 401) return signedOut();
    profile = store.get("tp-profile");   // offline: use what we last knew
    if (!profile) { showGate("gate-auth"); $("auth-msg").textContent = e.message; $("auth-msg").className = "msg error"; return; }
  }
  if (profile.status === "approved" && profile.access === "lapsed") {   // their subscription ended: alerts are off until they renew
    const sub = !!profile.stripe_subscription_id, pass = isPass(profile);
    $("ended-billing").hidden = !sub;
    $("ended-title").textContent = sub ? "Subscription Ended" : pass ? `Your ${PLAN_NAMES[profile.plan]} Has Ended` : "Keep Your Alerts";
    $("ended-text").textContent = sub ? "Your subscription has ended or a payment didn't go through, so alerts are paused. Renew to start them again."
      : `${pass ? "Your pass has run its course" : "Your free month has ended"}, so alerts have stopped. A Term Pass brings back every alert, the moment tickets go on sale, until 26 March. One payment, nothing to cancel.`;
    $("ended-renew").textContent = sub ? "Renew" : `Get the Term Pass: ${termPrice()}`;
    $("ended-year").hidden = sub;
    $("ended-msg").before($("invite-box")); fillInvite();   // inviting a friend brings back a free week
    showGate("gate-ended");
  } else if (profile.status === "approved") { const g = notifyGate(); if (g) showNotifyGate(g); else showApp(); }
  else showGate({ pending: "gate-pending", blocked: "gate-blocked" }[profile.status] || "gate-removed");
}
// ---- Delete My Account (UK GDPR right to erasure; the delete_my_account database function does the deleting) ----
function fillDelete() {
  const p = profile || {}, admin = p.role === "admin", monthly = !!p.stripe_subscription_id && p.access === "paid";
  $("delete-note").hidden = !(admin || monthly || isPass(p) && p.access === "paid");
  $("delete-note").textContent = admin ? "The owner account can't be deleted from the app."
    : monthly ? "You have a monthly subscription. Cancel it first in Manage Subscription, so you aren't charged again. Then come back here."
    : `Your ${PLAN_NAMES[p.plan]} stops when you delete your account. If you'd like to ask about a refund, email tpnotifyupdates@gmail.com before deleting, so we can find your payment.`;
  $("delete-go").hidden = admin || monthly;
  $("delete-billing").hidden = !monthly;
  $("delete-go").parentElement.hidden = admin;
  $("delete-msg").textContent = "";
}
$("delete-go").onclick = async () => {
  if (!confirm("Delete your TP Notify account? This can't be undone.")) return;
  const b = $("delete-go"); b.disabled = true; $("delete-msg").textContent = "";
  try {
    await api("rpc/delete_my_account", { method: "POST", body: "{}" });
  } catch (e) {
    b.disabled = false;
    $("delete-msg").textContent = /subscription|owner/i.test(e.message) ? e.message : "Couldn't delete your account. Check your connection and try again, or email tpnotifyupdates@gmail.com.";
    return;
  }
  try { const sub = await currentSub(); if (sub) await sub.unsubscribe(); } catch {}
  try { await clearAlerts(); } catch {}
  try { navigator.clearAppBadge && navigator.clearAppBadge(); } catch {}
  signedOut(); localStorage.clear();
  b.disabled = false;
  $("auth-msg").className = "msg"; $("auth-msg").textContent = "Your account has been deleted.";
};
function signedOut() {
  flushSaves();
  ["name-msg", "alerts-msg", "quiet-msg"].forEach((id) => { $(id).textContent = ""; });
  session = null; profile = null;
  store.set("tp-session", null); store.set("tp-profile", null);
  showGate("gate-auth");
}

// ---- Sign in / create account ----
// Spam check: Cloudflare Turnstile SITE key (public; the secret lives only in Supabase's CAPTCHA setting). Empty = off.
// Must match turnstileSiteKey in the website's config.js. Ship this before switching CAPTCHA on in Supabase.
const TURNSTILE_SITE_KEY = "0x4AAAAAAFOxe4Sm4jFD1ucJ";
let captchaToken = null, captchaWidget = null;
window.tpTurnstileReady = () => {
  captchaWidget = window.turnstile.render("#auth-captcha", {
    sitekey: TURNSTILE_SITE_KEY, theme: "auto",
    callback: (t) => { captchaToken = t; }, "expired-callback": () => { captchaToken = null; }, "error-callback": () => { captchaToken = null; },
  });
};
if (TURNSTILE_SITE_KEY) {
  const s = document.createElement("script");
  s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=tpTurnstileReady"; s.async = true;
  document.head.appendChild(s);
}
const resetCaptcha = () => { captchaToken = null; if (captchaWidget !== null && window.turnstile) window.turnstile.reset(captchaWidget); };

// Password strength, 0 Too Short .. 4 Very Strong. Same rules as the website's sign-up page.
const STRENGTH = ["Too Short", "Weak", "Okay", "Strong", "Very Strong"];
function strength(pw) {
  if (pw.length < 8) return 0;
  if (/^(password|qwerty|letmein|welcome|iloveyou|12345678|abc123|11111111)/i.test(pw) || /(.)\1{3,}/.test(pw) || /^\d+$/.test(pw)) return 1;
  return Math.min(4, 1 + (pw.length >= 12) + (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) + (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)));
}
$("auth-pass").addEventListener("input", () => {
  if (!signUpMode) return;
  const pw = $("auth-pass").value, s = strength(pw);
  $("auth-meter").className = "meter" + (pw ? ` s${s}` : "");
  $("auth-hint").textContent = pw ? `Password strength: ${STRENGTH[s]}.` : "At least 8 characters. Your first month is free.";
});

function setMode(signUp) {
  signUpMode = signUp;
  $("auth-title").textContent = signUp ? "Create Your Account" : "Sign In to TP Notify";
  $("auth-submit").textContent = signUp ? "Create Account" : "Sign In";
  $("auth-toggle").textContent = signUp ? "I Already Have an Account" : "Create an Account";
  $("auth-signup-extra").hidden = !signUp;
  $("auth-name-field").hidden = !signUp; $("auth-name").required = signUp;   // the name is only asked for at sign-up
  document.querySelectorAll("#auth-form .field-error").forEach((e) => { e.textContent = ""; });
  document.querySelectorAll("#auth-form [aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid"));
  $("auth-pass").autocomplete = signUp ? "new-password" : "current-password";
  $("auth-msg").textContent = "";
  setCodeMode(false);
  $("auth-code-toggle").hidden = signUp;   // codes are for signing in; new accounts still choose a password
}
$("auth-toggle").onclick = () => setMode(!signUpMode);
// Sign in with a code emailed by Supabase instead of a password (also the way back in after a forgotten password).
function setCodeMode(on) {
  codeMode = on; codeSent = false;
  $("auth-pass-field").hidden = on; $("auth-pass").required = !on;
  $("auth-code-field").hidden = true; $("auth-code").value = "";
  $("auth-submit").textContent = on ? "Email Me a Code" : signUpMode ? "Create Account" : "Sign In";
  $("auth-code-toggle").textContent = on ? "Use My Password Instead" : "Email Me a Code Instead";
  $("auth-msg").textContent = "";
}
$("auth-code-toggle").onclick = () => setCodeMode(!codeMode);
async function codeSubmit(email, msg, btn) {
  const code = $("auth-code").value.replace(/\s/g, "");
  if (codeSent && code) {   // an empty code box asks for a new code instead
    if (!/^\d{6,10}$/.test(code)) return fieldError($("auth-code"), "Enter the code from the email.");
    btn.disabled = true; btn.textContent = "Signing In...";
    const j = await authCall("verify", { type: "email", email, token: code });
    session = toSession(j); store.set("tp-session", session);
    setCodeMode(false);   // back to the normal form, so signing out later doesn't reuse this code
    await loadProfile();
    return;
  }
  if (TURNSTILE_SITE_KEY && !captchaToken) throw new Error("Please complete the check above the button.");
  btn.disabled = true; btn.textContent = "Sending...";
  const body = { email, create_user: false };   // only existing accounts; new people sign up with a password
  if (captchaToken) body.gotrue_meta_security = { captcha_token: captchaToken };
  await authCall("otp", body);
  codeSent = true;
  $("auth-code-field").hidden = false; $("auth-code").value = ""; $("auth-code").focus();
  msg.className = "msg"; msg.textContent = `We've emailed a code to ${email}. Enter it above.`;
}
// An error goes right under the field it's about, is announced to screen readers, and that field gets focus.
function fieldError(input, text) {
  let e = $(`${input.id}-error`);
  if (!e) { e = document.createElement("p"); e.id = `${input.id}-error`; e.className = "field-error"; e.setAttribute("role", "alert"); input.after(e); }
  e.textContent = text;
  input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", e.id);
  input.focus();
}
$("auth-form").addEventListener("input", (ev) => {
  const e = $(`${ev.target.id}-error`);
  if (e) e.textContent = "";
  ev.target.removeAttribute("aria-invalid");
});
$("auth-form").onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $("auth-msg"), btn = $("auth-submit");
  const fail = (text) => { msg.className = "msg error"; msg.textContent = text; };
  msg.className = "msg"; msg.textContent = "";
  if (codeMode) {
    const email = $("auth-email").value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fieldError($("auth-email"), "Please enter a valid email address, like name@example.com.");
    const verifying = codeSent && !!$("auth-code").value.trim();
    try { await codeSubmit(email, msg, btn); }
    catch (e) {
      const raw = e.raw || "";   // Supabase's own words (friendlyError rewrites "not allowed" messages)
      fail(/captcha/i.test(raw) ? "The spam check failed. Please try it again."
        : /signups not allowed/i.test(raw) ? "No account uses that email. Create an account first."
        : verifying && /expired|invalid/i.test(raw) ? "That code is wrong or has expired. Check it and try again, or clear the box and tap Sign In for a new code."
        : e.message);
    }
    btn.disabled = false; btn.textContent = codeMode && !codeSent ? "Email Me a Code" : "Sign In";
    resetCaptcha();
    return;
  }
  if (signUpMode && !$("auth-name").value.trim()) return fieldError($("auth-name"), "Please enter your name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test($("auth-email").value.trim())) return fieldError($("auth-email"), "Please enter a valid email address, like name@example.com.");
  if (!$("auth-pass").value) return fieldError($("auth-pass"), "Please enter your password.");
  if (signUpMode && strength($("auth-pass").value) < 2) return fieldError($("auth-pass"), "Please choose a stronger password: at least 8 characters, and not a common one.");
  if (signUpMode && $("auth-pass").value !== $("auth-confirm").value) return fieldError($("auth-confirm"), "The two passwords don't match.");
  if (TURNSTILE_SITE_KEY && !captchaToken) return fail("Please complete the check above the button.");
  btn.disabled = true; btn.textContent = signUpMode ? "Creating Your Account..." : "Signing In...";
  try {
    const body = { email: $("auth-email").value.trim(), password: $("auth-pass").value };
    if (captchaToken) body.gotrue_meta_security = { captcha_token: captchaToken };
    const name = $("auth-name").value.trim();
    const ref = store.get("tp-ref");   // a friend's invite code, saved by the website (same web address) from an invite link
    if (signUpMode) body.data = /^[0-9A-F]{6}$/.test(ref || "") ? { name, ref } : { name };
    const j = await authCall(signUpMode ? "signup" : "token?grant_type=password", body);
    if (signUpMode) store.set("tp-ref", null);   // the invite is used up
    if (!j.access_token) throw new Error("Account created, but sign-in didn't finish. Try signing in.");
    session = toSession(j); store.set("tp-session", session);
    if (signUpMode && name) { try { await patchProfile(session.user.id, { display_name: name }); } catch { /* the name can be added later in Settings */ } }
    $("auth-pass").value = ""; $("auth-confirm").value = "";
    await loadProfile();
  } catch (e) {
    if (/already registered/i.test(e.message)) fieldError($("auth-email"), "That email already has an account. Sign in instead.");
    else fail(/invalid login/i.test(e.message) ? "Email or password is wrong."
      : /captcha/i.test(e.message) ? "The spam check failed. Please try it again."
      : e.message);
  }
  btn.disabled = false; btn.textContent = signUpMode ? "Create Account" : "Sign In";
  resetCaptcha();   // a check can only be used once
};
document.querySelectorAll(".signout").forEach((b) => { b.onclick = signedOut; });
$("pending-check").onclick = loadProfile;

// ---- Watcher health (everyone sees a one-line version; admin sees it on the Admin tab too) ----
function ago(iso) {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  const n = (v, unit) => `${v} ${unit}${v === 1 ? "" : "s"} ago`;
  if (s < 86400) return n(Math.round(s / 3600), "hour");
  return n(Math.round(s / 86400), "day");
}
// Everyone sees a live line on Alerts ("Live: checked 40 seconds ago"). When the watcher is down, it says when it last
// worked, in this phone's own time zone; the admin also gets that as a card on the Admin tab.
// The age is the server's (last successful check), so a failed check or a wrong clock on this phone can't skew it.
let watcherAt = null;
async function renderWatcher() {
  try {
    const r = await api("rpc/public_status", { method: "POST", body: "{}" });
    watcherAt = r && r.checked_secs_ago != null ? new Date(Date.now() - r.checked_secs_ago * 1000) : null;
  } catch { if (!watcherAt) return; /* offline before the first answer: show nothing */ }
  drawWatcher();
}
function drawWatcher() {
  const when = watcherAt, bad = !when || Date.now() - when > 5 * 60e3;
  let text = "The watcher hasn't checked in yet.";
  if (when && bad) {
    const time = when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
    text = `Last checked at ${time}${when.toDateString() === new Date().toDateString() ? "" : ` on ${when.toLocaleDateString([], { day: "numeric", month: "short" })}`}`;
  } else if (when) {
    const s = Math.max(0, Math.round((Date.now() - when) / 1000));
    text = `Live: checked ${s < 10 ? "just now" : s < 60 ? `${s} seconds ago` : s < 120 ? "1 minute ago" : `${Math.floor(s / 60)} minutes ago`}`;
  }
  ["watcher-line", "side-watcher"].forEach((id) => { const line = $(id); line.hidden = false; line.className = `health ${bad ? "problem" : "live"}`; line.textContent = text; });
  const admin = $("watcher-admin");
  admin.className = `health ${bad ? "problem" : "live"}`; admin.textContent = when && !bad ? text.replace(/^Live: c/, "C") : text;
}
// Keep the live line ticking while the app is open: ask the server every 10 seconds (the watcher's daytime pace),
// and refresh the Events tab every 30.
let watcherTick = 0;
setInterval(() => {
  if (document.hidden || !session || !profile || $("tabs").hidden) return;
  renderWatcher();
  if (++watcherTick % 3 === 0 && $("events").classList.contains("active")) renderEvents();
}, 10e3);

// ---- Admin (the database refuses anyone who isn't the admin) ----
const TYPE_NAMES = { on_sale: "Tickets on Sale", on_sale_soon: "On Sale Soon", check: "Check Manually" };
let people = [], sheetPerson = null, sheetMode = "menu";
const DOTS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';

function personRow(p) {
  const me = p.id === session.user.id;
  const name = p.nickname || p.display_name || p.email;   // your nickname wins, then the name they gave, then their email
  const initials = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
  const [, accLabel, accDetail] = accessText(p);
  const flag = { pending: ["check", "Waiting"], blocked: ["problem", "Blocked"] }[p.status] || (p.paused ? ["", "Paused"] : null);
  const line = [accLabel, accDetail.split(". ")[0].replace(/\.$/, ""), p.active_devices === 1 ? "1 device" : `${p.active_devices} devices`].filter(Boolean)
    .map((t, i, all) => `<span>${esc(t)}${i < all.length - 1 ? " ·" : ""}</span>`).join(" ");   // wraps only after a dot
  return `<div class="person ${esc(p.status)}" data-menu="${esc(p.id)}">
    <div class="avatar" aria-hidden="true">${esc(initials)}</div>
    <div class="pmain">
      <div class="who">${esc(name)}${me ? " (You)" : ""}${flag ? ` <span class="pill ${flag[0]}">${flag[1]}</span>` : ""}</div>
      <div class="meta">${line}</div>
    </div>
    <button class="dots secondary" data-menu="${esc(p.id)}" aria-label="Actions for ${esc(name)}">${DOTS}</button>
    ${p.status === "pending" ? `<div class="row-actions"><button data-act="approve-pick" data-id="${esc(p.id)}">Approve</button>
      <button class="secondary" data-act="paylink" data-id="${esc(p.id)}">Payment Link</button></div>` : ""}
  </div>`;
}
async function renderLog() {
  try {
    const hidden = store.get("tp-log-dismissed") || [];   // rows the admin swiped away on this device
    const rows = (await api("alert_log?select=id,created_at,type,event_name,recipients&order=created_at.desc&limit=20")).filter((r) => !hidden.includes(String(r.id))).slice(0, 8);
    $("log-count").textContent = rows.length ? `Last ${rows.length}` : "";
    $("alert-log").innerHTML = rows.map((r) => `<div class="swipe" data-id="${esc(r.id)}"><button class="del" type="button" aria-label="Delete this row">Delete</button>
      <div class="alert logrow"><div>${esc(r.event_name || LABELS[r.type] || r.type)}</div>
      <div class="meta">${esc(LABELS[r.type] || r.type)} · ${esc(r.recipients)} ${r.recipients === 1 ? "device" : "devices"} · ${esc(ago(r.created_at))}</div></div></div>`).join("")
      || '<p class="muted empty">No alerts sent yet.</p>';
  } catch { $("alert-log").innerHTML = ""; $("log-count").textContent = ""; }
}
// People waiting for approval come first; the search box (shown once there are more than 5 people) narrows the list.
let peopleFilter = "all";
function showPeople() {
  const q = $("people-search").value.trim().toLowerCase(), order = { pending: 0, approved: 1, blocked: 2 };
  const list = people.filter((p) => (peopleFilter === "all" || p.status === peopleFilter) && (!q || `${p.nickname} ${p.display_name || ""} ${p.email}`.toLowerCase().includes(q)))
    .sort((a, b) => order[a.status] - order[b.status]);
  flip($("people"), () => { $("people").innerHTML = list.map(personRow).join("") || `<p class="muted empty">${people.length ? "No One Matches." : "No one has signed up yet."}</p>`; });
}
$("people-search").oninput = showPeople;
$("people-filter").onclick = (ev) => {
  const b = ev.target.closest("button[data-filter]");
  if (!b) return;
  peopleFilter = b.dataset.filter;
  document.querySelectorAll("#people-filter button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  showPeople();
};
$("invite").onclick = async () => {
  const link = inviteLink();   // the website with your invite code: it walks them through installing, and credits you
  const text = `Join TP Notify for Timepiece ticket alerts. It pings you the second tickets go on sale.\nFirst month free, no card: ${link}`;
  try { await navigator.clipboard.writeText(text); say("Invite message copied. Paste it into a chat."); }
  catch { say("Couldn't copy. Send them this link: " + link, true); }
};
async function renderAdmin() {
  const msg = $("admin-msg");
  if (!msg.textContent) { msg.className = "msg muted"; msg.textContent = "Loading..."; }
  renderWatcher();
  api("watcher_status?select=telegram,instagram").then((r) => {
    $("telegram-on").checked = !!(r[0] && r[0].telegram);
    $("instagram-on").checked = !!(r[0] && r[0].instagram);
  }).catch(() => {});
  try {
    people = await api("rpc/admin_people", { method: "POST", body: "{}" });
    if (msg.textContent === "Loading...") msg.textContent = "";
    const n = (s) => people.filter((p) => p.status === s).length;
    const labels = { all: ["All", people.length], pending: ["Waiting", n("pending")], approved: ["Approved", n("approved")], blocked: ["Blocked", n("blocked")] };
    document.querySelectorAll("#people-filter button").forEach((b) => {
      b.textContent = `${labels[b.dataset.filter][0]} ${labels[b.dataset.filter][1]}`;
      b.setAttribute("aria-pressed", String(b.dataset.filter === peopleFilter));
    });
    $("people-search").hidden = people.length <= 5;
    showPeople();
  } catch (e) {
    $("people").innerHTML = "";
    msg.className = "msg error"; msg.textContent = e.message;
  }
  renderLog();
  renderStats();
  renderInstagram();
  renderLookouts();
}
// ---- Lookouts (admin only): club nights and "Look out for..." words on other Exeter ticket sites (supabase_step24.sql, lookouts.py) ----
// The words each phrase searches for. Anything not listed searches for the phrase itself; Claude can add more in lookout_settings.
const LK_TERMS = {
  "fight night": ["fight night", "boxing", "white collar", "uwcb", "mma", "fight club"], boxing: ["boxing", "white collar", "uwcb", "fight night"],
  "foam party": ["foam party", "foam"], "silent disco": ["silent disco"], "drum and bass": ["drum and bass", "dnb", "d&b", "jungle"],
  "day party": ["day party", "day rave", "day fever", "daytime"], comedy: ["comedy", "stand-up", "stand up"], "ufc": ["ufc", "mma"],
};
let lk = { muted: [], words: [] }, lkFound = [];
async function renderLookouts() {
  try {
    const [st, found] = await Promise.all([api("lookout_settings?select=lookouts"),
      api(`lookout_found?select=url,name,venue,site,starts,status,matched&starts=gte.${new Date().toISOString().slice(0, 10)}&order=found_at.desc&limit=100`)]);
    lk = { muted: [], words: [], ...(st[0] && st[0].lookouts) };
    lkFound = found;
    drawLookouts();
  } catch (e) { $("lk-found").innerHTML = `<p class="msg error">${esc(e.message)}</p>`; }
}
function drawLookouts() {
  const nights = lkFound.filter((f) => !f.matched);
  const clubs = [...new Set([...nights.map((f) => f.venue), ...lk.muted])].filter(Boolean).sort();
  const count = (v) => { const n = nights.filter((f) => f.venue === v).length; return n ? `${n} coming up` : "Nothing coming up"; };
  flip($("lk-clubs"), () => { $("lk-clubs").innerHTML = clubs.length ? clubs.map((v) => `<label class="rowline" data-k="${esc(v)}"><span class="two"><span>${esc(v)}</span><span class="meta">${count(v)}</span></span><input class="switch" type="checkbox" data-club="${esc(v)}" aria-label="Alerts from ${esc(v)}"${lk.muted.includes(v) ? "" : " checked"}></label>`).join("")
    : '<p class="empty meta">Clubs show up here once the watcher has found their nights.</p>'; });
  flip($("lk-words"), () => { $("lk-words").innerHTML = lk.words.map((w, i) => `<div class="rowline" data-k="${esc(w.say)}"><span class="two"><span>${esc(w.say)}</span><span class="meta">Searches for ${esc((w.terms || [w.say]).join(", "))}</span></span><button class="link" type="button" data-rm="${i}" aria-label="Stop looking out for ${esc(w.say)}">Remove</button></div>`).join(""); });
  const day = (d) => new Date(d + "T12:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const pill = { on: '<span class="pill on">On Sale</span>', soon: '<span class="pill soon">Soon</span>', off: '<span class="pill">Sold Out</span>' };
  $("lk-found").innerHTML = lkFound.filter((f) => f.matched || !lk.muted.includes(f.venue)).slice(0, 8).map((f) => safeUrl(f.url) ? `<a class="rowbtn" href="${esc(f.url)}" target="_blank" rel="noopener" data-k="${esc(f.url)}"><span class="two"><span>${esc(f.name)}</span><span class="meta">${esc([f.starts && day(f.starts), f.venue, f.site].filter(Boolean).join(" · "))}${f.matched ? ` · ${esc(f.matched)}` : ""}</span></span>${pill[f.status] || ""}</a>` : "").join("")
    || '<p class="empty meta">Nothing found yet. New nights show up here and on your lock screen.</p>';
}
async function saveLookouts(next) {
  const was = lk; lk = next; drawLookouts();
  try {
    const r = await api("lookout_settings?id=eq.1&select=lookouts", { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ lookouts: next }) });
    if (!r || !r.length) throw new Error(friendlyError(403, ""));
    $("lk-msg").textContent = "";
  } catch (err) { lk = was; drawLookouts(); $("lk-msg").className = "msg foot error"; $("lk-msg").textContent = err.message; }
}
$("lk-clubs").addEventListener("change", (e) => {
  const v = e.target.dataset.club; if (!v) return;
  saveLookouts({ ...lk, muted: e.target.checked ? lk.muted.filter((m) => m !== v) : [...lk.muted, v] });
});
$("lk-words").addEventListener("click", (e) => {
  const b = e.target.closest("[data-rm]"); if (!b) return;
  saveLookouts({ ...lk, words: lk.words.filter((_, i) => i !== Number(b.dataset.rm)) });
});
$("lk-add").addEventListener("submit", (e) => {
  e.preventDefault();
  const say = $("lk-say").value.trim().replace(/\s+/g, " ");
  if (!say || lk.words.some((w) => w.say.toLowerCase() === say.toLowerCase())) return;
  $("lk-say").value = "";
  saveLookouts({ ...lk, words: [...lk.words, { say, terms: LK_TERMS[say.toLowerCase()] || [say.toLowerCase()] }] });
});
// Admin switches the watcher reads: Telegram copies of every alert (supabase_step16.sql) and sell-out Instagram stories (step19).
for (const col of ["telegram", "instagram"]) $(col + "-on").addEventListener("change", async (e) => {
  const on = e.target.checked;
  try {
    const r = await api(`watcher_status?id=eq.1&select=${col}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ [col]: on }) });
    if (!r || !r.length) throw new Error(friendlyError(403, ""));   // not the admin: the database changed nothing
  } catch (err) { e.target.checked = !on; say(err.message, true); }
});
// ---- Owner's overview: members, money, invites, and how each recent on-sale alert did ----
const PRICES = { monthly: 4.99, quarterly: 11.99 / 3 };   // full price per month (the £3.99 first month isn't counted)
async function renderStats() {
  try {
    const [ps, log] = await Promise.all([
      api("profiles?select=status,access,plan,created_at,referred_by,source"),
      api("alert_log?select=url,event_name,recipients,created_at&type=eq.on_sale&order=created_at.desc&limit=300"),
    ]);
    const live = ps.filter((p) => p.status === "approved"), count = (a) => live.filter((p) => p.access === a).length;
    const paid = live.filter((p) => p.access === "paid"), lapsed = count("lapsed");
    const income = paid.reduce((t, p) => t + (PRICES[p.plan] || PRICES.monthly), 0);
    const cells = [
      [live.length, "Members"], [paid.length, "Paying"], [count("free"), "On a Free Month"], [lapsed, "Lapsed"],
      [ps.filter((p) => Date.now() - Date.parse(p.created_at) < 7 * 864e5).length, "New This Week"],
      [ps.filter((p) => p.referred_by).length, "Joined via a Friend"],
      [`£${income.toFixed(2)}`, "Income a Month"],
      [paid.length + lapsed ? `${Math.round((100 * paid.length) / (paid.length + lapsed))}%` : "–", "Paying Rate"],   // a dash, like an unsold event in the table below
    ];
    $("stats").innerHTML = cells.map(([v, k]) => `<div><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("");
    $("stats-note").textContent = "Income is at full price. Paying Rate is paying members out of everyone whose free time or plan has ended.";
    // Sign-ups and paying members per source (supabase_step20.sql), biggest first; people from before step 20 count as Unknown.
    const src = new Map();
    live.forEach((p) => { const k = p.source || "unknown", e = src.get(k) || [0, 0]; e[0]++; if (p.access === "paid") e[1]++; src.set(k, e); });
    $("stats-sources").innerHTML = '<div class="trow head"><span>Source</span><span>Sign-ups</span><span>Paying</span></div>'
      + [...src].sort((a, b) => b[1][0] - a[1][0]).map(([k, [n, paidN]]) => `<div class="trow"><span>${esc(k)}</span><b>${n}</b><b>${paidN}</b></div>`).join("");
    // Each recent on-sale alert: phones it reached (repeats and free-month copies included), taps on Open on FIXR, sell-out time.
    const byUrl = new Map();
    log.forEach((r) => {
      const e = byUrl.get(r.url) || { url: r.url, name: r.event_name, sent: 0 };
      e.sent += r.recipients || 0; byUrl.set(r.url, e);
    });
    const recent = [...byUrl.values()].filter((e) => safeUrl(e.url)).slice(0, 6);
    const st = recent.length ? Object.fromEntries((await api(`event_status?select=url,taps,on_sale_at,sold_out_at,first_sold_out_at&url=in.(${recent.map((e) => encodeURIComponent(`"${e.url}"`)).join(",")})`)).map((r) => [r.url, r])) : {};
    $("stats-events").innerHTML = recent.length ? '<div class="trow head"><span>Event</span><span>Devices</span><span>Opens</span><span>Sold Out</span></div>'
      + recent.map((e) => {
        const s = st[e.url] || {};
        return `<div class="trow"><span>${esc(e.name || "Event")}</span><b>${e.sent}</b><b>${s.taps || 0}</b><b>${esc(lastedFor(s))}</b></div>`;
      }).join("") : '<p class="muted empty">No on-sale alerts yet.</p>';
  } catch (e) { $("stats").innerHTML = ""; $("stats-events").innerHTML = `<p class="msg error">${esc(e.message)}</p>`; }
}
// ---- Instagram stats and comments (supabase_step21.sql). The watcher fetches them with the token on the server;
// replies go into ig_replies and the watcher posts them within a minute. ----
const IG_KIND = { FEED: "Post", REELS: "Reel", STORY: "Story" };
const num = (v) => (v == null ? "–" : Number(v).toLocaleString());
let igComments = [];
async function renderInstagram() {
  const note = $("ig-note");
  try {
    const [st, stats, media, comments, replies, signups] = await Promise.all([
      api("watcher_status?select=ig_synced_at,ig_error"), api("ig_stats?select=*"),
      api("ig_media?select=*&order=posted_at.desc&limit=60"),
      api("ig_comments?select=*&order=posted_at.asc&limit=500"),
      api("ig_replies?select=comment_id,body,created_at,sent_at,error&order=id.desc&limit=100"),
      api("profiles?select=created_at&source=like.ig-*"),
    ]);
    const s = st[0] || {}, by = Object.fromEntries(stats.map((r) => [r.period, r])), w = by["7d"] || {}, m = by["30d"] || {};
    if (!s.ig_synced_at && !stats.length) {
      $("ig-tiles").innerHTML = $("ig-table").innerHTML = ""; $("ig-links").hidden = true;
      note.className = "meta foot";
      note.textContent = s.ig_error ? `Instagram problem: ${s.ig_error}` : "Not connected yet. Once the Instagram setup is done, stats show up here within a few minutes.";
      return;
    }
    const since = (d) => signups.filter((p) => Date.now() - Date.parse(p.created_at) < d * 864e5).length;
    $("ig-tiles").innerHTML = [[num(w.followers), "Followers"], [num(w.views), "Views, 7 Days"], [num(w.reach), "Reach, 7 Days"], [num(w.link_taps), "Bio Link Taps, 7 Days"]]
      .map(([v, k]) => `<div><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("");
    const rows = [["Views", "views"], ["Accounts Reached", "reach"], ["Accounts Engaged", "engaged"], ["Likes, Comments, Shares, Saves", "interactions"],
      ["Bio Link Taps", "link_taps"], ["New Followers", "follows"], ["Unfollows", "unfollows"]];
    $("ig-table").innerHTML = '<div class="trow head"><span>Last</span><span>7 Days</span><span>30 Days</span></div>'
      + rows.map(([k, c]) => `<div class="trow"><span>${k}</span><b>${num(w[c])}</b><b>${num(m[c])}</b></div>`).join("")
      + `<div class="trow"><span>Sign-ups From Instagram Links</span><b>${since(7)}</b><b>${since(30)}</b></div>`;
    note.className = s.ig_error ? "msg foot error" : "meta foot";
    note.textContent = s.ig_error ? `Instagram problem: ${s.ig_error}` : `Updated ${ago(w.updated_at)}. Instagram's numbers can be up to 2 days behind.`;
    $("ig-links").hidden = false;
    // Posts, Reels and stories, newest first
    $("ig-posts-val").textContent = media.length ? String(media.length) : "";
    $("ig-posts").innerHTML = media.map((p) => {
      const bits = [IG_KIND[p.kind] || p.kind, shortDate(p.posted_at), `${num(p.views)} views`, `${num(p.reach)} reached`];
      if (p.kind !== "STORY") bits.push(`${num(p.likes)} likes`, `${num(p.comments)} comments`, `${num(p.saves)} saves`);
      bits.push(`${num(p.shares)} shares`);
      if (p.avg_watch_ms) bits.push(`${(p.avg_watch_ms / 1000).toFixed(1)}s average watch`);
      const title = esc((p.caption || "").split("\n")[0].slice(0, 80) || (IG_KIND[p.kind] || "Post"));
      const link = safeUrl(p.permalink) ? `<a href="${esc(p.permalink)}" target="_blank" rel="noopener">${title}</a>` : title;
      return `<div class="logrow"><div>${link}</div><div class="meta">${bits.map(esc).join(" · ")}</div></div>`;
    }).join("") || '<p class="muted empty">No posts yet.</p>';
    // Comments: top-level ones with their replies; "needs a reply" = not ours, and nothing from us (sent or queued) under it
    igComments = comments; const caption = Object.fromEntries(media.map((p) => [p.id, (p.caption || "").split("\n")[0].slice(0, 40)]));
    const tops = comments.filter((c) => !c.parent_id && !c.mine).reverse();
    const answered = (c) => comments.some((r) => r.parent_id === c.id && r.mine) || replies.some((r) => r.comment_id === c.id && !r.error);
    const waiting = tops.filter((c) => !answered(c)).length;
    $("ig-comments-val").textContent = waiting ? `${waiting} to reply to` : tops.length ? "All replied" : "";
    $("ig-comments").innerHTML = tops.map((c) => {
      const under = comments.filter((r) => r.parent_id === c.id).map((r) => `<div class="rep${r.mine ? " mine" : ""}"><div class="meta">${r.mine ? "You" : "@" + esc(r.username)} · ${esc(ago(r.posted_at))}</div><p>${esc(r.body)}</p></div>`);
      const posted = new Set(comments.filter((r) => r.parent_id === c.id && r.mine).map((r) => r.body));
      replies.filter((r) => r.comment_id === c.id && !posted.has(r.body)).forEach((r) => under.push(
        `<div class="rep mine"><div class="meta">You · ${r.error ? "Not sent: " + esc(r.error) : r.sent_at ? "Sent, showing here soon" : "Sending within a minute"}</div><p>${esc(r.body)}</p></div>`));
      return `<div class="igc"><div class="meta">@${esc(c.username)} on "${esc(caption[c.media_id] || "a post")}" · ${esc(ago(c.posted_at))}${answered(c) ? "" : ' <span class="pill check">To reply</span>'}</div>
        <p>${esc(c.body)}</p>${under.join("")}
        <form data-reply="${esc(c.id)}"><textarea maxlength="2200" rows="1" placeholder="Reply publicly" aria-label="Reply to @${esc(c.username)}" required></textarea><button type="submit">Reply</button></form></div>`;
    }).join("") || '<p class="muted empty">No comments in the last 90 days.</p>';
  } catch (e) { note.className = "msg foot error"; note.textContent = e.message; }
}
$("ig-comments").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, text = f.querySelector("textarea").value.trim(), btn = f.querySelector("button"), m = $("ig-comments-msg");
  if (!text) return;
  btn.disabled = true;
  try {
    await api("ig_replies", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ comment_id: f.dataset.reply, body: text }) });
    m.className = "msg foot muted"; m.textContent = "Reply saved. It goes out within a minute.";
    await renderInstagram();
  } catch (err) { m.className = "msg foot error"; m.textContent = err.message; btn.disabled = false; }
});
function say(text, error) {
  const m = $("admin-msg"); m.className = "msg" + (error ? " error" : " muted"); m.textContent = text;
  setTimeout(() => { if (m.textContent === text) m.textContent = ""; }, 6000);
}
const patchProfile = (id, fields) => api(`profiles?id=eq.${encodeURIComponent(id)}`, {
  method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(fields), keepalive: true,   // finishes even if the app is closing
});

// ---- Triple-dot menu (a bottom sheet) ----
function drawSheet() {
  const p = sheetPerson, me = p.id === session.user.id, name = esc(p.nickname || p.display_name || p.email);
  let html;
  if (sheetMode === "nickname") {
    html = `<h3>Nickname</h3><p class="muted">Only you can see this.</p>
      <input id="nick-input" maxlength="40" value="${esc(p.nickname)}" placeholder="For example: Sam from work">
      <button data-act="save-nick">Save</button><button class="secondary" data-act="back">Cancel</button>`;
  } else if (sheetMode === "types") {
    html = `<h3>Alert Types</h3><p class="muted">What ${name} gets alerts for.</p>
      ${Object.entries(TYPE_NAMES).map(([k, v]) => `<label class="check"><input type="checkbox" data-type="${k}" ${p.alert_types.includes(k) ? "checked" : ""}>${v}</label>`).join("")}
      <button data-act="save-types">Save</button><button class="secondary" data-act="back">Cancel</button>`;
  } else if (sheetMode === "keywords") {
    html = `<h3>Keywords</h3><p class="muted">${name} only gets events containing one of these words. Separate them with commas. Leave it empty for every event.</p>
      <input id="kw-input" maxlength="120" value="${esc((p.keywords || []).join(", "))}" placeholder="For example: saturday, sketch">
      <button data-act="save-keywords">Save</button><button class="secondary" data-act="back">Cancel</button>`;
  } else if (sheetMode === "remove") {
    html = `<h3>Remove ${name}?</h3><p class="muted">This deletes their devices and nickname. They can ask to rejoin, and you would approve them again.</p>
      <button class="danger-btn" data-act="confirm-remove">Remove</button><button class="secondary" data-act="back">Cancel</button>`;
  } else if (sheetMode === "pay") {
    html = `<h3>Payment Link for ${name}</h3>
      <p class="muted">Copies a personal link to send them. It's tied to their account, so they switch to Paying automatically once they pay.${p.access === "comped" ? " They keep free access until then." : ""}</p>
      <button data-act="copy-pay" data-plan="term">Copy Term Pass Link</button>
      <button class="secondary" data-act="copy-pay" data-plan="year">Copy Year Pass Link</button>
      <button class="secondary" data-act="copy-pay" data-plan="monthly">Copy Monthly Link</button>
      <button class="secondary" data-act="back">Cancel</button>`;
  } else if (sheetMode === "exempt") {
    html = `<h3>${p.access === "comped" ? "Change Free Period" : p.status === "pending" ? `Approve ${name}` : `Make ${name} Exempt`}</h3>
      <p class="muted">How long should their free access last? When it ends, their alerts stop until they pay.${p.access === "paid" ? " This doesn't cancel their Stripe subscription. Cancel it in your Stripe dashboard too, or they'll keep being charged." : ""}</p>
      ${FREE_PERIODS.map(([label], i) => `<button class="item" data-act="exempt-for" data-i="${i}">${label}</button>`).join("")}
      <button class="secondary" data-act="back">Cancel</button>`;
  } else {
    const [accCls, accLabel, accDetail] = accessText(p);
    const payItem = me ? "" : p.access === "paid" ? '<button class="item" data-act="exempt">Make Exempt (Free)</button>'
      : p.access === "lapsed" || p.access === "free" ? '<button class="item" data-act="pay">Send Payment Link</button><button class="item" data-act="exempt">Make Exempt (Free)</button>'
      : p.access === "comped" ? '<button class="item" data-act="pay">Make Paying</button><button class="item" data-act="exempt">Change Free Period</button>'
      : '<button class="item" data-act="pay">Send Payment Link</button>';
    const types = p.alert_types.length ? p.alert_types.map((t) => TYPE_NAMES[t] || t).join(", ") : "None";
    html = `<h3>${name}</h3>
      <p class="meta">${[p.nickname && p.display_name, (p.nickname || p.display_name) && p.email].filter(Boolean).map(esc).join(" · ")}</p>
      <div class="access-row"><span class="pill ${accCls}">${esc(accLabel)}</span>${accDetail ? `<span class="meta">${esc(accDetail)}</span>` : ""}</div>
      ${payItem}
      <button class="item" data-act="nickname">${p.nickname ? "Edit Nickname" : "Add Nickname"}</button>
      <button class="item" data-act="types">Alert Types<span class="val">${esc(types)}</span></button>
      <button class="item" data-act="keywords">Keywords<span class="val">${esc((p.keywords || []).join(", ") || "Every Event")}</span></button>
      ${p.active_devices > 0 ? '<button class="item" data-act="test">Send Test Notification</button>' : ""}
      <button class="item" data-act="pause">${p.paused ? "Resume Alerts" : "Pause Alerts"}</button>
      ${me ? "" : p.status === "approved" ? '<button class="item" data-act="block">Block</button>'
        : p.status === "blocked" ? '<button class="item" data-act="approve">Unblock</button>'
        : '<button class="item" data-act="exempt">Approve (Exempt)</button>'}
      ${me ? "" : '<button class="item danger" data-act="remove">Remove</button>'}
      <button class="item" data-close>Close</button>`;
  }
  $("sheet-panel").innerHTML = html;
  if (sheetMode === "nickname") $("nick-input").focus();
}
function openSheet(id) {
  sheetPerson = people.find((p) => p.id === id);
  if (!sheetPerson) return;
  sheetMode = "menu"; drawSheet(); clearTimeout(sheetTimer); $("sheet").classList.remove("out"); $("sheet").hidden = false;
}
let sheetTimer = 0;
const closeSheet = () => {   // slides (phone) or fades (computer) away, then hides
  if ($("sheet").hidden) return;
  $("sheet").classList.add("out");
  clearTimeout(sheetTimer); sheetTimer = setTimeout(() => { $("sheet").hidden = true; $("sheet").classList.remove("out"); }, still() ? 0 : 200);
};
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("sheet").hidden) closeSheet(); });

$("people").onclick = async (ev) => {
  // The row's quick buttons open the matching page of that person's menu; anywhere else on the row opens the menu.
  const quick = ev.target.closest('button[data-act="paylink"], button[data-act="approve-pick"]');
  if (quick) { openSheet(quick.dataset.id); sheetMode = quick.dataset.act === "paylink" ? "pay" : "exempt"; return drawSheet(); }
  const menu = ev.target.closest("[data-menu]");
  if (menu) openSheet(menu.dataset.menu);
};
$("sheet").onclick = async (ev) => {
  if (ev.target.matches(".backdrop") || ev.target.closest("[data-close]")) return closeSheet();
  const b = ev.target.closest("[data-act]");
  if (!b) return;
  const act = b.dataset.act, p = sheetPerson;
  if (["nickname", "types", "keywords", "remove", "pay", "exempt"].includes(act)) { sheetMode = act; return drawSheet(); }
  if (act === "back") { sheetMode = "menu"; return drawSheet(); }
  b.disabled = true;
  try {
    if (act === "save-nick") {
      await api("admin_notes?on_conflict=user_id", {
        method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: p.id, nickname: $("nick-input").value.trim() }),
      });
      say("Nickname saved.");
    } else if (act === "save-keywords") {
      const words = $("kw-input").value.split(",").map((w) => w.trim()).filter(Boolean).slice(0, 10);
      await patchProfile(p.id, { keywords: words });
      say("Keywords saved.");
    } else if (act === "save-types") {
      const types = [...document.querySelectorAll("#sheet-panel input[data-type]")].filter((i) => i.checked).map((i) => i.dataset.type);
      await patchProfile(p.id, { alert_types: types });
      say("Alert types saved.");
    } else if (act === "test") {
      await api("test_requests", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ user_id: p.id }) });
      say("Test requested. It arrives within a minute while the watcher is running.");
    } else if (act === "pause") {
      await patchProfile(p.id, { paused: !p.paused });
      say(p.paused ? "Alerts resumed." : "Alerts paused.");
    } else if (act === "block") {
      await patchProfile(p.id, { status: "blocked" }); say("Blocked.");
    } else if (act === "approve") {
      await patchProfile(p.id, { status: "approved" }); say("Approved.");
    } else if (act === "copy-pay") {
      const plan = b.dataset.plan, link = payLink(plan, p, p.access !== "lapsed");
      await navigator.clipboard.writeText(`Here's your TP Notify payment link (${PLAN_NAMES[plan]}): ${link}`);
      say("Payment link copied. Paste it into a chat with them.");
    } else if (act === "exempt-for") {
      const until = freeUntil(FREE_PERIODS[Number(b.dataset.i)][1]);
      await patchProfile(p.id, { access: "comped", comped_until: until, ...(p.status === "pending" ? { status: "approved" } : {}) });
      say(until ? `Free until ${shortDate(until)}.` : "Free indefinitely.");
    } else if (act === "confirm-remove") {
      await api(`profiles?id=eq.${encodeURIComponent(p.id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
      say("Removed.");
    }
  } catch (e) { say(e.message, true); }
  closeSheet();
  renderAdmin();
};

// A removed person can ask to rejoin; it creates a new pending request for the admin.
$("rejoin").onclick = async () => {
  try {
    await api("profiles", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id: session.user.id, email: session.user.email }) });
    await loadProfile();
  } catch (e) { $("rejoin-msg").className = "msg error"; $("rejoin-msg").textContent = e.message; }
};

// ---- Boot ----
// On iPhone a tapped alert opens the app first, which then opens FIXR: iOS shows FIXR over the app, so closing it comes back here
// (opened straight from the notification, closing FIXR left a blank page). See notificationclick in sw.js.
function openFixr(u) { if (safeUrl(u)) location.href = u; }
{ const u = new URLSearchParams(location.search).get("open"); if (u) { history.replaceState(null, "", location.pathname); openFixr(u); } }
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js");
  navigator.serviceWorker.addEventListener("message", (ev) => {
    if (ev.data && ev.data.open) return openFixr(ev.data.open);
    const t = ev.data && ev.data.tab === "admin" && document.querySelector('#tabs [data-tab="admin"]');
    if (t && !t.hidden && !$("tabs").hidden) t.click(); else renderAlerts();
  });
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  // Timers barely run in a hidden tab, so put the clock hands and "checked ... ago" right before the first frame is shown
  // (renderAlerts waits on the network before it redraws).
  setClock();
  if (watcherAt) drawWatcher();
  renderAlerts();
  if ("serviceWorker" in navigator) navigator.serviceWorker.ready.then(clearOverNotifications);
  if (session && profile && profile.status === "approved") renderWatcher();
  if ($("events").classList.contains("active")) renderEvents();
  if (session && profile && (profile.status !== "approved" || profile.access === "lapsed")) loadProfile();   // pick up an approval or a renewal
  if (session && profile && document.querySelector("#gate-notify.active")) loadProfile();   // they may have just allowed notifications in Settings
});
renderAlerts();
if ("serviceWorker" in navigator) navigator.serviceWorker.ready.then(clearOverNotifications);
session = store.get("tp-session");
if (installNeeded()) showInstallGate();
else if (session) loadProfile(); else showGate("gate-auth");
