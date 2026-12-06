/* Marda Club worker: login through Telegram, approvals by the owner, tiers,
   device limits, members-only photos and scraper alerts. */

import { vapidKeys, sendPush, validEndpoint } from "./push.js";

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const rid = (n = 24) => {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
};
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
const TIER_RANK = { customer: 1, vip: 2 };

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/{2,}/g, "/");
    try {
      if (p === "/tg/" + env.WEBHOOK_SECRET && req.method === "POST") return telegram(await req.json(), env);
      if (p === "/setup") return setup(url, env);
      if (p === "/api/auth/start" && req.method === "POST") return authStart(req, env);
      if (p === "/api/auth/status") return authStatus(url, env);
      if (p === "/api/logout" && req.method === "POST") return logout(req, env);
      // Public, price-free feed for mardajewelry.com
      if (p === "/api/public/catalog") return publicCatalog(req, env);
      if (p.startsWith("/api/public/photo/")) return publicPhoto(req, decodeURIComponent(p.slice(18)), env);

      const s = await session(req, env);
      if (p === "/api/me") return s ? json({ name: s.name, phone: s.phone, tier: s.tier }) : json({ error: "login" }, 401);
      if (!s) return json({ error: "login" }, 401);
      if (p === "/api/catalog") return catalog(s, env);
      if (p.startsWith("/api/photo/")) return photo(s, decodeURIComponent(p.slice(11)), env);
      if (p === "/api/pay-info") return payInfo(env);
      if (p === "/api/reserve" && req.method === "POST") return reserve(s, req, env);
      if (p === "/api/push/key") return json({ key: (await vapidKeys(env)).pub });
      if (p === "/api/push/subscribe" && req.method === "POST") return pushSubscribe(s, req, env);
      if (p === "/api/push/unsubscribe" && req.method === "POST") return pushUnsubscribe(s, req, env);
      if (p === "/api/wish" && req.method === "POST") return wish(s, req, env);
      return json({ error: "not found" }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: "server" }, 500);
    }
  },

  // See [triggers] in wrangler.toml.
  async scheduled(event, env) {
    await ensureClubTables(env);
    if (event.cron === "0 6 * * *") return dailyHolds(env);
    // Every minute: announce new pieces, then send queued alerts.
    await announceDrops(env);
    await flushPush(env, 12); // about 0.7 ms CPU each: stays inside the free plan's 10 ms
  },
};

/* 9:00 AM Addis Ababa: tell members whose hold ends within a day, and remind
   the owner about holds that have run out. */
async function dailyHolds(env) {
  const t = now();
  const { results: soon } = await env.DB.prepare(
    `SELECT r.id, r.user_id, r.hold_until, r.gift_name, p.name pname, u.tg_id FROM reservations r
     JOIN products p ON p.id = r.product_id JOIN users u ON u.id = r.user_id
     WHERE r.status = 'confirmed' AND r.reminded = 0 AND r.hold_until >= ? AND r.hold_until < ?`
  ).bind(t, t + 36 * 3600).all();
  for (const r of soon) {
    const when = fmtDay(r.hold_until);
    const forWho = r.gift_name ? ` for ${r.gift_name}` : "";
    await pushUser(env, r.user_id, {
      title: "Your hold ends soon",
      body: `${r.pname}${forWho} is held until ${when}. Pick it up at the stand in Megenagna.`,
      url: "/?mine=1", tag: "hold-" + r.id,
    });
    await tg(env, "sendMessage", { chat_id: r.tg_id, text: `⏰ Reminder: ${r.pname}${forWho} is held for you until ${when}. See you at the stand in Megenagna ✦` });
    await env.DB.prepare("UPDATE reservations SET reminded = 1 WHERE id = ?").bind(r.id).run();
  }

  const { results } = await env.DB.prepare(
    `SELECT r.id, r.hold_until, p.name pname, u.name, u.phone FROM reservations r
     JOIN products p ON p.id = r.product_id JOIN users u ON u.id = r.user_id
     WHERE r.status = 'confirmed' AND r.hold_until < ?`
  ).bind(t).all();
  for (const r of results) {
    await notifyAdmins(env, {
      text: `⏰ Hold ended: ${r.pname} for ${who(r)}. Did they collect it?`,
      reply_markup: resButtons(r.id, "confirmed"),
    });
  }
}

const fmtDay = (ts) => new Date(ts * 1000).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "Africa/Addis_Ababa" });
const fmtTime = (ts) => new Date(ts * 1000).toLocaleString("en-GB", { weekday: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Addis_Ababa" });
const earlyHours = (env) => Math.max(0, parseInt(env.EARLY_HOURS ?? "24", 10) || 0);

/* ---------------- Club tables (created on first use, nothing to run by hand) ---------------- */

let clubTablesReady = false;
async function ensureClubTables(env) {
  if (clubTablesReady) return;
  await ensureReservationTables(env);
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
      device_id TEXT, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL)`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs (user_id)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS push_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS wishlist (user_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL, PRIMARY KEY (user_id, product_id))`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS wishlist_product ON wishlist (product_id)"),
  ]);
  const cols = [
    // Drops: when non-VIP members can see a piece. NULL = always (pieces added before drops existed).
    "ALTER TABLE products ADD COLUMN public_at INTEGER",
    // Existing pieces count as already announced, so nothing is sent for them.
    "ALTER TABLE products ADD COLUMN vip_announced INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE products ADD COLUMN public_announced INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE products ADD COLUMN out_since INTEGER",
    "ALTER TABLE reservations ADD COLUMN gift_name TEXT",
    "ALTER TABLE reservations ADD COLUMN gift_phone TEXT",
    "ALTER TABLE reservations ADD COLUMN gift_note TEXT",
    "ALTER TABLE reservations ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE login_tokens ADD COLUMN src TEXT",
    "ALTER TABLE users ADD COLUMN source TEXT",
    // Show on the public website too (never with a price). 0 = Marda Club only.
    "ALTER TABLE products ADD COLUMN on_site INTEGER NOT NULL DEFAULT 1",
  ];
  for (const c of cols) { try { await env.DB.prepare(c).run(); } catch (e) { /* already there */ } }
  clubTablesReady = true;
}

/* Can this member see this piece? VIPs see everything (and new pieces early). */
function canSee(s, p, t = now()) {
  const rank = TIER_RANK[s.tier] || 1;
  if ((TIER_RANK[p.min_tier] || 1) > rank) return false;
  if (rank >= TIER_RANK.vip) return true;
  return p.public_at == null || p.public_at <= t;
}

/* ---------------- Push notifications ---------------- */

async function pushSubscribe(s, req, env) {
  await ensureClubTables(env);
  const { subscription: sub } = await req.json().catch(() => ({}));
  if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth || !validEndpoint(sub.endpoint, env)) {
    return json({ error: "subscription" }, 400);
  }
  const existed = await env.DB.prepare("SELECT user_id FROM push_subs WHERE endpoint = ?").bind(sub.endpoint).first();
  await env.DB.prepare(
    `INSERT INTO push_subs (endpoint, user_id, device_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, device_id = excluded.device_id,
       p256dh = excluded.p256dh, auth = excluded.auth`
  ).bind(sub.endpoint, s.id, s.device_id, String(sub.keys.p256dh), String(sub.keys.auth), now()).run();
  // A welcome alert, so the member sees right away that it works.
  if (!existed || existed.user_id !== s.id) await pushUser(env, s.id, { title: "Alerts are on ✦", body: "We'll tell you about new arrivals and your reservations.", url: "/", tag: "welcome" }, sub.endpoint);
  return json({ ok: true });
}

async function pushUnsubscribe(s, req, env) {
  await ensureClubTables(env);
  const { endpoint } = await req.json().catch(() => ({}));
  if (endpoint) await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?").bind(String(endpoint), s.id).run();
  return json({ ok: true });
}

async function deliver(env, sub, payload) {
  try {
    const status = await sendPush(env, sub, payload);
    if (status === 404 || status === 410 || status === 403) {
      await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(sub.endpoint).run();
    } else if (status >= 300) {
      console.log("push", status, new URL(sub.endpoint).host);
    }
  } catch (e) { console.error("push", e); }
}

/* Send to one member's phones right away (a member has at most a few). */
async function pushUser(env, userId, payload, onlyEndpoint) {
  await ensureClubTables(env);
  const { results } = await env.DB.prepare("SELECT * FROM push_subs WHERE user_id = ?").bind(userId).all();
  for (const sub of results) if (!onlyEndpoint || sub.endpoint === onlyEndpoint) await deliver(env, sub, payload);
}

/* Alerts for many members go into a queue that the every-minute job sends
   (the free plan allows 10 ms of CPU and 50 outgoing requests per run; 12 a minute is 720 an hour). userSql selects user ids. */
async function queuePush(env, userSql, binds, payload) {
  await env.DB.prepare(
    `INSERT INTO push_outbox (endpoint, payload, created_at)
     SELECT endpoint, ?, ? FROM push_subs WHERE user_id IN (${userSql})`
  ).bind(JSON.stringify(payload), now(), ...binds).run();
}

async function flushPush(env, max) {
  const { results } = await env.DB.prepare(
    `SELECT o.id, o.payload, s.endpoint, s.p256dh, s.auth FROM push_outbox o
     JOIN push_subs s ON s.endpoint = o.endpoint ORDER BY o.id LIMIT ?`
  ).bind(max).all();
  if (results.length) {
    // Take them off the queue first, so an overlapping run can't send them twice.
    await env.DB.prepare(`DELETE FROM push_outbox WHERE id IN (${results.map(() => "?").join(",")})`).bind(...results.map((r) => r.id)).run();
  }
  for (const r of results) await deliver(env, r, JSON.parse(r.payload));
  // Drop leftovers for phones that unsubscribed, and anything older than a day.
  await env.DB.prepare("DELETE FROM push_outbox WHERE created_at < ? OR endpoint NOT IN (SELECT endpoint FROM push_subs)").bind(now() - DAY).run();
}

/* Drops: a new piece goes to VIPs first, and to everyone else EARLY_HOURS later.
   Alerts wait until the owner has stopped adding pieces for 10 minutes, so a
   batch of new pieces becomes one alert. */
async function announceDrops(env) {
  const t = now();
  const quiet = await env.DB.prepare("SELECT MAX(created_at) last FROM products WHERE vip_announced = 0 OR public_announced = 0").first();
  if (!quiet || !quiet.last || quiet.last > t - 600) return;

  const { results: vipNew } = await env.DB.prepare(
    "SELECT id, name, min_tier, public_at FROM products WHERE vip_announced = 0 AND hidden = 0 ORDER BY id DESC"
  ).all();
  if (vipNew.length) {
    const early = vipNew.filter((p) => p.min_tier !== "vip" && p.public_at > t);
    const one = vipNew.length === 1;
    await queuePush(env, "SELECT id FROM users WHERE status = 'approved' AND tier = 'vip'", [], {
      title: early.length ? "✦ VIP early access" : "✦ New at Marda",
      body: (one ? vipNew[0].name : `${vipNew.length} new pieces`) +
        (early.length ? `, just for you before everyone else (${earlyHours(env)}h head start).` : " just arrived."),
      url: one ? `/?p=${vipNew[0].id}` : "/?new=1", tag: "drop-vip",
    });
    await env.DB.prepare(`UPDATE products SET vip_announced = 1 WHERE id IN (${vipNew.map(() => "?").join(",")})`).bind(...vipNew.map((p) => p.id)).run();
  }

  const { results: pubNew } = await env.DB.prepare(
    `SELECT id, name FROM products WHERE public_announced = 0 AND hidden = 0 AND min_tier = 'customer'
     AND (public_at IS NULL OR public_at <= ?) ORDER BY id DESC`
  ).bind(t).all();
  if (pubNew.length) {
    const one = pubNew.length === 1;
    await queuePush(env, "SELECT id FROM users WHERE status = 'approved' AND tier != 'vip'", [], {
      title: "✦ New at Marda",
      body: one ? `${pubNew[0].name} just arrived. Take a look before it's gone.` : `${pubNew.length} new pieces just arrived. Take a look before they're gone.`,
      url: one ? `/?p=${pubNew[0].id}` : "/?new=1", tag: "drop",
    });
    await env.DB.prepare(`UPDATE products SET public_announced = 1 WHERE id IN (${pubNew.map(() => "?").join(",")})`).bind(...pubNew.map((p) => p.id)).run();
  }
  // VIP-only pieces never go public.
  await env.DB.prepare("UPDATE products SET public_announced = 1 WHERE public_announced = 0 AND min_tier = 'vip'").run();
}

/* ---------------- Wishlist and back-in-stock ---------------- */

async function wish(s, req, env) {
  await ensureClubTables(env);
  const { productId, on } = await req.json().catch(() => ({}));
  const p = await env.DB.prepare("SELECT * FROM products WHERE id = ? AND hidden = 0").bind(+productId).first();
  if (!p || !canSee(s, p)) return json({ error: "not found" }, 404);
  if (on) {
    await env.DB.prepare("INSERT OR IGNORE INTO wishlist (user_id, product_id, created_at) VALUES (?, ?, ?)").bind(s.id, p.id, now()).run();
    await stockChanged(env, p.id, true); // remember it's sold out, so the member hears when it's back
  } else {
    await env.DB.prepare("DELETE FROM wishlist WHERE user_id = ? AND product_id = ?").bind(s.id, p.id).run();
  }
  return json({ ok: true });
}

/* Call after anything that changes what's free to reserve. When a sold-out piece
   becomes available again, everyone who saved it gets an alert. */
async function stockChanged(env, productId, quiet) {
  await ensureClubTables(env);
  const p = await env.DB.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM reservations r WHERE r.product_id = p.id AND r.status IN ('pending','confirmed')) held
     FROM products p WHERE p.id = ?`
  ).bind(productId).first();
  if (!p) return;
  const free = Math.max(0, (p.stock ?? 1) - p.held);
  if (free <= 0 && !p.out_since) {
    await env.DB.prepare("UPDATE products SET out_since = ? WHERE id = ?").bind(now(), p.id).run();
  } else if (free > 0 && p.out_since) {
    await env.DB.prepare("UPDATE products SET out_since = NULL WHERE id = ?").bind(p.id).run();
    if (quiet || p.hidden) return;
    const fans = `SELECT w.user_id FROM wishlist w JOIN users u ON u.id = w.user_id
       WHERE w.product_id = ? AND u.status = 'approved' AND (? = 'customer' OR u.tier = 'vip')
       AND (u.tier = 'vip' OR ? IS NULL OR ? <= ?)`;
    const binds = [p.id, p.min_tier, p.public_at, p.public_at, now()];
    const body = `${p.name} is available again${free === 1 ? ", only one" : ""}. Reserve it before it's gone.`;
    await queuePush(env, fans, binds, { title: "Back in stock ✦", body, url: `/?p=${p.id}`, tag: "stock-" + p.id, urgent: true });
    await flushPush(env, 8);
    // Members without app alerts hear it from the bot instead.
    const { results: noPush } = await env.DB.prepare(
      `SELECT tg_id FROM users WHERE id IN (${fans}) AND id NOT IN (SELECT user_id FROM push_subs) LIMIT 15`
    ).bind(...binds).all();
    for (const u of noPush) await tg(env, "sendMessage", { chat_id: u.tg_id, text: `✦ Back in stock: ${body}\nOpen Marda Club: ${env.CLUB_URL || "https://club.mardajewelry.com"}/?p=${p.id}` });
  }
}

/* ---------------- Sessions ---------------- */

function cookie(req, name) {
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|; )" + name + "=([^;]+)"));
  return m ? m[1] : null;
}

async function session(req, env) {
  const sid = cookie(req, "sid");
  if (!sid) return null;
  const s = await env.DB.prepare(
    `SELECT s.id sid, s.device_id, u.* FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN devices d ON d.id = s.device_id AND d.approved = 1
     WHERE s.id = ? AND s.expires_at > ?`
  ).bind(sid, now()).first();
  if (!s || s.status !== "approved") return null;
  return s;
}

async function logout(req, env) {
  const sid = cookie(req, "sid");
  if (sid) {
    const row = await env.DB.prepare("SELECT device_id FROM sessions WHERE id = ?").bind(sid).first();
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sid).run();
    // No more alerts to a phone that logged out.
    if (row) { await ensureClubTables(env); await env.DB.prepare("DELETE FROM push_subs WHERE device_id = ?").bind(row.device_id).run(); }
  }
  return json({ ok: true }, 200, { "set-cookie": "sid=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax" });
}

/* ---------------- Login flow ----------------
   1. App calls /api/auth/start with its device id and gets a one-time token.
   2. Customer opens t.me/<bot>?start=<token> and shares their phone number.
      Telegram guarantees it is their own number.
   3. Owner approves in Telegram. App polls /api/auth/status and gets a session. */

async function authStart(req, env) {
  const { deviceId, src } = await req.json().catch(() => ({}));
  if (!deviceId || !/^[a-f0-9]{32}$/.test(deviceId)) return json({ error: "device" }, 400);
  const token = rid(12);
  await ensureClubTables(env);
  await env.DB.prepare("INSERT INTO login_tokens (token, device_id, created_at, src) VALUES (?, ?, ?, ?)")
    .bind(token, deviceId, now(), src ? String(src).replace(/[^a-z0-9_-]/gi, "").slice(0, 20) : null).run();
  await env.DB.prepare("DELETE FROM login_tokens WHERE created_at < ?").bind(now() - DAY).run();
  return json({ token, bot: env.BOT_USERNAME, link: `https://t.me/${env.BOT_USERNAME}?start=${token}` });
}

async function authStatus(url, env) {
  const token = url.searchParams.get("token") || "";
  const t = await env.DB.prepare("SELECT * FROM login_tokens WHERE token = ?").bind(token).first();
  if (!t) return json({ state: "expired" });
  if (!t.tg_id) return json({ state: "telegram" });
  const u = await env.DB.prepare("SELECT * FROM users WHERE tg_id = ?").bind(t.tg_id).first();
  if (!u || !u.phone) return json({ state: "telegram" });
  if (u.status === "pending") return json({ state: "pending" });
  if (u.status === "rejected") return json({ state: "rejected" });
  if (u.status === "paused") return json({ state: "paused" });

  const d = await env.DB.prepare("SELECT * FROM devices WHERE id = ? AND user_id = ?").bind(t.device_id, u.id).first();
  if (!d || !d.approved) return json({ state: "device" });

  const sid = rid(24);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sessions (id, user_id, device_id, expires_at) VALUES (?, ?, ?, ?)")
      .bind(sid, u.id, d.id, now() + 60 * DAY),
    env.DB.prepare("DELETE FROM login_tokens WHERE token = ?").bind(token),
  ]);
  return json({ state: "ok" }, 200, {
    "set-cookie": `sid=${sid}; Path=/; Max-Age=${60 * DAY}; HttpOnly; Secure; SameSite=Lax`,
  });
}

/* Called once the customer's number is verified, and again when the owner approves. */
async function ensureDevice(env, user, deviceId) {
  if (!deviceId) return "none";
  const d = await env.DB.prepare("SELECT * FROM devices WHERE id = ?").bind(deviceId).first();
  if (d && d.user_id === user.id) return d.approved ? "ok" : "waiting";
  if (d) return "taken";
  const { n } = await env.DB.prepare("SELECT COUNT(*) n FROM devices WHERE user_id = ? AND approved = 1").bind(user.id).first();
  const ok = n < parseInt(env.MAX_DEVICES || "2", 10) ? 1 : 0;
  await env.DB.prepare("INSERT INTO devices (id, user_id, approved, created_at) VALUES (?, ?, ?, ?)")
    .bind(deviceId, user.id, ok, now()).run();
  if (!ok && user.status === "approved") {
    await notifyAdmins(env, {
      text: `📱 ${who(user)} wants to use a new device (they already have ${n}).`,
      reply_markup: { inline_keyboard: [[
        { text: "Allow device", callback_data: `d:${deviceId}:ok` },
        { text: "Remove old devices + allow", callback_data: `d:${deviceId}:swap` },
        { text: "Refuse", callback_data: `d:${deviceId}:no` },
      ]] },
    });
  }
  return ok ? "ok" : "waiting";
}

/* ---------------- Members content ---------------- */

async function catalog(s, env) {
  await ensureClubTables(env);
  const t = now();
  const { results } = await env.DB.prepare(
    "SELECT id, name, category, price, note, min_tier, photo_key, created_at, public_at FROM products WHERE hidden = 0 ORDER BY id DESC"
  ).all();
  const items = results.filter((r) => canSee(s, r, t));
  const { results: wished } = await env.DB.prepare("SELECT product_id FROM wishlist WHERE user_id = ?").bind(s.id).all();
  const wishSet = new Set(wished.map((w) => w.product_id));
  await ensureAlbumTables(env);
  const { results: extra } = await env.DB.prepare(
    "SELECT a.product_id, p.photo_key FROM product_albums a JOIN album_photos p ON p.media_group = a.media_group ORDER BY p.created_at"
  ).all();
  const byId = {};
  for (const e of extra) (byId[e.product_id] = byId[e.product_id] || []).push(e.photo_key);
  await ensureReservationTables(env);
  const { results: mine } = await env.DB.prepare(
    "SELECT id, product_id, status, hold_until, gift_name FROM reservations WHERE user_id = ? AND status IN ('pending','confirmed')"
  ).bind(s.id).all();
  const mineBy = {};
  for (const r of mine) mineBy[r.product_id] = r;
  const avail = await availability(env);
  for (const it of items) {
    it.available = avail[it.id] ?? 0;
    if (it.available <= 0) it.reserved = true;
    const r = mineBy[it.id];
    if (r) it.my_reservation = { id: r.id, status: r.status, hold_until: r.hold_until, gift_name: r.gift_name || null };
    it.wished = wishSet.has(it.id);
    // VIP early access: still hidden from everyone else until public_at.
    if (it.min_tier !== "vip" && it.public_at > t) it.early_until = it.public_at;
    delete it.public_at;
    it.photos = [it.photo_key].concat((byId[it.id] || []).filter((k) => k !== it.photo_key));
  }
  return json({ me: { name: s.name, phone: s.phone, tier: s.tier }, items, early_hours: earlyHours(env) });
}

async function photo(s, key, env) {
  await ensureAlbumTables(env);
  await ensureClubTables(env);
  const p = await env.DB.prepare(
    `SELECT min_tier, public_at FROM products WHERE photo_key = ? AND hidden = 0
     UNION ALL
     SELECT pr.min_tier, pr.public_at FROM album_photos ap
       JOIN product_albums pa ON pa.media_group = ap.media_group
       JOIN products pr ON pr.id = pa.product_id AND pr.hidden = 0
     WHERE ap.photo_key = ? LIMIT 1`
  ).bind(key, key).first();
  if (!p || !canSee(s, p)) return json({ error: "not found" }, 404);

  // Scraper alert: too many photo views in 10 minutes pauses the account and tells the owner.
  // The owner's own account is never counted.
  const t = now();
  const manager = await isAdmin(env, s.tg_id);
  if (!manager) await env.DB.prepare("INSERT INTO views (user_id, ts) VALUES (?, ?)").bind(s.id, t).run();
  const { n } = manager ? { n: 0 }
    : await env.DB.prepare("SELECT COUNT(*) n FROM views WHERE user_id = ? AND ts > ?").bind(s.id, t - 600).first();
  if (n > parseInt(env.SCRAPE_LIMIT || "120", 10)) {
    await env.DB.prepare("UPDATE users SET status = 'paused' WHERE id = ?").bind(s.id).run();
    await notifyAdmins(env, {
      text: `🚨 Scraper alert: ${who(s)} opened ${n} photos in 10 minutes. The account is paused.`,
      reply_markup: { inline_keyboard: [[
        { text: "Unpause", callback_data: `u:${s.id}:approve` },
        { text: "Block", callback_data: `u:${s.id}:reject` },
      ]] },
    });
    return json({ error: "paused" }, 403);
  }
  if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM views WHERE ts < ?").bind(t - DAY).run();

  const data = await env.PHOTOS.get(key, "arrayBuffer");
  if (!data) return json({ error: "not found" }, 404);
  return new Response(data, { headers: { "content-type": "image/jpeg", "cache-control": "private, no-store" } });
}

/* ---------------- Telegram ---------------- */

async function tg(env, method, body) {
  if (env.TG_LOG) { console.log("TG", method, JSON.stringify(body)); return { ok: true, result: {} }; }
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}

const who = (u) => `${u.name || "Customer"} (${u.phone || "no phone"})`;
const isOwner = (env, id) => String(id) === String(env.ADMIN_CHAT_ID);

/* Managers: the owner (ADMIN_CHAT_ID) plus anyone the owner adds with /addadmin. */
let adminTableReady = false;
async function ensureAdminTable(env) {
  if (adminTableReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS admins (tg_id INTEGER PRIMARY KEY, name TEXT, phone TEXT, added_at INTEGER)").run();
  adminTableReady = true;
}
async function adminIds(env) {
  await ensureAdminTable(env);
  const { results } = await env.DB.prepare("SELECT tg_id FROM admins").all();
  return [String(env.ADMIN_CHAT_ID), ...results.map((r) => String(r.tg_id)).filter((id) => id !== String(env.ADMIN_CHAT_ID))];
}
async function isAdmin(env, id) {
  if (isOwner(env, id)) return true;
  return (await adminIds(env)).includes(String(id));
}
/* Send the same alert to every manager. skip = the manager who just acted. */
async function notifyAdmins(env, body, skip) {
  for (const id of await adminIds(env)) {
    if (skip && String(skip) === id) continue;
    await tg(env, "sendMessage", { ...body, chat_id: id });
  }
}

async function setup(url, env) {
  if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) return json({ error: "key" }, 403);
  const r = await tg(env, "setWebhook", {
    url: `${url.origin}/tg/${env.WEBHOOK_SECRET}`,
    allowed_updates: ["message", "callback_query"],
  });
  return json(r);
}

async function telegram(update, env) {
  if (update.callback_query) await onButton(update.callback_query, env);
  else if (update.message) await onMessage(update.message, env);
  return new Response("ok");
}

async function onMessage(m, env) {
  const chat = m.chat.id;
  const text = m.text || "";
  const name = [m.from.first_name, m.from.last_name].filter(Boolean).join(" ");

  if (text === "/whoami") return tg(env, "sendMessage", { chat_id: chat, text: `Your chat id is ${chat}` });

  if (text.startsWith("/start")) {
    const token = text.split(" ")[1];
    if (token) {
      await env.DB.prepare("UPDATE login_tokens SET tg_id = ? WHERE token = ? AND tg_id IS NULL").bind(m.from.id, token).run();
    }
    await env.DB.prepare("INSERT INTO users (tg_id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(tg_id) DO UPDATE SET name = excluded.name")
      .bind(m.from.id, name, now()).run();
    return tg(env, "sendMessage", {
      chat_id: chat,
      text: "Welcome to Marda Jewelry ✦\nTap the button below to share your phone number. It's how we know it's really you.",
      reply_markup: { keyboard: [[{ text: "Share my phone number", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true },
    });
  }

  if (m.contact) {
    if (m.contact.user_id !== m.from.id) {
      return tg(env, "sendMessage", { chat_id: chat, text: "Please share your own number using the button." });
    }
    const phone = "+" + String(m.contact.phone_number).replace(/^\+/, "");
    await env.DB.prepare("INSERT INTO users (tg_id, name, phone, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(tg_id) DO UPDATE SET phone = excluded.phone")
      .bind(m.from.id, name, phone, now()).run();
    const u = await env.DB.prepare("SELECT * FROM users WHERE tg_id = ?").bind(m.from.id).first();
    await ensureClubTables(env);
    const t = await env.DB.prepare("SELECT * FROM login_tokens WHERE tg_id = ? ORDER BY created_at DESC LIMIT 1").bind(m.from.id).first();
    const dev = t ? await ensureDevice(env, u, t.device_id) : "none";
    if (t && t.src && !u.source) await env.DB.prepare("UPDATE users SET source = ? WHERE id = ?").bind(t.src, u.id).run();

    if (u.status === "pending") {
      await notifyAdmins(env, {
        text: `✨ New sign-up: ${who(u)}${m.from.username ? " @" + m.from.username : ""}${t && t.src === "stand" ? " · scanned the stand QR" : ""}`,
        reply_markup: { inline_keyboard: [[
          { text: "Approve", callback_data: `u:${u.id}:approve` },
          { text: "Approve as VIP", callback_data: `u:${u.id}:vip` },
          { text: "Reject", callback_data: `u:${u.id}:reject` },
        ]] },
      });
      return tg(env, "sendMessage", { chat_id: chat, text: "Thank you! We'll approve you shortly. You can go back to the Marda app.", reply_markup: { remove_keyboard: true } });
    }
    const msg = u.status !== "approved" ? "Your account isn't active right now. Please call us or visit the stand."
      : dev === "waiting" ? "You already use Marda on other devices. We've asked for this one to be approved."
      : dev === "taken" ? "This device is linked to another account."
      : "You're in! Go back to the Marda app ✦";
    return tg(env, "sendMessage", { chat_id: chat, text: msg, reply_markup: { remove_keyboard: true } });
  }

  if (!(await isAdmin(env, m.from.id)) || m.chat.type !== "private") return;

  /* Owner-only: managing managers */
  let mm;
  if ((mm = text.match(/^\/(addadmin|removeadmin) (\+?\d+)/)) || text === "/admins") {
    if (!isOwner(env, m.from.id)) return tg(env, "sendMessage", { chat_id: chat, text: "Only the owner can change managers." });
    await ensureAdminTable(env);
    if (text === "/admins") {
      const { results } = await env.DB.prepare("SELECT name, phone FROM admins ORDER BY added_at").all();
      return tg(env, "sendMessage", { chat_id: chat, text: "Managers:\n• You (owner)" + results.map((r) => `\n• ${who(r)}`).join("") });
    }
    const phone = "+" + mm[2].replace(/^\+/, "");
    if (mm[1] === "removeadmin") {
      const a = await env.DB.prepare("SELECT * FROM admins WHERE phone = ?").bind(phone).first();
      if (!a) return tg(env, "sendMessage", { chat_id: chat, text: `${phone} isn't a manager.` });
      await env.DB.prepare("DELETE FROM admins WHERE tg_id = ?").bind(a.tg_id).run();
      await tg(env, "sendMessage", { chat_id: a.tg_id, text: "You're no longer a Marda manager." });
      return tg(env, "sendMessage", { chat_id: chat, text: `${who(a)} is no longer a manager.` });
    }
    const u = await env.DB.prepare("SELECT * FROM users WHERE phone = ?").bind(phone).first();
    if (!u) return tg(env, "sendMessage", { chat_id: chat, text: `I don't know ${phone} yet. Ask them to open @${env.BOT_USERNAME || "MardaJewelryBot"}, tap Start and share their phone number, then try again.` });
    await env.DB.prepare("INSERT INTO admins (tg_id, name, phone, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(tg_id) DO NOTHING")
      .bind(u.tg_id, u.name, u.phone, now()).run();
    await env.DB.prepare("UPDATE users SET status = 'approved', tier = 'vip' WHERE id = ?").bind(u.id).run();
    await tg(env, "sendMessage", { chat_id: u.tg_id, text: "✦ You're now a Marda manager. You'll get sign-ups, reservations and alerts here, and you can add pieces. Send /help to see what you can do." });
    return tg(env, "sendMessage", { chat_id: chat, text: `${who(u)} is now a manager. They'll get every alert you get.` });
  }

  /* Manager commands */
  // A manager in the middle of an edit: their next reply (or photo) is the new value.
  const editing = await editState(env, m.from.id);
  if (editing && text === "/cancel") { await setEditState(env, m.from.id, null); return tg(env, "sendMessage", { chat_id: chat, text: "Cancelled." }); }
  if (editing && m.photo && editing.field.startsWith("photos")) {
    // After an album, only more photos of that same album belong to the edit.
    if (!editing.media_group || editing.media_group === String(m.media_group_id)) return editPhoto(m, env, editing);
    await setEditState(env, m.from.id, null);
  }
  if (editing && text && !text.startsWith("/") && !editing.field.startsWith("photos")) return editValue(m, env, editing);
  if (editing && text && !text.startsWith("/") && editing.field.startsWith("photos") && !editing.media_group) {
    return tg(env, "sendMessage", { chat_id: chat, text: "Send the photo(s) now, or /cancel." });
  }
  if (m.photo) return addProduct(m, env);
  if ((mm = text.match(/^\/edit(?:\s+#?(\d+))?/))) return mm[1] ? sendEditMenu(env, chat, +mm[1]) : sendEditPicker(env, chat);
  if (text === "/help") {
    return tg(env, "sendMessage", { chat_id: chat, text:
      "Add a piece: send a photo (or an album of several photos) with a caption like\nWoven Hoops | Fashion Jewelry | 850 Birr | stock 5 | vip\n(price, stock and vip are optional; stock is 1 if left out; put the caption on one photo of an album)\n" +
      `New pieces show to VIPs first and to everyone ${earlyHours(env)}h later, and then on mardajewelry.com too (never with a price). Add | now to show one to everyone straight away, or | club to keep it off the website.\n\n` +
      "/edit  pick a piece and change anything with buttons\n/stats  this week's sales dashboard\n/price 12 1200  change the price of #12\n/rename 12 New name  rename #12\n/cat 12 Silver  change its category\n/note 12 925 silver  add a short description\n/site 12  show #12 on mardajewelry.com too (no price)\n/club 12  keep #12 in Marda Club only\n/list  latest pieces with stock\n/stock 12 5  set piece #12 to 5 in stock\n/sold 12  one sold at the stand\n/reservations  open reservations\n/hide 12  hide piece #12\n/show 12  show it again\n/pending  people waiting\n/vip +2519...  make someone VIP" +
      (isOwner(env, m.from.id) ? "\n\nOwner only:\n/addadmin +2519...  add a manager\n/removeadmin +2519...  remove a manager\n/admins  list managers" : "") });
  }
  if (text === "/stats") return stats(chat, env);
  if (text === "/list") {
    await ensureReservationTables(env);
    const avail = await availability(env);
    await ensureClubTables(env);
    const t = now();
    const { results } = await env.DB.prepare("SELECT id, name, price, min_tier, hidden, stock, public_at, on_site FROM products ORDER BY id DESC LIMIT 30").all();
    return tg(env, "sendMessage", { chat_id: chat, text: results.length ? results.map((r) => `#${r.id} ${r.name}${r.price ? " · " + r.price : ""} · ${avail[r.id] ?? 0}/${r.stock} free${r.min_tier === "vip" ? " · VIP" : r.public_at > t ? " · VIP early until " + fmtTime(r.public_at) : ""}${r.min_tier !== "vip" && !r.on_site ? " · club only" : ""}${r.hidden ? " · hidden" : ""}`).join("\n") + "\n\nSend /edit to change a piece." : "No pieces yet." });
  }
  /* Edit a piece: /price 12 1200 · /rename 12 New name · /cat 12 Silver · /note 12 925 silver */
  if ((mm = text.match(/^\/(price|rename|name|cat|category|note)(?:@\w+)?\s+#?(\d+)\s*([\s\S]*)$/i))) {
    const field = { price: "price", rename: "name", name: "name", cat: "category", category: "category", note: "note" }[mm[1].toLowerCase()];
    let val = mm[3].trim().slice(0, 200);
    if (field === "name" && !val) return tg(env, "sendMessage", { chat_id: chat, text: "Add the new name, e.g. /rename 12 Moon Pearl Set" });
    if (field === "price" && /^\d[\d,.]*$/.test(val)) val = `${Number(val.replace(/,/g, "")).toLocaleString("en-US")} Birr`;
    if (field === "price" && /^(none|-|clear)$/i.test(val)) val = "";
    const p = await env.DB.prepare("SELECT name FROM products WHERE id = ?").bind(+mm[2]).first();
    if (!p) return tg(env, "sendMessage", { chat_id: chat, text: `No piece #${mm[2]}. Send /list to see the numbers.` });
    await env.DB.prepare(`UPDATE products SET ${field} = ? WHERE id = ?`).bind(val, +mm[2]).run();
    const what = { price: "Price", name: "Name", category: "Category", note: "Description" }[field];
    return tg(env, "sendMessage", { chat_id: chat, text: `#${mm[2]} ${field === "name" ? p.name + " →" : p.name + ":"} ${what} ${val ? "is now " + val : "removed"} ✦` +
      (field === "price" ? "\nOnly members see prices. New reservations use the new price." : "") });
  }
  if ((mm = text.match(/^\/(site|club) (\d+)/))) {
    await ensureClubTables(env);
    const r = await env.DB.prepare("UPDATE products SET on_site = ? WHERE id = ?").bind(mm[1] === "site" ? 1 : 0, +mm[2]).run();
    return tg(env, "sendMessage", { chat_id: chat, text: !r.meta.changes ? `No piece #${mm[2]}.`
      : mm[1] === "site" ? `#${mm[2]} will show on mardajewelry.com (no price, VIP pieces never do). It can take up to 5 minutes.` : `#${mm[2]} is now Marda Club only. It leaves the website within 5 minutes.` });
  }
  if ((mm = text.match(/^\/(hide|show) (\d+)/))) {
    await env.DB.prepare("UPDATE products SET hidden = ? WHERE id = ?").bind(mm[1] === "hide" ? 1 : 0, +mm[2]).run();
    return tg(env, "sendMessage", { chat_id: chat, text: `#${mm[2]} is now ${mm[1] === "hide" ? "hidden" : "visible"}.` });
  }
  if ((mm = text.match(/^\/vip (\+?\d+)/))) {
    const phone = "+" + mm[1].replace(/^\+/, "");
    const r = await env.DB.prepare("UPDATE users SET tier = 'vip' WHERE phone = ?").bind(phone).run();
    return tg(env, "sendMessage", { chat_id: chat, text: r.meta.changes ? `${phone} is now VIP.` : `No member with ${phone}.` });
  }
  if ((mm = text.match(/^\/stock (\d+) (\d+)/))) {
    await ensureReservationTables(env);
    const r = await env.DB.prepare("UPDATE products SET stock = ? WHERE id = ?").bind(+mm[2], +mm[1]).run();
    if (r.meta.changes) await stockChanged(env, +mm[1]);
    return tg(env, "sendMessage", { chat_id: chat, text: r.meta.changes ? `#${mm[1]} now has ${mm[2]} in stock.` : `No piece #${mm[1]}.` });
  }
  if ((mm = text.match(/^\/sold (\d+)/))) {
    await ensureReservationTables(env);
    await env.DB.prepare("UPDATE products SET stock = MAX(0, stock - 1) WHERE id = ?").bind(+mm[1]).run();
    await stockChanged(env, +mm[1]);
    const p = await env.DB.prepare("SELECT name, stock FROM products WHERE id = ?").bind(+mm[1]).first();
    return tg(env, "sendMessage", { chat_id: chat, text: p ? `Sold one ${p.name}. ${p.stock} left.` : `No piece #${mm[1]}.` });
  }
  if (text === "/reservations") {
    await ensureClubTables(env);
    const { results } = await env.DB.prepare(
      `SELECT r.id, r.status, r.txn, r.hold_until, r.gift_name, r.gift_phone, p.name pname, u.name, u.phone FROM reservations r
       JOIN products p ON p.id = r.product_id JOIN users u ON u.id = r.user_id
       WHERE r.status IN ('pending','confirmed') ORDER BY r.id DESC`
    ).all();
    if (!results.length) return tg(env, "sendMessage", { chat_id: chat, text: "No open reservations." });
    for (const r of results) {
      await tg(env, "sendMessage", { chat_id: chat,
        text: `#${r.id} ${r.pname} · ${who(r)}${r.gift_name ? ` · 🎁 for ${r.gift_name} (${r.gift_phone})` : ""} · ${r.status === "pending" ? "waiting for you (txn " + r.txn + ")" : "held"}`,
        reply_markup: resButtons(r.id, r.status) });
    }
    return;
  }
  if (text === "/pending") {
    const { results } = await env.DB.prepare("SELECT * FROM users WHERE status = 'pending' AND phone IS NOT NULL").all();
    if (!results.length) return tg(env, "sendMessage", { chat_id: chat, text: "Nobody is waiting." });
    for (const u of results) {
      await tg(env, "sendMessage", { chat_id: chat, text: `Waiting: ${who(u)}`, reply_markup: { inline_keyboard: [[
        { text: "Approve", callback_data: `u:${u.id}:approve` },
        { text: "VIP", callback_data: `u:${u.id}:vip` },
        { text: "Reject", callback_data: `u:${u.id}:reject` },
      ]] } });
    }
  }
}

/* Extra photos (Telegram albums) live in their own tables, created on first use. */
let albumTablesReady = false;
async function ensureAlbumTables(env) {
  if (albumTablesReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS album_photos (media_group TEXT NOT NULL, photo_key TEXT NOT NULL, created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS album_photos_group ON album_photos (media_group)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS product_albums (media_group TEXT PRIMARY KEY, product_id INTEGER NOT NULL)"),
  ]);
  albumTablesReady = true;
}

async function savePhoto(m, env) {
  if (env.TG_LOG) { // local testing only: reuse a stored test photo
    const key = "p/" + rid(10) + ".jpg";
    await env.PHOTOS.put(key, await env.PHOTOS.get("p/test.jpg", "arrayBuffer"));
    return key;
  }
  const best = m.photo[m.photo.length - 1];
  const f = await tg(env, "getFile", { file_id: best.file_id });
  if (!f.ok) return null;
  const img = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${f.result.file_path}`);
  const key = "p/" + rid(10) + ".jpg";
  await env.PHOTOS.put(key, await img.arrayBuffer());
  return key;
}

async function addProduct(m, env) {
  const group = m.media_group_id ? String(m.media_group_id) : null;
  const parts = (m.caption || "").split("|").map((x) => x.trim());
  if (!parts[0] && !group) return tg(env, "sendMessage", { chat_id: m.chat.id, text: "Add a caption: Name | Category | Price | vip" });

  const key = await savePhoto(m, env);
  if (!key) return tg(env, "sendMessage", { chat_id: m.chat.id, text: "Couldn't read that photo, please try again." });

  if (group) {
    await ensureAlbumTables(env);
    await env.DB.prepare("INSERT INTO album_photos (media_group, photo_key, created_at) VALUES (?, ?, ?)").bind(group, key, now()).run();
    if (!parts[0]) return; // the album's captioned photo creates the piece
  }

  const vip = parts.some((x) => x.toLowerCase() === "vip");
  // "now" skips VIP early access for this piece.
  const nowFlag = parts.findIndex((x) => /^(now|no early)$/i.test(x));
  if (nowFlag > 0) parts.splice(nowFlag, 1);
  // "club" keeps a piece off the public website.
  const clubFlag = parts.findIndex((x) => /^(club|club only|members only)$/i.test(x));
  if (clubFlag > 0) parts.splice(clubFlag, 1);
  const onSite = vip || clubFlag > 0 ? 0 : 1;
  const stockRe = /^(?:stock|qty|x)\s*(\d+)$|^(\d+)\s*(?:pcs?|pieces|in stock)$/i;
  const stockPart = parts.find((x) => stockRe.test(x));
  const stockM = stockPart ? stockPart.match(stockRe) : null;
  const stock = stockM ? parseInt(stockM[1] || stockM[2], 10) : 1;
  const rest = parts.filter((x) => x.toLowerCase() !== "vip" && x !== stockPart);
  await ensureClubTables(env);
  const t = now();
  const early = vip || nowFlag > 0 ? 0 : earlyHours(env);
  const publicAt = t + early * 3600;
  const r = await env.DB.prepare(
    `INSERT INTO products (name, category, price, min_tier, photo_key, stock, created_at, public_at, vip_announced, public_announced, on_site)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?) RETURNING id`
  ).bind(rest[0], rest[1] || "", rest[2] || "", vip ? "vip" : "customer", key, stock, t, publicAt, vip ? 1 : 0, onSite).first();
  const drop = (vip ? "VIP only. VIPs get an alert in about 10 minutes."
    : early ? `VIPs see it now (alert in about 10 minutes), everyone else from ${fmtTime(publicAt)}.`
    : "Everyone sees it now. Alert goes out in about 10 minutes.") +
    (onSite ? `\nOn mardajewelry.com (no price) ${early ? "from " + fmtTime(publicAt) : "now"}. /club ${r.id} keeps it off the website.`
      : vip ? "" : `\nMarda Club only, not on the website. /site ${r.id} adds it.`);
  if (group) await env.DB.prepare("INSERT OR REPLACE INTO product_albums (media_group, product_id) VALUES (?, ?)").bind(group, r.id).run();
  return tg(env, "sendMessage", { chat_id: m.chat.id, text: `Added #${r.id} ${rest[0]} · ${stock} in stock${group ? " with all album photos" : ""} ✦\n${drop}`,
    reply_markup: { inline_keyboard: [[{ text: "✏️ Edit this piece", callback_data: `e:${r.id}:menu` }]] } });
}

/* ---------------- Reservations ----------------
   Member pays by Telebirr or bank, uploads proof; the owner confirms in Telegram. */

let reservationTablesReady = false;
async function ensureReservationTables(env) {
  if (reservationTablesReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', txn TEXT, proof_key TEXT, amount TEXT,
      created_at INTEGER NOT NULL, hold_until INTEGER)`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS reservations_product ON reservations (product_id, status)"),
  ]);
  try { await env.DB.prepare("ALTER TABLE products ADD COLUMN stock INTEGER NOT NULL DEFAULT 1").run(); } catch (e) { /* already there */ }
  reservationTablesReady = true;
}

async function availability(env) {
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.stock, (SELECT COUNT(*) FROM reservations r WHERE r.product_id = p.id AND r.status IN ('pending','confirmed')) held
     FROM products p`
  ).all();
  const out = {};
  for (const r of results) out[r.id] = Math.max(0, (r.stock == null ? 1 : r.stock) - r.held);
  return out;
}

const banks = (env) => String(env.PAY_BANKS || "").split(";").map((x) => x.trim()).filter(Boolean);
const payEnabled = (env) => Boolean(String(env.PAY_TELEBIRR || "").trim() || banks(env).length);

function amountFor(env, price) {
  const pct = Math.min(100, Math.max(1, parseInt(env.DEPOSIT_PERCENT || "100", 10) || 100));
  const n = parseFloat(String(price || "").replace(/[^0-9.]/g, ""));
  if (!n) return pct === 100 ? "" : `${pct}% of the price`;
  const v = Math.round((n * pct) / 100);
  return `${v.toLocaleString("en-US")} Birr${pct < 100 ? ` (${pct}% deposit)` : ""}`;
}

function payInfo(env) {
  return json({
    enabled: payEnabled(env),
    telebirr: String(env.PAY_TELEBIRR || "").trim(),
    banks: banks(env),
    deposit_percent: parseInt(env.DEPOSIT_PERCENT || "100", 10) || 100,
    hold_days: parseInt(env.HOLD_DAYS || "3", 10) || 3,
  });
}

function resButtons(id, status) {
  if (status === "pending") return { inline_keyboard: [[
    { text: "✅ Confirm payment", callback_data: `r:${id}:ok` },
    { text: "❌ Reject", callback_data: `r:${id}:no` },
  ]] };
  return { inline_keyboard: [[
    { text: "Collected", callback_data: `r:${id}:done` },
    { text: "Release item", callback_data: `r:${id}:rel` },
  ]] };
}

async function reserve(s, req, env) {
  if (!payEnabled(env)) return json({ error: "disabled" }, 400);
  await ensureClubTables(env);
  const form = await req.formData();
  const productId = parseInt(form.get("productId"), 10);
  const txn = String(form.get("txn") || "").trim().slice(0, 80);
  const file = form.get("proof");
  if (!productId || !txn) return json({ error: "Please enter the transaction number." }, 400);
  if (!file || typeof file === "string" || file.size > 4 * 1024 * 1024) return json({ error: "Please attach the payment screenshot." }, 400);
  // Gift: someone else picks it up.
  const gift = form.get("gift") === "1";
  const giftName = gift ? String(form.get("giftName") || "").trim().slice(0, 60) : "";
  const giftPhone = gift ? String(form.get("giftPhone") || "").replace(/[^\d+]/g, "").slice(0, 16) : "";
  const giftNote = gift ? String(form.get("giftNote") || "").trim().slice(0, 200) : "";
  if (gift && (!giftName || giftPhone.replace(/\D/g, "").length < 9)) {
    return json({ error: "Please enter the name and phone number of the person picking it up." }, 400);
  }

  const p = await env.DB.prepare("SELECT * FROM products WHERE id = ? AND hidden = 0").bind(productId).first();
  if (!p || !canSee(s, p)) return json({ error: "not found" }, 404);
  const avail = await availability(env);
  if ((avail[productId] ?? 0) <= 0) return json({ error: "Sorry, this piece has just sold out." }, 409);
  const already = await env.DB.prepare("SELECT id FROM reservations WHERE product_id = ? AND user_id = ? AND status IN ('pending','confirmed')").bind(productId, s.id).first();
  if (already) return json({ error: "You've already reserved this piece." }, 409);
  const { n } = await env.DB.prepare("SELECT COUNT(*) n FROM reservations WHERE user_id = ? AND status = 'pending'").bind(s.id).first();
  if (n >= 3) return json({ error: "You have 3 reservations waiting for confirmation. Please wait for those first." }, 429);

  const proofKey = "r/" + rid(10) + ".jpg";
  const buf = await file.arrayBuffer();
  await env.PHOTOS.put(proofKey, buf);
  const amount = amountFor(env, p.price);
  const r = await env.DB.prepare(
    `INSERT INTO reservations (product_id, user_id, txn, proof_key, amount, created_at, gift_name, gift_phone, gift_note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).bind(productId, s.id, txn, proofKey, amount, now(), giftName || null, giftPhone || null, giftNote || null).first();
  await stockChanged(env, productId);

  const giftLine = gift ? `\n🎁 Gift: ${giftName} (${giftPhone}) picks it up${giftNote ? `\nNote: ${giftNote}` : ""}` : "";
  const caption = `🧾 Reservation #${r.id}\nTxn: ${txn}\n${p.name}${amount ? " · " + amount : ""}\nFrom ${who(s)}${giftLine}\n\nCheck the transaction in your Telebirr/bank app before confirming.`;
  if (env.TG_LOG) {
    console.log("TG sendPhoto", caption);
  } else {
    for (const id of await adminIds(env)) {
      const fd = new FormData();
      fd.append("chat_id", id);
      fd.append("caption", caption);
      fd.append("reply_markup", JSON.stringify(resButtons(r.id, "pending")));
      fd.append("photo", new Blob([buf], { type: file.type || "image/jpeg" }), "proof.jpg");
      await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, { method: "POST", body: fd });
    }
  }
  return json({ ok: true, id: r.id });
}

async function onReservationButton(q, env, id, action) {
  await ensureReservationTables(env);
  const r = await env.DB.prepare(
    `SELECT r.*, p.name pname, u.tg_id, u.name, u.phone FROM reservations r
     JOIN products p ON p.id = r.product_id JOIN users u ON u.id = r.user_id WHERE r.id = ?`
  ).bind(+id).first();
  if (!r) return "Reservation not found";
  await ensureClubTables(env);
  const days = parseInt(env.HOLD_DAYS || "3", 10) || 3;
  if (action === "ok") {
    if (r.status !== "pending") return `#${r.id} was already ${r.status}`;
    const until = now() + days * DAY;
    await env.DB.prepare("UPDATE reservations SET status = 'confirmed', hold_until = ? WHERE id = ?").bind(until, r.id).run();
    const date = fmtDay(until);
    const pickup = r.gift_name
      ? `${r.gift_name} can pick it up at the stand in Megenagna until ${date}. They just give the name and pickup code #${r.id}.`
      : `It's held for you until ${date}. See you at the stand in Megenagna.`;
    await tg(env, "sendMessage", { chat_id: r.tg_id, text: `✦ Payment confirmed! ${r.pname}${r.gift_name ? " (gift)" : ""}. ${pickup}` });
    await pushUser(env, r.user_id, { title: "Payment confirmed ✦", body: `${r.pname}: ${pickup}`, url: "/?mine=1", tag: "res-" + r.id, urgent: true });
    await tg(env, "editMessageReplyMarkup", { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: resButtons(r.id, "confirmed") });
    await notifyAdmins(env, { text: `${q.from.first_name || "A manager"}: confirmed payment for #${r.id} ${r.pname} (${who(r)}). Held until ${date}.` }, q.from.id);
    return null;
  }
  const map = { no: "rejected", done: "collected", rel: "released" };
  if (!map[action]) return null;
  if (r.status !== "pending" && r.status !== "confirmed") return `#${r.id} was already ${r.status}`;
  const stmts = [env.DB.prepare("UPDATE reservations SET status = ? WHERE id = ?").bind(map[action], r.id)];
  if (action === "done") stmts.push(env.DB.prepare("UPDATE products SET stock = MAX(0, stock - 1) WHERE id = ?").bind(r.product_id));
  await env.DB.batch(stmts);
  await stockChanged(env, r.product_id);
  if (action === "no") {
    await tg(env, "sendMessage", { chat_id: r.tg_id, text: `We couldn't confirm the payment for ${r.pname}. Please call us on +251 911 101 071 and we'll sort it out.` });
  }
  return `#${r.id} ${r.pname} for ${who(r)}${r.gift_name ? ` (gift for ${r.gift_name}, ${r.gift_phone})` : ""}: ${map[action]}`;
}

async function onButton(q, env) {
  if (!(await isAdmin(env, q.from.id))) return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Not allowed" });
  const [kind, id, action] = q.data.split(":");
  let result = "";
  const by = q.from.first_name || "A manager";
  // Let the other managers know what was done, so nobody handles it twice.
  const tellOthers = (msg) => notifyAdmins(env, { text: `${by}: ${msg}` }, q.from.id);

  if (kind === "e") return onEditButton(q, env, +id, action);

  if (kind === "u") {
    const u = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(+id).first();
    if (!u) return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Not found" });
    if (action === "reject") {
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET status = 'rejected' WHERE id = ?").bind(u.id),
        env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
      ]);
      result = `❌ ${who(u)} rejected`;
    } else if (u.status === "approved" && (action !== "vip" || u.tier === "vip")) {
      result = `${who(u)} was already approved`;
    } else {
      const tier = action === "vip" ? "vip" : u.tier;
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET status = 'approved', tier = ? WHERE id = ?").bind(tier, u.id),
        // Fresh start for the scraper counter, so an unpaused member isn't paused again right away.
        env.DB.prepare("DELETE FROM views WHERE user_id = ?").bind(u.id),
      ]);
      result = `✅ ${who(u)} approved${tier === "vip" ? " as VIP" : ""}`;
      await tg(env, "sendMessage", { chat_id: u.tg_id, text: "You're approved! Open the Marda app to see the collection ✦" });
    }
  }

  if (kind === "r") {
    const msg = await onReservationButton(q, env, id, action);
    await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Done" });
    if (msg) {
      if (!msg.includes("was already")) await tellOthers(msg);
      const edit = q.message.photo ? "editMessageCaption" : "editMessageText";
      const field = q.message.photo ? "caption" : "text";
      return tg(env, edit, { chat_id: q.message.chat.id, message_id: q.message.message_id, [field]: msg });
    }
    return;
  }

  if (kind === "d") {
    const d = await env.DB.prepare("SELECT d.*, u.tg_id, u.name, u.phone FROM devices d JOIN users u ON u.id = d.user_id WHERE d.id = ?").bind(id).first();
    if (!d) return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Not found" });
    if (action === "no") {
      await env.DB.prepare("DELETE FROM devices WHERE id = ?").bind(id).run();
      result = `Refused new device for ${who(d)}`;
    } else {
      const stmts = [];
      if (action === "swap") {
        stmts.push(env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND device_id != ?").bind(d.user_id, id));
        stmts.push(env.DB.prepare("DELETE FROM devices WHERE user_id = ? AND id != ?").bind(d.user_id, id));
      }
      stmts.push(env.DB.prepare("UPDATE devices SET approved = 1 WHERE id = ?").bind(id));
      await env.DB.batch(stmts);
      result = `📱 New device allowed for ${who(d)}${action === "swap" ? " (old devices removed)" : ""}`;
      await tg(env, "sendMessage", { chat_id: d.tg_id, text: "Your new device is approved. Open the Marda app ✦" });
    }
  }

  await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Done" });
  if (result && !result.includes("was already")) await tellOthers(result);
  return tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: result });
}

/* ---------------- /stats: the owner's dashboard in Telegram ---------------- */

async function stats(chat, env) {
  await ensureClubTables(env);
  const t = now();
  const since = t - 7 * DAY;
  const one = (sql, ...b) => env.DB.prepare(sql).bind(...b).first();
  const all = async (sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results;

  const res = await all("SELECT status, amount FROM reservations WHERE created_at >= ?", since);
  const count = (st) => res.filter((r) => st.includes(r.status)).length;
  const paid = res.filter((r) => r.status === "confirmed" || r.status === "collected");
  const birr = paid.reduce((n, r) => n + (parseFloat(String(r.amount || "").replace(/,/g, "").match(/[\d.]+/)?.[0]) || 0), 0);
  const gifts = (await one("SELECT COUNT(*) n FROM reservations WHERE created_at >= ? AND gift_name IS NOT NULL", since)).n;
  const held = (await one("SELECT COUNT(*) n FROM reservations WHERE status = 'confirmed'")).n;
  const waiting = (await one("SELECT COUNT(*) n FROM reservations WHERE status = 'pending'")).n;

  const newMembers = (await one("SELECT COUNT(*) n FROM users WHERE created_at >= ? AND phone IS NOT NULL", since)).n;
  const fromStand = (await one("SELECT COUNT(*) n FROM users WHERE created_at >= ? AND phone IS NOT NULL AND source = 'stand'", since)).n;
  const pendingMembers = (await one("SELECT COUNT(*) n FROM users WHERE status = 'pending' AND phone IS NOT NULL")).n;
  const members = await one("SELECT COUNT(*) n, SUM(tier = 'vip') vip FROM users WHERE status = 'approved'");
  const alertsOn = (await one("SELECT COUNT(DISTINCT user_id) n FROM push_subs")).n;

  const wished = await all(
    `SELECT p.id, p.name, COUNT(*) n FROM wishlist w JOIN products p ON p.id = w.product_id
     WHERE p.hidden = 0 GROUP BY p.id ORDER BY n DESC, p.id DESC LIMIT 5`);
  const avail = await availability(env);
  const prods = await all("SELECT id, name, stock FROM products WHERE hidden = 0 ORDER BY id DESC");
  const out = prods.filter((p) => (avail[p.id] ?? 0) <= 0);
  const low = prods.filter((p) => (avail[p.id] ?? 0) > 0 && avail[p.id] <= 2);
  const wishN = Object.fromEntries((await all("SELECT product_id, COUNT(*) n FROM wishlist GROUP BY product_id")).map((r) => [r.product_id, r.n]));
  const line = (p) => `  #${p.id} ${p.name}${wishN[p.id] ? ` (♥ ${wishN[p.id]})` : ""}`;
  const cap = (list) => list.slice(0, 8).map(line).join("\n") + (list.length > 8 ? `\n  …and ${list.length - 8} more` : "");

  const text = [
    "📊 Marda Club, last 7 days",
    "",
    "Reservations",
    `  ✅ Paid: ${paid.length}${birr ? ` (≈ ${Math.round(birr).toLocaleString("en-US")} Birr)` : ""}`,
    `  ⏳ Waiting for you: ${waiting}`,
    `  ❌ Rejected: ${count(["rejected"])} · Released: ${count(["released"])}`,
    `  📦 Collected: ${count(["collected"])} · Held now: ${held}${gifts ? ` · 🎁 Gifts: ${gifts}` : ""}`,
    "",
    "Members",
    `  New: ${newMembers}${fromStand ? ` (${fromStand} from the stand QR)` : ""} · Waiting approval: ${pendingMembers}`,
    `  Total: ${members.n || 0} (${members.vip || 0} VIP) · Alerts on: ${alertsOn}`,
    "",
    "Most wished for",
    wished.length ? wished.map((w, i) => `  ${i + 1}. #${w.id} ${w.name} ♥ ${w.n}`).join("\n") : "  Nobody has saved a piece yet.",
    "",
    `Sold out (${out.length})`,
    out.length ? cap(out) : "  Nothing sold out.",
    "",
    `Low stock, 1-2 left (${low.length})`,
    low.length ? cap(low) : "  Nothing running low.",
  ].join("\n");
  return tg(env, "sendMessage", { chat_id: chat, text });
}

/* ---------------- Public feed for mardajewelry.com ----------------
   Only pieces that everyone can see in the club and that are on_site, after the
   VIP head start. Never a price, never stock numbers. */

const PUBLIC_SQL = `hidden = 0 AND min_tier = 'customer' AND on_site = 1 AND (public_at IS NULL OR public_at <= ?)`;
const cors = { "access-control-allow-origin": "*" };

async function publicCatalog(req, env) {
  const cache = caches.default;
  const hit = await cache.match(req.url);
  if (hit) return hit;
  await ensureClubTables(env);
  await ensureAlbumTables(env);
  const { results } = await env.DB.prepare(
    `SELECT id, name, category, note, photo_key, created_at FROM products WHERE ${PUBLIC_SQL} ORDER BY id DESC LIMIT 200`
  ).bind(now()).all();
  const { results: extra } = await env.DB.prepare(
    "SELECT a.product_id, p.photo_key FROM product_albums a JOIN album_photos p ON p.media_group = a.media_group ORDER BY p.created_at"
  ).all();
  const byId = {};
  for (const e of extra) (byId[e.product_id] = byId[e.product_id] || []).push(e.photo_key);
  const items = results.map((r) => ({
    id: r.id, name: r.name, category: r.category || "", note: r.note || "", added: r.created_at,
    photos: [r.photo_key].concat((byId[r.id] || []).filter((k) => k !== r.photo_key)).filter(Boolean),
  }));
  const res = json({ items }, 200, { ...cors, "cache-control": "public, max-age=300" });
  await cache.put(req.url, res.clone());
  return res;
}

async function publicPhoto(req, key, env) {
  const cache = caches.default;
  const hit = await cache.match(req.url);
  if (hit) return hit;
  await ensureClubTables(env);
  await ensureAlbumTables(env);
  const ok = await env.DB.prepare(
    `SELECT 1 FROM products WHERE photo_key = ? AND ${PUBLIC_SQL}
     UNION ALL
     SELECT 1 FROM album_photos ap JOIN product_albums pa ON pa.media_group = ap.media_group
       JOIN products ON products.id = pa.product_id WHERE ap.photo_key = ? AND ${PUBLIC_SQL.replace(/\b(hidden|min_tier|on_site|public_at)\b/g, "products.$1")}
     LIMIT 1`
  ).bind(key, now(), key, now()).first();
  if (!ok) return new Response("not found", { status: 404, headers: cors });
  const data = await env.PHOTOS.get(key, "arrayBuffer");
  if (!data) return new Response("not found", { status: 404, headers: cors });
  // Short cache, so a piece taken off the site disappears within the hour.
  const res = new Response(data, { headers: { ...cors, "content-type": "image/jpeg", "cache-control": "public, max-age=3600" } });
  await cache.put(req.url, res.clone());
  return res;
}

/* ---------------- Edit a piece with buttons ----------------
   /edit (or ✏️ under "Added #12") → menu → tap what to change → reply with the new value. */

async function editState(env, tgId) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS edit_state (tg_id INTEGER PRIMARY KEY, product_id INTEGER, field TEXT, media_group TEXT, created_at INTEGER)").run();
  const st = await env.DB.prepare("SELECT * FROM edit_state WHERE tg_id = ?").bind(tgId).first();
  if (st && st.created_at < now() - 600) { await setEditState(env, tgId, null); return null; } // forgotten after 10 minutes
  return st;
}
async function setEditState(env, tgId, st) {
  if (!st) return env.DB.prepare("DELETE FROM edit_state WHERE tg_id = ?").bind(tgId).run();
  await env.DB.prepare("INSERT OR REPLACE INTO edit_state (tg_id, product_id, field, media_group, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(tgId, st.product_id, st.field, st.media_group || null, now()).run();
}

async function sendEditPicker(env, chat) {
  const { results } = await env.DB.prepare("SELECT id, name FROM products ORDER BY id DESC LIMIT 12").all();
  if (!results.length) return tg(env, "sendMessage", { chat_id: chat, text: "No pieces yet." });
  const rows = [];
  for (let i = 0; i < results.length; i += 2) {
    rows.push(results.slice(i, i + 2).map((r) => ({ text: `#${r.id} ${r.name}`.slice(0, 40), callback_data: `e:${r.id}:menu` })));
  }
  return tg(env, "sendMessage", { chat_id: chat, text: "Which piece? (Older pieces: /edit 12)", reply_markup: { inline_keyboard: rows } });
}

async function editMenu(env, id) {
  await ensureClubTables(env);
  const p = await env.DB.prepare("SELECT * FROM products WHERE id = ?").bind(id).first();
  if (!p) return null;
  const avail = (await availability(env))[id] ?? 0;
  const { n: extra } = await env.DB.prepare(
    "SELECT COUNT(*) n FROM album_photos ap JOIN product_albums pa ON pa.media_group = ap.media_group WHERE pa.product_id = ? AND ap.photo_key != ?"
  ).bind(id, p.photo_key || "").first();
  const where = p.min_tier === "vip" ? "VIP only" : p.on_site ? "Club + website" : "Club only";
  const text = `✏️ #${p.id} ${p.name}\n` +
    `Category: ${p.category || "–"}\nPrice: ${p.price || "–"}\nDescription: ${p.note || "–"}\n` +
    `Stock: ${p.stock} (${avail} free) · Photos: ${1 + extra}\n${where}${p.hidden ? " · HIDDEN" : ""}\n\nWhat do you want to change?`;
  const b = (t, a) => ({ text: t, callback_data: `e:${id}:${a}` });
  const reply_markup = { inline_keyboard: [
    [b("💰 Price", "price"), b("✏️ Name", "name")],
    [b("🏷 Category", "category"), b("📝 Description", "note")],
    [b("📦 Stock", "stock"), b("🖼 Photos", "photos")],
    [b(p.hidden ? "👁 Show again" : "🙈 Hide", "hide"), ...(p.min_tier === "vip" ? [] : [b(p.on_site ? "🌐 Take off website" : "🌐 Put on website", "site")])],
    [b("✅ Done", "done")],
  ] };
  return { text, reply_markup };
}

async function sendEditMenu(env, chat, id) {
  const m = await editMenu(env, id);
  if (!m) return tg(env, "sendMessage", { chat_id: chat, text: `No piece #${id}. Send /edit to pick one.` });
  return tg(env, "sendMessage", { chat_id: chat, ...m });
}

const ASK = {
  price: "Send the new price, e.g. 1200 (or \"none\" to remove it). Only members see prices.",
  name: "Send the new name.",
  category: "Send the new category, e.g. Fashion Jewelry, Silver, Umbrellas, Perfume, Mascara, Scarves, Bandanas.",
  note: "Send a short description (size, material…), or \"none\" to remove it.",
  stock: "How many are in stock now? Send a number.",
  photos_replace: "Send the new photo, or several together as an album. They replace the current photos.",
  photos_add: "Send the photos to add (one or several together).",
};

async function onEditButton(q, env, id, action) {
  const chat = q.message.chat.id, msgId = q.message.message_id;
  const ack = (text) => tg(env, "answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text } : {}) });
  const refresh = async () => {
    const m = await editMenu(env, id);
    if (!m) return tg(env, "editMessageText", { chat_id: chat, message_id: msgId, text: `#${id} doesn't exist any more.` });
    return tg(env, "editMessageText", { chat_id: chat, message_id: msgId, ...m });
  };
  await ensureClubTables(env);
  if (action === "menu") {
    await ack();
    const m = await editMenu(env, id);
    if (!m) return tg(env, "sendMessage", { chat_id: chat, text: `No piece #${id}.` });
    return tg(env, "sendMessage", { chat_id: chat, ...m });
  }
  if (action === "done") {
    await setEditState(env, q.from.id, null);
    await ack("Saved");
    const p = await env.DB.prepare("SELECT name FROM products WHERE id = ?").bind(id).first();
    return tg(env, "editMessageText", { chat_id: chat, message_id: msgId, text: `✅ #${id} ${p ? p.name : ""} saved.` });
  }
  if (action === "hide" || action === "site") {
    const col = action === "hide" ? "hidden" : "on_site";
    await env.DB.prepare(`UPDATE products SET ${col} = 1 - ${col} WHERE id = ?`).bind(id).run();
    await ack("Done");
    return refresh();
  }
  if (action === "photos") {
    await ack();
    const b = (t, a) => ({ text: t, callback_data: `e:${id}:${a}` });
    return tg(env, "editMessageReplyMarkup", { chat_id: chat, message_id: msgId, reply_markup: { inline_keyboard: [
      [b("🔄 Replace all photos", "photos_replace"), b("➕ Add photos", "photos_add")],
      [b("⬅️ Back", "back")],
    ] } });
  }
  if (action === "back") { await ack(); return refresh(); }
  if (ASK[action]) {
    await setEditState(env, q.from.id, { product_id: id, field: action });
    await ack();
    return tg(env, "sendMessage", { chat_id: chat, text: `#${id}: ${ASK[action]}\n(/cancel to stop)`, reply_markup: { force_reply: true, input_field_placeholder: "New value" } });
  }
  return ack();
}

async function editValue(m, env, st) {
  const chat = m.chat.id, id = st.product_id;
  let val = String(m.text).trim().slice(0, 200);
  const clear = /^(none|-|clear|remove)$/i.test(val);
  if (st.field === "stock") {
    if (!/^\d{1,5}$/.test(val)) return tg(env, "sendMessage", { chat_id: chat, text: "Please send just a number, e.g. 5 (or /cancel)." });
    await env.DB.prepare("UPDATE products SET stock = ? WHERE id = ?").bind(+val, id).run();
    await stockChanged(env, id);
  } else {
    if (st.field === "name" && clear) return tg(env, "sendMessage", { chat_id: chat, text: "A piece needs a name. Send the new name (or /cancel)." });
    if (clear) val = "";
    else if (st.field === "price" && /^\d[\d,.]*$/.test(val)) val = `${Number(val.replace(/,/g, "")).toLocaleString("en-US")} Birr`;
    await env.DB.prepare(`UPDATE products SET ${{ price: "price", name: "name", category: "category", note: "note" }[st.field]} = ? WHERE id = ?`).bind(val, id).run();
  }
  await setEditState(env, m.from.id, null);
  await tg(env, "sendMessage", { chat_id: chat, text: "Saved ✦" });
  return sendEditMenu(env, chat, id);
}

/* Photos sent while editing replace or add to the piece's photos (albums work too).
   Telegram delivers an album as separate messages that can arrive at the same time,
   so everything here is keyed on the album id rather than on order. */
async function editPhoto(m, env, st) {
  const id = st.product_id, chat = m.chat.id;
  const key = await savePhoto(m, env);
  if (!key) return tg(env, "sendMessage", { chat_id: chat, text: "Couldn't read that photo, please try again." });
  await ensureAlbumTables(env);
  const group = m.media_group_id ? String(m.media_group_id) : `p${id}-${m.message_id}`;
  const replacing = st.field === "photos_replace";
  // Exactly one message of an album wins this insert: it starts the new set of photos.
  const r = await env.DB.prepare("INSERT OR IGNORE INTO product_albums (media_group, product_id) VALUES (?, ?)").bind(group, id).run();
  const first = r.meta.changes === 1;
  if (replacing && first) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM product_albums WHERE product_id = ? AND media_group != ?").bind(id, group),
      env.DB.prepare("UPDATE products SET photo_key = ? WHERE id = ?").bind(key, id),
    ]);
  }
  await env.DB.prepare("INSERT INTO album_photos (media_group, photo_key, created_at) VALUES (?, ?, ?)").bind(group, key, now()).run();
  if (m.media_group_id) {
    // Stay in photo mode for the rest of this album only.
    await setEditState(env, m.from.id, { product_id: id, field: st.field, media_group: group });
    if (first) await tg(env, "sendMessage", { chat_id: chat, text: `${replacing ? "Photos replaced" : "Photos added"} for #${id} ✦ Send /edit ${id} to see it again.` });
    return;
  }
  await setEditState(env, m.from.id, null);
  await tg(env, "sendMessage", { chat_id: chat, text: `${replacing ? "Photo replaced" : "Photo added"} ✦` });
  return sendEditMenu(env, chat, id);
}
