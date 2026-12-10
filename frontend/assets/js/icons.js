/* ============================================================
   Souqy — Icon set (24×24 grid, stroke-based, no dependencies)
   Usage:  Icons.svg('cart', { size: 20, cls: 'icon--sm' })
           <span data-icon="cart"></span>  → hydrated on load
   ============================================================ */
(function () {
  'use strict';

  var PATHS = {
    bag: '<path d="M5.5 7.5h13l1.2 13H4.3z"/><path d="M9 7.5V5.8a3 3 0 0 1 6 0v1.7"/>',
    search: '<circle cx="11" cy="11" r="6.6"/><path d="m20 20-3.6-3.6"/>',
    user: '<circle cx="12" cy="8" r="3.6"/><path d="M4.6 20a7.4 7.4 0 0 1 14.8 0"/>',
    heart: '<path d="M20.3 5.7a5 5 0 0 0-7.1 0L12 6.9l-1.2-1.2a5 5 0 1 0-7.1 7.1L12 21l8.3-8.2a5 5 0 0 0 0-7.1Z"/>',
    cart: '<circle cx="9.4" cy="19.4" r="1.5"/><circle cx="17.4" cy="19.4" r="1.5"/><path d="M2.4 3.4h2.4l2.5 11.1a1.9 1.9 0 0 0 1.9 1.5h7.4a1.9 1.9 0 0 0 1.9-1.5L20.4 7.2H5.9"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    'chevron-right': '<path d="m9 5 7 7-7 7"/>',
    'chevron-left': '<path d="m15 5-7 7 7 7"/>',
    'chevron-down': '<path d="m5 9 7 7 7-7"/>',
    'arrow-right': '<path d="M4 12h15M13 6l6 6-6 6"/>',
    'arrow-up': '<path d="M12 19V5M6 11l6-6 6 6"/>',
    'arrow-down': '<path d="M12 5v14M6 13l6 6 6-6"/>',
    star: '<path d="m12 3.6 2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 10l6-.9z"/>',
    truck: '<path d="M2.5 6.5h11v9h-11z"/><path d="M13.5 9.5h3.6l3.4 3.3v2.7h-7z"/><circle cx="6.6" cy="18" r="1.9"/><circle cx="17.4" cy="18" r="1.9"/>',
    shield: '<path d="M12 3 4.6 6v5.4c0 4.2 3 8 7.4 9.6 4.4-1.6 7.4-5.4 7.4-9.6V6z"/><path d="m9 12 2.2 2.2L15.4 10"/>',
    refresh: '<path d="M3.5 12a8.5 8.5 0 0 1 14.4-6.1L21 8.6"/><path d="M21 3.5v5.1h-5.1"/><path d="M20.5 12a8.5 8.5 0 0 1-14.4 6.1L3 15.4"/><path d="M3 20.5v-5.1h5.1"/>',
    headset: '<path d="M4 13.5v-1.2a8 8 0 0 1 16 0v1.2"/><rect x="2.6" y="13.2" width="4.6" height="7" rx="2"/><rect x="16.8" y="13.2" width="4.6" height="7" rx="2"/><path d="M19.4 20.2v.6a2.8 2.8 0 0 1-2.8 2.8H13"/>',
    smartphone: '<rect x="6.2" y="2.6" width="11.6" height="18.8" rx="2.6"/><path d="M10.6 18.6h2.8"/>',
    laptop: '<rect x="4" y="4.8" width="16" height="10.4" rx="1.8"/><path d="M2 18.6h20"/>',
    headphones: '<path d="M4.2 15.4v-3.2a7.8 7.8 0 0 1 15.6 0v3.2"/><rect x="2.4" y="14" width="4.6" height="7" rx="2"/><rect x="17" y="14" width="4.6" height="7" rx="2"/>',
    shirt: '<path d="M9 3 4.6 5.2 2.6 9.6l3.2 1.6V21h12.4V11.2l3.2-1.6-2-4.4L15 3l-3 2.6z"/>',
    home: '<path d="m3 10.2 9-7.2 9 7.2V20a1 1 0 0 1-1 1h-5v-6.4H9V21H4a1 1 0 0 1-1-1z"/>',
    zap: '<path d="M13.4 2 4 14h6.2L9 22l9.4-12h-6.2z"/>',
    watch: '<circle cx="12" cy="12" r="5.6"/><path d="M12 9.4V12l1.9 1.3"/><path d="m9.4 6.6.4-3.6h4.4l.4 3.6M9.4 17.4l.4 3.6h4.4l.4-3.6"/>',
    camera: '<path d="M3 8.6h3.2L7.8 6.4h8.4l1.6 2.2H21v11H3z"/><circle cx="12" cy="14" r="3.4"/>',
    tv: '<rect x="2.6" y="4" width="18.8" height="12.4" rx="2"/><path d="M8 21h8M12 16.4V21"/>',
    speaker: '<rect x="5.2" y="2.6" width="13.6" height="18.8" rx="2.6"/><circle cx="12" cy="15" r="3"/><circle cx="12" cy="7.4" r="1.1"/>',
    coffee: '<path d="M4 8.4h13v4.2a5.2 5.2 0 0 1-5.2 5.2H9.2A5.2 5.2 0 0 1 4 12.6z"/><path d="M17 9.6h1.8a2.2 2.2 0 0 1 0 4.4H17"/><path d="M4 21h13"/>',
    droplet: '<path d="M12 3.4c3.1 3.7 5.6 6.8 5.6 9.7a5.6 5.6 0 0 1-11.2 0c0-2.9 2.5-6 5.6-9.7Z"/>',
    backpack: '<path d="M6 9a4.6 4.6 0 0 1 4.6-4.6h2.8A4.6 4.6 0 0 1 18 9v12H6z"/><path d="M9.2 4.4V3a1.6 1.6 0 0 1 1.6-1.6h2.4A1.6 1.6 0 0 1 14.8 3v1.4"/><path d="M6 13h12"/>',
    lamp: '<path d="M7.8 3h8.4l3 8.2H4.8z"/><path d="M12 11.2V19"/><path d="M8.4 21h7.2"/>',
    dumbbell: '<path d="M2.6 9.4v5.2M6.4 7v10M17.6 7v10M21.4 9.4v5.2M6.4 12h11.2"/>',
    book: '<path d="M4 4.6A2.6 2.6 0 0 1 6.6 2H20v17.4H6.6A2.6 2.6 0 0 0 4 22z"/><path d="M20 19.4V22H6.6"/>',
    smile: '<circle cx="12" cy="12" r="9"/><path d="M8.4 14.4a4.2 4.2 0 0 0 7.2 0"/><path d="M9.2 9.6h.01M14.8 9.6h.01"/>',
    card: '<rect x="2.6" y="5" width="18.8" height="14" rx="2.6"/><path d="M2.6 10h18.8"/><path d="M6 15h3"/>',
    package: '<path d="m12 2.6 9 4.4v10l-9 4.4-9-4.4V7z"/><path d="m3 7 9 4.4L21 7M12 11.4V21.4"/>',
    chart: '<path d="M3 3v18h18"/><rect x="7" y="12" width="3" height="6"/><rect x="12" y="8" width="3" height="10"/><rect x="17" y="5" width="3" height="13"/>',
    users: '<circle cx="9" cy="8" r="3.4"/><path d="M2.6 20a6.4 6.4 0 0 1 12.8 0"/><path d="M16 5.2a3.4 3.4 0 0 1 0 6.4M17.4 14.4A6.4 6.4 0 0 1 21.4 20"/>',
    settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.6v3M12 18.4v3M4.4 4.4l2.1 2.1M17.5 17.5l2.1 2.1M2.6 12h3M18.4 12h3M4.4 19.6l2.1-2.1M17.5 6.5l2.1-2.1"/>',
    store: '<path d="M3 9.4 5 3h14l2 6.4"/><path d="M4.4 9.4h15.2V21H4.4z"/><path d="M9.4 21v-6h5.2v6"/>',
    logout: '<path d="M9.4 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4.4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9.4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    trash: '<path d="M4 7h16M9.4 7V4.4h5.2V7M6.4 7l1 13h9.2l1-13"/>',
    check: '<path d="m4.6 12.4 4.9 4.9L19.6 6.6"/>',
    'check-check': '<path d="m2.6 12.6 4.2 4.2L15 8.4"/><path d="m11.4 15.6 1.8 1.8L21.4 8"/>',
    alert: '<path d="M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4.2M12 17h.01"/>',
    'wifi-off': '<path d="m2 2 20 20"/><path d="M8.6 16.6a4.8 4.8 0 0 1 6.8 0"/><path d="M5.2 12.9a10.6 10.6 0 0 1 3.6-2.4"/><path d="M15.2 10.5a10.6 10.6 0 0 1 3.6 2.4"/><path d="M2.2 8.9a15.4 15.4 0 0 1 4-2.3"/><path d="M17.8 6.6a15.4 15.4 0 0 1 4 2.3"/><path d="M12 20h.01"/>',
    send: '<path d="m21.4 2.6-6.8 19-4.2-8.6-8.6-4.2z"/><path d="M21.4 2.6 10.4 13"/>',
    chat: '<path d="M20.4 14.6a2.6 2.6 0 0 1-2.6 2.6H8.2L4 20.4V6.6A2.6 2.6 0 0 1 6.6 4h11.2a2.6 2.6 0 0 1 2.6 2.6z"/>',
    filter: '<path d="M3.4 5h17.2l-6.8 7.8v5.8l-3.6 1.8v-7.6z"/>',
    tag: '<path d="M20.6 12.6 12.7 20.5a2 2 0 0 1-2.8 0l-6.4-6.4a2 2 0 0 1-.6-1.5V5a2 2 0 0 1 2-2h7.6a2 2 0 0 1 1.4.6l6.7 6.6a2 2 0 0 1 0 2.8z"/><circle cx="7.6" cy="7.6" r="1.1"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.2l3.2 2"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="2.8"/>',
    lock: '<rect x="4.6" y="10.4" width="14.8" height="10.6" rx="2.6"/><path d="M8 10.4V7.6a4 4 0 0 1 8 0v2.8"/>',
    grid: '<rect x="3" y="3" width="7.2" height="7.2" rx="1.6"/><rect x="13.8" y="3" width="7.2" height="7.2" rx="1.6"/><rect x="3" y="13.8" width="7.2" height="7.2" rx="1.6"/><rect x="13.8" y="13.8" width="7.2" height="7.2" rx="1.6"/>',
    bell: '<path d="M18 8.4a6 6 0 0 0-12 0c0 6-2.2 7.2-2.2 7.2h16.4S18 14.4 18 8.4"/><path d="M10.4 20a2 2 0 0 0 3.2 0"/>',
    'more-h': '<circle cx="5.4" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18.6" cy="12" r="1.4"/>',
    edit: '<path d="M12 20h9"/><path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L7 19.4l-4 1 1-4z"/>',
    eye: '<path d="M2 12s3.6-6.6 10-6.6S22 12 22 12s-3.6 6.6-10 6.6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/>',
    percent: '<path d="M19 5 5 19"/><circle cx="6.8" cy="6.8" r="2.6"/><circle cx="17.2" cy="17.2" r="2.6"/>',
    cpu: '<rect x="4.6" y="4.6" width="14.8" height="14.8" rx="2.4"/><rect x="9" y="9" width="6" height="6" rx="1.2"/><path d="M9 2.4v2.2M15 2.4v2.2M9 19.4v2.2M15 19.4v2.2M2.4 9h2.2M2.4 15h2.2M19.4 9h2.2M19.4 15h2.2"/>',
    gamepad: '<rect x="2.4" y="7.4" width="19.2" height="9.6" rx="4.4"/><path d="M7.6 10.2v4M5.6 12.2h4"/><circle cx="16" cy="11.2" r="1"/><circle cx="18" cy="13.6" r="1"/>',
    mouse: '<rect x="7" y="2.6" width="10" height="18.8" rx="5"/><path d="M12 7v4.2"/>',
    shoe: '<path d="M2.4 18.6h19.2v-1.5a2.2 2.2 0 0 0-1.6-2.1l-5.1-1.6-2.1-3.3-2.5.5-.7 2.2-3.6 1.1a3.4 3.4 0 0 0-2.3 3.2z"/><path d="M2.4 18.6h19.2"/><path d="M8.9 12.3l1.9 1.7M11.6 11.7l1.8 1.6"/>',
    battery: '<rect x="2.6" y="7.4" width="16.2" height="9.2" rx="2.4"/><path d="M21.4 10.4v3.2"/><path d="M6.4 10.6v2.8M9.8 10.6v2.8M13.2 10.6v2.8"/>',
    shaver: '<rect x="8.4" y="2.6" width="7.2" height="3.6" rx="1.2"/><path d="M7.6 6.2h8.8v8.6a4.4 4.4 0 0 1-8.8 0z"/><path d="M9.8 4.4h.01M12 4.4h.01M14.2 4.4h.01"/><path d="M12 19.2V21.4"/>',
    pot: '<path d="M4 9.6h16v6.8a4.4 4.4 0 0 1-4.4 4.4H8.4A4.4 4.4 0 0 1 4 16.4z"/><path d="M2 9.6h20"/><path d="M9 6.4V4M12 6.4V3M15 6.4V4"/>',
    bottle: '<path d="M9.6 2.6h4.8v2.8l1.6 2.6V21H8V8l1.6-2.6z"/><path d="M8 12.4h8"/>',
    sparkle: '<path d="M12 3.2 13.7 9l5.8 1.7-5.8 1.7L12 18.2l-1.7-5.8L4.5 10.7 10.3 9z"/><path d="M18.6 16.4l.7 2.2 2.2.7-2.2.7-.7 2.2-.7-2.2-2.2-.7 2.2-.7z"/>'
  };

  function svg(name, opts) {
    opts = opts || {};
    var size = opts.size || 20;
    var cls = opts.cls ? ' ' + opts.cls : '';
    var paths = PATHS[name];
    if (!paths) { return ''; }
    return '<svg class="icon' + cls + '" viewBox="0 0 24 24" width="' + size + '" height="' + size +
      '" aria-hidden="true" focusable="false">' + paths + '</svg>';
  }

  function hydrate(root) {
    (root || document).querySelectorAll('[data-icon]').forEach(function (el) {
      var name = el.getAttribute('data-icon');
      el.innerHTML = svg(name, { size: el.getAttribute('data-icon-size') || 20, cls: el.getAttribute('data-icon-class') || '' });
      el.classList.add('icon-slot');
      el.removeAttribute('data-icon');
    });
  }

  window.Icons = { svg: svg, hydrate: hydrate, paths: PATHS };
  if (document.readyState !== 'loading') { hydrate(); }
  else { document.addEventListener('DOMContentLoaded', function () { hydrate(); }); }
})();
