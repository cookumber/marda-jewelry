/* Web Push from a Cloudflare Worker, no libraries and no paid services.
   VAPID (RFC 8292) to identify the sender, aes128gcm (RFC 8291) to encrypt the message.
   The VAPID key pair is made once by the worker itself and kept in D1, so there is
   nothing to set up. Set VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY secrets only to override. */

const enc = new TextEncoder();

export const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s) => {
  const str = atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(str, (c) => c.charCodeAt(0));
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/* ---------- VAPID keys ---------- */

let vapidCache = null;
export async function vapidKeys(env) {
  if (vapidCache) return vapidCache;
  let pub = env.VAPID_PUBLIC_KEY, jwk;
  if (pub && env.VAPID_PRIVATE_KEY) {
    const pubBytes = unb64u(pub);
    jwk = { kty: "EC", crv: "P-256", d: env.VAPID_PRIVATE_KEY, x: b64u(pubBytes.slice(1, 33)), y: b64u(pubBytes.slice(33, 65)) };
  } else {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)").run();
    let row = await env.DB.prepare("SELECT v FROM settings WHERE k = 'vapid'").first();
    if (!row) {
      const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const priv = await crypto.subtle.exportKey("jwk", kp.privateKey);
      const raw = await crypto.subtle.exportKey("raw", kp.publicKey);
      const v = JSON.stringify({ pub: b64u(raw), jwk: { kty: "EC", crv: "P-256", d: priv.d, x: priv.x, y: priv.y } });
      // If two requests race, the first one wins and both read it back.
      await env.DB.prepare("INSERT OR IGNORE INTO settings (k, v) VALUES ('vapid', ?)").bind(v).run();
      row = await env.DB.prepare("SELECT v FROM settings WHERE k = 'vapid'").first();
    }
    const v = JSON.parse(row.v);
    pub = v.pub; jwk = v.jwk;
  }
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  vapidCache = { pub, key };
  return vapidCache;
}

const jwtCache = {};
async function vapidAuth(env, endpoint) {
  const aud = new URL(endpoint).origin;
  const { pub, key } = await vapidKeys(env);
  const t = Math.floor(Date.now() / 1000);
  const c = jwtCache[aud];
  if (c && c.exp - t > 3600) return c.header;
  const exp = t + 12 * 3600;
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp, sub: env.VAPID_SUBJECT || "https://mardajewelry.com" })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(head + "." + body));
  const header = `vapid t=${head}.${body}.${b64u(sig)}, k=${pub}`;
  jwtCache[aud] = { exp, header };
  return header;
}

/* ---------- Encryption (aes128gcm) ---------- */

// One ephemeral key pair per worker run keeps CPU low on the free plan; every
// message still gets its own random salt, so each one has its own key.
let ephemeral = null;
async function ephemeralKey() {
  if (!ephemeral) {
    const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    ephemeral = { kp, pub: new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)) };
  }
  return ephemeral;
}

export async function encrypt(p256dh, auth, plaintext) {
  const uaPub = unb64u(p256dh);
  const authSecret = unb64u(auth);
  const { kp, pub: asPub } = await ephemeralKey();
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, kp.privateKey, 256));

  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode("WebPush: info\0"), uaPub, asPub, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, enc.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16);
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12);

  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const data = concat(enc.encode(plaintext), new Uint8Array([2]));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, data));
  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096
  return concat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

/* Send one message. Returns the push service's HTTP status (201 = delivered,
   404/410 = the subscription is gone and should be deleted). */
export async function sendPush(env, sub, payload) {
  const body = await encrypt(sub.p256dh, sub.auth, JSON.stringify(payload));
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      authorization: await vapidAuth(env, sub.endpoint),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(payload.ttl || 86400),
      urgency: payload.urgent ? "high" : "normal",
      ...(payload.tag ? { topic: String(payload.tag).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) } : {}),
    },
    body,
  });
  return r.status;
}

/* Push services real browsers use. Anything else is refused, so the worker
   never posts to an address a visitor made up. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/, /(^|\.)push\.services\.mozilla\.com$/];
export function validEndpoint(endpoint, env) {
  try {
    const u = new URL(endpoint);
    if (env.TG_LOG && u.hostname === "127.0.0.1") return true; // local testing only
    return u.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch (e) { return false; }
}
