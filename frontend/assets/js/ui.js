/* ============================================================
   Souqy — Shared UI pieces
   Cards, states, skeletons, toasts, money, icons.
   Everything renders from API objects; nothing here invents data.
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.CFG || {};
  var I = window.Icons;

  /* ---------------- helpers ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(str) {
    return String(str === null || str === undefined ? '' : str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(n) {
    var v = Number(n || 0);
    var text = v.toLocaleString('en-US', { maximumFractionDigits: 2 });
    return (CFG.CURRENCY || 'EGP') + ' ' + text;
  }

  function icon(name, size) { return I.svg(name, { size: size || 20 }); }

  function stars(rating, size) {
    var out = '';
    var px = size || 12;
    for (var i = 1; i <= 5; i++) {
      var filled = rating >= i - 0.25;
      out += '<svg class="icon' + (filled ? ' icon--fill' : '') + '" viewBox="0 0 24 24" width="' + px + '" height="' + px +
        '" aria-hidden="true" style="' + (filled ? 'color:var(--amber-500)' : 'color:var(--grey-300)') + '">' +
        I.paths.star + '</svg>';
    }
    return out;
  }

  function shortDate(iso) {
    if (!iso) { return ''; }
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return ''; }
    var diff = Date.now() - d.getTime();
    var day = 86400000;
    if (diff < 3600000) { return 'just now'; }
    if (diff < day) { return Math.max(1, Math.round(diff / 3600000)) + ' h ago'; }
    if (diff < 30 * day) { return Math.round(diff / day) + ' d ago'; }
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // User-facing wording for a failed request. Never shows transport internals.
  function errorText(e) {
    if (e && e.status && e.status >= 400 && e.status < 500 && e.message) { return e.message; }
    return 'The store didn’t respond. Check your connection and try again.';
  }

  /* ---------------- product media (S3 URL from the API's imageUrl()) ---------------- */
  function media(p, opts) {
    opts = opts || {};
    if (!p || !p.image) {
      return '<div class="media__fallback">' + icon('bag', 22) + '<span>No photo</span></div>';
    }
    return '<img src="' + esc(p.image) + '" alt="' + esc(p.title) + '"' +
      (opts.eager ? '' : ' loading="lazy"') + ' data-fallback>';
  }

  // A dead S3 key or a broken CDN link should not leave a torn image behind.
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.hasAttribute('data-fallback')) { return; }
    var host = img.parentNode;
    if (!host) { return; }
    img.removeAttribute('data-fallback');
    img.remove();
    if (!host.querySelector('.media__fallback')) {
      host.insertAdjacentHTML('beforeend', '<div class="media__fallback">' + icon('bag', 22) + '<span>No photo</span></div>');
    }
  }, true);

  /* ---------------- wishlist (this device only — no backend endpoint exists) ---------------- */
  var WISH_KEY = 'souqy.wishlist';
  var Wish = {
    all: function () {
      try { return JSON.parse(localStorage.getItem(WISH_KEY)) || []; } catch (e) { return []; }
    },
    has: function (id) { return this.all().indexOf(String(id)) > -1; },
    toggle: function (id) {
      var list = this.all();
      var key = String(id);
      var at = list.indexOf(key);
      if (at > -1) { list.splice(at, 1); } else { list.push(key); }
      try { localStorage.setItem(WISH_KEY, JSON.stringify(list)); } catch (e) { /* private mode */ }
      return at === -1;
    }
  };

  /* ---------------- product card ---------------- */
  function productCard(p, opts) {
    opts = opts || {};
    var off = Number(p.discount) > 0 ? Number(p.discount) : 0;
    var href = '#/p/' + encodeURIComponent(p.id);
    var saved = Wish.has(p.id);
    var out = p.stock > 0;
    var low = p.stock > 0 && p.stock < 10;

    return '<article class="product-card" data-card="' + esc(p.id) + '">' +
      '<div class="product-card__media">' +
        '<a href="' + href + '" class="product-card__link" aria-label="' + esc(p.title) + '">' + media(p) + '</a>' +
        '<div class="product-card__flags">' +
          (off ? '<span class="badge badge--brand">-' + off + '%</span>' : '') +
          (!out ? '<span class="badge badge--dark">Out of stock</span>' : '') +
        '</div>' +
        '<button class="product-card__wish' + (saved ? ' is-active' : '') + '" type="button" data-wish="' + esc(p.id) + '"' +
          ' aria-pressed="' + saved + '" aria-label="Save ' + esc(p.title) + ' to your wishlist">' + icon('heart', 15) + '</button>' +
      '</div>' +
      '<div class="product-card__body">' +
        '<div class="product-card__brand">' + esc(p.merchant || 'Souqy') + '</div>' +
        '<a class="product-card__title clamp-2" href="' + href + '">' + esc(p.title) + '</a>' +
        '<div class="product-card__meta">' +
          '<span class="rating rating--pending" data-rating-for="' + esc(p.id) + '"></span>' +
        '</div>' +
        '<div class="product-card__foot">' +
          '<div class="product-card__prices">' +
            '<span class="price">' + money(p.price) + '</span>' +
            (p.oldPrice ? '<span class="price__was">' + money(p.oldPrice) + '</span>' : '') +
          '</div>' +
          '<button class="product-card__add" type="button" data-add="' + esc(p.id) + '"' +
            (out ? '' : ' disabled') + ' aria-label="Add ' + esc(p.title) + ' to cart">' + icon('plus', 16) + '</button>' +
        '</div>' +
        (low ? '<div class="t-2xs" style="color:var(--warning);font-weight:var(--weight-semibold)">Only ' + p.stock + ' left</div>' : '') +
      '</div>' +
    '</article>';
  }

  function skeletonCards(n) {
    var out = '';
    for (var i = 0; i < n; i++) {
      out += '<div class="sk-card">' +
        '<div class="sk sk--media"></div>' +
        '<div class="sk-card__body">' +
          '<div class="sk sk--line sk--line-sm sk--w40"></div>' +
          '<div class="sk sk--line sk--w100"></div>' +
          '<div class="sk sk--line sk--w70"></div>' +
          '<div class="row-between" style="margin-top:var(--space-2)">' +
            '<div class="sk sk--line" style="width:56px;height:14px"></div>' +
            '<div class="sk" style="width:34px;height:34px;border-radius:10px"></div>' +
          '</div>' +
        '</div>' +
      '</div>';
    }
    return out;
  }

  /* ---------------- empty / error states ---------------- */
  function stateBlock(o) {
    var actions = (o.actions || []).map(function (a) {
      if (a.href) {
        return '<a class="btn btn--' + (a.kind || 'secondary') + '" href="' + esc(a.href) + '">' +
          (a.icon ? icon(a.icon, 16) : '') + esc(a.label) + '</a>';
      }
      return '<button class="btn btn--' + (a.kind || 'secondary') + '" type="button" data-action="' + esc(a.action) + '">' +
        (a.icon ? icon(a.icon, 16) : '') + esc(a.label) + '</button>';
    }).join('');

    return '<div class="state' + (o.tone ? ' state--' + o.tone : '') + '">' +
      '<div class="state__icon">' + icon(o.icon || 'bag', 24) + '</div>' +
      '<div class="state__title">' + esc(o.title) + '</div>' +
      (o.text ? '<p class="state__text">' + esc(o.text) + '</p>' : '') +
      (actions ? '<div class="state__actions">' + actions + '</div>' : '') +
    '</div>';
  }

  /* ---------------- toast ---------------- */
  function toast(opts) {
    opts = opts || {};
    var stack = $('#toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toast-stack';
      stack.className = 'toast-stack';
      stack.setAttribute('aria-live', 'polite');
      stack.setAttribute('aria-atomic', 'true');
      document.body.appendChild(stack);
    }
    var el = document.createElement('div');
    el.className = 'toast' + (opts.type === 'error' ? ' toast--error' : '');
    el.innerHTML =
      '<span class="toast__icon">' + icon(opts.type === 'error' ? 'alert' : 'check-check', 18) + '</span>' +
      '<div class="toast__body">' +
        '<div class="toast__title">' + esc(opts.title) + '</div>' +
        (opts.message ? '<div class="t-xs" style="opacity:.75">' + esc(opts.message) + '</div>' : '') +
      '</div>' +
      (opts.actionLabel ? '<button class="btn btn--sm" type="button" style="background:rgba(255,255,255,.14);border-color:transparent;color:#fff" data-toast-action>' + esc(opts.actionLabel) + '</button>' : '') +
      '<button class="toast__close" type="button" aria-label="Dismiss">' + icon('close', 14) + '</button>';

    stack.appendChild(el);

    var timer = setTimeout(close, opts.duration || 4200);
    function close() {
      clearTimeout(timer);
      el.classList.add('is-leaving');
      setTimeout(function () { el.remove(); }, 220);
    }
    el.querySelector('.toast__close').addEventListener('click', close);
    var action = el.querySelector('[data-toast-action]');
    if (action) {
      action.addEventListener('click', function () { close(); if (opts.onAction) { opts.onAction(); } });
    }
    return el;
  }

  /* ---------------- section head ---------------- */
  function sectionHead(o) {
    return '<div class="section__head">' +
      '<div>' +
        '<h2 class="section__title"' + (o.id ? ' id="' + esc(o.id) + '"' : '') + '>' + esc(o.title) + '</h2>' +
        (o.sub ? '<p class="section__sub">' + esc(o.sub) + '</p>' : '') +
      '</div>' +
      (o.right || '') +
    '</div>';
  }

  window.SouqyUI = {
    $: $, $$: $$, esc: esc, money: money, icon: icon, stars: stars, shortDate: shortDate, errorText: errorText,
    media: media, productCard: productCard, skeletonCards: skeletonCards, stateBlock: stateBlock,
    toast: toast, sectionHead: sectionHead, Wish: Wish
  };
})();
