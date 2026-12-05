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
      return json({ error: "not found" }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: "server" }, 500);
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
    await tg(env, "sendMessage", {
      chat_id: env.ADMIN_CHAT_ID,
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
  for (const it of items) {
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
  const t = now();
  await env.DB.prepare("INSERT INTO views (user_id, ts) VALUES (?, ?)").bind(s.id, t).run();
  const { n } = await env.DB.prepare("SELECT COUNT(*) n FROM views WHERE user_id = ? AND ts > ?").bind(s.id, t - 600).first();
  if (n > parseInt(env.SCRAPE_LIMIT || "120", 10)) {
    await env.DB.prepare("UPDATE users SET status = 'paused' WHERE id = ?").bind(s.id).run();
    await tg(env, "sendMessage", {
      chat_id: env.ADMIN_CHAT_ID,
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
const isAdmin = (env, id) => String(id) === String(env.ADMIN_CHAT_ID);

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
      await tg(env, "sendMessage", {
        chat_id: env.ADMIN_CHAT_ID,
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

  if (!isAdmin(env, chat)) return;

  /* Owner commands */
  if (m.photo) return addProduct(m, env);
  if (text === "/help") {
    return tg(env, "sendMessage", { chat_id: chat, text:
      "Add a piece: send a photo (or an album of several photos) with a caption like\nWoven Hoops | Fashion Jewelry | 850 Birr | vip\n(price and vip are optional; put the caption on one photo of the album)\n\n" +
      "/list  latest pieces\n/hide 12  hide piece #12\n/show 12  show it again\n/pending  people waiting\n/vip +2519...  make someone VIP" });
  }
  if (text === "/list") {
    const { results } = await env.DB.prepare("SELECT id, name, price, min_tier, hidden FROM products ORDER BY id DESC LIMIT 30").all();
    return tg(env, "sendMessage", { chat_id: chat, text: results.map((r) => `#${r.id} ${r.name}${r.price ? " · " + r.price : ""}${r.min_tier === "vip" ? " · VIP" : ""}${r.hidden ? " · hidden" : ""}`).join("\n") || "No pieces yet." });
  }
  let mm;
  if ((mm = text.match(/^\/(hide|show) (\d+)/))) {
    await env.DB.prepare("UPDATE products SET hidden = ? WHERE id = ?").bind(mm[1] === "hide" ? 1 : 0, +mm[2]).run();
    return tg(env, "sendMessage", { chat_id: chat, text: `#${mm[2]} is now ${mm[1] === "hide" ? "hidden" : "visible"}.` });
  }
  if ((mm = text.match(/^\/vip (\+?\d+)/))) {
    const phone = "+" + mm[1].replace(/^\+/, "");
    const r = await env.DB.prepare("UPDATE users SET tier = 'vip' WHERE phone = ?").bind(phone).run();
    return tg(env, "sendMessage", { chat_id: chat, text: r.meta.changes ? `${phone} is now VIP.` : `No member with ${phone}.` });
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
  const rest = parts.filter((x) => x.toLowerCase() !== "vip");
  const r = await env.DB.prepare(
    "INSERT INTO products (name, category, price, min_tier, photo_key, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id"
  ).bind(rest[0], rest[1] || "", rest[2] || "", vip ? "vip" : "customer", key, now()).first();
  if (group) await env.DB.prepare("INSERT OR REPLACE INTO product_albums (media_group, product_id) VALUES (?, ?)").bind(group, r.id).run();
  return tg(env, "sendMessage", { chat_id: m.chat.id, text: `Added #${r.id} ${rest[0]}${vip ? " (VIP only)" : ""}${group ? " with all album photos" : ""} ✦` });
}

async function onButton(q, env) {
  if (!isAdmin(env, q.from.id)) return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Not allowed" });
  const [kind, id, action] = q.data.split(":");
  let result = "";

  if (kind === "u") {
    const u = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(+id).first();
    if (!u) return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Not found" });
    if (action === "reject") {
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET status = 'rejected' WHERE id = ?").bind(u.id),
        env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
      ]);
      result = `❌ ${who(u)} rejected`;
    } else {
      const tier = action === "vip" ? "vip" : u.tier;
      await env.DB.prepare("UPDATE users SET status = 'approved', tier = ? WHERE id = ?").bind(tier, u.id).run();
      result = `✅ ${who(u)} approved${tier === "vip" ? " as VIP" : ""}`;
      await tg(env, "sendMessage", { chat_id: u.tg_id, text: "You're approved! Open the Marda app to see the collection ✦" });
    }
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
  return tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: result });
}
