/* ==========================================================
   OKLA BOX — script.js
   Static front-end only. Everything marked "demo" is simulated
   locally and is NOT real statistics from real users.
   ========================================================== */
'use strict';

(() => {
  /* ---------------------------------------------------------
     Config — change ranges and timings here
     --------------------------------------------------------- */
  const CONFIG = {
    dataUrl: 'data/messages.json',
    dataVersion: '1',          // bump when messages.json changes (cache busting)
    splashMs: 3000,
    splashFadeMs: 700,
    countdownMs: 5000,
    swapFadeMs: 350,
    maxLength: 280,
    reactionHoldMs: 2000,      // pause after a reaction / copy / share tap
    selectionIdleMs: 8000,     // resume if a text selection is left untouched

    // Demo ranges (simulated numbers)
    online:   { min: 52400, max: 106000 },
    likes:    { min: 20600, max: 75400 },
    dislikes: { min: 10000, max: 25600 },

    storage: {
      reactions: 'oklabox.reactions.v1',
      mine: 'oklabox.myMessages.v1'
    }
  };

  /* ---------------------------------------------------------
     Helpers
     --------------------------------------------------------- */
  const $ = (id) => document.getElementById(id);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);

  const store = {
    read(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (_) { return fallback; }
    },
    write(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); return true; }
      catch (_) { return false; }
    }
  };

  // Deterministic pseudo-random numbers so a message keeps the same demo stats
  function hashString(s) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function demoStats(id) {
    const r = mulberry32(hashString('okla:' + id));
    const between = (lo, hi) => Math.round(lo + r() * (hi - lo));
    return {
      likes: between(CONFIG.likes.min, CONFIG.likes.max),
      dislikes: between(CONFIG.dislikes.min, CONFIG.dislikes.max),
      author: 'anonymous_' + between(100, 999),
      minutes: between(1, 58)
    };
  }

  // 52400 -> "52.4K", 106000 -> "106K"
  function formatCount(n) {
    if (n < 1000) return String(n);
    const k = Math.floor(n / 100) / 10;
    return (Number.isInteger(k) ? String(k) : k.toFixed(1)) + 'K';
  }

  /* ---------------------------------------------------------
     DOM
     --------------------------------------------------------- */
  const el = {
    splash: $('splash'),
    cardInner: $('cardInner'),
    cardError: $('cardError'),
    errorText: $('errorText'),
    retryBtn: $('retryBtn'),
    authorId: $('authorId'),
    timeAgo: $('timeAgo'),
    text: $('messageText'),
    actions: $('actions'),
    likeBtn: $('likeBtn'),
    dislikeBtn: $('dislikeBtn'),
    likeCount: $('likeCount'),
    dislikeCount: $('dislikeCount'),
    countdown: $('countdown'),
    countdownLabel: $('countdownLabel'),
    ringBar: $('ringBar'),
    ringNum: $('ringNum'),
    online: $('onlineCount'),
    composer: $('composer'),
    input: $('messageInput'),
    charCount: $('charCount'),
    menuBtn: $('menuBtn'),
    menu: $('menu'),
    menuBackdrop: $('menuBackdrop'),
    autoplay: $('autoplaySwitch'),
    mineCount: $('mineCount'),
    toast: $('toast'),
    card: $('card')
  };

  /* ---------------------------------------------------------
     Splash (always shown on load: exactly 3s, then fade out)
     --------------------------------------------------------- */
  function runSplash() {
    return new Promise((resolve) => {
      setTimeout(() => {
        el.splash.classList.add('is-leaving');
        setTimeout(() => {
          el.splash.remove();
          document.body.classList.remove('is-splash');
          resolve();
        }, CONFIG.splashFadeMs);
      }, CONFIG.splashMs);
    });
  }

  /* ---------------------------------------------------------
     Message loading + validation
     --------------------------------------------------------- */
  async function loadMessages() {
    const url = `${CONFIG.dataUrl}?v=${encodeURIComponent(CONFIG.dataVersion)}`;
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('فرمت فایل پیام‌ها درست نیست.');

    const seen = new Set();
    const valid = [];
    for (const item of data) {
      if (!item || item.id === undefined || item.id === null) continue;
      if (typeof item.text !== 'string' || !item.text.trim()) continue;
      const key = String(item.id);
      if (seen.has(key)) continue; // unique IDs only
      seen.add(key);
      valid.push({ id: key, category: item.category || '', text: item.text.trim() });
    }
    if (!valid.length) throw new Error('هیچ پیام معتبری در فایل پیدا نشد.');
    return valid;
  }

  /* ---------------------------------------------------------
     No-repeat queue
     - unseen IDs are tracked; each pick is random among unseen
     - when all were shown, the pool refills and is reshuffled
     - the last message of a round can't open the next round
     --------------------------------------------------------- */
  class MessageQueue {
    constructor(messages) {
      this.byId = new Map(messages.map((m) => [m.id, m]));
      this.unseen = [];
      this.lastId = null;
      this.blockedFirst = null;
      this.refill();
    }

    refill() {
      const ids = Array.from(this.byId.keys());
      for (let i = ids.length - 1; i > 0; i--) {           // Fisher–Yates
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
      this.unseen = ids;
      this.blockedFirst = this.lastId; // can't be first in the new round
    }

    next() {
      if (!this.unseen.length) this.refill();

      let candidates = this.unseen;
      if (this.blockedFirst !== null && this.unseen.length > 1) {
        candidates = this.unseen.filter((id) => id !== this.blockedFirst);
      }
      this.blockedFirst = null;

      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      this.unseen.splice(this.unseen.indexOf(pick), 1);
      this.lastId = pick;
      return this.byId.get(pick);
    }
  }

  /* ---------------------------------------------------------
     State
     --------------------------------------------------------- */
  const state = {
    queue: null,
    current: null,
    stats: null,
    reactions: store.read(CONFIG.storage.reactions, {}), // { [id]: 'like' | 'dislike' } — local only
    autoplay: true,
    transitioning: false,
    started: false
  };

  /* ---------------------------------------------------------
     Rendering a message
     --------------------------------------------------------- */
  function showMessage(msg) {
    state.current = msg;
    state.stats = demoStats(msg.id);

    el.text.textContent = msg.text;               // never innerHTML
    el.authorId.textContent = state.stats.author;
    el.timeAgo.textContent = `${state.stats.minutes}m ago`;
    renderReactions(false);
  }

  function renderReactions(animateKind) {
    const mine = state.reactions[state.current.id] || null;
    const likes = state.stats.likes + (mine === 'like' ? 1 : 0);
    const dislikes = state.stats.dislikes + (mine === 'dislike' ? 1 : 0);

    el.likeCount.textContent = formatCount(likes);
    el.dislikeCount.textContent = formatCount(dislikes);
    el.likeCount.title = likes.toLocaleString('en-US');
    el.dislikeCount.title = dislikes.toLocaleString('en-US');

    el.likeBtn.setAttribute('aria-pressed', String(mine === 'like'));
    el.dislikeBtn.setAttribute('aria-pressed', String(mine === 'dislike'));
    el.likeBtn.setAttribute('aria-label', `لایک، ${likes.toLocaleString('en-US')}`);
    el.dislikeBtn.setAttribute('aria-label', `دیسلایک، ${dislikes.toLocaleString('en-US')}`);

    if (animateKind) {
      const target = animateKind === 'like' ? el.likeCount : el.dislikeCount;
      target.classList.remove('is-pop');
      void target.offsetWidth; // restart animation
      target.classList.add('is-pop');
    }
  }

  function react(kind) {
    const id = state.current.id;
    if (state.reactions[id] === kind) {
      delete state.reactions[id];            // tapping the active one cancels it
      renderReactions(null);
    } else {
      state.reactions[id] = kind;            // switching replaces the previous one
      renderReactions(kind);
    }
    store.write(CONFIG.storage.reactions, state.reactions);
  }

  /* ---------------------------------------------------------
     Countdown — a single requestAnimationFrame loop
     --------------------------------------------------------- */
  const CIRCUMFERENCE = 2 * Math.PI * 25; // matches r="25"
  const timer = { raf: 0, last: 0, remaining: CONFIG.countdownMs };
  const holds = new Set();
  const holdTimers = new Map();

  function isPaused() {
    return !state.autoplay || holds.size > 0 || state.transitioning;
  }

  function renderRing() {
    const progress = clamp(timer.remaining / CONFIG.countdownMs, 0, 1);
    el.ringBar.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - progress));
    el.ringNum.textContent = String(Math.max(1, Math.ceil(timer.remaining / 1000)));
  }

  function renderHeldState() {
    const manual = !state.autoplay;
    el.countdown.classList.toggle('is-held', manual || holds.size > 0);
    el.countdownLabel.textContent = manual ? 'پخش خودکار متوقف است' : 'تا پیام بعدی';
  }

  function stopLoop() {
    if (timer.raf) cancelAnimationFrame(timer.raf);
    timer.raf = 0;
  }

  function startCountdown() {
    stopLoop(); // never two timers at once
    if (!state.queue) return;
    timer.remaining = CONFIG.countdownMs;
    timer.last = performance.now();
    el.countdown.hidden = false;
    renderRing();
    renderHeldState();
    timer.raf = requestAnimationFrame(tick);
  }

  function tick(now) {
    timer.raf = requestAnimationFrame(tick);
    const dt = Math.min(now - timer.last, 250);
    timer.last = now;

    renderHeldState();
    if (isPaused()) return;

    timer.remaining -= dt;
    renderRing();

    if (timer.remaining <= 0) {
      stopLoop();
      advance();
    }
  }

  /* Hold = temporary pause. The countdown resumes from the remaining time. */
  function hold(reason, autoReleaseMs) {
    holds.add(reason);
    clearTimeout(holdTimers.get(reason));
    if (autoReleaseMs) {
      holdTimers.set(reason, setTimeout(() => release(reason), autoReleaseMs));
    }
  }

  function release(reason) {
    clearTimeout(holdTimers.get(reason));
    holdTimers.delete(reason);
    holds.delete(reason);
  }

  async function advance() {
    if (state.transitioning || !state.queue) return;
    state.transitioning = true;

    el.cardInner.classList.add('is-leaving');
    await wait(CONFIG.swapFadeMs);

    showMessage(state.queue.next());
    el.cardInner.classList.remove('is-leaving');
    await wait(CONFIG.swapFadeMs);

    state.transitioning = false;
    startCountdown();
  }

  /* ---------------------------------------------------------
     Online counter (demo) — slow natural drift inside the range
     --------------------------------------------------------- */
  const online = {
    value: Math.round(rand(66000, 92000)),
    target: 0
  };
  online.target = online.value;

  function stepOnline() {
    const { min, max } = CONFIG.online;

    // Pick a new direction now and then; sometimes a bigger swing
    if (Math.random() < 0.14 || Math.abs(online.target - online.value) < 350) {
      const swing = Math.random() < 0.15 ? 18000 : 8000;
      online.target = clamp(online.value + rand(-swing, swing), min, max);
    }

    const pull = (online.target - online.value) * 0.09; // ease toward target
    const noise = rand(-220, 220);                       // small jitter
    online.value = clamp(Math.round(online.value + pull + noise), min, max);

    el.online.textContent = formatCount(online.value);
    setTimeout(stepOnline, rand(1200, 3800));
  }

  /* ---------------------------------------------------------
     Toast
     --------------------------------------------------------- */
  let toastTimer = 0;
  let toastLeaveTimer = 0;

  function toast(message) {
    clearTimeout(toastTimer);
    clearTimeout(toastLeaveTimer);
    el.toast.classList.remove('is-leaving');
    el.toast.textContent = message;
    el.toast.hidden = false;
    toastTimer = setTimeout(() => {
      el.toast.classList.add('is-leaving');
      toastLeaveTimer = setTimeout(() => { el.toast.hidden = true; }, 260);
    }, 2200);
  }

  /* ---------------------------------------------------------
     Copy & share
     --------------------------------------------------------- */
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* fall back */ }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_) { return false; }
  }

  async function onCopy() {
    const ok = await copyText(state.current.text);
    toast(ok ? 'پیام کپی شد.' : 'کپی انجام نشد. متن را دستی انتخاب کنید.');
  }

  async function onShare() {
    const text = state.current.text;
    const url = location.href.split('#')[0];

    if (navigator.share) {
      try {
        hold('share'); // the native sheet is open
        await navigator.share({ title: 'OKLA BOX', text, url });
      } catch (err) {
        if (err && err.name !== 'AbortError') {
          const ok = await copyText(`${text}\n${url}`);
          toast(ok ? 'متن و لینک کپی شد.' : 'اشتراک‌گذاری انجام نشد.');
        }
      } finally {
        release('share');
      }
      return;
    }

    const ok = await copyText(`${text}\n${url}`);
    toast(ok ? 'اشتراک‌گذاری پشتیبانی نمی‌شود؛ متن و لینک کپی شد.' : 'اشتراک‌گذاری انجام نشد.');
  }

  /* ---------------------------------------------------------
     Composer (personal messages stay in this device's localStorage)
     --------------------------------------------------------- */
  function updateMineCount() {
    el.mineCount.textContent = String(store.read(CONFIG.storage.mine, []).length);
  }

  function updateCharCount() {
    const len = el.input.value.length;
    el.charCount.hidden = len === 0;
    el.charCount.textContent = `${len}/${CONFIG.maxLength}`;
    el.charCount.classList.toggle('is-near', len >= CONFIG.maxLength - 30);
  }

  function onSubmit(e) {
    e.preventDefault();
    const text = el.input.value.replace(/\s+/g, ' ').trim();

    if (!text) {
      el.composer.classList.remove('is-shake');
      void el.composer.offsetWidth;
      el.composer.classList.add('is-shake');
      toast('پیام خالی ارسال نمی‌شود.');
      return;
    }
    if (text.length > CONFIG.maxLength) {
      toast(`حداکثر طول پیام ${CONFIG.maxLength} کاراکتر است.`);
      return;
    }

    const list = store.read(CONFIG.storage.mine, []);
    list.push({ id: 'local-' + Date.now(), text, createdAt: new Date().toISOString() });
    const saved = store.write(CONFIG.storage.mine, list);

    el.input.value = '';
    updateCharCount();
    updateMineCount();
    el.input.blur(); // releases the typing pause
    toast(saved
      ? 'پیام شما ثبت شد. فقط روی همین دستگاه ذخیره می‌شود.'
      : 'ذخیره‌سازی در این مرورگر ممکن نیست.');
  }

  /* ---------------------------------------------------------
     Menu
     --------------------------------------------------------- */
  function openMenu() {
    el.menu.hidden = false;
    el.menuBackdrop.hidden = false;
    el.menuBtn.setAttribute('aria-expanded', 'true');
    hold('menu');
    el.autoplay.focus();
  }

  function closeMenu() {
    if (el.menu.hidden) return;
    el.menu.hidden = true;
    el.menuBackdrop.hidden = true;
    el.menuBtn.setAttribute('aria-expanded', 'false');
    release('menu');
    el.menuBtn.focus();
  }

  function setAutoplay(on) {
    state.autoplay = on;
    el.autoplay.setAttribute('aria-checked', String(on));
    renderHeldState();
  }

  /* ---------------------------------------------------------
     Events
     --------------------------------------------------------- */
  function bindEvents() {
    el.actions.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn || !state.current) return;
      hold('interaction', CONFIG.reactionHoldMs);

      switch (btn.dataset.action) {
        case 'like': react('like'); break;
        case 'dislike': react('dislike'); break;
        case 'copy': onCopy(); break;
        case 'share': onShare(); break;
      }
    });

    // Typing / focusing the input pauses the countdown
    el.input.addEventListener('focus', () => hold('typing'));
    el.input.addEventListener('blur', () => release('typing'));
    el.input.addEventListener('input', updateCharCount);
    el.composer.addEventListener('submit', onSubmit);

    // Selecting text inside the card pauses the countdown
    document.addEventListener('selectionchange', () => {
      const sel = document.getSelection();
      const inside = sel && !sel.isCollapsed && sel.anchorNode && el.card.contains(sel.anchorNode);
      if (inside) hold('selection', CONFIG.selectionIdleMs);
      else release('selection');
    });

    // Don't burn the countdown while the tab is hidden
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) hold('hidden');
      else { release('hidden'); timer.last = performance.now(); }
    });

    // Menu
    el.menuBtn.addEventListener('click', () => (el.menu.hidden ? openMenu() : closeMenu()));
    el.menuBackdrop.addEventListener('click', closeMenu);
    el.autoplay.addEventListener('click', () => setAutoplay(!state.autoplay));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

    el.retryBtn.addEventListener('click', () => { start(true); });
  }

  /* ---------------------------------------------------------
     Start
     --------------------------------------------------------- */
  function showError(err) {
    const offline = err instanceof TypeError;
    el.errorText.textContent = offline
      ? 'ارتباط با فایل پیام‌ها برقرار نشد. اگر صفحه را مستقیم از روی فایل باز کرده‌اید، پروژه را با یک سرور محلی اجرا کنید.'
      : `${err.message || 'خطای نامشخص'} فایل data/messages.json را بررسی کنید.`;
    el.cardInner.hidden = true;
    el.cardError.hidden = false;
    el.countdown.hidden = true;
    stopLoop();
  }

  async function start(isRetry) {
    try {
      const messages = await loadMessages();
      state.queue = new MessageQueue(messages);
      el.cardError.hidden = true;
      el.cardInner.hidden = false;
      showMessage(state.queue.next());
      if (isRetry) startCountdown();
      return true;
    } catch (err) {
      showError(err);
      return false;
    }
  }

  async function init() {
    bindEvents();
    updateMineCount();
    updateCharCount();
    el.online.textContent = formatCount(online.value);
    setTimeout(stepOnline, rand(1200, 2600));

    const splashDone = runSplash();
    const ok = await start(false);
    await splashDone;
    if (ok) startCountdown(); // the first countdown starts after the splash is gone
  }

  init();
})();
