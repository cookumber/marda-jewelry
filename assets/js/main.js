(function () {
  "use strict";

  var SITE = window.MARDA_SITE || {};
  var CATS = window.MARDA_CATEGORIES || [];

  /* ---------- Thin gold line icons for placeholders ---------- */
  var ICONS = {
    ring: '<circle cx="32" cy="38" r="14"/><path d="M25 22l7-8 7 8"/><path d="M27 22h10"/>',
    earring: '<circle cx="32" cy="12" r="3"/><path d="M32 15v6"/><path d="M32 21c-8 9-11 15-11 21a11 11 0 0 0 22 0c0-6-3-12-11-21z"/>',
    umbrella: '<path d="M8 32a24 24 0 0 1 48 0z"/><path d="M32 8v42a5 5 0 0 1-10 0"/><path d="M20 32c0-12 5-20 12-24M44 32c0-12-5-20-12-24"/>',
    perfume: '<rect x="18" y="26" width="28" height="28" rx="6"/><rect x="26" y="16" width="12" height="10"/><path d="M29 16v-6h6v6"/><path d="M24 40h16"/>',
    mascara: '<rect x="27" y="30" width="10" height="26" rx="3"/><path d="M32 30V12"/><path d="M28 12h8M27 16h10M28 20h8M27 24h10"/>',
    scarf: '<path d="M14 14c10 6 26 6 36 0"/><path d="M14 14c0 10 6 16 14 18l-6 22 8-4 4 6 4-22c8-2 16-10 16-20"/>',
    bandana: '<path d="M10 18h44L32 52z"/><circle cx="24" cy="25" r="1.6"/><circle cx="40" cy="25" r="1.6"/><circle cx="32" cy="34" r="1.6"/><circle cx="32" cy="24" r="1.6"/>',
    bow: '<path d="M32 32L12 20v24zM32 32l20-12v24z"/><circle cx="32" cy="32" r="4"/><path d="M30 36l-4 16M34 36l4 16"/>'
  };

  function icon(name) {
    return '<svg class="ph__icon" viewBox="0 0 64 64" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[name] || ICONS.ring) + '</svg>';
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function pics(item) {
    if (!item) return [];
    if (item.photos && item.photos.length) return item.photos;
    return item.photo ? [item.photo] : [];
  }

  function img(src, alt, eager) {
    return '<img src="assets/img/products/' + esc(src) + '" alt="' + esc(alt) + '" ' + (eager ? "" : 'loading="lazy" ') + 'decoding="async">';
  }

  function media(cat, item, eager) {
    var p = pics(item);
    if (p.length) return img(p[0], item.name, eager);
    return '<div class="ph">' + icon(cat.icon) + '<span class="ph__label">Photo coming soon</span></div>';
  }

  /* ---------- Apply site settings ---------- */
  function $all(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }

  if (SITE.phone) $all("[data-call]").forEach(function (a) { a.href = "tel:" + SITE.phone; });
  if (SITE.phoneDisplay) $all("[data-phone-text]").forEach(function (a) { a.textContent = SITE.phoneDisplay; });
  if (SITE.address) $all("[data-address]").forEach(function (e) { e.textContent = SITE.address; });
  if (SITE.area) $all("[data-area]").forEach(function (e) { e.textContent = SITE.area; });
  if (SITE.mapQuery) {
    var q = encodeURIComponent(SITE.mapQuery);
    $all("[data-directions]").forEach(function (a) { a.href = "https://www.google.com/maps/search/?api=1&query=" + q; });
    $all("[data-map]").forEach(function (f) { f.src = "https://maps.google.com/maps?q=" + q + "&z=16&output=embed"; });
  }
  if (SITE.hours) {
    $all("[data-hours]").forEach(function (e) { e.textContent = SITE.hours; });
    $all("[data-hours-row]").forEach(function (e) { e.hidden = false; });
  }
  if (SITE.whatsapp) $all("[data-whatsapp]").forEach(function (a) {
    a.href = "https://wa.me/" + SITE.whatsapp.replace(/\D/g, "");
    a.hidden = false;
  });
  if (SITE.telegram) $all("[data-telegram]").forEach(function (a) {
    a.href = "https://t.me/" + SITE.telegram.replace(/^@/, "");
    a.hidden = false;
  });

  function social(key, base, label) {
    var handle = (SITE[key] || "").replace(/^@/, "");
    $all("[data-" + key + "]").forEach(function (a) {
      if (handle) {
        a.href = base + handle;
        a.target = "_blank";
        a.rel = "noopener";
      } else {
        a.removeAttribute("href");
        a.classList.add("is-soon");
      }
    });
    $all("[data-" + key + "-text]").forEach(function (e) {
      e.textContent = handle ? "@" + handle : label + " · coming soon";
    });
  }
  social("instagram", "https://instagram.com/", "Instagram");
  social("tiktok", "https://www.tiktok.com/@", "TikTok");

  if (SITE.membersUrl) $all("[data-members]").forEach(function (a) { a.href = SITE.membersUrl; });

  document.getElementById("year").textContent = new Date().getFullYear();

  /* ---------- Category cards ---------- */
  var catsEl = document.getElementById("cats");
  catsEl.innerHTML = CATS.map(function (c) {
    var cover = c.items.filter(function (i) { return pics(i).length; })[0];
    return '<a class="cat" role="listitem" href="#gallery" data-filter="' + esc(c.id) + '">' +
      '<div class="cat__media">' + media(c, cover) + '</div>' +
      '<div class="cat__body"><h3>' + esc(c.name) + '</h3><p>' + esc(c.tagline) + '</p></div>' +
      '</a>';
  }).join("");

  /* ---------- Gallery ---------- */
  var chipsEl = document.getElementById("chips");
  var gridEl = document.getElementById("grid");
  var all = [];
  CATS.forEach(function (c) {
    c.items.forEach(function (it) { all.push({ cat: c, item: it }); });
  });
  // Pieces with photos first, keeping the order from products.js otherwise
  all = all.filter(function (x) { return pics(x.item).length; })
    .concat(all.filter(function (x) { return !pics(x.item).length; }));

  /* ---------- Just arrived strip ---------- */
  var featured = all.filter(function (x) { return x.item.featured && pics(x.item).length; });
  var featEl = document.getElementById("featured");
  if (featEl && featured.length) {
    featEl.querySelector(".strip").innerHTML = featured.map(function (x) {
      return '<button type="button" class="strip__item" data-idx="' + all.indexOf(x) + '">' +
        media(x.cat, x.item) +
        '<span class="strip__cap"><span class="piece__cat">' + esc(x.cat.name) + '</span>' + esc(x.item.name) + '</span></button>';
    }).join("");
    featEl.hidden = false;
  }

  chipsEl.innerHTML = '<button type="button" class="chip is-active" role="tab" aria-selected="true" data-chip="all">All</button>' +
    CATS.map(function (c) {
      return '<button type="button" class="chip" role="tab" aria-selected="false" data-chip="' + esc(c.id) + '">' + esc(c.name) + '</button>';
    }).join("");

  function render(filter) {
    var list = filter === "all" ? all : all.filter(function (x) { return x.cat.id === filter; });
    gridEl.innerHTML = list.map(function (x) {
      var idx = all.indexOf(x);
      return '<button type="button" class="piece" data-idx="' + idx + '">' +
        '<div class="piece__media">' + media(x.cat, x.item) +
        (pics(x.item).length > 1 ? '<span class="piece__count">' + pics(x.item).length + ' photos</span>' : '') + '</div>' +
        '<div class="piece__body"><span class="piece__cat">' + esc(x.cat.name) + '</span>' +
        '<span class="piece__name">' + esc(x.item.name) + '</span></div>' +
        '</button>';
    }).join("");
    $all(".chip").forEach(function (b) {
      var on = b.getAttribute("data-chip") === filter;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
      if (on && b.scrollIntoView && filter !== "all") {
        b.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
      }
    });
  }
  render("all");

  chipsEl.addEventListener("click", function (e) {
    var b = e.target.closest("[data-chip]");
    if (b) render(b.getAttribute("data-chip"));
  });
  catsEl.addEventListener("click", function (e) {
    var a = e.target.closest("[data-filter]");
    if (a) render(a.getAttribute("data-filter"));
  });

  /* ---------- Viewer ---------- */
  var viewer = document.getElementById("viewer");
  function openViewer(e) {
    var b = e.target.closest("[data-idx]");
    if (!b) return;
    var x = all[+b.getAttribute("data-idx")];
    var p = pics(x.item);
    document.getElementById("viewer-media").innerHTML = '<div class="viewer__main">' + media(x.cat, x.item, true) + '</div>' +
      (p.length > 1 ? '<div class="viewer__thumbs">' + p.map(function (src, i) {
        return '<button type="button" class="viewer__thumb' + (i ? '' : ' is-active') + '" data-src="' + esc(src) + '" aria-label="Photo ' + (i + 1) + '">' + img(src, "", true) + '</button>';
      }).join("") + '</div>' : '');
    document.getElementById("viewer-cat").textContent = x.cat.name;
    document.getElementById("viewer-title").textContent = x.item.name;
    document.getElementById("viewer-note").textContent = x.item.note || x.cat.tagline;
    if (viewer.showModal) viewer.showModal(); else viewer.setAttribute("open", "");
  }
  gridEl.addEventListener("click", openViewer);
  if (featEl) featEl.addEventListener("click", openViewer);
  document.getElementById("viewer-media").addEventListener("click", function (e) {
    var t = e.target.closest("[data-src]");
    if (!t) return;
    var main = this.querySelector(".viewer__main img");
    if (main) main.src = "assets/img/products/" + t.getAttribute("data-src");
    $all(".viewer__thumb").forEach(function (b) { b.classList.toggle("is-active", b === t); });
  });
  viewer.addEventListener("click", function (e) {
    if (e.target === viewer || e.target.closest("[data-close]")) viewer.close ? viewer.close() : viewer.removeAttribute("open");
  });

  /* ---------- Reveal on scroll ---------- */
  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add("is-in"); io.unobserve(en.target); }
      });
    }, { rootMargin: "0px 0px -8% 0px" });
    $all(".section__head, .cat, .promise__item, .visit__card, .visit__map, .social").forEach(function (el) {
      el.classList.add("reveal");
      io.observe(el);
    });
  }
})();
