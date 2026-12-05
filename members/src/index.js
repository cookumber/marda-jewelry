/* Marda Club worker: login through Telegram, approvals by the owner, tiers,
   device limits, members-only photos and scraper alerts. */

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

      const s = await session(req, env);
      if (p === "/api/me") return s ? json({ name: s.name, phone: s.phone, tier: s.tier }) : json({ error: "login" }, 401);
      if (!s) return json({ error: "login" }, 401);
      if (p === "/api/catalog") return catalog(s, env);
      if (p.startsWith("/api/photo/")) return photo(s, decodeURIComponent(p.slice(11)), env);
      if (p === "/api/pay-info") return payInfo(env);
      if (p === "/api/reserve" && req.method === "POST") return reserve(s, req, env);
      return json({ error: "not found" }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: "server" }, 500);
    }
  },

  // Daily (see [triggers] in wrangler.toml): remind the owner about holds that have run out.
  async scheduled(event, env) {
    await ensureReservationTables(env);
    const { results } = await env.DB.prepare(
      `SELECT r.id, r.hold_until, p.name pname, u.name, u.phone FROM reservations r
       JOIN products p ON p.id = r.product_id JOIN users u ON u.id = r.user_id
       WHERE r.status = 'confirmed' AND r.hold_until < ?`
    ).bind(now()).all();
    for (const r of results) {
      await notifyAdmins(env, {
        text: `⏰ Hold ended: ${r.pname} for ${who(r)}. Did they collect it?`,
        reply_markup: resButtons(r.id, "confirmed"),
      });
    }
  },
};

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
  if (sid) await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sid).run();
  return json({ ok: true }, 200, { "set-cookie": "sid=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax" });
}

/* ---------------- Login flow ----------------
   1. App calls /api/auth/start with its device id and gets a one-time token.
   2. Customer opens t.me/<bot>?start=<token> and shares their phone number.
      Telegram guarantees it is their own number.
   3. Owner approves in Telegram. App polls /api/auth/status and gets a session. */

async function authStart(req, env) {
  const { deviceId } = await req.json().catch(() => ({}));
  if (!deviceId || !/^[a-f0-9]{32}$/.test(deviceId)) return json({ error: "device" }, 400);
  const token = rid(12);
  await env.DB.prepare("INSERT INTO login_tokens (token, device_id, created_at) VALUES (?, ?, ?)")
    .bind(token, deviceId, now()).run();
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
  const rank = TIER_RANK[s.tier] || 1;
  const { results } = await env.DB.prepare(
    "SELECT id, name, category, price, note, min_tier, photo_key, created_at FROM products WHERE hidden = 0 ORDER BY id DESC"
  ).all();
  const items = results.filter((r) => (TIER_RANK[r.min_tier] || 1) <= rank);
  await ensureAlbumTables(env);
  const { results: extra } = await env.DB.prepare(
    "SELECT a.product_id, p.photo_key FROM product_albums a JOIN album_photos p ON p.media_group = a.media_group ORDER BY p.created_at"
  ).all();
  const byId = {};
  for (const e of extra) (byId[e.product_id] = byId[e.product_id] || []).push(e.photo_key);
  await ensureReservationTables(env);
  const { results: mine } = await env.DB.prepare(
    "SELECT product_id, status, hold_until FROM reservations WHERE user_id = ? AND status IN ('pending','confirmed')"
  ).bind(s.id).all();
  const mineBy = {};
  for (const r of mine) mineBy[r.product_id] = r;
  const avail = await availability(env);
  for (const it of items) {
    it.available = avail[it.id] ?? 0;
    if (it.available <= 0) it.reserved = true;
    const r = mineBy[it.id];
    if (r) it.my_reservation = { status: r.status, hold_until: r.hold_until };
    it.photos = [it.photo_key].concat((byId[it.id] || []).filter((k) => k !== it.photo_key));
  }
  return json({ me: { name: s.name, phone: s.phone, tier: s.tier }, items });
}

async function photo(s, key, env) {
  await ensureAlbumTables(env);
  const p = await env.DB.prepare(
    `SELECT min_tier FROM products WHERE photo_key = ? AND hidden = 0
     UNION ALL
     SELECT pr.min_tier FROM album_photos ap
       JOIN product_albums pa ON pa.media_group = ap.media_group
       JOIN products pr ON pr.id = pa.product_id AND pr.hidden = 0
     WHERE ap.photo_key = ? LIMIT 1`
  ).bind(key, key).first();
  if (!p || (TIER_RANK[p.min_tier] || 1) > (TIER_RANK[s.tier] || 1)) return json({ error: "not found" }, 404);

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
    const t = await env.DB.prepare("SELECT * FROM login_tokens WHERE tg_id = ? ORDER BY created_at DESC LIMIT 1").bind(m.from.id).first();
    const dev = t ? await ensureDevice(env, u, t.device_id) : "none";

    if (u.status === "pending") {
      await notifyAdmins(env, {
        text: `✨ New sign-up: ${who(u)}${m.from.username ? " @" + m.from.username : ""}`,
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
  if (m.photo) return addProduct(m, env);
  if (text === "/help") {
    return tg(env, "sendMessage", { chat_id: chat, text:
      "Add a piece: send a photo (or an album of several photos) with a caption like\nWoven Hoops | Fashion Jewelry | 850 Birr | stock 5 | vip\n(price, stock and vip are optional; stock is 1 if left out; put the caption on one photo of an album)\n\n" +
      "/list  latest pieces with stock\n/stock 12 5  set piece #12 to 5 in stock\n/sold 12  one sold at the stand\n/reservations  open reservations\n/hide 12  hide piece #12\n/show 12  show it again\n/pending  people waiting\n/vip +2519...  make someone VIP" +
      (isOwner(env, m.from.id) ? "\n\nOwner only:\n/addadmin +2519...  add a manager\n/removeadmin +2519...  remove a manager\n/admins  list managers" : "") });
  }
  if (text === "/list") {
    await ensureReservationTables(env);
    const avail = await availability(env);
    const { results } = await env.DB.prepare("SELECT id, name, price, min_tier, hidden, stock FROM products ORDER BY id DESC LIMIT 30").all();
    return tg(env, "sendMessage", { chat_id: chat, text: results.map((r) => `#${r.id} ${r.name}${r.price ? " · " + r.price : ""} · ${avail[r.id] ?? 0}/${r.stock} free${r.min_tier === "vip" ? " · VIP" : ""}${r.hidden ? " · hidden" : ""}`).join("\n") || "No pieces yet." });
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
    return tg(env, "sendMessage", { chat_id: chat, text: r.meta.changes ? `#${mm[1]} now has ${mm[2]} in stock.` : `No piece #${mm[1]}.` });
  }
  if ((mm = text.match(/^\/sold (\d+)/))) {
    await ensureReservationTables(env);
    await env.DB.prepare("UPDATE products SET stock = MAX(0, stock - 1) WHERE id = ?").bind(+mm[1]).run();
    const p = await env.DB.prepare("SELECT name, stock FROM products WHERE id = ?").bind(+mm[1]).first();
    return tg(env, "sendMessage", { chat_id: chat, text: p ? `Sold one ${p.name}. ${p.stock} left.` : `No piece #${mm[1]}.` });
  }
  if (text === "/reservations") {
    await ensureReservationTables(env);
    const { results } = await env.DB.prepare(
      `SELECT r.id, r.status, r.txn, r.hold_until, p.name pname, u.name, u.phone FROM reservations r
       JOIN products p ON p.id = r.product_id JOIN users u ON u.id = r.user_id
       WHERE r.status IN ('pending','confirmed') ORDER BY r.id DESC`
    ).all();
    if (!results.length) return tg(env, "sendMessage", { chat_id: chat, text: "No open reservations." });
    for (const r of results) {
      await tg(env, "sendMessage", { chat_id: chat,
        text: `#${r.id} ${r.pname} · ${who(r)} · ${r.status === "pending" ? "waiting for you (txn " + r.txn + ")" : "held"}`,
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
  const stockRe = /^(?:stock|qty|x)\s*(\d+)$|^(\d+)\s*(?:pcs?|pieces|in stock)$/i;
  const stockPart = parts.find((x) => stockRe.test(x));
  const stockM = stockPart ? stockPart.match(stockRe) : null;
  const stock = stockM ? parseInt(stockM[1] || stockM[2], 10) : 1;
  const rest = parts.filter((x) => x.toLowerCase() !== "vip" && x !== stockPart);
  await ensureReservationTables(env);
  const r = await env.DB.prepare(
    "INSERT INTO products (name, category, price, min_tier, photo_key, stock, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id"
  ).bind(rest[0], rest[1] || "", rest[2] || "", vip ? "vip" : "customer", key, stock, now()).first();
  if (group) await env.DB.prepare("INSERT OR REPLACE INTO product_albums (media_group, product_id) VALUES (?, ?)").bind(group, r.id).run();
  return tg(env, "sendMessage", { chat_id: m.chat.id, text: `Added #${r.id} ${rest[0]} · ${stock} in stock${vip ? " (VIP only)" : ""}${group ? " with all album photos" : ""} ✦` });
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
  await ensureReservationTables(env);
  const form = await req.formData();
  const productId = parseInt(form.get("productId"), 10);
  const txn = String(form.get("txn") || "").trim().slice(0, 80);
  const file = form.get("proof");
  if (!productId || !txn) return json({ error: "Please enter the transaction number." }, 400);
  if (!file || typeof file === "string" || file.size > 4 * 1024 * 1024) return json({ error: "Please attach the payment screenshot." }, 400);

  const p = await env.DB.prepare("SELECT * FROM products WHERE id = ? AND hidden = 0").bind(productId).first();
  if (!p || (TIER_RANK[p.min_tier] || 1) > (TIER_RANK[s.tier] || 1)) return json({ error: "not found" }, 404);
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
    "INSERT INTO reservations (product_id, user_id, txn, proof_key, amount, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id"
  ).bind(productId, s.id, txn, proofKey, amount, now()).first();

  const caption = `🧾 Reservation #${r.id}\nTxn: ${txn}\n${p.name}${amount ? " · " + amount : ""}\nFrom ${who(s)}\n\nCheck the transaction in your Telebirr/bank app before confirming.`;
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
  const days = parseInt(env.HOLD_DAYS || "3", 10) || 3;
  if (action === "ok") {
    if (r.status !== "pending") return `#${r.id} was already ${r.status}`;
    const until = now() + days * DAY;
    await env.DB.prepare("UPDATE reservations SET status = 'confirmed', hold_until = ? WHERE id = ?").bind(until, r.id).run();
    const date = new Date(until * 1000).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "Africa/Addis_Ababa" });
    await tg(env, "sendMessage", { chat_id: r.tg_id, text: `✦ Payment confirmed! ${r.pname} is held for you until ${date}. See you at the stand in Megenagna.` });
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
  if (action === "no") {
    await tg(env, "sendMessage", { chat_id: r.tg_id, text: `We couldn't confirm the payment for ${r.pname}. Please call us on +251 911 101 071 and we'll sort it out.` });
  }
  return `#${r.id} ${r.pname} for ${who(r)}: ${map[action]}`;
}

async function onButton(q, env) {
  if (!(await isAdmin(env, q.from.id))) return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Not allowed" });
  const [kind, id, action] = q.data.split(":");
  let result = "";
  const by = q.from.first_name || "A manager";
  // Let the other managers know what was done, so nobody handles it twice.
  const tellOthers = (msg) => notifyAdmins(env, { text: `${by}: ${msg}` }, q.from.id);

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
