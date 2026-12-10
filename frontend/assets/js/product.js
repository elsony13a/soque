/* ============================================================
   Souqy — Product page
   Data: GET /api/products/:id and GET /api/products/:id/reviews
   (see backend/src/server.js). Nothing on this page is invented.
   ============================================================ */
(function () {
  'use strict';

  var UI = window.SouqyUI;
  var API = window.SouqyAPI.API;
  var Auth = window.SouqyAPI.Auth;
  var I = window.Icons;
  var $ = UI.$, $$ = UI.$$, esc = UI.esc, money = UI.money;

  var CFG = window.CFG || {};
  var CURRENCY = CFG.CURRENCY || 'EGP';
  var RETURN_DAYS = 14; // backend default: RETURN_WINDOW_DAYS=14 (backend/src/config.js)

  function num(n) { return Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 }); }

  function skeleton() {
    return '<div class="breadcrumb"><span class="sk sk--line sk--w40" style="width:220px"></span></div>' +
      '<section class="pdp">' +
        '<div class="gallery"><div class="sk sk--square"></div></div>' +
        '<div class="buybox">' +
          '<div class="sk sk--pill" style="width:120px"></div>' +
          '<div class="sk sk--title sk--w85"></div>' +
          '<div class="sk sk--line sk--w55"></div>' +
          '<div class="sk sk--price"></div>' +
          '<div class="sk sk--line sk--w100"></div>' +
          '<div class="sk" style="height:48px;border-radius:var(--radius-lg)"></div>' +
        '</div>' +
      '</section>' +
      '<section class="section"><div class="detail-grid">' +
        '<div class="panel"><div class="sk sk--line sk--w40"></div><div class="sk sk--line sk--w100" style="margin-top:12px"></div><div class="sk sk--line sk--w85" style="margin-top:8px"></div></div>' +
        '<div class="panel"><div class="sk sk--line sk--w40"></div><div class="sk sk--line sk--w100" style="margin-top:12px"></div></div>' +
      '</div></section>';
  }

  function view(root, id) {
    document.title = 'Product — Souqy';
    root.innerHTML = skeleton();

    API.product(id).then(function (p) {
      document.title = p.title + ' — Souqy';
      return window.Souqy.ensureCategories().catch(function () { return []; }).then(function () { render(root, p); });
    }).catch(function (e) {
      if (e.status === 404) {
        root.innerHTML = UI.stateBlock({
          icon: 'search', title: 'Product not found',
          text: 'This product is no longer listed, or the link is wrong.',
          actions: [{ label: 'Browse products', href: '#/', kind: 'primary' }]
        });
        return;
      }
      root.innerHTML = UI.stateBlock({
        tone: 'error', icon: 'alert', title: 'We couldn’t load this product',
        text: UI.errorText(e),
        actions: [
          { label: 'Try again', action: 'retry-product', kind: 'primary', icon: 'refresh' },
          { label: 'Back to home', href: '#/', kind: 'secondary' }
        ]
      });
      var retry = root.querySelector('[data-action="retry-product"]');
      if (retry) { retry.addEventListener('click', function () { view(root, id); }); }
    });
  }

  function render(root, p) {
    var catSlug = window.Souqy.categorySlugByName(p.category);
    var catHref = catSlug ? '#/list/' + catSlug : '#/';
    var off = Number(p.discount) > 0 ? Number(p.discount) : 0;
    var out = !(p.stock > 0);
    var low = p.stock > 0 && p.stock < 10;
    var stockClass = out ? 'stock--out' : low ? 'stock--low' : '';
    var stockLabel = out ? 'Out of stock' : low ? 'Only ' + p.stock + ' left' : 'In stock';

    root.innerHTML =
      '<nav class="breadcrumb" aria-label="Breadcrumb">' +
        '<a href="#/">Home</a>' + UI.icon('chevron-right') +
        '<a href="' + catHref + '">' + esc(p.category || 'Products') + '</a>' + UI.icon('chevron-right') +
        '<span class="breadcrumb__current clamp-1">' + esc(p.title) + '</span>' +
      '</nav>' +

      '<section class="pdp" aria-label="Product">' +
        '<div class="gallery">' +
          '<div class="gallery__main">' + UI.media(p, { eager: true }) + '</div>' +
        '</div>' +

        '<div class="buybox">' +
          '<div class="row wrap" style="gap:var(--space-2)">' +
            (p.category ? '<span class="badge badge--outline">' + esc(p.category) + '</span>' : '') +
            (off ? '<span class="badge badge--brand">-' + off + '%</span>' : '') +
            (out ? '<span class="badge badge--dark">Out of stock</span>' : '') +
          '</div>' +
          '<h1 class="buybox__title">' + esc(p.title) + '</h1>' +
          '<div class="buybox__meta">' +
            '<span class="rating rating--pending" data-buybox-rating></span>' +
            '<span class="meta-sep">·</span><span>SKU SQ-' + esc(p.id) + '</span>' +
            '<span class="meta-sep">·</span><span>Sold by <span class="strong">' + esc(p.merchant || 'Souqy') + '</span></span>' +
          '</div>' +

          '<div class="buybox__price-panel">' +
            '<div class="buybox__price-row">' +
              '<span class="buybox__price"><span class="cur">' + esc(CURRENCY) + '</span>' + num(p.price) + '</span>' +
              (p.oldPrice ? '<span class="price__was" style="font-size:var(--text-md)">' + esc(CURRENCY) + ' ' + num(p.oldPrice) + '</span>' : '') +
              (off ? '<span class="badge badge--brand">-' + off + '%</span>' : '') +
            '</div>' +
            (p.oldPrice ? '<div class="buybox__save">You save ' + money(p.oldPrice - p.price) + ' today</div>' : '') +
            '<div class="buybox__tax">Price includes VAT · Free delivery over EGP 500</div>' +
          '</div>' +

          '<div class="row-between wrap" style="gap:var(--space-2)">' +
            '<span class="stock ' + stockClass + '"><span class="stock__dot"></span>' + stockLabel + '</span>' +
            '<span class="t-xs muted">Ships from the seller</span>' +
          '</div>' +

          '<div class="deliver-card">' + UI.icon('truck', 18) +
            '<div class="grow">' +
              '<div class="t-sm strong">Free delivery on orders over EGP 500</div>' +
              '<div class="t-xs muted">Free returns within ' + RETURN_DAYS + ' days · paid securely through the Souqy gateway</div>' +
            '</div>' +
          '</div>' +

          '<div class="buybox__actions">' +
            '<div class="qty" style="height:48px">' +
              '<button class="qty__btn" type="button" data-qty-dec aria-label="Decrease quantity">' + UI.icon('minus', 16) + '</button>' +
              '<span class="qty__val" data-qty-value style="min-width:40px">1</span>' +
              '<button class="qty__btn" type="button" data-qty-inc aria-label="Increase quantity">' + UI.icon('plus', 16) + '</button>' +
            '</div>' +
            '<button class="btn btn--primary btn--lg" type="button" data-buybox-add' + (out ? ' disabled' : '') + '>' +
              UI.icon('cart', 18) + (out ? ' Out of stock' : ' Add to cart') + '</button>' +
          '</div>' +

          '<div class="row" style="gap:var(--space-3);flex-wrap:wrap">' +
            '<button class="btn btn--ghost btn--sm" type="button" data-wish="' + esc(p.id) + '" aria-pressed="' + UI.Wish.has(p.id) + '">' +
              UI.icon('heart', 16) + (UI.Wish.has(p.id) ? ' Saved' : ' Save for later') + '</button>' +
            '<span class="t-xs subtle row" style="gap:4px">' + UI.icon('shield', 14) + ' Secure payment</span>' +
            '<span class="t-xs subtle row" style="gap:4px">' + UI.icon('refresh', 14) + ' ' + RETURN_DAYS + '-day free returns</span>' +
          '</div>' +

          '<div class="seller">' +
            '<span class="seller__avatar">' + esc(String(p.merchant || 'Souqy').slice(0, 2).toUpperCase()) + '</span>' +
            '<div class="grow">' +
              '<div class="t-sm strong">' + esc(p.merchant || 'Souqy') + '</div>' +
              '<div class="t-xs muted">Souqy seller' + (p.category ? ' · ' + esc(p.category) : '') + '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</section>' +

      '<section class="section" aria-label="Product information">' +
        '<div class="detail-grid">' +
          '<div class="panel">' +
            '<div class="panel__head"><h2 class="panel__title">About this item</h2></div>' +
            '<div class="accordion">' +
              '<details class="accordion__item" open>' +
                '<summary>Description ' + UI.icon('chevron-down', 16) + '</summary>' +
                '<div class="accordion__body">' + esc(p.description || 'No description was provided for this product.').replace(/\n/g, '<br>') + '</div>' +
              '</details>' +
              '<details class="accordion__item">' +
                '<summary>Delivery &amp; returns ' + UI.icon('chevron-down', 16) + '</summary>' +
                '<div class="accordion__body">Delivery is free on orders over EGP 500. Returns are free within ' + RETURN_DAYS +
                  ' days: start one from your orders page and the courier collects the item from your address.</div>' +
              '</details>' +
              '<details class="accordion__item">' +
                '<summary>Payment options ' + UI.icon('chevron-down', 16) + '</summary>' +
                '<div class="accordion__body">Cards through the Souqy payment gateway, or cash on delivery. Your items are reserved for 15 minutes while you pay.</div>' +
              '</details>' +
            '</div>' +
          '</div>' +
          '<div class="panel" data-reviews>' +
            '<div class="panel__head">' +
              '<h2 class="panel__title" id="reviews">Ratings &amp; reviews</h2>' +
              '<span class="badge" data-review-count hidden></span>' +
            '</div>' +
            '<div data-reviews-body>' +
              '<div class="sk sk--line sk--w40"></div>' +
              '<div class="sk sk--line sk--w100" style="margin-top:12px"></div>' +
              '<div class="sk sk--line sk--w85" style="margin-top:8px"></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</section>' +

      '<section class="section" aria-labelledby="related-title">' +
        '<div class="section__head">' +
          '<div><h2 class="section__title" id="related-title">You may also like</h2>' +
          '<p class="section__sub" data-related-sub>Picked from ' + (p.category ? esc(p.category) : 'the catalogue') + '.</p></div>' +
          '<a class="section__link" href="' + catHref + '">See all ' + UI.icon('chevron-right', 14) + '</a>' +
        '</div>' +
        '<div class="grid-products" data-related>' + UI.skeletonCards(4) + '</div>' +
      '</section>';

    bindQuantity(root, p);
    loadReviews(root, p);
    loadRelated(root, p);
    window.Souqy.hydrateRatings(root);
  }

  function bindQuantity(root, p) {
    var qty = 1;
    var value = $('[data-qty-value]', root);
    var max = p.stock > 0 ? Math.min(10, p.stock) : 1;
    $('[data-qty-inc]', root).addEventListener('click', function () {
      qty = Math.min(max, qty + 1);
      value.textContent = qty;
    });
    $('[data-qty-dec]', root).addEventListener('click', function () {
      qty = Math.max(1, qty - 1);
      value.textContent = qty;
    });
    var add = $('[data-buybox-add]', root);
    if (add) {
      add.addEventListener('click', function () {
        add.disabled = true;
        window.Souqy.addToCart(p.id, qty).then(function () { add.disabled = p.stock > 0 ? false : true; });
      });
    }
  }

  /* ---------------- reviews ---------------- */
  function loadReviews(root, p) {
    var body = $('[data-reviews-body]', root);
    if (!body) { return; }
    API.reviews(p.id).then(function (data) {
      renderReviews(root, p, data || { average: 0, count: 0, items: [] });
    }).catch(function (e) {
      body.innerHTML = UI.stateBlock({
        tone: 'error', icon: 'alert', title: 'Reviews didn’t load',
        text: UI.errorText(e),
        actions: [{ label: 'Try again', action: 'retry-reviews', kind: 'secondary', icon: 'refresh' }]
      });
      var retry = body.querySelector('[data-action="retry-reviews"]');
      if (retry) { retry.addEventListener('click', function () { loadReviews(root, p); }); }
    });
  }

  function renderReviews(root, p, data) {
    var body = $('[data-reviews-body]', root);
    var badge = $('[data-review-count]', root);
    var items = data.items || [];
    var count = Number(data.count || items.length || 0);
    var average = Number(data.average || 0);

    if (badge) {
      badge.hidden = !count;
      badge.textContent = count + (count === 1 ? ' review' : ' reviews');
    }

    var ratingSlot = $('[data-buybox-rating]', root);
    if (ratingSlot) {
      ratingSlot.classList.remove('rating--pending');
      ratingSlot.innerHTML = count
        ? '<span class="rating__stars">' + UI.stars(average) + '</span>' +
          '<span class="t-xs strong">' + average.toFixed(1) + '</span>' +
          '<a class="rating__count" href="#reviews">(' + count + ')</a>'
        : '<span class="rating__empty">No reviews yet</span>';
    }

    if (!count) {
      body.innerHTML = UI.stateBlock({
        icon: 'chat', title: 'No reviews yet',
        text: 'Reviews come from buyers who paid for this product.'
      }) + reviewForm(root, p);
      bindReviewForm(root, p);
      return;
    }

    var buckets = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    items.forEach(function (r) {
      var k = Math.max(1, Math.min(5, Math.round(Number(r.rating) || 0)));
      buckets[k] = (buckets[k] || 0) + 1;
    });

    var bars = [5, 4, 3, 2, 1].map(function (star) {
      var pct = count ? Math.round((buckets[star] / count) * 100) : 0;
      return '<div class="review-bars__row">' +
        '<span class="t-2xs subtle">' + star + '★</span>' +
        '<div class="progress"><div class="progress__bar" style="width:' + pct + '%"></div></div>' +
        '<span class="t-2xs subtle tabular">' + pct + '%</span>' +
      '</div>';
    }).join('');

    var list = items.map(function (r) {
      var name = String(r.userName || 'Souqy buyer');
      return '<div class="review-item">' +
        '<div class="row-between">' +
          '<div class="row" style="gap:var(--space-2)">' +
            '<span class="seller__avatar" style="width:32px;height:32px;font-size:var(--text-2xs)">' +
              esc(name.slice(0, 2).toUpperCase()) + '</span>' +
            '<div><div class="t-sm strong">' + esc(name) + '</div>' +
            '<div class="t-2xs subtle">Verified buyer' + (r.createdAt ? ' · ' + esc(UI.shortDate(r.createdAt)) : '') + '</div></div>' +
          '</div>' +
          '<span class="rating__stars">' + UI.stars(Number(r.rating) || 0) + '</span>' +
        '</div>' +
        (r.comment ? '<p class="t-sm muted" style="margin-top:var(--space-2);line-height:1.6">' + esc(r.comment) + '</p>' : '') +
      '</div>';
    }).join('');

    body.innerHTML =
      '<div class="review-summary">' +
        '<div class="review-score">' +
          '<div class="review-score__num">' + average.toFixed(1) + '</div>' +
          '<span class="rating__stars">' + UI.stars(average) + '</span>' +
          '<div class="t-xs muted">' + count + (count === 1 ? ' rating' : ' ratings') + '</div>' +
        '</div>' +
        '<div class="review-bars">' + bars + '</div>' +
      '</div>' + list + reviewForm(root, p);

    bindReviewForm(root, p);
  }

  function reviewForm(root, p) {
    if (!Auth.user) {
      return '<div class="review-form"><div class="inline-note">' + UI.icon('lock', 16) +
        '<span>Sign in to write a review. Only buyers who paid for this product can review it. ' +
        '<a class="link-quiet" href="#/account">Sign in</a></span></div></div>';
    }
    return '<form class="review-form" data-review-form>' +
      '<div class="field">' +
        '<label class="field__label" for="review-rating">Your rating</label>' +
        '<select class="select" id="review-rating" name="rating">' +
          '<option value="5">5 — Excellent</option>' +
          '<option value="4">4 — Good</option>' +
          '<option value="3">3 — Okay</option>' +
          '<option value="2">2 — Poor</option>' +
          '<option value="1">1 — Bad</option>' +
        '</select>' +
      '</div>' +
      '<div class="field">' +
        '<label class="field__label" for="review-comment">Your review</label>' +
        '<textarea class="textarea" id="review-comment" name="comment" maxlength="500" placeholder="What did you like or dislike?"></textarea>' +
        '<span class="field__hint">Up to 500 characters.</span>' +
      '</div>' +
      '<div class="review-form__actions">' +
        '<button class="btn btn--primary" type="submit">Submit review</button>' +
        '<span class="t-xs subtle">Only buyers can review this product.</span>' +
      '</div>' +
    '</form>';
  }

  function bindReviewForm(root, p) {
    var form = $('[data-review-form]', root);
    if (!form) { return; }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var button = form.querySelector('button[type="submit"]');
      var rating = Number(form.querySelector('[name="rating"]').value);
      var comment = form.querySelector('[name="comment"]').value.trim();
      button.disabled = true;
      API.postReview(p.id, rating, comment).then(function () {
        UI.toast({ title: 'Thanks for your review' });
        loadReviews(root, p);
      }).catch(function (err) {
        if (err.status === 403) {
          UI.toast({ type: 'error', title: 'Only buyers can review', message: 'This review needs a paid order for this product.' });
        } else if (err.status === 401) {
          UI.toast({ type: 'error', title: 'Please sign in again', message: 'Your session expired.' });
          Auth.logout();
          location.hash = '#/account';
        } else {
          UI.toast({ type: 'error', title: 'Review not saved', message: err.message });
        }
      }).then(function () { button.disabled = false; });
    });
  }

  /* ---------------- related products ---------------- */
  function loadRelated(root, p) {
    var grid = $('[data-related]', root);
    if (!grid) { return; }
    var slug = window.Souqy.categorySlugByName(p.category);
    var primary = slug ? API.products({ category: slug, page: 1 }) : API.products({ page: 1 });

    primary.then(function (list) {
      var related = list.filter(function (x) { return String(x.id) !== String(p.id); });
      if (related.length >= 4) {
        paint(related.slice(0, 4));
        return;
      }
      return API.products({ page: 1 }).then(function (all) {
        var extra = all.filter(function (x) {
          return String(x.id) !== String(p.id) && !related.some(function (r) { return String(r.id) === String(x.id); });
        });
        paint(related.concat(extra).slice(0, 4));
      });
    }).catch(function () {
      grid.innerHTML = UI.stateBlock({ icon: 'package', title: 'No suggestions right now', text: 'The catalogue didn’t respond.' });
    });

    function paint(list) {
      var sub = $('[data-related-sub]', root);
      if (sub && list.length) {
        var sameCategory = list.every(function (x) { return x.category === p.category; });
        sub.textContent = sameCategory && p.category ? 'Picked from ' + p.category + '.' : 'Popular picks from across Souqy.';
      }
      if (!list.length) {
        grid.innerHTML = UI.stateBlock({ icon: 'package', title: 'Nothing else in this category yet' });
        return;
      }
      grid.innerHTML = list.map(function (x) { return UI.productCard(x); }).join('');
      window.Souqy.hydrateRatings(grid);
    }
  }

  window.SouqyViews = window.SouqyViews || {};
  window.SouqyViews.product = view;
})();
