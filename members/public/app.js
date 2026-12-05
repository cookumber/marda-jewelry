(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  // One random id per phone/browser, used for the device limit.
  var deviceId = store.get("marda.device");
  if (!deviceId) {
    var b = new Uint8Array(16); crypto.getRandomValues(b);
    deviceId = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    store.set("marda.device", deviceId);
  }

  function show(id) {
    ["s-login", "s-wait", "s-app"].forEach(function (s) { $(s).hidden = s !== id; });
  }

  var me = null, items = [], timer = null;

  async function api(path, opts) {
    var r = await fetch(path, Object.assign({ credentials: "same-origin" }, opts || {}));
    return { status: r.status, data: await r.json().catch(function () { return {}; }) };
  }

  /* ---------- Login ---------- */
  async function startLogin() {
    var r = await api("/api/auth/start", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: deviceId })
    });
    if (!r.data.token) { $("tg-link").textContent = "Something went wrong, tap to retry"; return; }
    store.set("marda.token", r.data.token);
    $("tg-link").href = $("tg-again").href = r.data.link;
  }

  $("tg-link").addEventListener("click", function () {
    show("s-wait");
    setWait("Check Telegram", "Tap Start in the Marda bot, then share your phone number. Come back here afterwards.");
    poll();
  });
  $("restart").addEventListener("click", function () { store.del("marda.token"); boot(); });

  function setWait(t, txt) { $("wait-title").textContent = t; $("wait-text").textContent = txt; }

  function poll() {
    clearTimeout(timer);
    var token = store.get("marda.token");
    if (!token) return boot();
    api("/api/auth/status?token=" + encodeURIComponent(token)).then(function (r) {
      var s = r.data.state;
      if (s === "ok") { store.del("marda.token"); return loadApp(); }
      if (s === "expired") { store.del("marda.token"); return boot(); }
      if (s === "pending") setWait("Waiting for approval", "Thank you! We'll approve you shortly. This page updates by itself.");
      if (s === "device") setWait("New device", "You already use Marda on other devices, so we need to approve this one. This page updates by itself.");
      if (s === "rejected" || s === "paused") {
        setWait("Account not active", "Please call us on +251 911 101 071 or visit the stand in Megenagna.");
        return;
      }
      timer = setTimeout(poll, 4000);
    }).catch(function () { timer = setTimeout(poll, 8000); });
  }

  /* ---------- Catalog ---------- */
  async function loadApp() {
    var r = await api("/api/catalog");
    if (r.status === 401) return boot(true);
    me = r.data.me; items = r.data.items || [];
    $("tier").hidden = me.tier !== "vip";
    var cats = [];
    items.forEach(function (i) { if (i.category && cats.indexOf(i.category) < 0) cats.push(i.category); });
    $("chips").innerHTML = ["All"].concat(cats).map(function (c, i) {
      return '<button type="button" class="chip' + (i ? "" : " is-on") + '" data-c="' + esc(c) + '">' + esc(c) + "</button>";
    }).join("");
    $("chips").hidden = cats.length < 2;
    render("All");
    show("s-app");
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function render(cat) {
    var list = cat === "All" ? items : items.filter(function (i) { return i.category === cat; });
    $("empty").hidden = list.length > 0;
    $("grid").innerHTML = list.map(function (i) {
      return '<button type="button" class="card" data-id="' + i.id + '">' +
        '<canvas class="card__img" data-key="' + esc(i.photo_key) + '"></canvas>' +
        (i.min_tier === "vip" ? '<span class="badge badge--card">VIP</span>' : "") +
        ((i.photos || []).length > 1 ? '<span class="count">' + i.photos.length + " photos</span>" : "") +
        '<span class="card__name">' + esc(i.name) + "</span>" +
        (i.price ? '<span class="card__price">' + esc(i.price) + "</span>" : "") +
        "</button>";
    }).join("");
    lazy();
  }

  $("chips").addEventListener("click", function (e) {
    var b = e.target.closest("[data-c]"); if (!b) return;
    Array.prototype.forEach.call(document.querySelectorAll(".chip"), function (x) { x.classList.toggle("is-on", x === b); });
    render(b.getAttribute("data-c"));
  });

  /* Photos are drawn onto a canvas with the viewer's phone number across them,
     so any screenshot that leaks shows who it came from. */
  var cache = {};
  function getImage(key) {
    if (!cache[key]) {
      cache[key] = fetch("/api/photo/" + encodeURIComponent(key), { credentials: "same-origin" })
        .then(function (r) {
          if (r.status === 403) { boot(true); throw new Error("paused"); }
          if (!r.ok) throw new Error("photo");
          return r.blob();
        })
        .then(function (b) { return createImageBitmap(b); });
    }
    return cache[key];
  }

  // Set to true to put the viewer's phone number across every photo.
  var WATERMARK = false;

  function draw(canvas, bmp, square) {
    var w = bmp.width, h = bmp.height, sx = 0, sy = 0;
    if (square) { var s = Math.min(w, h); sx = (w - s) / 2; sy = (h - s) / 2; w = h = s; }
    var max = square ? 600 : 1400, k = Math.min(1, max / Math.max(w, h));
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
    var c = canvas.getContext("2d");
    c.drawImage(bmp, sx, sy, w, h, 0, 0, canvas.width, canvas.height);
    if (!WATERMARK) return;
    var mark = "MARDA · " + (me && me.phone ? me.phone : "");
    c.save();
    c.translate(canvas.width / 2, canvas.height / 2);
    c.rotate(-Math.PI / 6);
    var fs = Math.max(13, canvas.width / 20);
    c.font = "500 " + fs + "px Jost, sans-serif";
    c.textAlign = "center";
    c.lineJoin = "round";
    c.lineWidth = Math.max(2, fs / 7);
    c.strokeStyle = "rgba(0,0,0,0.28)";
    c.fillStyle = "rgba(255,255,255,0.42)";
    var step = fs * 3.6;
    var gap = c.measureText(mark).width + fs * 2.5;
    for (var y = -canvas.height; y < canvas.height; y += step) {
      var off = (Math.round(y / step) % 2) * gap / 2;
      for (var x = -canvas.width - off; x < canvas.width; x += gap) {
        c.strokeText(mark, x, y); c.fillText(mark, x, y);
      }
    }
    c.restore();
  }

  var io = "IntersectionObserver" in window ? new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      var cv = e.target;
      getImage(cv.getAttribute("data-key")).then(function (bmp) { draw(cv, bmp, true); cv.classList.add("is-in"); }).catch(function () {});
    });
  }, { rootMargin: "200px" }) : null;

  function lazy() {
    Array.prototype.forEach.call(document.querySelectorAll("canvas[data-key]"), function (cv) {
      if (io) io.observe(cv);
      else getImage(cv.getAttribute("data-key")).then(function (bmp) { draw(cv, bmp, true); }).catch(function () {});
    });
  }

  $("grid").addEventListener("click", function (e) {
    var b = e.target.closest("[data-id]"); if (!b) return;
    var it = items.filter(function (i) { return String(i.id) === b.getAttribute("data-id"); })[0];
    $("v-cat").textContent = it.category || "";
    $("v-name").textContent = it.name;
    $("v-price").textContent = it.price || "";
    $("v-note").textContent = it.note || "Visit our stand in Megenagna to try it on.";
    var cv = $("viewer-canvas"); cv.width = cv.height = 1;
    var keys = it.photos && it.photos.length ? it.photos : [it.photo_key];
    function showKey(k) { getImage(k).then(function (bmp) { draw(cv, bmp, false); }).catch(function () {}); }
    showKey(keys[0]);
    $("v-thumbs").innerHTML = keys.length > 1 ? keys.map(function (k, n) {
      return '<button type="button" class="thumb' + (n ? "" : " is-on") + '" data-k="' + esc(k) + '">' + (n + 1) + "</button>";
    }).join("") : "";
    $("v-thumbs").onclick = function (e) {
      var t = e.target.closest("[data-k]"); if (!t) return;
      Array.prototype.forEach.call(this.children, function (x) { x.classList.toggle("is-on", x === t); });
      showKey(t.getAttribute("data-k"));
    };
    $("viewer").showModal();
  });
  $("viewer").addEventListener("click", function (e) {
    if (e.target === this || e.target.closest("[data-close]")) this.close();
  });

  // Discourage the easy ways of saving photos.
  document.addEventListener("contextmenu", function (e) { if (e.target.tagName === "CANVAS") e.preventDefault(); });

  $("logout").addEventListener("click", async function () {
    await api("/api/logout", { method: "POST" });
    cache = {}; boot();
  });

  /* ---------- Start ---------- */
  async function boot(force) {
    clearTimeout(timer);
    if (!force) {
      var r = await api("/api/me");
      if (r.status === 200) return loadApp();
    }
    if (store.get("marda.token")) { show("s-wait"); return poll(); }
    show("s-login");
    startLogin();
  }
  boot();

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(function () {});
})();
