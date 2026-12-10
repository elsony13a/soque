/* ============================================================
   Souqy — Support chat widget
   ------------------------------------------------------------
   The transport is one value in config.js:

       CHAT_WS_URL: ""                                    -> chat off, the page still works
       CHAT_WS_URL: "wss://abc.execute-api.us-east-1.amazonaws.com/prod"

   The socket is the API Gateway WebSocket API built by lambda/chat.
   The ID token goes in the query string because that is the only
   place a browser WebSocket can put it; lambda/chat verifies it with
   Cognito before it accepts the connection.

   Lifecycle: connect -> connected -> (drop) reconnecting (exponential
   backoff, jitter, 8 attempts) -> connected | offline. Keepalive ping
   every 25s with a pong watchdog. Unread badge while closed, typing
   indicator both ways, and a clean "not switched on" state when no
   URL is configured.

   History: the thread is stored on the server, so on every connect the
   widget asks for the last messages of its own room (getMessages) and
   merges them with the copy in localStorage. That is how a reply that
   arrived while this tab was closed shows up. localStorage stays the
   offline fallback, and anything this device holds that the server does
   not (a message that never left, a "Reconnected" note) is kept.
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.CFG || {};
  var I = window.Icons;
  var UI = window.SouqyUI;
  var Auth = window.SouqyAPI.Auth;
  var esc = UI.esc;

  var CONFIG = {
    wsUrl: CFG.CHAT_WS_URL || '',
    agentName: 'Souqy Support',
    reconnect: { base: 800, factor: 2, max: 15000, jitter: 0.25, maxAttempts: 8 },
    heartbeatMs: 25000,     // keeps API Gateway from idling the connection out (10 min limit)
    pongTimeoutMs: 15000,   // no pong inside this window -> the socket is dead, reconnect
    typingIdleMs: 4000,
    historyLimit: 50,       // messages fetched from the server on connect
    storageKey: 'souqy.chat.v1'
  };

  var state = {
    status: CONFIG.wsUrl ? 'idle' : 'unconfigured',
    open: false,
    unread: 0,
    attempt: 0,
    messages: [],
    typing: false,
    typingName: '',
    retryTimer: null,
    retryTicker: null,
    retryAt: 0,
    typingTimer: null,
    socket: null,
    roomId: null,
    historyRequestId: null
  };
  var els = {};

  /* ---------------- persistence ---------------- */
  function historyKey() {
    var user = Auth.user;
    return CONFIG.storageKey + (user ? ':' + user.id : ':guest');
  }
  function loadHistory() {
    try {
      var raw = localStorage.getItem(historyKey());
      if (raw) { return JSON.parse(raw) || []; }
    } catch (e) { /* private mode */ }
    return [];
  }
  function saveHistory() {
    try { localStorage.setItem(historyKey(), JSON.stringify(state.messages.slice(-60))); } catch (e) { /* ignore */ }
  }

  /* ============================================================
     History — the server owns the thread, localStorage is the fallback
     ============================================================ */
  function requestHistory() {
    if (!state.socket) { return; }
    state.historyRequestId = 'h-' + Date.now();
    try {
      state.socket.send({ action: 'getMessages', roomId: roomId(), limit: CONFIG.historyLimit, requestId: state.historyRequestId });
    } catch (e) { /* the next connect asks again */ }
  }

  // Two copies of the same message: the server stamps its own time when it
  // receives it, so the clock can differ by a second or two.
  function sameMessage(a, b) {
    if (String(a.text || '') !== String(b.text || '')) { return false; }
    var ta = new Date(a.ts).getTime();
    var tb = new Date(b.ts).getTime();
    if (isNaN(ta) || isNaN(tb)) { return false; }
    return Math.abs(ta - tb) < 60000;
  }

  function applyHistory(items) {
    var me = Auth.user;
    var fromServer = items.map(function (item) {
      var mine = me && item.userId === me.id;
      return {
        id: 'srv-' + item.id,
        serverId: item.id,
        role: mine ? 'user' : 'agent',
        text: item.text,
        name: mine ? '' : (item.name || ''),
        ts: item.ts,
        status: 'sent'
      };
    });

    // staff messages this device had not seen yet
    var fresh = fromServer.filter(function (s) {
      if (s.role !== 'agent') { return false; }
      return !state.messages.some(function (m) { return m.role === 'agent' && sameMessage(s, m); });
    }).length;

    var keepLocal = state.messages.filter(function (m) {
      if (m.role === 'system') { return true; }                                // this device's own notes
      if (m.status === 'sending' || m.status === 'failed') { return true; }    // never reached the server
      return !fromServer.some(function (s) { return s.role === m.role && sameMessage(s, m); });
    });

    var merged = fromServer.concat(keepLocal);
    merged.sort(function (a, b) { return new Date(a.ts) - new Date(b.ts); });
    // a message in the stored thread did reach the server, so it is delivered
    merged.forEach(function (m) { if (m.serverId && m.role === 'user') { m.status = 'delivered'; } });

    state.messages = merged;
    saveHistory();
    renderMessages();
    if (fresh && !state.open) {
      state.unread += fresh;
      renderBadge();
    }
  }

  /* ============================================================
     Socket
     ============================================================ */
  function Socket() {
    var ws = null;
    var heartbeat = null;
    var pongTimer = null;
    var self = this;
    var closedByUs = false;

    function stopTimers() {
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
    }

    function armPongWatchdog() {
      if (pongTimer) { clearTimeout(pongTimer); }
      pongTimer = setTimeout(function () {
        // the server stopped answering: treat it as a drop, not a dead widget
        if (ws && ws.readyState === 1) { closedByUs = false; ws.close(4000, 'no pong'); }
      }, CONFIG.pongTimeoutMs);
    }

    this.connect = function (token) {
      closedByUs = false;
      handlers.onStatus('connecting');
      var url = CONFIG.wsUrl + (CONFIG.wsUrl.indexOf('?') > -1 ? '&' : '?') + 'token=' + encodeURIComponent(token);
      try { ws = new WebSocket(url); }
      catch (err) { handlers.onStatus('offline', { reason: 'bad-url' }); return; }

      ws.onopen = function () {
        // ping right away: the watchdog below must never start before a ping is in flight
        try { ws.send(JSON.stringify({ action: 'ping' })); } catch (e) { /* ignore */ }
        heartbeat = setInterval(function () {
          if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ action: 'ping' })); }
        }, CONFIG.heartbeatMs);
        armPongWatchdog();
        handlers.onStatus('connected');
      };
      ws.onmessage = function (event) {
        var data;
        try { data = JSON.parse(event.data); } catch (e) { return; }
        if (data.type === 'pong') { armPongWatchdog(); return; }
        armPongWatchdog();
        if (data.type === 'ready') {
          if (data.roomId) { state.roomId = data.roomId; }
          requestHistory();
          return;
        }
        if (data.type === 'typing') { handlers.onTyping(!!data.value, data.name || ''); return; }
        if (data.type === 'ack') { handlers.onAck(data.clientId); return; }
        if (data.type === 'history') { applyHistory(data.items || []); return; }
        if (data.type === 'error') {
          // a refused history fetch is not worth a toast: the local copy still shows the thread
          if (data.requestId && data.requestId === state.historyRequestId) { return; }
          handlers.onError(data.message || 'The chat server refused that.');
          return;
        }
        handlers.onMessage(data);
      };
      ws.onerror = function () { /* onclose follows */ };
      ws.onclose = function (event) {
        stopTimers();
        if (closedByUs) { handlers.onStatus('offline', { reason: 'closed' }); return; }
        handlers.onStatus('reconnecting', { code: event.code, reason: 'close' });
      };
    };

    this.send = function (payload) {
      if (!ws || ws.readyState !== 1) { throw new Error('socket not open'); }
      ws.send(JSON.stringify(payload));
    };

    this.close = function () {
      closedByUs = true;
      stopTimers();
      if (ws) { try { ws.close(1000); } catch (e) { /* ignore */ } }
    };

    this.drop = function () {
      closedByUs = false;
      if (ws) { try { ws.close(4001); } catch (e) { /* ignore */ } }
    };
  }

  /* ============================================================
     Widget
     ============================================================ */
  function mount() {
    var wrap = document.createElement('div');
    wrap.innerHTML =
      '<button class="chat-launcher" id="chat-launcher" type="button" aria-label="Open support chat" aria-expanded="false">' +
        '<span class="chat-launcher__icon chat-launcher__icon--chat">' + I.svg('chat', { size: 24 }) + '</span>' +
        '<span class="chat-launcher__icon chat-launcher__icon--close">' + I.svg('close', { size: 22 }) + '</span>' +
        '<span class="chat-launcher__badge" id="chat-badge" hidden>0</span>' +
      '</button>' +
      '<section class="chat-panel" id="chat-panel" role="dialog" aria-modal="false" aria-label="Support chat" aria-hidden="true">' +
        '<header class="chat-header">' +
          '<div class="chat-header__avatar">' + I.svg('headset', { size: 20 }) +
            '<span class="chat-header__dot" id="chat-dot" data-state="idle"></span>' +
          '</div>' +
          '<div class="chat-header__meta">' +
            '<div class="chat-header__title">' + esc(CONFIG.agentName) + '</div>' +
            '<div class="chat-header__status" id="chat-status" aria-live="polite">Starting…</div>' +
          '</div>' +
          '<div class="chat-header__actions">' +
            '<button class="chat-header__btn" id="chat-close" type="button" title="Close chat" aria-label="Close chat">' + I.svg('close', { size: 18 }) + '</button>' +
          '</div>' +
        '</header>' +
        '<div class="chat-banner" id="chat-banner" hidden></div>' +
        '<div class="chat-body" id="chat-body" role="log" aria-live="polite" aria-relevant="additions"></div>' +
        '<div class="chat-composer">' +
          '<div class="chat-quick" id="chat-quick"></div>' +
          '<div class="chat-input-row" id="chat-input-row">' +
            '<textarea class="chat-input" id="chat-input" rows="1" placeholder="Write a message…" aria-label="Message"></textarea>' +
            '<button class="chat-send" id="chat-send" type="button" aria-label="Send message" disabled>' + I.svg('send', { size: 16 }) + '</button>' +
          '</div>' +
          '<div class="chat-footnote">' + I.svg('lock', { size: 10 }) + ' Secure chat with Souqy support</div>' +
        '</div>' +
      '</section>';
    while (wrap.firstChild) { document.body.appendChild(wrap.firstChild); }

    els.launcher = document.getElementById('chat-launcher');
    els.panel = document.getElementById('chat-panel');
    els.badge = document.getElementById('chat-badge');
    els.dot = document.getElementById('chat-dot');
    els.status = document.getElementById('chat-status');
    els.banner = document.getElementById('chat-banner');
    els.body = document.getElementById('chat-body');
    els.input = document.getElementById('chat-input');
    els.send = document.getElementById('chat-send');
    els.quick = document.getElementById('chat-quick');
    els.inputRow = document.getElementById('chat-input-row');

    els.quick.innerHTML = ['Where is my order?', 'I want to return an item', 'Talk to a person'].map(function (q) {
      return '<button class="chat-quick__chip" type="button" data-quick="' + esc(q) + '">' + esc(q) + '</button>';
    }).join('');

    els.launcher.addEventListener('click', function () { state.open ? close() : open(); });
    document.getElementById('chat-close').addEventListener('click', close);
    els.quick.addEventListener('click', function (e) {
      var chip = e.target.closest('[data-quick]');
      if (chip) { send(chip.getAttribute('data-quick')); }
    });
    els.send.addEventListener('click', function () { send(els.input.value); });
    els.input.addEventListener('input', function () {
      autoGrow();
      els.send.disabled = !els.input.value.trim() || state.status !== 'connected';
      notifyTyping();
    });
    els.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(els.input.value); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && state.open) { close(); }
    });
    window.addEventListener('offline', function () {
      clearRetry();
      setStatus('offline', { reason: 'browser-offline' });
    });
    window.addEventListener('online', function () {
      if (state.status === 'offline') { state.attempt = 0; connect(); }
    });

    renderMessages();
  }

  function autoGrow() {
    els.input.style.height = 'auto';
    els.input.style.height = Math.min(88, els.input.scrollHeight) + 'px';
  }

  /* ---------------- rendering ---------------- */
  function timeLabel(ts) {
    var d = new Date(ts);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  // the thread can now span days, so the divider follows the messages
  function dayLabel(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) { return ''; }
    if (d.toDateString() === new Date().toDateString()) { return 'Today'; }
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  function statusText() {
    if (state.status === 'connected') { return 'Online · a colleague usually replies in a few minutes'; }
    if (state.status === 'connecting') { return 'Connecting…'; }
    if (state.status === 'reconnecting') { return 'Reconnecting…'; }
    if (state.status === 'offline') { return 'Offline'; }
    if (state.status === 'unconfigured') { return 'Not available yet'; }
    if (state.status === 'signedout') { return 'Sign in to chat'; }
    return 'Starting…';
  }

  function renderStatus() {
    els.dot.setAttribute('data-state', state.status);
    els.status.textContent = statusText();
    var connected = state.status === 'connected';
    els.inputRow.classList.toggle('is-disabled', !connected);
    els.send.disabled = !connected || !els.input.value.trim();
    els.input.placeholder = connected ? 'Write a message…'
      : state.status === 'signedout' ? 'Sign in to chat with support'
      : state.status === 'unconfigured' ? 'Chat isn’t switched on for this store'
      : 'Waiting for the connection…';

    if (state.status === 'connected') {
      els.banner.hidden = true;
      return;
    }
    els.banner.hidden = false;
    if (state.status === 'connecting') {
      els.banner.className = 'chat-banner chat-banner--info';
      els.banner.innerHTML = '<span class="chat-banner__spinner"></span><span>Connecting you to support…</span>';
      return;
    }
    if (state.status === 'reconnecting') {
      els.banner.className = 'chat-banner';
      var secs = Math.max(0, Math.ceil((state.retryAt - Date.now()) / 1000));
      els.banner.innerHTML = '<span class="chat-banner__spinner"></span>' +
        '<span>Connection lost. Retrying in ' + secs + 's (attempt ' + state.attempt + ' of ' + CONFIG.reconnect.maxAttempts + ')</span>' +
        '<button class="chat-banner__retry" type="button" id="chat-retry">Retry now</button>';
      bindRetry();
      return;
    }
    if (state.status === 'unconfigured') {
      els.banner.className = 'chat-banner chat-banner--offline';
      els.banner.innerHTML = I.svg('clock', { size: 14 }) +
        '<span>Live chat isn’t switched on for this store yet. Everything else on the site works — email support@ from your order page.</span>';
      return;
    }
    if (state.status === 'signedout') {
      els.banner.className = 'chat-banner chat-banner--info';
      els.banner.innerHTML = I.svg('lock', { size: 14 }) +
        '<span>Sign in to start a chat, so we can see your orders.</span>' +
        '<a class="chat-banner__retry" href="#/account">Sign in</a>';
      return;
    }
    els.banner.className = 'chat-banner chat-banner--offline';
    els.banner.innerHTML = I.svg('wifi-off', { size: 14 }) +
      '<span>You’re offline. Messages can’t send until your connection is back.</span>' +
      '<button class="chat-banner__retry" type="button" id="chat-retry">Retry</button>';
    bindRetry();
  }

  function bindRetry() {
    var retry = document.getElementById('chat-retry');
    if (retry) {
      retry.addEventListener('click', function (e) {
        if (retry.tagName === 'A') { return; }
        e.preventDefault();
        clearRetry();
        state.attempt = 0;
        connect();
      });
    }
  }

  function messageEl(msg) {
    if (msg.role === 'system') { return '<div class="chat-note">' + esc(msg.text) + '</div>'; }
    var mine = msg.role === 'user';
    var tick = '';
    if (mine) {
      if (msg.status === 'sending') { tick = I.svg('clock', { size: 11 }); }
      else if (msg.status === 'failed') { tick = I.svg('alert', { size: 11 }); }
      else if (msg.status === 'delivered') { tick = I.svg('check-check', { size: 11 }); }
      else { tick = I.svg('check', { size: 11 }); }
    }
    return '<div class="msg ' + (mine ? 'msg--user' : 'msg--agent') + (msg.status === 'sending' ? ' msg--sending' : '') + '">' +
      (mine ? '' : '<div class="msg__avatar">' + I.svg('headset', { size: 14 }) + '</div>') +
      '<div class="msg__col">' +
        (mine || !msg.name ? '' : '<div class="t-2xs subtle" style="margin-bottom:2px">' + esc(msg.name) + '</div>') +
        '<div class="msg__bubble">' + esc(msg.text) + '</div>' +
        '<span class="msg__time">' + timeLabel(msg.ts) + tick + '</span>' +
        (msg.status === 'failed' ? '<button class="msg__retry" type="button" data-resend="' + esc(msg.id) + '">Not sent · retry</button>' : '') +
      '</div>' +
    '</div>';
  }

  function renderMessages() {
    var html = '';
    if (!state.messages.length) {
      html = '<div class="chat-day">Today</div>' +
        '<div class="chat-note">Ask us about an order, a return or delivery. We answer in the order messages arrive.</div>';
    } else {
      var lastDay = '';
      state.messages.forEach(function (m) {
        var day = m.role === 'system' ? '' : dayLabel(m.ts);
        if (day && day !== lastDay) { html += '<div class="chat-day">' + esc(day) + '</div>'; lastDay = day; }
        html += messageEl(m);
      });
    }
    if (state.typing) {
      html += '<div class="msg msg--agent"><div class="msg__avatar">' + I.svg('headset', { size: 14 }) + '</div>' +
        '<div class="msg__col"><div class="msg__bubble"><span class="typing">' +
        '<span class="typing__dot"></span><span class="typing__dot"></span><span class="typing__dot"></span>' +
        '</span></div>' + (state.typingName ? '<span class="msg__time">' + esc(state.typingName) + ' is typing</span>' : '') + '</div></div>';
    }
    els.body.innerHTML = html;
    els.body.scrollTop = els.body.scrollHeight;
    var resend = els.body.querySelector('[data-resend]');
    if (resend) {
      resend.addEventListener('click', function () {
        var msg = state.messages.filter(function (m) { return m.id === resend.getAttribute('data-resend'); })[0];
        if (msg) { resendMessage(msg); }
      });
    }
  }

  function setStatus(next) {
    var was = state.status;
    state.status = next;
    renderStatus();
    if (next === 'reconnecting') { scheduleReconnect(); }
    if (next === 'connected' && was === 'reconnecting') { pushSystem('Reconnected'); }
  }

  function pushMessage(msg) {
    state.messages.push(msg);
    saveHistory();
    if (!state.open && msg.role !== 'user') {
      state.unread += 1;
      renderBadge();
    }
    renderMessages();
  }
  function pushSystem(text) {
    state.messages.push({ id: 'sys-' + Date.now(), role: 'system', text: text, ts: Date.now() });
    saveHistory();
    renderMessages();
  }

  function renderBadge() {
    els.badge.hidden = state.unread === 0;
    els.badge.textContent = state.unread > 9 ? '9+' : state.unread;
    els.badge.classList.toggle('is-pulse', state.unread > 0 && !state.open);
    els.launcher.setAttribute('aria-label', state.unread
      ? 'Open support chat, ' + state.unread + ' unread message' + (state.unread > 1 ? 's' : '')
      : 'Open support chat');
  }

  /* ---------------- connection ---------------- */
  var handlers = {
    onStatus: function (next) { setStatus(next); },
    onMessage: function (payload) {
      if (!payload || !payload.text) { return; }
      var me = Auth.user;
      // the server echoes a copy to the sender too; the sender already shows it
      if (me && payload.userId === me.id && payload.clientId) { return; }
      pushMessage({
        id: 'm-' + Date.now() + '-' + Math.random().toString(16).slice(2, 6),
        role: 'agent',
        text: payload.text,
        name: payload.name || '',
        ts: payload.ts || Date.now(),
        status: 'sent'
      });
    },
    onAck: function (clientId) {
      var msg = state.messages.filter(function (m) { return m.id === clientId; })[0];
      if (msg) { msg.status = 'delivered'; saveHistory(); renderMessages(); }
    },
    onError: function (message) {
      UI.toast({ type: 'error', title: 'Chat message not delivered', message: message });
    },
    onTyping: function (on, name) {
      state.typing = on;
      state.typingName = name || '';
      renderMessages();
      clearTimeout(state.typingTimer);
      if (on) {
        state.typingTimer = setTimeout(function () { state.typing = false; renderMessages(); }, CONFIG.typingIdleMs);
      }
    }
  };

  function clearRetry() {
    if (state.retryTimer) { clearTimeout(state.retryTimer); state.retryTimer = null; }
    if (state.retryTicker) { clearInterval(state.retryTicker); state.retryTicker = null; }
  }

  function scheduleReconnect() {
    clearRetry();
    var cfg = CONFIG.reconnect;
    state.attempt += 1;
    if (state.attempt > cfg.maxAttempts) {
      setStatus('offline');
      return;
    }
    var raw = cfg.base * Math.pow(cfg.factor, state.attempt - 1);
    var jitter = raw * cfg.jitter * Math.random();
    var delay = Math.min(cfg.max, Math.round(raw + jitter));
    state.retryAt = Date.now() + delay;
    renderStatus();

    state.retryTicker = setInterval(function () {
      if (state.status !== 'reconnecting') { clearInterval(state.retryTicker); return; }
      var span = els.banner.querySelector('span:nth-child(2)');
      if (span) {
        var secs = Math.max(0, Math.ceil((state.retryAt - Date.now()) / 1000));
        span.textContent = 'Connection lost. Retrying in ' + secs + 's (attempt ' + state.attempt +
          ' of ' + CONFIG.reconnect.maxAttempts + ')';
      }
    }, 250);

    state.retryTimer = setTimeout(function () { connect(); }, delay);
  }

  function connect() {
    clearRetry();
    if (!CONFIG.wsUrl) { setStatus('unconfigured'); return; }
    var user = Auth.user;
    if (!user) { setStatus('signedout'); return; }

    setStatus('connecting');
    Auth.token().then(function (token) {
      if (!token) { setStatus('signedout'); return; }
      state.socket = new Socket();
      state.socket.connect(token);
    }).catch(function () { setStatus('signedout'); });
  }

  /* ---------------- send ---------------- */
  function roomId() {
    if (state.roomId) { return state.roomId; }
    var user = Auth.user;
    return user ? 'user:' + user.id : null;
  }

  function resendMessage(msg) {
    if (state.status !== 'connected') {
      UI.toast({ type: 'error', title: 'Not connected', message: 'Wait for the chat to reconnect, then retry.' });
      return;
    }
    msg.status = 'sending';
    renderMessages();
    try {
      state.socket.send({ action: 'sendMessage', roomId: roomId(), message: msg.text, clientId: msg.id });
    } catch (e) {
      msg.status = 'failed';
      renderMessages();
    }
  }

  function send(text) {
    var body = String(text || '').trim();
    if (!body) { return; }
    if (state.status === 'unconfigured') {
      UI.toast({ title: 'Live chat isn’t switched on', message: 'Set CHAT_WS_URL in config.js to enable it.' });
      return;
    }
    if (state.status === 'signedout') {
      UI.toast({ title: 'Sign in to chat', message: 'We match your chat to your orders.' });
      location.hash = '#/account';
      return;
    }
    if (state.status !== 'connected') {
      UI.toast({ type: 'error', title: 'Not connected', message: 'Your message can be sent once the chat reconnects.' });
      return;
    }
    var msg = { id: 'u-' + Date.now(), role: 'user', text: body, ts: Date.now(), status: 'sending' };
    pushMessage(msg);
    els.input.value = '';
    els.send.disabled = true;
    autoGrow();
    try {
      state.socket.send({ action: 'sendMessage', roomId: roomId(), message: body, clientId: msg.id });
    } catch (e) {
      msg.status = 'failed';
      saveHistory();
      renderMessages();
    }
  }

  var lastTypingAt = 0;
  function notifyTyping() {
    if (state.status !== 'connected') { return; }
    var now = Date.now();
    if (now - lastTypingAt < 3000) { return; }
    lastTypingAt = now;
    try { state.socket.send({ action: 'typing', roomId: roomId() }); } catch (e) { /* ignore */ }
  }

  /* ---------------- open / close ---------------- */
  function open() {
    state.open = true;
    state.unread = 0;
    renderBadge();
    els.panel.classList.add('is-open');
    els.panel.setAttribute('aria-hidden', 'false');
    els.launcher.classList.add('is-open');
    els.launcher.setAttribute('aria-expanded', 'true');
    renderMessages();
    setTimeout(function () { if (state.status === 'connected') { els.input.focus(); } }, 220);
  }
  function close() {
    state.open = false;
    els.panel.classList.remove('is-open');
    els.panel.setAttribute('aria-hidden', 'true');
    els.launcher.classList.remove('is-open');
    els.launcher.setAttribute('aria-expanded', 'false');
  }

  /* ---------------- boot ---------------- */
  function start() {
    mount();
    state.messages = loadHistory();
    renderBadge();
    renderStatus();
    renderMessages();
    connect();

    // the widget follows the session: sign out closes the socket, sign in reconnects
    window.SouqyChat = {
      open: open,
      close: close,
      send: send,
      reconnect: function () { state.attempt = 0; connect(); },
      drop: function () { if (state.socket) { state.socket.drop(); } },
      status: function () { return state.status; },
      config: CONFIG
    };
    window.addEventListener('souqy:auth', function () {
      state.messages = loadHistory();
      state.unread = 0;
      renderBadge();
      renderMessages();
      if (state.socket) { state.socket.close(); }
      state.attempt = 0;
      connect();
    });
  }

  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', start); }
  else { start(); }
})();
