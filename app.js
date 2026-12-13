/* AI 비서실 대시보드 — 순수 HTML/CSS/JS.
 * 비밀값 없음: GOOGLE_CLIENT_ID(공개)와 RELAY_URL만 씁니다.
 * 세션 토큰은 sessionStorage에만 보관하고, 401이면 로그인 화면으로 돌아갑니다.
 */
(function () {
  'use strict';

  var CFG = window.AI_OFFICE_CONFIG || {};
  var RELAY_URL = String(CFG.RELAY_URL || '').replace(/\/+$/, '');
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || '');

  var SESSION_KEY = 'aio.session';
  var TURNS_KEY = 'aio.meetingTurns';
  var POLL_ORDERS_MS = 25000;
  var POLL_ROOM_MS = 28000;
  var ALLOWED_TURNS = [4, 6, 8];

  var el = {};
  function byId(id) { return document.getElementById(id); }

  var state = {
    session: null,
    tab: 'orders',
    orderTarget: 'muse',
    chatTarget: 'muse',
    mode: 'single',
    turns: 4,
    feed: [],
    busy: false,
    timer: null,
    clearedAt: 0,
    lastSig: '',
    toastTimer: null,
    googleTries: 0
  };

  // ────────────────────────────────────────────────── 공통 유틸
  function show(node, visible) {
    if (!node) return;
    if (visible) node.removeAttribute('hidden');
    else node.setAttribute('hidden', '');
  }

  function toast(text, ms) {
    if (!el.toast) return;
    el.toast.textContent = text;
    show(el.toast, true);
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () { show(el.toast, false); }, ms || 3200);
  }

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function clock(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function stripMeetingPrefix(text) {
    return String(text || '').replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*/, '');
  }

  function agentOf(source) {
    return source === 'pickle' ? 'pickle' : 'muse';
  }

  function agentName(kind) {
    return kind === 'pickle' ? '피클AI' : '메타 뮤즈';
  }

  function agentEmoji(kind) {
    return kind === 'pickle' ? '🥒' : '🎼';
  }

  function el_(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function ApiError(code, status, retry) {
    this.code = code;
    this.status = status;
    this.retry = retry;
    this.message = code;
  }

  // ────────────────────────────────────────────────── API
  function api(path, opts) {
    opts = opts || {};
    if (!RELAY_URL) return Promise.reject(new ApiError('no_relay', 0, null));
    var headers = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (state.session && state.session.token) headers.Authorization = 'Bearer ' + state.session.token;

    return fetch(RELAY_URL + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    }).then(function (res) {
      if (res.status === 401) {
        signOut('세션이 만료됐어요. 다시 로그인해 주세요.');
        throw new ApiError('unauthorized', 401, null);
      }
      if (res.status === 429) {
        var retry = parseInt(res.headers.get('Retry-After') || '30', 10);
        throw new ApiError('rate_limited', 429, isNaN(retry) ? 30 : retry);
      }
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          throw new ApiError((data && data.detail) || 'http_' + res.status, res.status, null);
        }
        return data || {};
      });
    }, function () {
      throw new ApiError('network', 0, null);
    });
  }

  function describeError(err) {
    if (!err) return '알 수 없는 오류';
    if (err.code === 'rate_limited') return '잠시 후 다시 시도해 주세요 (' + err.retry + '초)';
    if (err.code === 'network' || err.code === 'no_relay') {
      return '릴레이에 연결하지 못했어요. 첫 요청은 잠에서 깨느라 몇 초 걸릴 수 있어요.';
    }
    if (err.code === 'unauthorized') return '다시 로그인해 주세요.';
    return '요청을 처리하지 못했어요 (' + (err.message || err.code) + ')';
  }

  // ────────────────────────────────────────────────── 화면 전환
  function showLogin(message) {
    show(el.appView, false);
    show(el.loginView, true);
    el.loginHint.textContent = message || '';
    renderGoogleButton();
  }

  function enterApp() {
    show(el.loginView, false);
    show(el.appView, true);
    el.whoami.textContent = state.session && state.session.email ? state.session.email : '';
    refreshFeed();
    scheduleNextPoll();
  }

  function signOut(message) {
    state.session = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* 무시 */ }
    if (window.google && google.accounts && google.accounts.id) {
      try { google.accounts.id.disableAutoSelect(); } catch (e) { /* 무시 */ }
    }
    clearTimeout(state.timer);
    showLogin(message || '');
  }

  function saveSession(session) {
    state.session = session;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (e) { /* 무시 */ }
  }

  function restoreSession() {
    var raw = null;
    try { raw = sessionStorage.getItem(SESSION_KEY); } catch (e) { raw = null; }
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.exp && parsed.exp < Date.now()) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  // ────────────────────────────────────────────────── Google 로그인
  function renderGoogleButton() {
    if (!CLIENT_ID) {
      el.loginHint.textContent = 'config.js 에 GOOGLE_CLIENT_ID 를 넣어 주세요.';
      return;
    }
    if (!(window.google && google.accounts && google.accounts.id)) {
      state.googleTries += 1;
      if (state.googleTries < 40) setTimeout(renderGoogleButton, 250);
      else el.loginHint.textContent = 'Google 로그인 스크립트를 불러오지 못했어요. 새로고침해 주세요.';
      return;
    }
    try {
      google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: onGoogleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: 'popup'
      });
      google.accounts.id.renderButton(el.gsiButton, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        logo_alignment: 'left',
        locale: 'ko',
        width: 280
      });
      el.loginHint.textContent = '허용된 Google 계정으로만 들어올 수 있어요.';
    } catch (e) {
      el.loginHint.textContent = 'Google 로그인을 준비하지 못했어요. config.js 값을 확인해 주세요.';
    }
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    el.loginHint.textContent = '확인 중…';
    api('/api/auth/google', { method: 'POST', body: { credential: response.credential } })
      .then(function (data) {
        saveSession({
          token: data.token,
          email: data.email,
          name: data.name || '',
          exp: Date.now() + (data.expires_in || 86400) * 1000
        });
        enterApp();
      })
      .catch(function (err) {
        if (err && err.status === 403) el.loginHint.textContent = '이 계정은 허용 목록에 없어요.';
        else if (err && err.code === 'network') el.loginHint.textContent = describeError(err);
        else el.loginHint.textContent = '로그인에 실패했어요. 다시 시도해 주세요.';
      });
  }

  // ────────────────────────────────────────────────── 데이터
  function refreshFeed(silent) {
    if (!state.session) return Promise.resolve();
    return api('/api/agent-chat/feed?limit=100')
      .then(function (data) {
        state.feed = Array.isArray(data.items) ? data.items : [];
        renderAll();
        autoAck();
      })
      .catch(function (err) {
        if (!silent) toast(describeError(err));
      });
  }

  function autoAck() {
    var ids = state.feed
      .filter(function (i) { return i.status === 'done' && i.acked === false; })
      .map(function (i) { return i.id; });
    if (!ids.length) return;
    api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } })
      .then(function () {
        ids.forEach(function (id) {
          state.feed.forEach(function (item) {
            if (item.id === id) item.acked = true;
          });
        });
      })
      .catch(function () { /* 확인 실패는 다음 주기에 다시 시도 */ });
  }

  function scheduleNextPoll() {
    clearTimeout(state.timer);
    if (!state.session) return;
    var ms = state.tab === 'room' ? POLL_ROOM_MS : POLL_ORDERS_MS;
    state.timer = setTimeout(function () {
      if (document.hidden) { scheduleNextPoll(); return; }
      refreshFeed(true).then(scheduleNextPoll);
    }, ms);
  }

  function pendingCount() {
    return state.feed.filter(function (i) { return i.status === 'pending'; }).length;
  }

  function pendingDirectCount() {
    return state.feed.filter(function (i) { return i.status === 'pending' && !i.meeting_id; }).length;
  }

  // ────────────────────────────────────────────────── 렌더: 지시 기록
  function renderOrders() {
    var list = el.orderList;
    list.textContent = '';
    var items = state.feed
      .filter(function (i) { return !i.meeting_id; })
      .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });

    if (!items.length) {
      list.appendChild(el_('div', 'order-empty', '아직 보낸 지시가 없어요. 위에서 대상을 고르고 한 번만 물어보세요.'));
      return;
    }

    items.slice(0, 30).forEach(function (item) {
      var kind = agentOf(item.source);
      var box = el_('div', 'order-item');
      var head = el_('div', 'order-head');
      head.appendChild(el_('span', 'order-target ' + kind, agentName(kind)));
      head.appendChild(el_('span', 'order-time', clock(item.created_at)));
      box.appendChild(head);
      box.appendChild(el_('div', 'order-msg', stripMeetingPrefix(item.message)));

      if (item.status === 'done' && item.reply) {
        box.appendChild(el_('div', 'order-reply', item.reply));
      } else {
        box.appendChild(el_('div', 'order-wait', '답변을 기다리는 중…'));
      }
      list.appendChild(box);
    });
  }

  // ────────────────────────────────────────────────── 렌더: 채팅방
  function buildUserBubble(item) {
    var wrap = el_('div', 'msg is-user');
    var col = el_('div', 'bubble-wrap');

    var who = el_('div', 'who-line');
    who.appendChild(el_('span', '', '나'));
    if (item.meeting_id && item.turn_index) {
      who.appendChild(el_('span', 'turn-chip', item.turn_index + '/' + (item.max_turns || '?')));
    }
    col.appendChild(who);

    var bubble = el_('div', 'bubble', stripMeetingPrefix(item.message));
    col.appendChild(bubble);
    col.appendChild(el_('div', 'time-line', clock(item.created_at)));
    wrap.appendChild(col);
    return wrap;
  }

  function buildAgentBubble(item) {
    var kind = agentOf(item.source);
    var wrap = el_('div', 'msg is-agent');
    wrap.appendChild(el_('div', 'avatar ' + kind, agentEmoji(kind)));

    var col = el_('div', 'bubble-wrap');
    var who = el_('div', 'who-line');
    who.appendChild(el_('span', '', agentName(kind)));
    if (item.meeting_id && item.turn_index) {
      who.appendChild(el_('span', 'turn-chip', item.turn_index + '/' + (item.max_turns || '?')));
    }
    col.appendChild(who);

    if (item.status === 'done' && item.reply) {
      col.appendChild(el_('div', 'bubble ' + kind, item.reply));
      col.appendChild(el_('div', 'time-line', clock(item.replied_at || item.created_at)));
    } else {
      var bubble = el_('div', 'bubble ' + kind);
      var typing = el_('span', 'typing');
      typing.appendChild(el_('i'));
      typing.appendChild(el_('i'));
      typing.appendChild(el_('i'));
      bubble.appendChild(typing);
      bubble.appendChild(document.createTextNode(' 답변 작성 중'));
      col.appendChild(bubble);
    }
    wrap.appendChild(col);
    return wrap;
  }

  function buildRelayBadge(item) {
    var kind = agentOf(item.source);
    var label = '🤝 회의 ' + (item.turn_index || '?') + '/' + (item.max_turns || '?') +
      ' · ' + agentName(kind) + (item.status === 'done' ? '에게 전달 완료' : '에게 전달 중');
    var badge = el_('div', 'relay-badge');
    if (item.status !== 'done') badge.appendChild(el_('span', 'dot-live'));
    badge.appendChild(el_('span', '', label));
    return badge;
  }

  function renderRoom() {
    var log = el.chatLog;
    var items = state.feed
      .filter(function (i) { return !state.clearedAt || new Date(i.created_at).getTime() >= state.clearedAt; })
      .sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); });

    log.textContent = '';
    if (!items.length) {
      var empty = el_('div', 'chat-empty');
      empty.appendChild(el_('b', '', '아직 대화가 없어요'));
      empty.appendChild(document.createTextNode('💬 1회 질문은 한 번만, 🤝 자동 회의는 피클AI와 메타 뮤즈가 번갈아 답해요.'));
      log.appendChild(empty);
      return;
    }

    items.forEach(function (item) {
      if (item.meeting_id && Number(item.turn_index) >= 2) {
        log.appendChild(buildRelayBadge(item));
      } else {
        log.appendChild(buildUserBubble(item));
      }
      log.appendChild(buildAgentBubble(item));
    });

    var sig = items.map(function (i) { return i.id + ':' + i.status; }).join('|');
    if (sig !== state.lastSig) {
      state.lastSig = sig;
      log.scrollTop = log.scrollHeight;
    }
  }

  function renderStatus() {
    var pending = pendingCount();
    if (state.tab === 'orders') {
      var direct = pendingDirectCount();
      if (direct) {
        el.orderStatus.textContent = '답변을 기다리는 중… (' + direct + '건)';
        el.orderStatus.className = 'status is-live';
      } else {
        el.orderStatus.textContent = '';
        el.orderStatus.className = 'status';
      }
    }
    if (state.mode === 'meeting') {
      el.chatStatus.textContent = pending
        ? '다음 답변을 기다려요 · ' + state.turns + '턴 회의 진행 중 (' + pending + '턴 대기)'
        : '다음 답변을 기다려요 · ' + state.turns + '턴 회의';
    } else {
      el.chatStatus.textContent = pending ? '답변을 기다리는 중… (' + pending + '건)' : '';
    }
    el.chatStatus.className = pending ? 'status is-live' : 'status';
  }

  function renderAll() {
    renderOrders();
    renderRoom();
    renderStatus();
  }

  // ────────────────────────────────────────────────── 보내기
  function setBusy(busy) {
    state.busy = busy;
    el.orderSend.disabled = busy;
    el.chatSend.disabled = busy;
  }

  function sendOrder() {
    var text = el.orderInput.value.trim();
    if (!text || state.busy) return;
    setBusy(true);
    el.orderStatus.textContent = '보내는 중…';
    el.orderStatus.className = 'status';
    api('/api/muse-chat/send', {
      method: 'POST',
      body: { message: text, target: state.orderTarget, meeting_turns: 1 }
    }).then(function () {
      el.orderInput.value = '';
      return refreshFeed(true);
    }).then(function () {
      el.orderStatus.textContent = '전달했어요. 답변이 오면 여기에 붙어요.';
      el.orderStatus.className = 'status is-live';
      scheduleNextPoll();
    }).catch(function (err) {
      el.orderStatus.textContent = describeError(err);
      el.orderStatus.className = 'status is-error';
    }).then(function () {
      setBusy(false);
    });
  }

  function sendChat() {
    var text = el.chatInput.value.trim();
    if (!text || state.busy) return;
    var payload;
    if (state.mode === 'meeting') {
      payload = { message: text, meeting_turns: state.turns };
    } else {
      payload = { message: text, target: state.chatTarget, meeting_turns: 1 };
    }
    setBusy(true);
    el.chatStatus.textContent = '보내는 중…';
    el.chatStatus.className = 'status';
    api('/api/muse-chat/send', { method: 'POST', body: payload })
      .then(function () {
        el.chatInput.value = '';
        autoGrow(el.chatInput);
        return refreshFeed(true);
      })
      .then(function () {
        el.chatStatus.textContent = '다음 답변을 기다려요';
        el.chatStatus.className = 'status is-live';
        scheduleNextPoll();
      })
      .catch(function (err) {
        el.chatStatus.textContent = describeError(err);
        el.chatStatus.className = 'status is-error';
      })
      .then(function () {
        setBusy(false);
      });
  }

  function autoGrow(area) {
    area.style.height = 'auto';
    area.style.height = Math.min(area.scrollHeight, 140) + 'px';
  }

  // ────────────────────────────────────────────────── 탭·토글
  function setTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tab').forEach(function (btn) {
      var on = btn.getAttribute('data-tab') === tab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    show(el.ordersPane, tab === 'orders');
    show(el.roomPane, tab === 'room');
    renderStatus();
    refreshFeed(true).then(scheduleNextPoll);
    if (tab === 'room') {
      el.chatLog.scrollTop = el.chatLog.scrollHeight;
    }
  }

  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll('.seg-btn').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-mode') === mode);
    });
    show(el.turnPills, mode === 'meeting');
    show(el.singleTarget, mode === 'single');
    el.chatInput.placeholder = mode === 'meeting'
      ? '회의 주제를 적어 주세요'
      : '1회 질문을 적어 주세요';
    renderStatus();
  }

  function setTurns(turns) {
    if (ALLOWED_TURNS.indexOf(turns) === -1) turns = 4;
    state.turns = turns;
    try { sessionStorage.setItem(TURNS_KEY, String(turns)); } catch (e) { /* 무시 */ }
    document.querySelectorAll('#turnPills .pill').forEach(function (btn) {
      btn.classList.toggle('is-active', Number(btn.getAttribute('data-turns')) === turns);
    });
    renderStatus();
  }

  function setOrderTarget(target) {
    state.orderTarget = target === 'pickle' ? 'pickle' : 'muse';
    document.querySelectorAll('#orderTargets .target').forEach(function (btn) {
      btn.classList.toggle('is-selected', btn.getAttribute('data-target') === state.orderTarget);
    });
  }

  function setChatTarget(target) {
    state.chatTarget = target === 'pickle' ? 'pickle' : 'muse';
    document.querySelectorAll('#singleTarget .pill').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-target') === state.chatTarget);
    });
  }

  // ────────────────────────────────────────────────── 시작
  function setupBanner() {
    var problems = [];
    if (!CLIENT_ID) problems.push('config.js 의 <code>GOOGLE_CLIENT_ID</code>');
    if (!RELAY_URL) problems.push('config.js 의 <code>RELAY_URL</code>');
    if (!problems.length) { show(el.setupBanner, false); return; }
    el.setupBanner.innerHTML = '⚙️ 설정이 남았어요 — ' + problems.join(', ') +
      ' 값을 채워 주세요. (Google Cloud OAuth 클라이언트 ID / Render 릴레이 주소)';
    show(el.setupBanner, true);
  }

  function bind() {
    el.tabs = document.querySelectorAll('.tab');
    el.tabs.forEach(function (btn) {
      btn.addEventListener('click', function () { setTab(btn.getAttribute('data-tab')); });
    });

    document.querySelectorAll('#orderTargets .target').forEach(function (btn) {
      btn.addEventListener('click', function () { setOrderTarget(btn.getAttribute('data-target')); });
    });
    document.querySelectorAll('#singleTarget .pill').forEach(function (btn) {
      btn.addEventListener('click', function () { setChatTarget(btn.getAttribute('data-target')); });
    });
    document.querySelectorAll('.seg-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { setMode(btn.getAttribute('data-mode')); });
    });
    document.querySelectorAll('#turnPills .pill').forEach(function (btn) {
      btn.addEventListener('click', function () { setTurns(Number(btn.getAttribute('data-turns'))); });
    });

    el.orderSend.addEventListener('click', sendOrder);
    el.chatSend.addEventListener('click', sendChat);
    el.orderInput.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') sendOrder();
    });
    el.chatInput.addEventListener('input', function () { autoGrow(el.chatInput); });
    el.chatInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendChat();
      }
    });
    el.clearRoom.addEventListener('click', function () {
      state.clearedAt = Date.now();
      state.lastSig = '';
      renderRoom();
      toast('이 화면만 비웠어요. 서버 기록은 그대로입니다.');
    });
    el.logoutBtn.addEventListener('click', function () { signOut('로그아웃했어요.'); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.session) refreshFeed(true);
    });
  }

  function init() {
    el = {
      setupBanner: byId('setupBanner'),
      loginView: byId('loginView'),
      loginHint: byId('loginHint'),
      gsiButton: byId('gsiButton'),
      appView: byId('appView'),
      whoami: byId('whoami'),
      logoutBtn: byId('logoutBtn'),
      ordersPane: byId('ordersPane'),
      roomPane: byId('roomPane'),
      orderInput: byId('orderInput'),
      orderSend: byId('orderSend'),
      orderStatus: byId('orderStatus'),
      orderList: byId('orderList'),
      roomMeta: byId('roomMeta'),
      clearRoom: byId('clearRoom'),
      chatLog: byId('chatLog'),
      chatInput: byId('chatInput'),
      chatSend: byId('chatSend'),
      chatStatus: byId('chatStatus'),
      turnPills: byId('turnPills'),
      singleTarget: byId('singleTarget'),
      toast: byId('toast')
    };

    setupBanner();
    bind();

    var savedTurns = 4;
    try { savedTurns = Number(sessionStorage.getItem(TURNS_KEY)) || 4; } catch (e) { savedTurns = 4; }
    setTurns(ALLOWED_TURNS.indexOf(savedTurns) === -1 ? 4 : savedTurns);
    setMode('single');
    setOrderTarget('muse');
    setChatTarget('muse');

    var session = restoreSession();
    if (session) {
      state.session = session;
      api('/api/auth/me').then(function () {
        enterApp();
      }).catch(function () {
        state.session = null;
        showLogin('');
      });
    } else {
      showLogin('');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
