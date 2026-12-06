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

  var me = null, items = [], timer = null, payInfo = null, current = null, earlyHours = 24;

  // Links can open a piece (?p=12), your reservations (?mine=1) or new arrivals (?new=1).
  // ?join=stand comes from the QR code at the stand.
  var params = new URLSearchParams(location.search);
  if (params.get("join")) store.set("marda.src", params.get("join"));
  var deepLink = { p: params.get("p"), mine: params.get("mine"), fresh: params.get("new") };
  if (location.search) history.replaceState(null, "", "/");

  async function api(path, opts) {
    var r = await fetch(path, Object.assign({ credentials: "same-origin" }, opts || {}));
    return { status: r.status, data: await r.json().catch(function () { return {}; }) };
  }

  /* ---------- Login ---------- */
  async function startLogin() {
    var r = await api("/api/auth/start", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: deviceId, src: store.get("marda.src") || undefined })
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
    store.del("marda.src");
    me = r.data.me; items = r.data.items || [];
    if (r.data.early_hours != null) earlyHours = r.data.early_hours;
    if (!payInfo) { var pi = await api("/api/pay-info"); payInfo = pi.data || {}; }
    $("tier").hidden = me.tier !== "vip";
    var start = deepLink.mine && items.some(function (i) { return i.my_reservation; }) ? "__mine" : "All";
    buildChips(start);
    render(start);
    show("s-app");
    lastLoad = Date.now();
    alertsInit();
    if (deepLink.p) {
      var it = items.filter(function (i) { return String(i.id) === String(deepLink.p); })[0];
      if (it) openViewer(it);
    }
    deepLink = {};
  }

  var SAVED = "__saved", MINE = "__mine";
  function activeChip() {
    var on = document.querySelector(".chip.is-on");
    return on ? on.getAttribute("data-c") : "All";
  }
  function buildChips(active) {
    var cats = [];
    items.forEach(function (i) { if (i.category && cats.indexOf(i.category) < 0) cats.push(i.category); });
    var list = [["All", "All"]];
    if (items.some(function (i) { return i.my_reservation; })) list.push([MINE, "My reservations"]);
    if (items.some(function (i) { return i.wished; })) list.push([SAVED, "♥ Saved"]);
    cats.forEach(function (c) { list.push([c, c]); });
    if (!list.some(function (c) { return c[0] === active; })) active = "All";
    $("chips").innerHTML = list.map(function (c) {
      return '<button type="button" class="chip' + (c[0] === active ? " is-on" : "") + '" data-c="' + esc(c[0]) + '">' + esc(c[1]) + "</button>";
    }).join("");
    $("chips").hidden = list.length < 2;
    return active;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function render(cat) {
    var list = cat === "All" ? items
      : cat === SAVED ? items.filter(function (i) { return i.wished; })
      : cat === MINE ? items.filter(function (i) { return i.my_reservation; })
      : items.filter(function (i) { return i.category === cat; });
    $("empty").hidden = list.length > 0;
    $("grid").innerHTML = list.map(function (i) {
      return '<button type="button" class="card" data-id="' + i.id + '">' +
        '<canvas class="card__img" data-key="' + esc(i.photo_key) + '"></canvas>' +
        (i.min_tier === "vip" ? '<span class="badge badge--card">VIP</span>'
          : i.early_until ? '<span class="badge badge--early">Early</span>' : "") +
        (i.wished ? '<span class="heart" aria-label="Saved">♥</span>' : "") +
        (i.my_reservation ? '<span class="tag tag--mine">' + (i.my_reservation.status === "confirmed" ? "Held for you" : "Awaiting confirmation") + "</span>"
          : "") +
        ((i.photos || []).length > 1 ? '<span class="count">' + i.photos.length + " photos</span>" : "") +
        '<span class="card__name">' + esc(i.name) + "</span>" +
        (i.price ? '<span class="card__price">' + esc(i.price) + "</span>" : "") +
        '<span class="card__stock' + (i.reserved ? " is-out" : i.available <= 3 ? " is-low" : "") + '">' +
          (i.reserved ? "Sold out" : i.available === 1 ? "Last one" : i.available <= 3 ? "Only " + i.available + " left" : "In stock") + "</span>" +
        "</button>";
    }).join("");
    lazy();
  }

  $("res-gift").addEventListener("change", function () { $("res-giftbox").hidden = !this.checked; });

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
        .then(function (b) { return createImageBitmap(b); })
        .then(function (bmp) { return monoReady.then(function () { return bmp; }); });
    }
    return cache[key];
  }

  // Set to true to put the viewer's phone number across every photo.
  var WATERMARK = false;

  // Small Marda monogram drawn into the corner of every photo.
  var mono = new Image();
  var monoReady = new Promise(function (res) { mono.onload = mono.onerror = res; setTimeout(res, 3000); });
  mono.src = "/img/monogram.png";

  // Every photo is shown as a centred square, so the collection looks even.
  function draw(canvas, bmp, small) {
    var w = bmp.width, h = bmp.height, s = Math.min(w, h), sx = (w - s) / 2, sy = (h - s) / 2;
    var size = Math.round(Math.min(s, small ? 600 : 1200));
    canvas.width = canvas.height = size;
    var c = canvas.getContext("2d");
    c.drawImage(bmp, sx, sy, s, s, 0, 0, size, size);
    if (mono.complete && mono.naturalWidth) {
      var mw = size * 0.085, mh = mw * mono.naturalHeight / mono.naturalWidth, pad = size * 0.035;
      c.save(); c.globalAlpha = 0.78; c.shadowColor = "rgba(0,0,0,.55)"; c.shadowBlur = size * 0.01;
      c.drawImage(mono, size - mw - pad, size - mh - pad, mw, mh);
      c.restore();
    }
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
    openViewer(it);
  });

  function fmtWhen(ts) {
    try { return new Date(ts * 1000).toLocaleString(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" }); } catch (e) { return ""; }
  }

  function openViewer(it) {
    $("v-early").hidden = !it.early_until;
    if (it.early_until) $("v-early").textContent = "VIP early access. Everyone else sees this from " + fmtWhen(it.early_until) + ".";
    $("v-cat").textContent = it.category || "";
    $("v-name").textContent = it.name;
    $("v-price").textContent = it.price || "";
    $("v-note").textContent = it.note || "Visit our stand in Megenagna to try it on.";
    vKeys = it.photos && it.photos.length ? it.photos : [it.photo_key];
    resetFrame();
    showKey(0);
    vKeys.slice(1).forEach(function (k) { getImage(k).catch(function () {}); }); // ready before the swipe
    $("v-thumbs").innerHTML = vKeys.length > 1 ? vKeys.map(function (k, n) {
      return '<button type="button" class="thumb' + (n ? "" : " is-on") + '" data-n="' + n + '">' + (n + 1) + "</button>";
    }).join("") : "";
    $("v-frame").classList.toggle("is-many", vKeys.length > 1);
    current = it;
    setupReserve(it);
    setupWish(it);
    if (!$("viewer").open) $("viewer").showModal();
  }

  /* ---------- Photo gallery: swipe (loops last → first), arrows, numbers ----------
     Two canvases sit side by side: the next photo is drawn into the hidden one
     first, then both slide together, so there is never a blank frame. */
  var vKeys = [], vAt = 0, sliding = false;
  var cvA = $("viewer-canvas"), cvB = $("viewer-canvas2"), cur = cvA, nxt = cvB, nxtIdx = -1;
  var EASE = "transform .34s cubic-bezier(.22,.61,.36,1)";
  function place(el, x, anim) {
    el.style.transition = anim ? EASE : "none";
    el.style.transform = "translate3d(" + x + "px,0,0)";
  }
  function hide(el) { el.style.transition = "none"; el.style.transform = "translate3d(300%,0,0)"; }
  function frameW() { return $("v-frame").clientWidth || 1; }
  function wrap(n) { return (n + vKeys.length) % vKeys.length; }
  function paintThumbs() {
    Array.prototype.forEach.call($("v-thumbs").children, function (x) { x.classList.toggle("is-on", +x.getAttribute("data-n") === vAt); });
  }
  function resetFrame() {
    cur = cvA; nxt = cvB; nxtIdx = -1; sliding = false;
    cur.width = cur.height = 1;
    place(cur, 0); hide(nxt);
  }
  function showKey(n) {
    vAt = wrap(n);
    var key = vKeys[vAt], el = cur;
    getImage(key).then(function (bmp) { if (vKeys[vAt] === key && cur === el) draw(el, bmp, false); }).catch(function () {});
    paintThumbs();
  }
  // Draw photo n into the hidden canvas (photos are already loaded, so this is instant).
  function prep(n) {
    n = wrap(n);
    if (nxtIdx === n) return Promise.resolve();
    nxtIdx = n;
    var key = vKeys[n], el = nxt;
    return getImage(key).then(function (bmp) { if (nxtIdx === n && nxt === el) draw(el, bmp, false); }).catch(function () {});
  }
  function slideTo(dir, target, fromX) {
    if (sliding || vKeys.length < 2) return;
    var n = wrap(target == null ? vAt + dir : target), W = frameW();
    sliding = true;
    prep(n).then(function () {
      place(cur, fromX || 0); place(nxt, dir * W + (fromX || 0));
      void nxt.offsetWidth;
      place(cur, -dir * W, true); place(nxt, 0, true);
      setTimeout(function () {
        var old = cur; cur = nxt; nxt = old;
        nxtIdx = vAt; vAt = n;
        hide(nxt);
        paintThumbs();
        sliding = false;
      }, 350);
    });
  }
  (function () {
    var frame = $("v-frame"), x0 = null, y0 = 0, dx = 0, lock = null, dir = 0;
    frame.addEventListener("touchstart", function (e) {
      if (e.touches.length > 1 || vKeys.length < 2 || sliding) return;
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; lock = null; dir = 0;
    }, { passive: true });
    frame.addEventListener("touchmove", function (e) {
      if (x0 == null) return;
      var mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
      if (!lock && (Math.abs(mx) > 8 || Math.abs(my) > 8)) lock = Math.abs(mx) > Math.abs(my) ? "x" : "y";
      if (lock !== "x") return;
      e.preventDefault();
      dx = mx;
      var d = mx < 0 ? 1 : -1;
      if (d !== dir) { dir = d; prep(vAt + dir); }
      place(cur, dx); place(nxt, dir * frameW() + dx); // the next photo follows your finger
    }, { passive: false });
    frame.addEventListener("touchend", function () {
      if (x0 == null) return;
      x0 = null;
      if (lock !== "x") return;
      if (Math.abs(dx) > Math.min(60, frameW() * 0.18)) slideTo(dir, null, dx);
      else { place(cur, 0, true); place(nxt, dir * frameW(), true); }
    });
    frame.addEventListener("click", function (e) {
      var g = e.target.closest("[data-go]"); if (g) slideTo(+g.getAttribute("data-go"));
    });
    $("v-thumbs").addEventListener("click", function (e) {
      var t = e.target.closest("[data-n]"); if (!t) return;
      var n = +t.getAttribute("data-n");
      if (n !== vAt) slideTo(n > vAt ? 1 : -1, n);
    });
    document.addEventListener("keydown", function (e) {
      if (!$("viewer").open || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
      if (e.key === "ArrowRight") slideTo(1);
      if (e.key === "ArrowLeft") slideTo(-1);
    });
  })();

  /* ---------- Wishlist ---------- */
  function setupWish(it) {
    var b = $("v-wish");
    b.classList.toggle("is-on", !!it.wished);
    b.querySelector(".wish__heart").textContent = it.wished ? "♥" : "♡";
    $("v-wish-text").textContent = it.reserved
      ? (it.wished ? "We'll tell you when it's back" : "Notify me when it's back")
      : (it.wished ? "Saved to your wishlist" : "Save to my wishlist");
    b.hidden = !!it.my_reservation;
  }
  $("v-wish").addEventListener("click", async function () {
    var it = current; if (!it) return;
    it.wished = !it.wished;
    setupWish(it);
    var r = await api("/api/wish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ productId: it.id, on: it.wished }) });
    if (r.status !== 200) { it.wished = !it.wished; setupWish(it); return; }
    render(buildChips(activeChip()));
    // Saving a piece is the moment alerts make sense: offer them if they're off.
    if (it.wished && (alertState === "off" || alertState === "install")) showAlerts(true);
  });
  $("viewer").addEventListener("click", function (e) {
    if (e.target === this || e.target.closest("[data-close]")) this.close();
  });

  /* ---------- Reserve & pay ---------- */
  function fmtDate(ts) {
    try { return new Date(ts * 1000).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" }); } catch (e) { return ""; }
  }
  function amountText(price) {
    var pct = payInfo.deposit_percent || 100;
    var n = parseFloat(String(price || "").replace(/[^0-9.]/g, ""));
    if (!n) return pct < 100 ? "Pay a " + pct + "% deposit to hold it." : "Pay the price shown to hold it.";
    var v = Math.round(n * pct / 100).toLocaleString("en-US");
    return pct < 100 ? "Deposit to pay: " + v + " Birr (" + pct + "%). The rest at pickup." : "Amount to pay: " + v + " Birr";
  }
  function setupReserve(it) {
    var form = $("res-form"), st = $("v-status"), btn = $("v-reserve");
    form.hidden = true; $("res-error").hidden = true; form.reset();
    st.hidden = true; btn.hidden = true;
    if (it.my_reservation) {
      var mr = it.my_reservation;
      st.hidden = false;
      st.textContent = mr.status === "confirmed"
        ? (mr.gift_name
          ? "🎁 Held for " + mr.gift_name + " until " + fmtDate(mr.hold_until) + ". They give their name and pickup code #" + mr.id + " at the stand in Megenagna."
          : "✦ Held for you until " + fmtDate(mr.hold_until) + ". Pick it up at the stand in Megenagna. Pickup code #" + mr.id + ".")
        : "We received your payment details and will confirm shortly." + (mr.gift_name ? " It will be held for " + mr.gift_name + "." : "");
      return;
    }
    if (it.reserved) { st.hidden = false; st.textContent = "Sold out for now. Tap below and we'll tell you when it's back."; return; }
    if (!payInfo || !payInfo.enabled) return;
    btn.hidden = false;
    if (it.available > 0 && it.available <= 3) { st.hidden = false; st.textContent = it.available === 1 ? "Only one left ✦" : "Only " + it.available + " left ✦"; }
  }
  $("v-reserve").addEventListener("click", function () {
    var it = current; if (!it) return;
    this.hidden = true;
    $("res-amount").textContent = amountText(it.price);
    var acc = [];
    if (payInfo.telebirr) acc.push("<div><span>Telebirr</span>" + esc(payInfo.telebirr) + "</div>");
    (payInfo.banks || []).forEach(function (b) { acc.push("<div><span>Bank</span>" + esc(b) + "</div>"); });
    $("res-accounts").innerHTML = acc.join("");
    $("res-note").textContent = "After we confirm, we hold it for " + (payInfo.hold_days || 3) + " days.";
    $("res-giftbox").hidden = true;
    $("res-form").hidden = false;
    $("res-txn").focus();
  });

  // Shrink big phone screenshots before uploading.
  function shrink(file) {
    return createImageBitmap(file).then(function (bmp) {
      var k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      var c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise(function (res) { c.toBlob(function (b) { res(b || file); }, "image/jpeg", 0.85); });
    }).catch(function () { return file; });
  }

  $("res-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    var err = $("res-error"), sub = $("res-submit"); err.hidden = true;
    var f = $("res-file").files[0];
    if (!f) { err.textContent = "Please attach the payment screenshot."; err.hidden = false; return; }
    sub.disabled = true; sub.textContent = "Sending…";
    var fd = new FormData();
    fd.append("productId", current.id);
    fd.append("txn", $("res-txn").value);
    fd.append("proof", await shrink(f), "proof.jpg");
    var gift = $("res-gift").checked;
    if (gift) {
      var gname = $("res-gname").value.trim(), gphone = $("res-gphone").value.trim();
      if (!gname || gphone.replace(/\D/g, "").length < 9) {
        err.textContent = "Please enter the name and phone number of the person picking it up."; err.hidden = false;
        sub.disabled = false; sub.textContent = "Send for confirmation"; return;
      }
      fd.append("gift", "1"); fd.append("giftName", gname); fd.append("giftPhone", gphone); fd.append("giftNote", $("res-gnote").value.trim());
    }
    var r = await fetch("/api/reserve", { method: "POST", body: fd, credentials: "same-origin" });
    var d = await r.json().catch(function () { return {}; });
    sub.disabled = false; sub.textContent = "Send for confirmation";
    if (!r.ok) { err.textContent = d.error && d.error.length > 12 ? d.error : "Something went wrong, please try again or call us."; err.hidden = false; return; }
    current.my_reservation = { id: d.id, status: "pending", gift_name: gift ? $("res-gname").value.trim() : null };
    current.available = Math.max(0, (current.available || 1) - 1);
    if (current.available <= 0) current.reserved = true;
    $("res-form").hidden = true;
    setupReserve(current);
    setupWish(current);
    render(buildChips(activeChip()));
    if (alertState === "off" || alertState === "install") showAlerts(true);
  });

  // Discourage the easy ways of saving photos.
  document.addEventListener("contextmenu", function (e) { if (e.target.tagName === "CANVAS") e.preventDefault(); });

  /* ---------- Alerts (web push) ----------
     Android: works in the browser and when installed.
     iPhone (iOS 16.4+): only after Add to Home Screen, so we show the steps. */
  var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var standalone = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
  var pushOK = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  var alertState = "none"; // none | install | off | on | blocked

  function keyBytes(b64) {
    var s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4));
    return Uint8Array.from(s, function (c) { return c.charCodeAt(0); });
  }
  async function currentSub() {
    if (!pushOK) return null;
    var reg = await navigator.serviceWorker.ready;
    return reg.pushManager.getSubscription();
  }

  async function alertsInit() {
    if (pushOK) {
      var sub = await currentSub().catch(function () { return null; });
      if (sub && Notification.permission === "granted") {
        alertState = "on";
        // Keep the server's copy fresh (it's quiet if nothing changed).
        api("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON() }) });
      } else alertState = Notification.permission === "denied" ? "blocked" : "off";
    } else if (isIOS && !standalone) alertState = "install";
    else alertState = "none";
    paintBell();
    var dismissed = parseInt(store.get("marda.alerts.later") || "0", 10);
    if ((alertState === "off" || alertState === "install") && Date.now() - dismissed > 5 * 864e5) showAlerts(false);
  }

  function paintBell() {
    $("bell").hidden = alertState === "none";
    $("bell").classList.toggle("is-on", alertState === "on");
    $("bell-dot").hidden = !(alertState === "off" || alertState === "install");
  }

  function showAlerts(force) {
    var box = $("alerts");
    if (alertState === "none") { box.hidden = true; return; }
    var t = {
      install: ["Get alerts on your iPhone", "New arrivals" + (me && me.tier === "vip" ? " (you see them " + earlyHours + "h early)" : "") + ", back-in-stock pieces and your reservations. On iPhone, add Marda to your home screen first:"],
      off: ["Never miss a new piece ✦", "Get an alert for new arrivals" + (me && me.tier === "vip" ? " (VIPs see them " + earlyHours + "h early)" : "") + ", when a saved piece is back in stock, and when your reservation is confirmed."],
      on: ["Alerts are on ✦", "We'll tell you about new arrivals, saved pieces back in stock, and your reservations."],
      blocked: ["Alerts are blocked", "Your phone is blocking alerts from Marda. Allow notifications for this site in your browser or phone settings, then come back."]
    }[alertState];
    $("alerts-title").textContent = t[0];
    $("alerts-text").textContent = t[1];
    $("alerts-steps").hidden = alertState !== "install";
    $("alerts-on").hidden = alertState !== "off";
    $("alerts-off").hidden = alertState !== "on";
    box.hidden = false;
    if (force) box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  $("bell").addEventListener("click", function () {
    if (!$("alerts").hidden) { $("alerts").hidden = true; return; }
    if ($("viewer").open) $("viewer").close();
    showAlerts(true);
  });
  $("alerts-x").addEventListener("click", function () {
    $("alerts").hidden = true;
    if (alertState !== "on") store.set("marda.alerts.later", String(Date.now()));
  });

  $("alerts-on").addEventListener("click", async function () {
    var b = this;
    b.disabled = true; b.textContent = "One moment…";
    try {
      var perm = await Notification.requestPermission(); // must come straight from the tap (iPhone)
      if (perm !== "granted") { alertState = perm === "denied" ? "blocked" : "off"; return; }
      var reg = await navigator.serviceWorker.ready;
      var k = await api("/api/push/key");
      var opts = { userVisibleOnly: true, applicationServerKey: keyBytes(k.data.key) };
      var sub;
      try { sub = await reg.pushManager.subscribe(opts); }
      catch (e) { // an old subscription with another key: replace it
        var old = await reg.pushManager.getSubscription();
        if (old) await old.unsubscribe();
        sub = await reg.pushManager.subscribe(opts);
      }
      var r = await api("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON() }) });
      alertState = r.status === 200 ? "on" : "off";
    } catch (e) {
      console.error(e);
      $("alerts-text").textContent = "That didn't work. Please try again in a moment.";
    } finally {
      b.disabled = false; b.textContent = "Turn on alerts";
      paintBell();
      if (alertState !== "off") showAlerts(false);
    }
  });

  $("alerts-off").addEventListener("click", async function () {
    var sub = await currentSub().catch(function () { return null; });
    if (sub) {
      await api("/api/push/unsubscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe().catch(function () {});
    }
    alertState = "off"; paintBell();
    $("alerts").hidden = true;
    store.set("marda.alerts.later", String(Date.now()));
  });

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
    if (store.get("marda.src") === "stand") {
      $("login-title").textContent = "Welcome to Marda ✦";
      $("login-lead").textContent = "Join Marda Club to see our full collection, save your favourites and hear about new pieces first.";
      $("tg-link").textContent = "Join with Telegram";
    }
    startLogin();
  }
  boot();

  /* ---------- Staying fresh ----------
     Pull down at the top to refresh. The collection also refreshes by itself when
     you come back to the app, and a new version of the app loads on its own. */
  var lastLoad = Date.now(), refreshing = false;
  async function refreshCatalog() {
    if (refreshing || $("s-app").hidden) return;
    refreshing = true;
    try {
      var r = await api("/api/catalog");
      if (r.status === 401) return boot(true);
      if (r.status !== 200) return;
      me = r.data.me; items = r.data.items || [];
      if (current) {
        var fresh = items.filter(function (i) { return i.id === current.id; })[0];
        if (fresh) current = fresh;
      }
      render(buildChips(activeChip()));
      lastLoad = Date.now();
    } finally { refreshing = false; }
  }

  (function pullToRefresh() {
    var bar = $("ptr"), y0 = null, pull = 0, MAX = 110, GO = 70;
    function set(px, label) {
      bar.style.transform = "translate3d(-50%," + (px - 50) + "px,0)";
      bar.style.opacity = Math.min(1, px / GO);
      if (label) $("ptr-text").textContent = label;
    }
    document.addEventListener("touchstart", function (e) {
      if ($("s-app").hidden || $("viewer").open || window.scrollY > 0 || e.touches.length > 1) { y0 = null; return; }
      y0 = e.touches[0].clientY; pull = 0;
      bar.style.transition = "none";
    }, { passive: true });
    document.addEventListener("touchmove", function (e) {
      if (y0 == null) return;
      var d = e.touches[0].clientY - y0;
      if (d <= 0 || window.scrollY > 0) { pull = 0; set(0); return; }
      pull = Math.min(MAX, d * 0.5);
      set(pull, pull >= GO ? "Release to refresh" : "Pull to refresh");
    }, { passive: true });
    document.addEventListener("touchend", async function () {
      if (y0 == null) return;
      y0 = null;
      bar.style.transition = "transform .25s ease, opacity .25s ease";
      if (pull < GO) { set(0); return; }
      set(GO, "Refreshing…"); bar.classList.add("is-busy");
      var t = Date.now();
      await refreshCatalog().catch(function () {});
      if (swReg) swReg.update().catch(function () {});
      setTimeout(function () { bar.classList.remove("is-busy"); set(0); }, Math.max(0, 500 - (Date.now() - t)));
    });
  })();

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState !== "visible") return;
    if (swReg) swReg.update().catch(function () {});
    if (Date.now() - lastLoad > 60000) refreshCatalog().catch(function () {});
  });

  var swReg = null;
  if ("serviceWorker" in navigator) {
    var hadController = !!navigator.serviceWorker.controller, reloaded = false;
    navigator.serviceWorker.register("/sw.js").then(function (reg) { swReg = reg; }).catch(function () {});
    // A new version took over: reload once, but never in the middle of a reservation.
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (!hadController || reloaded) { hadController = true; return; }
      reloaded = true;
      if ($("viewer").open) { $("viewer").addEventListener("close", function () { location.reload(); }, { once: true }); }
      else location.reload();
    });
  }
})();
