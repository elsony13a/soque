/* ============================================================
   Souqy — App shell, router, catalogue
   The design system lives in assets/css/tokens.css; every value
   on the page comes from the API in assets/js/api.js.
   ============================================================ */
(function () {
  'use strict';

  var UI = window.SouqyUI;
  var Api = window.SouqyAPI;
  var API = Api.API;
  var Auth = Api.Auth;
  var I = window.Icons;
  var $ = UI.$, $$ = UI.$$, esc = UI.esc, money = UI.money;

  var app = $('#app');
  var categoriesPromise = null;

  /* Category slug -> icon from the design's icon set (icons.js). */
  var CAT_ICON = {
    phones: 'smartphone', electronics: 'headphones', computing: 'laptop', fashion: 'shirt',
    home: 'coffee', beauty: 'droplet', gaming: 'gamepad', supermarket: 'bag',
    sports: 'dumbbell', grocery: 'bag', baby: 'smile', books: 'book'
  };
  function catIcon(slug) { return CAT_ICON[slug] || 'grid'; }

  /* ---------------- categories (fetched once per page load) ---------------- */
  function ensureCategories() {
    if (!categoriesPromise) {
      categoriesPromise = API.categories().then(function (list) {
        window.Souqy.categories = list || [];
        renderCatnav();
        renderSearchCats();
        return window.Souqy.categories;
      }).catch(function (e) {
        categoriesPromise = null; // let the next view retry
        throw e;
      });
    }
    return categoriesPromise;
  }
  function categoryName(slug) {
    var hit = (window.Souqy.categories || []).filter(function (c) { return c.slug === slug; })[0];
    return hit ? hit.name : slug;
  }
  function categorySlugByName(name) {
    var hit = (window.Souqy.categories || []).filter(function (c) { return c.name === name; })[0];
    return hit ? hit.slug : '';
  }

  /* ---------------- header chrome ---------------- */
  function renderCatnav() {
    var nav = $('[data-catnav]');
    if (!nav) { return; }
    var cats = window.Souqy.categories || [];
    nav.innerHTML =
      '<a class="catnav__link catnav__link--all" href="#/"><span data-icon="menu" data-icon-size="16"></span> All</a>' +
      '<a class="catnav__link catnav__link--flash" href="#flash"><span data-icon="zap" data-icon-size="14"></span> Flash sales</a>' +
      cats.map(function (c) {
        return '<a class="catnav__link" href="#/list/' + esc(c.slug) + '" data-catnav-slug="' + esc(c.slug) + '">' + esc(c.name) + '</a>';
      }).join('');
    I.hydrate(nav);
  }

  function renderSearchCats() {
    var sel = $('[data-search-cat]');
    if (!sel) { return; }
    var cats = window.Souqy.categories || [];
    sel.innerHTML = '<option value="">All categories</option>' + cats.map(function (c) {
      return '<option value="' + esc(c.slug) + '">' + esc(c.name) + '</option>';
    }).join('');
  }

  function setActiveNav() {
    var hash = location.hash.replace(/^#/, '');
    var slug = (hash.match(/^\/list\/([^?]+)/) || [])[1] || '';
    $$('[data-catnav-slug]').forEach(function (a) {
      a.classList.toggle('is-active', a.getAttribute('data-catnav-slug') === slug);
    });
    var all = $('.catnav__link--all');
    if (all) { all.classList.toggle('is-active', hash === '/' || hash === ''); }
  }

  function setBadge(sel, count) {
    var el = $(sel);
    if (!el) { return; }
    el.textContent = count;
    el.hidden = !count;
  }

  function bumpBadge() {
    var badge = $('[data-cart-count]');
    if (!badge || badge.hidden) { return; }
    badge.classList.remove('is-bump');
    void badge.offsetWidth;
    badge.classList.add('is-bump');
  }

  function syncChrome() {
    var user = Auth.user;
    var label = $('[data-account-label]');
    var value = $('[data-account-value]');
    if (label) { label.textContent = user ? 'Hello,' : 'Hello, sign in'; }
    if (value) { value.textContent = user ? String(user.name || user.email).split(' ')[0] : 'Account'; }
    setBadge('[data-saved-count]', UI.Wish.all().length);
    refreshCartCount();
  }

  function refreshCartCount() {
    var user = Auth.user;
    if (!user) { setBadge('[data-cart-count]', 0); return Promise.resolve(0); }
    return API.cart().then(function (cart) {
      var count = (cart.items || []).reduce(function (sum, line) { return sum + Number(line.qty || 0); }, 0);
      setBadge('[data-cart-count]', count);
      return count;
    }).catch(function () {
      setBadge('[data-cart-count]', 0);
      return 0;
    });
  }

  /* ---------------- cart ---------------- */
  // The cart lives in cart.js (drawer, cart page, checkout). This is the one entry
  // point the product cards and the product page use.
  function addToCart(id, qty) {
    if (!Auth.user) {
      UI.toast({ type: 'error', title: 'Sign in to add items', message: 'Your cart is stored in your Souqy account.' });
      location.hash = '#/account';
      return Promise.resolve();
    }
    return window.SouqyCart.add(id, qty).then(function () { bumpBadge(); });
  }

  /* ---------------- global bindings ---------------- */
  function bindGlobal() {
    document.addEventListener('click', function (e) {
      var addBtn = e.target.closest('[data-add]');
      if (addBtn) {
        e.preventDefault();
        addToCart(addBtn.getAttribute('data-add'), 1);
        return;
      }
      var wishBtn = e.target.closest('[data-wish]');
      if (wishBtn) {
        e.preventDefault();
        var on = UI.Wish.toggle(wishBtn.getAttribute('data-wish'));
        wishBtn.classList.toggle('is-active', on);
        wishBtn.setAttribute('aria-pressed', String(on));
        setBadge('[data-saved-count]', UI.Wish.all().length);
        UI.toast({ title: on ? 'Saved on this device' : 'Removed from saved' });
        return;
      }
      if (e.target.closest('[data-cart-open]')) {
        e.preventDefault();
        window.SouqyCart.openDrawer();
        return;
      }
      if (e.target.closest('[data-saved]')) {
        e.preventDefault();
        var saved = UI.Wish.all().length;
        UI.toast({ title: saved ? saved + (saved === 1 ? ' item saved' : ' items saved') + ' on this device' : 'Nothing saved yet' });
        return;
      }
      if (e.target.closest('[data-footer-flash]')) {
        e.preventDefault();
        if ($('#flash')) { $('#flash').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
        else { location.hash = '#/'; }
        return;
      }
    });

    $$('[data-search-form]').forEach(function (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var input = form.querySelector('[data-search-input]');
        var q = (input && input.value || '').trim();
        var catSel = $('[data-search-cat]');
        var cat = catSel && catSel.value ? catSel.value : '';
        if (q) { location.hash = '#/search/' + encodeURIComponent(q) + (cat ? '?cat=' + encodeURIComponent(cat) : ''); }
        else if (cat) { location.hash = '#/list/' + encodeURIComponent(cat); }
        else { location.hash = '#/'; }
      });
    });
  }

  /* ---------------- ratings on cards (GET /api/products/:id/reviews) ---------------- */
  var ratingCache = {};
  var ratingInFlight = {};

  function fetchRating(id) {
    if (ratingCache[id]) { return Promise.resolve(ratingCache[id]); }
    if (!ratingInFlight[id]) {
      ratingInFlight[id] = API.reviews(id).then(function (data) {
        ratingCache[id] = data;
        delete ratingInFlight[id];
        return data;
      }).catch(function (e) {
        delete ratingInFlight[id];
        throw e;
      });
    }
    return ratingInFlight[id];
  }

  function hydrateRatings(root) {
    var slots = $$('[data-rating-for]', root || document);
    if (!slots.length) { return; }
    var pending = [];
    slots.forEach(function (slot) {
      var id = slot.getAttribute('data-rating-for');
      if (ratingCache[id]) { paintRating(slot, ratingCache[id]); return; }
      pending.push(fetchRating(id).then(function (data) {
        paintRating(slot, data);
      }).catch(function () {
        slot.classList.remove('rating--pending');
        slot.innerHTML = '<span class="rating__empty">Rating unavailable</span>';
      }));
    });
    return Promise.all(pending);
  }

  function paintRating(slot, data) {
    slot.classList.remove('rating--pending');
    if (!data || !data.count) {
      slot.innerHTML = '<span class="rating__empty">No reviews yet</span>';
      return;
    }
    slot.innerHTML = '<span class="rating__stars">' + UI.stars(Number(data.average)) + '</span>' +
      '<span class="rating__count">' + Number(data.average).toFixed(1) + ' (' + data.count + ')</span>';
  }

  /* ---------------- countdown ---------------- */
  function startCountdown() {
    var nodes = $$('[data-countdown]');
    if (!nodes.length) { return; }
    function pad(n) { return String(n).padStart(2, '0'); }
    function tick() {
      var now = new Date();
      var end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
      var diff = Math.max(0, end - now);
      var h = Math.floor(diff / 3.6e6);
      var m = Math.floor((diff % 3.6e6) / 6e4);
      var s = Math.floor((diff % 6e4) / 1000);
      nodes.forEach(function (node) {
        node.innerHTML = '<span class="countdown__unit">' + pad(h) + '</span>' +
          '<span class="countdown__sep">:</span>' +
          '<span class="countdown__unit">' + pad(m) + '</span>' +
          '<span class="countdown__sep">:</span>' +
          '<span class="countdown__unit">' + pad(s) + '</span>';
      });
    }
    tick();
    setInterval(tick, 1000);
  }

  /* ---------------- catalogue section (shared by home and list pages) ---------------- */
  function mountCatalog(section, opts) {
    opts = opts || {};
    var state = {
      category: opts.category || '',
      q: opts.q || '',
      sort: opts.sort || '',
      page: 1,
      items: opts.items || [],
      status: opts.items ? 'ready' : 'loading',
      more: opts.items ? opts.items.length === API.PAGE_SIZE : false
    };

    function headHtml() {
      var title = state.q ? 'Results for “' + state.q + '”'
        : state.category ? categoryName(state.category) : 'Top picks for you';
      var sub;
      if (state.status === 'loading') { sub = 'Loading the catalogue…'; }
      else if (state.status === 'error') { sub = 'The catalogue didn’t respond.'; }
      else {
        sub = state.items.length + (state.items.length === 1 ? ' product' : ' products') +
          (state.q ? ' matching your search' : '') + (state.more ? ' · more available' : '');
      }
      return UI.sectionHead({
        id: 'results-title',
        title: title,
        sub: sub,
        right: '<label class="row" style="gap:var(--space-2)">' +
          '<span class="t-xs subtle nowrap">Sort by</span>' +
          '<select class="select sort-select" data-sort aria-label="Sort products">' +
            '<option value="">Featured</option>' +
            '<option value="price_asc">Price: low to high</option>' +
            '<option value="price_desc">Price: high to low</option>' +
            '<option value="new">Newest first</option>' +
          '</select></label>'
      });
    }

    function chipsHtml() {
      var cats = window.Souqy.categories || [];
      return '<div class="filter-row" data-filters role="group" aria-label="Filter by category">' +
        '<button class="chip' + (!state.category ? ' is-active' : '') + '" type="button" data-cat="">All</button>' +
        cats.map(function (c) {
          return '<button class="chip' + (state.category === c.slug ? ' is-active' : '') + '" type="button" data-cat="' + esc(c.slug) + '">' + esc(c.name) + '</button>';
        }).join('') +
      '</div>';
    }

    function gridHtml() {
      if (state.status === 'loading') { return UI.skeletonCards(8); }
      if (state.status === 'error') {
        return UI.stateBlock({
          tone: 'error', icon: 'alert', title: 'We couldn’t load products',
          text: 'The catalogue didn’t respond. Check your connection and try again — nothing in your cart was lost.',
          actions: [{ label: 'Try again', action: 'retry', kind: 'primary', icon: 'refresh' }]
        });
      }
      if (!state.items.length) {
        return UI.stateBlock({
          icon: 'search', title: 'No products match',
          text: state.q ? 'Nothing matched “' + state.q + '”. Try a shorter search or browse a category.'
            : 'There are no products in this category yet.',
          actions: [{ label: 'Clear filters', action: 'clear', kind: 'secondary' }]
        });
      }
      return state.items.map(function (p) { return UI.productCard(p); }).join('');
    }

    function paint() {
      var isGrid = state.status === 'ready' && state.items.length > 0;
      section.innerHTML = headHtml() + chipsHtml() +
        '<div class="' + (isGrid ? 'grid-products' : '') + '" data-grid>' + gridHtml() + '</div>' +
        '<div class="catalog__more" data-more></div>';
      var sel = $('[data-sort]', section);
      if (sel) { sel.value = state.sort; }
      var more = $('[data-more]', section);
      if (more && state.more && state.status === 'ready') {
        more.innerHTML = '<button class="btn btn--secondary" type="button" data-load-more>' +
          UI.icon('arrow-down', 16) + ' Load more products</button>';
      }
      hydrateRatings(section);
    }

    function fetchPage(page) {
      state.status = 'loading';
      paint();
      return API.products({ q: state.q, category: state.category, sort: state.sort, page: page })
        .then(function (list) {
          state.items = page === 1 ? list : state.items.concat(list);
          state.more = list.length === API.PAGE_SIZE;
          state.page = page;
          state.status = 'ready';
          paint();
        })
        .catch(function () {
          state.status = 'error';
          state.items = [];
          paint();
        });
    }

    section.addEventListener('click', function (e) {
      var chip = e.target.closest('[data-cat]');
      if (chip) {
        var slug = chip.getAttribute('data-cat');
        if (slug === state.category) { return; }
        state.category = slug;
        state.page = 1;
        if (opts.onCategoryChange) { opts.onCategoryChange(slug); }
        fetchPage(1);
        return;
      }
      if (e.target.closest('[data-load-more]')) { fetchPage(state.page + 1); return; }
      var action = e.target.closest('[data-action]');
      if (action && action.getAttribute('data-action') === 'retry') { fetchPage(1); return; }
      if (action && action.getAttribute('data-action') === 'clear') {
        state.category = '';
        state.q = '';
        state.page = 1;
        if (opts.onCategoryChange) { opts.onCategoryChange(''); }
        fetchPage(1);
      }
    });

    section.addEventListener('change', function (e) {
      if (!e.target.matches('[data-sort]')) { return; }
      state.sort = e.target.value;
      fetchPage(1);
    });

    if (state.status === 'ready') { paint(); } else { fetchPage(1); }

    return { state: state, reload: function () { return fetchPage(1); } };
  }

  /* ---------------- home ---------------- */
  function repeat(n, html) {
    var out = '';
    for (var i = 0; i < n; i++) { out += html; }
    return out;
  }

  function homeSkeleton() {
    return '<div class="sk" style="position:relative;height:320px;border-radius:var(--radius-xl);margin-top:var(--space-3)">' +
        '<div style="position:absolute;left:var(--space-5);top:var(--space-5);right:38%">' +
          '<div class="sk" style="height:16px;width:150px;border-radius:var(--radius-pill);background:var(--grey-200)"></div>' +
          '<div class="sk" style="height:36px;width:92%;margin-top:var(--space-3);border-radius:var(--radius-sm);background:var(--grey-200)"></div>' +
          '<div class="sk" style="height:36px;width:62%;margin-top:var(--space-2);border-radius:var(--radius-sm);background:var(--grey-200)"></div>' +
          '<div class="sk" style="height:18px;width:100%;margin-top:var(--space-4);border-radius:var(--radius-pill);background:var(--grey-200)"></div>' +
          '<div class="row" style="margin-top:var(--space-4);gap:var(--space-2)">' +
            '<div class="sk" style="height:48px;width:160px;border-radius:var(--radius-lg);background:var(--grey-200)"></div>' +
            '<div class="sk" style="height:48px;width:150px;border-radius:var(--radius-lg);background:var(--grey-200)"></div>' +
          '</div>' +
        '</div>' +
        '<div class="sk" style="position:absolute;right:var(--space-5);top:var(--space-5);width:190px;height:190px;border-radius:var(--radius-lg);background:var(--grey-200);transform:rotate(-6deg)"></div>' +
      '</div>' +
      '<div class="trust" style="margin-top:var(--space-3)">' +
        repeat(4, '<div class="trust__item"><span class="sk" style="width:34px;height:34px;border-radius:var(--radius-md);flex:none"></span>' +
          '<div class="grow"><div class="sk sk--line sk--w70"></div><div class="sk sk--line sk--line-sm sk--w40" style="margin-top:6px"></div></div></div>') +
      '</div>' +
      '<section class="section"><div class="flash" style="padding:var(--space-4) var(--space-3)">' +
        '<div class="row-between" style="margin-bottom:var(--space-3)">' +
          '<div class="sk sk--line" style="width:170px;height:20px"></div>' +
          '<div class="sk sk--line" style="width:130px"></div>' +
        '</div>' +
        '<div class="grid-products">' + UI.skeletonCards(4) + '</div>' +
      '</div></section>' +
      '<section class="section">' +
        '<div class="sk sk--line" style="width:200px;height:20px"></div>' +
        '<div class="cat-grid" style="margin-top:var(--space-3)">' +
          repeat(8, '<div class="sk" style="height:98px;border-radius:var(--radius-lg)"></div>') +
        '</div>' +
      '</section>' +
      '<section class="section">' +
        '<div class="row-between" style="margin-bottom:var(--space-3)">' +
          '<div><div class="sk sk--line" style="width:180px;height:20px"></div>' +
          '<div class="sk sk--line sk--line-sm sk--w40" style="width:120px;margin-top:8px"></div></div>' +
          '<div class="sk" style="width:170px;height:36px;border-radius:var(--radius-md)"></div>' +
        '</div>' +
        '<div class="grid-products">' + UI.skeletonCards(8) + '</div>' +
      '</section>';
  }

  function renderHome(root, products) {
    var deals = products.filter(function (p) { return Number(p.discount) > 0; })
      .sort(function (a, b) { return Number(b.discount) - Number(a.discount); });
    var top = deals.slice(0, 3);
    var maxOff = deals.length ? Number(deals[0].discount) : 0;

    var heroTiles = ['1', '2', '3'].map(function (n, i) {
      var p = top[i];
      return '<div class="hero__tile hero__tile--' + n + '">' + (p ? UI.media(p, { eager: true }) : '') + '</div>';
    }).join('');

    root.innerHTML =
      '<section class="hero" aria-labelledby="hero-title">' +
        '<div class="hero__card">' +
          '<div class="hero__content">' +
            '<span class="hero__eyebrow"><span data-icon="zap" data-icon-size="12"></span> Flash sale · today only</span>' +
            '<h1 class="hero__title" id="hero-title">' +
              (maxOff ? 'Up to <em>' + maxOff + '% off</em> everyday essentials.' : 'Everyday essentials, from local sellers.') +
            '</h1>' +
            '<p class="hero__sub">Phones, electronics, fashion and home essentials from sellers across Egypt. One cart, one checkout, free returns.</p>' +
            '<div class="hero__cta">' +
              '<a class="btn btn--primary btn--lg" href="' + (deals.length ? '#flash' : '#products') + '">Shop the sale ' + UI.icon('arrow-right', 18) + '</a>' +
              '<a class="btn btn--secondary btn--lg" href="#products">Browse categories</a>' +
            '</div>' +
            '<div class="hero__proof">' +
              '<span class="hero__proof-item">' + UI.icon('truck', 14) + ' Free delivery over EGP 500</span>' +
              '<span class="hero__proof-item">' + UI.icon('refresh', 14) + ' 14-day free returns</span>' +
              '<span class="hero__proof-item">' + UI.icon('card', 14) + ' Cash on delivery</span>' +
            '</div>' +
          '</div>' +
          '<div class="hero__art" aria-hidden="true">' + heroTiles +
            (maxOff ? '<span class="hero__pill"><span data-icon="percent" data-icon-size="12"></span> Best deal · −' + maxOff + '%</span>' : '') +
          '</div>' +
        '</div>' +
      '</section>' +

      '<section class="trust" aria-label="Why shop with Souqy">' +
        '<div class="trust__item"><span class="trust__icon">' + UI.icon('truck') + '</span>' +
          '<div><div class="trust__title">Free delivery over EGP 500</div><div class="trust__sub">On every order, nationwide</div></div></div>' +
        '<div class="trust__item"><span class="trust__icon">' + UI.icon('refresh') + '</span>' +
          '<div><div class="trust__title">14-day free returns</div><div class="trust__sub">Start one from your orders page</div></div></div>' +
        '<div class="trust__item"><span class="trust__icon">' + UI.icon('shield') + '</span>' +
          '<div><div class="trust__title">Secure payments</div><div class="trust__sub">Cards, wallet or cash on delivery</div></div></div>' +
        '<div class="trust__item"><span class="trust__icon">' + UI.icon('store') + '</span>' +
          '<div><div class="trust__title">Local sellers</div><div class="trust__sub">Every store is reviewed by our team</div></div></div>' +
      '</section>' +

      (deals.length ?
      '<section class="section" id="flash" aria-labelledby="flash-title">' +
        '<div class="flash">' +
          '<div class="flash__head">' +
            '<div class="flash__title-wrap">' +
              '<h2 class="flash__title" id="flash-title"><span class="flash__bolt">' + UI.icon('zap', 16) + '</span> Flash sale</h2>' +
              '<span class="badge badge--brand-soft">Limited stock</span>' +
            '</div>' +
            '<div class="row wrap" style="gap:var(--space-3)">' +
              '<div class="countdown"><span class="countdown__label">Ends in</span><span class="row" style="gap:4px" data-countdown></span></div>' +
              '<a class="section__link" href="#products">All deals ' + UI.icon('chevron-right', 14) + '</a>' +
            '</div>' +
          '</div>' +
          '<div class="h-scroll">' +
            deals.slice(0, 4).map(function (p) { return '<div class="deal-card">' + UI.productCard(p) + '</div>'; }).join('') +
          '</div>' +
        '</div>' +
      '</section>' : '') +

      '<section class="section" aria-labelledby="cats-title">' +
        UI.sectionHead({ id: 'cats-title', title: 'Shop by category', sub: 'Everything from a new phone to next week’s groceries.' }) +
        '<div class="cat-grid">' +
          (window.Souqy.categories || []).map(function (c) {
            return '<a class="cat-tile" href="#/list/' + esc(c.slug) + '">' +
              '<span class="cat-tile__icon">' + UI.icon(catIcon(c.slug), 22) + '</span>' +
              '<span class="cat-tile__label">' + esc(c.name) + '</span></a>';
          }).join('') +
        '</div>' +
      '</section>' +

      '<section class="section" id="products" data-results-anchor aria-labelledby="results-title" data-catalog></section>' +

      '<section class="section section--tight" aria-label="More from Souqy">' +
        '<div class="promo-grid">' +
          '<div class="promo-card promo-card--dark">' +
            '<div class="promo-card__body">' +
              '<span class="badge badge--brand">For sellers</span>' +
              '<h3 class="promo-card__title">Open your store on Souqy</h3>' +
              '<p class="promo-card__text">Apply as a merchant, get approved by our team, and list your products. Every listing is reviewed before it goes live.</p>' +
              '<a class="btn btn--secondary btn--sm" href="#/account">Become a seller ' + UI.icon('arrow-right', 16) + '</a>' +
            '</div>' +
            '<span class="promo-card__art" aria-hidden="true">' + UI.icon('store', 64) + '</span>' +
          '</div>' +
          '<div class="promo-card">' +
            '<div class="promo-card__body">' +
              '<span class="badge badge--brand-soft">Delivery &amp; returns</span>' +
              '<h3 class="promo-card__title">Free returns within 14 days</h3>' +
              '<p class="promo-card__text">Changed your mind? Start a return from your orders page and the courier collects the item from your address.</p>' +
              '<a class="btn btn--outline-brand btn--sm" href="#/account">Your orders ' + UI.icon('arrow-right', 16) + '</a>' +
            '</div>' +
            '<span class="promo-card__art" aria-hidden="true">' + UI.icon('package', 64) + '</span>' +
          '</div>' +
        '</div>' +
      '</section>';

    I.hydrate(root);
    startCountdown();
    mountCatalog($('[data-catalog]', root), { items: products, onCategoryChange: function () {} });
    hydrateRatings(root);
  }

  function viewHome(root) {
    document.title = 'Souqy — Everyday essentials, delivered across Egypt';
    root.innerHTML = homeSkeleton();
    return Promise.all([ensureCategories(), API.products({ page: 1 })]).then(function (res) {
      renderHome(root, res[1]);
    }).catch(function (e) {
      root.innerHTML = UI.stateBlock({
        tone: 'error', icon: 'alert', title: 'We couldn’t load the store',
        text: UI.errorText(e),
        actions: [
          { label: 'Try again', action: 'retry-home', kind: 'primary', icon: 'refresh' },
          { label: 'Reload page', href: '#/', kind: 'secondary' }
        ]
      });
    });
  }

  /* ---------------- list / search ---------------- */
  function viewList(root, opts) {
    var slug = opts.slug || '';
    var q = opts.q || '';
    document.title = 'Products — Souqy';

    root.innerHTML = '<div class="sk sk--line" style="width:220px;margin-top:var(--space-3)"></div>' +
      '<section class="section section--tight" data-catalog></section>';

    return ensureCategories().catch(function () { return window.Souqy.categories || []; }).then(function () {
      var heading = q ? 'Search results' : slug ? categoryName(slug) : 'All products';
      document.title = (q ? 'Search: ' + q : slug ? categoryName(slug) : 'All products') + ' — Souqy';

      var crumb = '<nav class="breadcrumb" aria-label="Breadcrumb">' +
        '<a href="#/">Home</a>' + UI.icon('chevron-right') +
        '<span class="breadcrumb__current">' + esc(heading) + '</span>' +
        '</nav>';

      root.innerHTML = '<div class="list-head">' + crumb + '</div>' +
        '<section class="section section--tight" aria-labelledby="results-title" data-catalog></section>';

      mountCatalog($('[data-catalog]', root), {
        category: slug,
        q: q,
        onCategoryChange: function (next) {
          history.replaceState(null, '', next ? '#/list/' + next : '#/');
          setActiveNav();
        }
      });
    });
  }

  /* ---------------- router ---------------- */
  function viewError(root, e, retry) {
    root.innerHTML = UI.stateBlock({
      tone: 'error', icon: 'alert', title: 'Something went wrong',
      text: e.message || 'The backend didn’t respond.',
      actions: [{ label: 'Try again', action: 'retry-route', kind: 'primary', icon: 'refresh' }]
    });
    root.querySelector('[data-action="retry-route"]').addEventListener('click', retry);
  }

  function route() {
    var raw = location.hash.replace(/^#/, '');
    if (raw && raw.charAt(0) !== '/') {
      // in-page anchor such as #flash or #products
      var target = document.getElementById(raw);
      if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      return;
    }

    var parts = raw.split('?');
    var path = parts[0] || '/';
    var params = new URLSearchParams(parts[1] || '');
    var seg = path.split('/').filter(Boolean);

    setActiveNav();
    window.scrollTo(0, 0);
    app.innerHTML = '';

    var views = window.SouqyViews || {};

    if (!seg.length) { return viewHome(app); }
    if (seg[0] === 'p' && seg[1]) { return views.product(app, decodeURIComponent(seg[1])); }
    if (seg[0] === 'list') { return viewList(app, { slug: decodeURIComponent(seg[1] || '') }); }
    if (seg[0] === 'search') { return viewList(app, { q: decodeURIComponent(seg[1] || ''), slug: params.get('cat') || '' }); }
    if (seg[0] === 'account') { return views.account(app); }
    if (seg[0] === 'cart') { return window.SouqyCart.viewCart(app); }
    if (seg[0] === 'checkout') { return window.SouqyCart.viewCheckout(app); }
    if (seg[0] === 'orders') { return views.orders(app); }
    if (seg[0] === 'returns') { return views.returns(app); }
    if (seg[0] === 'sell') { return views.sell(app, seg[1] || 'overview'); }
    if (seg[0] === 'admin') { return views.admin(app, seg[1] || 'applications', seg[2] || ''); }
    return viewHome(app);
  }

  /* ---------------- boot ---------------- */
  function boot() {
    I.hydrate();
    bindGlobal();
    syncChrome();
    ensureCategories().catch(function () { /* the views show the error state */ });
    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-action="retry-home"]')) { viewHome(app); }
    });
    window.addEventListener('hashchange', route);
    route();
  }

  window.Souqy = {
    app: app,
    onAuthChange: function () {
      syncChrome();
      route();
      window.dispatchEvent(new Event('souqy:auth'));
    },
    addToCart: addToCart,
    refreshCartCount: refreshCartCount,
    hydrateRatings: hydrateRatings,
    catIcon: catIcon,
    categoryName: categoryName,
    categorySlugByName: categorySlugByName,
    ensureCategories: ensureCategories,
    viewError: viewError
  };
  window.SouqyViews = window.SouqyViews || {};

  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', boot); }
  else { boot(); }
})();
