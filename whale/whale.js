/**
 * OpenChamber 小鲸鱼挂件（资源级注入版）
 *
 * 视觉与交互几何沿用上游 DSH 小鲸鱼（MIT, MeteorNOX/DeepSeek-Balance-Whale-Widget）：
 *   - 挂件盒为正方形，立绘占右下 59.45%
 *   - 泡泡 SVG 画布 1026x700，经典泡泡路径与三层弹出延迟逐字符沿用
 *   - 按压 SQUISH = scaleY(0.88) scaleX(1.05)，回弹 cubic-bezier(.34,1.56,.64,1)
 *   - 吸附判定点：左右/翻转看立绘中心，顶部看盒中心，底部看立绘中心
 *   - 贴左整体镜像（文字反向再翻回来），默认吸附区 左右 10% / 下 15% / 上 0（关闭）
 *
 * 数据源改为本机 sidecar：余额 / 今日与近 7 天 / 峰谷 / 当前会话 / 每轮消耗。
 * 不读取宿主的 React 状态，不修改宿主 DOM，仅向 body 追加自己的节点。
 */
(function () {
  'use strict';
  if (window.__ocWhaleWidget) return;
  window.__ocWhaleWidget = true;

  var scriptEl = document.currentScript;
  var BASE = (function () {
    try {
      if (scriptEl && scriptEl.src) return scriptEl.src.replace(/[^/]*$/, '');
    } catch (err) {}
    return '/oc-whale/';
  })();
  var API = (function () {
    try {
      var override = localStorage.getItem('ocw.apiBase');
      if (override) return String(override).replace(/\/$/, '');
    } catch (err) {}
    // HTTPS 网页版：默认走同源 /ocw/ 反代，避免 mixed content 和客户端 127.0.0.1
    if (location.protocol === 'https:') return location.origin + '/ocw';
    return 'http://127.0.0.1:47831';
  })();

  var SQUISH = 'scaleY(0.88) scaleX(1.05)';
  var PRESS_TAP_MS = 32;
  var BUBBLE_AUTO_CLOSE_MS = 9000;
  var TURN_CLOSE_MS = 9000;
  var FETCH_TIMEOUT_MS = 3500;

  // ---------- 本地设置 ----------
  var LS_POS = 'ocw.pos.v1';
  var LS_OPTS = 'ocw.opts.v1';
  var LS_CACHE = 'ocw.cache.v1';

  function loadJSON(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || 'null');
      return v && typeof v === 'object' ? v : fallback;
    } catch (err) {
      return fallback;
    }
  }
  function saveJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) {}
  }

  // 设置同时写 localStorage（秒开）和 sidecar（跨 surface / 清缓存后仍能恢复）
  var configLoaded = false;
  var cfgTimer = 0;
  function saveOpts() {
    saveJSON(LS_OPTS, opts);
    pushConfig();
  }
  function pushConfig() {
    if (!configLoaded) return;
    clearTimeout(cfgTimer);
    cfgTimer = setTimeout(function () {
      try {
        fetch(API + '/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ opts: opts, pos: pos, updatedAt: Date.now() }),
          mode: 'cors',
        }).catch(function () {});
      } catch (err) {}
    }, 700);
  }
  function loadServerConfig() {
    return fetch(API + '/config', { cache: 'no-store', mode: 'cors' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        var c = j && j.config;
        if (c) {
          if (c.opts && typeof c.opts === 'object') Object.assign(opts, c.opts);
          if (c.pos && typeof c.pos === 'object') Object.assign(pos, c.pos);
        }
        migrateOpts();
        resize();
        settle();
        buildMenu();
        applyWhaleVisibility();
      })
      .catch(function () {})
      .then(function () { configLoaded = true; });
  }

  try { localStorage.removeItem('ocw.modelImages.v1'); } catch (err) {}
  var opts = Object.assign({ scale: 1.5, muted: false, bubble: true, notifyPermission: true, notifyQuestion: true, volume: 0.6, pressSound: 'ya1', releaseSound: 'ya2', endSound: 'orb', askSound: 'ask', approveSound: 'approve', lowBalance: 0, budget: 0, snap: true, lines: null, modelImages: {}, showBalance: true, showToday: true, showPeak: true, showTurn: true, whaleVisible: true }, loadJSON(LS_OPTS, {}));
migrateOpts();
  var pos = Object.assign({ h: 'right', hOff: 0, v: 'bottom', vOff: 0, left: null, top: null, flip: false }, loadJSON(LS_POS, {}));

  // ---------- 数据状态 ----------
  var D = {
    balance: null,
    usage: null,
    peak: null,
    session: null,
    turn: null,
    sessionTitle: null,
    lastTurnId: null,
    turnBaseline: false,
    offline: false,
    checkedAt: null,
    shownBalance: null,
    vendors: null,
  };
  var warnBook = loadJSON('ocw.warn.v1', {});
  var cached = loadJSON(LS_CACHE, null);
  if (cached) {
    D.balance = cached.balance || null;
    D.usage = cached.usage || null;
    D.peak = cached.peak || null;
    D.vendors = cached.vendors || null;
    D.checkedAt = cached.at || null;
  }

  // ---------- DOM ----------
  var root = document.createElement('div');
  root.className = 'ocw-root';
  // 先隐藏并固定定位，等 settle/resize 算好 left/top 后再淡入，避免左上角闪一下
  root.style.position = 'fixed';
  root.style.visibility = 'hidden';
  root.style.opacity = '0';
  root.style.transition = 'opacity .25s ease';
  root.setAttribute('data-oc-whale', '1');

  var body = document.createElement('div');
  body.className = 'ocw-body';

  var img = document.createElement('img');
  img.className = 'ocw-img';
  img.src = BASE + 'assets/DSniang1.png';
  img.alt = '';
  img.draggable = false;
  body.appendChild(img);

  var pop = document.createElement('div');
  pop.className = 'ocw-pop';
  pop.innerHTML =
    '<svg viewBox="0 0 1026 700" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
    '<path class="ocw-shape" fill="var(--ocw-fill)" stroke="var(--ocw-stroke)" stroke-width="18" stroke-linejoin="round" stroke-linecap="round" d="M 827 248 A 373 232 0 1 0 81 246 A 373 232 0 0 0 301 465 A 57 32 10 0 0 413 484 A 373 232 0 0 0 827 248 Z"/>' +
    '<ellipse class="ocw-b1" cx="352" cy="561" rx="37.5" ry="26" fill="var(--ocw-fill)" stroke="var(--ocw-stroke)" stroke-width="18"/>' +
    '<ellipse class="ocw-b2" cx="442" cy="646" rx="24.5" ry="18" fill="var(--ocw-fill)" stroke="var(--ocw-stroke)" stroke-width="18"/>' +
    '</svg>';

  var text = document.createElement('div');
  text.className = 'ocw-text';
  var lineLabel = document.createElement('div');
  lineLabel.className = 'ocw-trow ocw-label';
  var lineAmount = document.createElement('div');
  lineAmount.className = 'ocw-trow ocw-amount';
  var lineHint = document.createElement('div');
  lineHint.className = 'ocw-trow ocw-hint';
  text.appendChild(lineLabel);
  text.appendChild(lineAmount);
  text.appendChild(lineHint);
  pop.appendChild(text);

  var turnBox = document.createElement('div');
  turnBox.className = 'ocw-turn';

  var menu = document.createElement('div');
  menu.className = 'ocw-menu';

  var panel = document.createElement('div');
  panel.className = 'ocw-panel';

  var soundPanel = document.createElement('div');
  soundPanel.className = 'ocw-panel';

  var imagePanel = document.createElement('div');
  imagePanel.className = 'ocw-panel';

  var settingsPanel = document.createElement('div');
  settingsPanel.className = 'ocw-panel ocw-panel-scroll';

  var linePanel = document.createElement('div');
  linePanel.className = 'ocw-panel';

  var vendorPanel = document.createElement('div');
  vendorPanel.className = 'ocw-panel';

  var vendorEditor = document.createElement('div');
  vendorEditor.className = 'ocw-panel';

  body.appendChild(pop);
  body.appendChild(turnBox);
  root.appendChild(body);

  var cssLink = document.createElement('link');
  cssLink.rel = 'stylesheet';
  cssLink.href = BASE + 'whale.css';

  // 解锁页兜底：只要页面存在密码框（OpenChamber UI 密码），就隐藏挂件。
  // 不依赖 CSS 文件是否加载成功，也不依赖登录状态检测的时序。
  var lockStyle = document.createElement('style');
  lockStyle.setAttribute('data-ocw-lock', '1');
  lockStyle.textContent = '.ocw-root.ocw-locked{display:none!important}body:has(input[type="password"]) .ocw-root{display:none!important}';
  if (document.head) document.head.appendChild(lockStyle);

  function showRoot() {
    if (!root) return;
    if (sessionStorage.getItem('ocw.hidden') === '1') return;
    root.style.visibility = 'visible';
    requestAnimationFrame(function () { root.style.opacity = '1'; });
  }
  function hideRoot() {
    if (!root) return;
    root.style.opacity = '0';
    root.style.visibility = 'hidden';
  }

  function mount() {
    if (!document.body) return;
    if (!document.head.querySelector('link[data-ocw-css]')) {
      cssLink.setAttribute('data-ocw-css', '1');
      document.head.appendChild(cssLink);
    }
    if (!root.isConnected) document.body.appendChild(root);
    if (!menu.isConnected) document.body.appendChild(menu);
    if (!panel.isConnected) document.body.appendChild(panel);
    if (!soundPanel.isConnected) document.body.appendChild(soundPanel);
    if (!imagePanel.isConnected) document.body.appendChild(imagePanel);
    if (!settingsPanel.isConnected) document.body.appendChild(settingsPanel);
    if (!linePanel.isConnected) document.body.appendChild(linePanel);
    if (!vendorPanel.isConnected) document.body.appendChild(vendorPanel);
    if (!vendorEditor.isConnected) document.body.appendChild(vendorEditor);
    applyTheme();
    resize();
  }

  // ---------- 主题 ----------
  function isDark() {
    var html = document.documentElement;
    if (html.classList.contains('dark')) return true;
    if (html.classList.contains('light')) return false;
    try {
      var bg = getComputedStyle(document.body).backgroundColor;
      var m = /rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(bg);
      if (m) return (Number(m[1]) * 0.299 + Number(m[2]) * 0.587 + Number(m[3]) * 0.114) < 110;
    } catch (err) {}
    try { return matchMedia('(prefers-color-scheme: dark)').matches; } catch (err) {}
    return false;
  }
  function applyTheme() {
    root.setAttribute('data-theme', isDark() ? 'dark' : 'light');
  }
  try {
    new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  } catch (err) {}

  // ---------- 几何（与上游一致） ----------
  function viewport() {
    return {
      w: window.innerWidth || document.documentElement.clientWidth || 1280,
      h: window.innerHeight || document.documentElement.clientHeight || 800,
    };
  }
  function clamp(n, a, b) { return Math.min(b, Math.max(a, n)); }
  function boxSize() {
    return root.offsetWidth || root.getBoundingClientRect().width || 375;
  }
  function snapBounds(vp) {
    // 上游默认：L/R 10%、T 0（关闭）、B 15%、翻转线 50%
    return { L: vp.w * 0.1, T: 0, R: vp.w * 0.9, B: vp.h * 0.85, F: vp.w * 0.5 };
  }
  function artCenterAt(left, top, W, flipped) {
    var iw = W * 0.5945;
    var cx = flipped ? left + iw / 2 : left + W - iw / 2;
    return { cx: cx, cy: top + W - iw / 2 };
  }
  // 翻转判定必须自洽：先用「未翻转」的立绘中心与翻转线比较，再按结果取实际中心。
  // （翻转只会让中心更靠左，所以这个判据不会来回抖。）
  function wantFlip(left, top, W) {
    var iw = W * 0.5945;
    return left + W - iw / 2 < snapBounds(viewport()).F;
  }
  function artCenter(W) {
    return artCenterAt(pos.left || 0, pos.top || 0, W, !!pos.flip);
  }

  function settle() {
    var vp = viewport();
    var W = boxSize();
    // 早期窗口还没尺寸（Electron 先建隐藏窗口再 show）时不要落盘错误坐标
    if (!vp.w || !vp.h || !W) return;
    var maxL = Math.max(0, vp.w - W);
    var maxT = Math.max(0, vp.h - W);
    if (!opts.snap) { pos.h = null; pos.v = null; pos.flip = false; }
    if (pos.h === 'right') pos.left = clamp(vp.w - W - (pos.hOff || 0), 0, maxL);
    else if (pos.h === 'left') pos.left = clamp(pos.hOff || 0, 0, maxL);
    else pos.left = clamp(pos.left == null ? vp.w - W : pos.left, 0, maxL);
    if (pos.v === 'bottom') pos.top = clamp(vp.h - W - (pos.vOff || 0), 0, maxT);
    else if (pos.v === 'top') pos.top = clamp(pos.vOff || 0, 0, maxT);
    else pos.top = clamp(pos.top == null ? vp.h - W : pos.top, 0, maxT);

    if (!opts.snap) pos.flip = false;
    else if (pos.h === 'left') pos.flip = true;
    else if (pos.h === 'right') pos.flip = false;
    else pos.flip = wantFlip(pos.left, pos.top, W);

    root.style.left = Math.round(pos.left) + 'px';
    root.style.top = Math.round(pos.top) + 'px';
    root.classList.toggle('ocw-left', !!pos.flip);
    measureBubbleCenter();
    positionMenu();
    savePos();
  }

  function savePos() {
    saveJSON(LS_POS, pos);
    pushConfig();
  }

  function measureBubbleCenter() {
    try {
      var shape = pop.querySelector('.ocw-shape');
      if (!shape || typeof shape.getBBox !== 'function') return;
      var bb = shape.getBBox();
      if (!bb || !isFinite(bb.x + bb.width) || bb.width <= 0) return;
      root.style.setProperty('--ocw-vx', ((bb.x + bb.width / 2) / 1026) * 100 + '%');
      root.style.setProperty('--ocw-vy', ((bb.y + bb.height / 2) / 700) * 100 + '%');
    } catch (err) {}
  }

  function resize() {
    root.style.setProperty('--ocw-scale', String(opts.scale));
    settle();
  }

  // ---------- 拖拽 / 吸附 ----------
  var drag = null;

  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (!img.contains(e.target) && e.target !== img) return;
    var W = boxSize();
    drag = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      l0: pos.left,
      t0: pos.top,
      moved: false,
      W: W,
    };
    try { img.setPointerCapture(e.pointerId); } catch (err) {}
    root.classList.add('ocw-dragging');
    pressDown();
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.x0;
    var dy = e.clientY - drag.y0;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    var vp = viewport();
    pos.left = clamp(drag.l0 + dx, 0, Math.max(0, vp.w - drag.W));
    pos.top = clamp(drag.t0 + dy, 0, Math.max(0, vp.h - drag.W));
    pos.h = null;
    pos.v = null;
    root.style.left = Math.round(pos.left) + 'px';
    root.style.top = Math.round(pos.top) + 'px';
    pos.flip = wantFlip(pos.left, pos.top, drag.W);
    root.classList.toggle('ocw-left', pos.flip);
    if (bubbleOpen) closeBubble();
  }

  function onPointerUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var wasDrag = drag.moved;
    drag = null;
    try { img.releasePointerCapture(e.pointerId); } catch (err) {}
    root.classList.remove('ocw-dragging');
    pressUp();
    if (wasDrag) {
      var vp = viewport();
      var W = boxSize();
      pos.flip = wantFlip(pos.left, pos.top, W);
      var ac = artCenterAt(pos.left, pos.top, W, pos.flip);
      var b = snapBounds(vp);
      var zH = null;
      var zV = null;
      if (ac.cx < b.L) zH = 'left';
      else if (ac.cx > b.R) zH = 'right';
      if (pos.top + W / 2 < b.T) zV = 'top';
      else if (ac.cy > b.B) zV = 'bottom';
      window.__ocWhaleLastDrag = { cx: ac.cx, cy: ac.cy, L: b.L, R: b.R, B: b.B, zH: zH, zV: zV, left: pos.left, top: pos.top };

      if (zH === 'left') { pos.h = 'left'; pos.hOff = 0; }
      else if (zH === 'right') { pos.h = 'right'; pos.hOff = clamp(vp.w - W - pos.left, 0, vp.w); }
      else { pos.h = null; }

      if (zV === 'top') { pos.v = 'top'; pos.vOff = 0; }
      else if (zV === 'bottom') { pos.v = 'bottom'; pos.vOff = clamp(vp.h - W - pos.top, 0, vp.h); }
      else { pos.v = null; }

      settle();
      if (zH || zV) playSnapHint();
    } else {
      onWhaleClick();
    }
  }

  function playSnapHint() {
    // 吸附时不做额外动画：CSS 的 left/top 过渡就是上游的「滑过去」手感
  }

  // ---------- 按压 ----------
  var pressStartedAt = 0;
  function pressDown() {
    pressStartedAt = performance.now();
    body.style.transform = SQUISH;
    playSound('press');
  }
  function pressUp() {
    if (performance.now() - pressStartedAt < PRESS_TAP_MS) {
      var prev = body.style.transition;
      body.style.transition = 'none';
      body.style.transform = SQUISH;
      void body.offsetWidth;
      body.style.transition = prev;
    }
    body.style.transform = 'scaleY(1) scaleX(1)';
    playSound('release');
  }

  // ---------- 音效 ----------
  var audio = {};
  function ensureAudio(name, file) {
    try {
      if (!audio[name]) {
        audio[name] = new Audio(BASE + 'assets/' + file);
        audio[name].preload = 'auto';
        audio[name].volume = 0.5;
      }
      return audio[name];
    } catch (err) { return null; }
  }
  var SOUND_LIB = [
    { id: 'orb', label: '经验球', file: 'minecraft-exp-orb.wav', base: 0.45 },
    { id: 'a', label: '音效A', file: 'task-end-a.wav', base: 0.5 },
    { id: 'ask', label: '提问叮', file: 'ask-default.wav', base: 0.6 },
    { id: 'approve', label: '授权叮', file: 'approve-default.wav', base: 0.6 },
    { id: 'ya1', label: '小黄鸭·按', file: 'Ya1.mp3', base: 0.5 },
    { id: 'ya2', label: '小黄鸭·松', file: 'Ya2.mp3', base: 0.5 },
    { id: 'd1', label: '音效1·按', file: 'D1.mp3', base: 0.5 },
    { id: 'd2', label: '音效1·松', file: 'D2.mp3', base: 0.5 },
  ];
  var EVENT_ROWS = [
    ['press', '按压音'],
    ['release', '松开音'],
    ['turn', '结束音'],
    ['ask', '提问音'],
    ['approve', '授权音'],
  ];
  var DEFAULT_LINES = [
    '今天也要好好写代码哦~',
    '余额还够，放心用~',
    '记得喝水，别一直盯着屏幕',
    '高峰时段，省着点用~',
    '我在呢，随时叫我',
    '摸鱼也要有节奏~',
    '写代码记得先保存哦~',
    '累了就伸个懒腰吧',
    '今天的 bug 明天再修也不迟',
    '别熬夜，头发要紧',
    '这个需求好像有点难搞',
    '先跑通再优化~',
    '记得提交 git 呀',
    '咖啡少喝一点',
    '我在旁边看着呢',
    '摸鱼被发现了啦',
    '高峰时段省着点用哦',
    '余额不多了，省着花',
    '今天的代码真好看',
    '又要改需求了吗...',
    '深呼吸，慢慢来',
    '写完记得测试一下',
    '你已经很棒了',
    '休息五分钟吧',
    '别忘了备份',
    '小鲸鱼给你加油',
    '这个报错看着眼熟',
    '先写注释再写代码？',
    '今天也要开心呀',
    '需求会有的，头发也会有的',
    '别急，一口吃不成胖子',
    '写完这段就奖励自己一下',
    '夜深了，早点睡吧',
    '记得看看余额哦',
    '我在呢，别怕',
  ];
  function migrateOpts() {
    if (opts.pressSet && !opts.pressSound) {
      if (opts.pressSet === 'set1') { opts.pressSound = 'd1'; opts.releaseSound = 'd2'; }
      else { opts.pressSound = 'ya1'; opts.releaseSound = 'ya2'; }
    }
    if (opts.askSound === 'default') opts.askSound = 'ask';
    if (opts.approveSound === 'default') opts.approveSound = 'approve';
    delete opts.pressSet;
    delete opts.endVolume;
    delete opts.askVolume;
    delete opts.approveVolume;
  }
  function saveModelImages() { saveOpts(); }
  function soundById(id) {
    for (var i = 0; i < SOUND_LIB.length; i += 1) if (SOUND_LIB[i].id === id) return SOUND_LIB[i];
    return null;
  }
  function soundLabel(id) {
    if (id === 'off') return '关';
    var s = soundById(id);
    return s ? s.label : '默认';
  }
  function eventSoundValue(kind) {
    if (kind === 'press') return opts.pressSound;
    if (kind === 'release') return opts.releaseSound;
    if (kind === 'turn') return opts.endSound;
    if (kind === 'ask') return opts.askSound;
    return opts.approveSound;
  }
  function setEventSound(kind, id) {
    if (kind === 'press') opts.pressSound = id;
    else if (kind === 'release') opts.releaseSound = id;
    else if (kind === 'turn') opts.endSound = id;
    else if (kind === 'ask') opts.askSound = id;
    else opts.approveSound = id;
  }
  function flavorLines() {
    return Array.isArray(opts.lines) && opts.lines.length ? opts.lines : DEFAULT_LINES;
  }
  function playSound(kind) {
    if (opts.muted) return;
    var id = eventSoundValue(kind);
    if (!id || id === 'off') return;
    var s = soundById(id) || soundById(kind === 'press' ? 'ya1' : 'orb');
    if (!s) return;
    try {
      var a = ensureAudio(kind + ':' + s.file, s.file);
      if (!a) return;
      a.volume = Math.min(1, s.base * (opts.volume / 0.6));
      a.currentTime = 0;
      var p = a.play();
      if (p && p.catch) p.catch(function () {});
    } catch (err) {}
  }

  // ---------- 泡泡 ----------
  var bubbleOpen = false;
  var bubbleStep = 0;
  var bubbleTimer = null;

  function fmtMoney(v) {
    var n = Number(v);
    if (!isFinite(n)) return '¥ --';
    return '¥ ' + n.toFixed(2);
  }
  function fmtCost(v) {
    var n = Number(v);
    if (!isFinite(n)) return '¥ --';
    if (n >= 1) return '¥ ' + n.toFixed(2);
    return '¥ ' + n.toFixed(4);
  }
  function fmtCountdown(ms) {
    if (!isFinite(ms) || ms < 0) return '--';
    var m = Math.floor(ms / 60000);
    var h = Math.floor(m / 60);
    var d = Math.floor(h / 24);
    if (d > 0) return d + '天' + (h % 24) + '小时';
    if (h > 0) return h + '小时' + (m % 60) + '分';
    return Math.max(1, m) + '分';
  }
  function fmtClock(ms) {
    var d = new Date(Number(ms));
    if (!isFinite(d.getTime())) return '--';
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  function topModelLabel() {
    var list = (D.usage && D.usage.models) || [];
    if (!list.length) return '';
    var top = list[0];
    var total = list.reduce(function (sum, m) { return sum + (Number(m.cost) || 0); }, 0);
    var pct = total > 0 ? Math.round((Number(top.cost) || 0) / total * 100) : 0;
    return shortModel(top.model) + ' ' + pct + '%';
  }
  function phaseLabel() {
    if (!D.peak) return '—';
    return D.peak.isPeak ? '高峰' : '谷价';
  }
  function hintSuffix() {
    if (D.offline) {
      var t = D.checkedAt ? new Date(D.checkedAt) : null;
      return '离线' + (t ? ' · ' + ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2) : '');
    }
    return '';
  }

  var alertInfo = null;
  var flavorLine = null;
  function truncate(text, max) {
    var t = String(text || '').trim();
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  }
  function renderAlert() {
    if (!alertInfo) return;
    lineLabel.textContent = alertInfo.label;
    lineAmount.textContent = alertInfo.amount;
    lineAmount.classList.add('ocw-small');
    lineHint.className = 'ocw-trow ocw-hint ocw-wrap';
    lineHint.textContent = truncate(alertInfo.hint, 26);
  }
  function showAlert(a) {
    alertInfo = a;
    bubbleStep = 0;
    renderAlert();
    bubbleOpen = true;
    pop.classList.add('ocw-open');
    playSound(a.sound);
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(closeBubble, 20000);
  }

  var balanceAnim = 0;
  function vendorList() {
    return D.vendors && Array.isArray(D.vendors.vendors) ? D.vendors.vendors : [];
  }
  function vendorOk() {
    return vendorList().filter(function (v) { return v && v.ok && v.balance != null; });
  }
  function fmtVendor(v) {
    var n = Number(v.balance);
    if (!isFinite(n)) return '--';
    if (v.currency === 'CNY') return '¥ ' + n.toFixed(2);
    if (v.currency === 'USD') return '$ ' + n.toFixed(2);
    return n.toFixed(2) + ' ' + (v.currency || '');
  }
  function imageKeyOf(key) {
    if (!key) return 'opencode';
    return key.indexOf('deepseek') === 0 ? 'deepseek' : key;
  }
  function modelImageSrc(key) {
    var ik = imageKeyOf(key);
    var custom = opts.modelImages && opts.modelImages[ik];
    if (custom) return custom.charAt(0) === '/' ? API + custom : custom;
    return BASE + 'assets/models/' + ik + '.png';
  }
  var imgSwitchTimer = null;
  function applyModelImage(animate) {
    var key = modelKeyOf(currentModelLabel());
    var src = modelImageSrc(key);
    if (img.getAttribute('src') === src) return;
    if (!animate) {
      img.src = src;
      return;
    }
    clearTimeout(imgSwitchTimer);
    img.classList.remove('ocw-img-pop');
    img.classList.add('ocw-img-squash');
    imgSwitchTimer = setTimeout(function () {
      img.src = src;
      img.classList.remove('ocw-img-squash');
      void img.offsetWidth;
      img.classList.add('ocw-img-pop');
      imgSwitchTimer = setTimeout(function () { img.classList.remove('ocw-img-pop'); }, 420);
    }, 240);
  }
  function hasUsageData() {
    return !!(D.usage && D.usage.ok === true && Array.isArray(D.usage.days) && D.usage.days.length);
  }
  function randomFlavorLine(exclude) {
    var lines = flavorLines();
    if (!lines.length) return '';
    if (lines.length === 1) return lines[0];
    for (var i = 0; i < 10; i += 1) {
      var pick = lines[Math.floor(Math.random() * lines.length)];
      if (pick !== exclude) return pick;
    }
    return lines[0];
  }
  function bubbleSteps() {
    if (D.offline || !hasUsageData()) return flavorLines().length ? ['flavor'] : [];
    var label = currentModelLabel();
    var key = modelKeyOf(label);
    var isDeepSeek = !!key && key.indexOf('deepseek') === 0;
    var steps = [];
    if (opts.showBalance !== false && hasBalanceFor(key)) steps.push('balance');
    if (opts.showToday !== false) steps.push('today');
    if (isDeepSeek && opts.showPeak !== false) steps.push('peak');
    if (opts.showTurn !== false) steps.push('turn');
    if (flavorLines().length) steps.push('flavor');
    return steps;
  }

  // 当前对话所选的模型（输入框旁的模型选择器）
  function currentModelLabel() {
    var el = document.querySelector('.model-controls__model-label');
    return el ? String(el.textContent || '').trim() : '';
  }
  function modelKeyOf(label) {
    var l = String(label || '').toLowerCase();
    if (!l) return null;
    if (l.indexOf('qwen') >= 0 || l.indexOf('tongyi') >= 0) return 'qwen';
    if (l.indexOf('kimi') >= 0 || l.indexOf('moonshot') >= 0) return 'kimi';
    if (l.indexOf('deepseek') >= 0) return l.indexOf('pro') >= 0 ? 'deepseek-pro' : 'deepseek-flash';
    if (l.indexOf('claude') >= 0) return 'claude';
    if (l.indexOf('gemini') >= 0) return 'gemini';
    if (l.indexOf('gpt') >= 0 || l.indexOf('openai') >= 0) return 'gpt';
    if (l.indexOf('grok') >= 0) return 'grok';
    if (l.indexOf('glm') >= 0 || l.indexOf('zhipu') >= 0) return 'glm';
    if (l.indexOf('opencode') >= 0 || l.indexOf('pickle') >= 0) return 'opencode';
    return null;
  }
  function findModelDetail(key) {
    var list = D.usage && D.usage.modelDetail;
    if (!list || !key) return null;
    var needle = key === 'opencode' ? 'pickle' : key;
    for (var i = 0; i < list.length; i += 1) {
      var im = String(list[i].model || '').toLowerCase();
      if (im.indexOf(needle) >= 0 || (key === 'opencode' && im.indexOf('opencode') >= 0)) return list[i];
    }
    return null;
  }
  function currentModelDetail() {
    var label = currentModelLabel();
    var key = modelKeyOf(label);
    var list = (D.usage && D.usage.modelDetail) || [];
    var direct = key ? findModelDetail(key) : null;
    if (direct) return direct;
    var needles = [];
    if (D.turn && D.turn.model) needles.push(String(D.turn.model).toLowerCase());
    var head = String(label || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0];
    if (head) needles.push(head);
    for (var n = 0; n < needles.length; n += 1) {
      for (var i = 0; i < list.length; i += 1) {
        if (String(list[i].model || '').toLowerCase().indexOf(needles[n]) >= 0) return list[i];
      }
    }
    return null;
  }
  function modelProviderName(key) {
    if (!key) return '';
    if (key.indexOf('deepseek') === 0) return 'DeepSeek';
    if (key === 'kimi') return 'Kimi';
    if (key === 'qwen') return 'Qwen';
    if (key === 'glm') return 'GLM';
    if (key === 'claude') return 'Claude';
    if (key === 'gemini') return 'Gemini';
    if (key === 'gpt') return 'GPT';
    if (key === 'grok') return 'Grok';
    if (key === 'opencode') return 'OpenCode';
    return '';
  }
  function modelBalance(key) {
    if (!key) return null;
    if (key.indexOf('deepseek') === 0) {
      return D.balance && D.balance.total != null ? Number(D.balance.total) : null;
    }
    var list = (D.vendors && D.vendors.vendors) || [];
    var re = key === 'kimi' ? /moonshot|kimi/i : key === 'qwen' ? /qwen|ali_api/i : null;
    for (var i = 0; re && i < list.length; i += 1) {
      var v = list[i];
      if (re.test(String(v.id || '') + ' ' + String(v.name || '')) && v.balance != null) return Number(v.balance);
    }
    return null;
  }
  function hasBalanceFor(key) {
    return modelBalance(key) != null;
  }
  function fmtTokens(n) {
    var v = Number(n) || 0;
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M tokens';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K tokens';
    return v + ' tokens';
  }

  function bubbleContent() {
    if (balanceAnim) { cancelAnimationFrame(balanceAnim); balanceAnim = 0; }
    if (alertInfo) {
      renderAlert();
      return;
    }
    var steps = bubbleSteps();
    var kind = steps[bubbleStep % steps.length];
    lineAmount.className = 'ocw-trow ocw-amount';
    lineHint.className = 'ocw-trow ocw-hint';
    lineHint.style.display = '';
    var b = D.balance;
    var u = D.usage;

    lineLabel.style.display = '';
    if (kind === 'flavor') {
      if (!flavorLine) flavorLine = randomFlavorLine();
      lineLabel.textContent = '';
      lineLabel.style.display = 'none';
      lineAmount.className = 'ocw-trow ocw-amount ocw-small ocw-wrap';
      lineAmount.textContent = flavorLine;
      lineHint.textContent = '';
      lineHint.style.display = 'none';
      return;
    }

    if (kind === 'balance') {
      lineAmount.className = 'ocw-trow ocw-amount';
      var modelLabel = currentModelLabel();
      var modelKey = modelKeyOf(modelLabel);
      if (modelLabel) {
        var detail = findModelDetail(modelKey);
        var providerName = modelProviderName(modelKey);
        var balValue = modelBalance(modelKey);
        lineLabel.textContent = (providerName || modelLabel) + ' 余额';
        lineLabel.title = modelLabel;
        lineAmount.textContent = balValue != null ? fmtMoney(balValue) : '—';
        lineHint.textContent = '今日 ' + fmtCost(detail ? detail.today.cost : 0);
      } else {
        lineLabel.textContent = '余额';
        lineLabel.title = '';
        lineAmount.textContent = b && b.total != null ? fmtMoney(b.total) : '¥ --';
        var todayCost = u && u.today ? u.today.cost : null;
        lineHint.textContent = todayCost != null ? '今日 ' + fmtCost(todayCost) : '今日 --';
      }
    } else if (kind === 'vendors') {
      var ok = vendorOk();
      var first = ok[0];
      lineLabel.textContent = '其他厂商';
      lineAmount.textContent = first ? fmtVendor(first) : '--';
      if (first) {
        var rest = ok.slice(1).map(function (v) { return v.name + ' ' + fmtVendor(v); });
        lineHint.textContent = first.name + (rest.length ? ' · ' + rest.join(' · ') : '');
      } else {
        lineHint.textContent = '未配置';
      }
    } else if (kind === 'today') {
      lineLabel.textContent = '今日已用';
      lineAmount.className = 'ocw-trow ocw-amount';
      var tk = modelKeyOf(currentModelLabel());
      var balanceOk = hasBalanceFor(tk);
      var parts2 = [];
      if (balanceOk) {
        var detailToday = currentModelDetail();
        var todayReq = detailToday ? detailToday.week.requests : u && u.today ? u.today.requests : 0;
        var todayCost = detailToday ? detailToday.today.cost : u && u.today ? u.today.cost : 0;
        var weekCost = detailToday ? detailToday.week.cost : u && u.week ? u.week.cost : 0;
        var weekTokens = detailToday ? detailToday.week.tokens : 0;
        parts2.push((todayReq || 0) + ' 次');
        lineAmount.textContent = fmtCost(todayCost);
        parts2.push('7天 ' + fmtCost(weekCost));
        parts2.push(fmtTokens(weekTokens));
      } else {
        var detailToken = currentModelDetail();
        var todayTokens = detailToken ? detailToken.today.tokens : 0;
        var weekTokens = detailToken ? detailToken.week.tokens : 0;
        var weekReq = detailToken ? detailToken.week.requests : 0;
        parts2.push((weekReq || 0) + ' 次');
        lineAmount.textContent = fmtTokens(todayTokens);
        lineAmount.classList.add('ocw-token');
        parts2.push('7天 ' + fmtTokens(weekTokens));
      }
      lineHint.textContent = parts2.join(' · ');
    } else if (kind === 'peak') {
      lineLabel.textContent = '当前时段';
      lineAmount.className = 'ocw-trow ocw-amount ocw-small';
      lineAmount.textContent = phaseLabel();
      lineHint.textContent = D.peak && D.peak.at
        ? '距' + (D.peak.isPeak ? '谷价' : '高峰') + ' ' + fmtCountdown(D.peak.at - Date.now()) + ' · ' + fmtClock(D.peak.at)
        : '—';
    } else {
      lineLabel.textContent = '本轮消耗';
      lineAmount.className = 'ocw-trow ocw-amount';
      var turnKey = modelKeyOf(currentModelLabel());
      var turnBalanceOk = hasBalanceFor(turnKey);
      var turnTokens = D.turn && D.turn.tokens;
      var turnTokenText = typeof turnTokens === 'number' ? fmtTokens(turnTokens) : tokenLabel(turnTokens);
      if (D.turn) {
        lineAmount.textContent = turnBalanceOk ? fmtCost(D.turn.cost) : turnTokenText || '—';
        lineAmount.classList.add(turnBalanceOk ? 'ocw-amount-turn' : 'ocw-token');
      } else {
        lineAmount.textContent = '—';
      }
      var titlePrefix = D.sessionTitle ? truncate(D.sessionTitle, 10) + ' · ' : '';
      lineHint.textContent = D.turn ? titlePrefix + shortModel(D.turn.model) + (turnBalanceOk ? ' · ' + tokenLabel(D.turn.tokens) : '') : '当前模型暂无记录';
    }
  }

  function shortModel(m) {
    var s = String(m || '');
    var l = s.toLowerCase();
    if (l.startsWith('deepseek')) {
      if (l.indexOf('pro') >= 0) return 'V4 Pro';
      if (l.indexOf('flash') >= 0) return 'V4.1 Flash';
      return 'DeepSeek';
    }
    return s || '模型';
  }
  function tokenLabel(t) {
    if (!t) return '';
    var n = (t.input || 0) + (t.cacheRead || 0) + (t.output || 0) + (t.reasoning || 0);
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M tokens';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K tokens';
    return n + ' tokens';
  }

  function openBubble(step) {
    if (!opts.bubble) return;
    if (!hasUsageData() && !D.offline) refreshAll(true);
    bubbleStep = step;
    bubbleContent();
    bubbleOpen = true;
    pop.classList.add('ocw-open');
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(closeBubble, BUBBLE_AUTO_CLOSE_MS);
  }
  pop.addEventListener('click', function (e) {
    e.stopPropagation();
    closeBubble();
  });
  function closeBubble() {
    bubbleOpen = false;
    alertInfo = null;
    flavorLine = null;
    pop.classList.remove('ocw-open');
    clearTimeout(bubbleTimer);
  }
  function onWhaleClick() {
    if (bubbleOpen && alertInfo) {
      closeBubble();
      return;
    }
    var steps = bubbleSteps();
    if (!steps.length) return;
    if (bubbleOpen) {
      if (bubbleStep >= steps.length - 1) {
        if (steps[steps.length - 1] === 'flavor') {
          flavorLine = randomFlavorLine(flavorLine);
          bubbleContent();
          clearTimeout(bubbleTimer);
          bubbleTimer = setTimeout(closeBubble, BUBBLE_AUTO_CLOSE_MS);
        } else {
          closeBubble();
          bubbleStep = 0;
        }
      } else {
        openBubble(bubbleStep + 1);
      }
    } else {
      openBubble(0);
    }
  }

  // ---------- 每轮消耗 ----------
  var turnTimer = null;
  function showTurn(turn) {
    if (!turn || turn.cost <= 0) return;
    turnBox.textContent = '本轮 ' + fmtCost(turn.cost);
    turnBox.title = shortModel(turn.model) + ' · ' + tokenLabel(turn.tokens);
    turnBox.classList.add('ocw-open');
    playSound('turn');
    clearTimeout(turnTimer);
    turnTimer = setTimeout(function () { turnBox.classList.remove('ocw-open'); }, TURN_CLOSE_MS);
  }

  // ---------- 网络 ----------
  function getJSON(path) {
    var ctrl = null;
    var timer = null;
    try {
      ctrl = new AbortController();
      timer = setTimeout(function () { try { ctrl.abort(); } catch (err) {} }, FETCH_TIMEOUT_MS);
    } catch (err) {}
    return fetch(API + path, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined, mode: 'cors' })
      .then(function (r) { return r.json(); })
      .finally(function () { clearTimeout(timer); });
  }

  function sessionId() {
    try {
      var u = new URL(location.href);
      var s = u.searchParams.get('session');
      if (s) {
        if (pos.sessionId !== s) { pos.sessionId = s; savePos(); }
        return s;
      }
      var m = u.pathname.match(/\/session\/([A-Za-z0-9_%-]+)/);
      if (m) return decodeURIComponent(m[1]);
      var h = (u.hash || '').match(/session[/=]([A-Za-z0-9_%-]+)/);
      if (h) return decodeURIComponent(h[1]);
    } catch (err) {}
    return null;
  }

  var lastSessionLookup = 0;
  function resolveSession(cb) {
    var id = sessionId();
    if (id) return cb(id);
    if (Date.now() - lastSessionLookup < 10000) return;
    lastSessionLookup = Date.now();
    getJSON('/session/active')
      .then(function (r) {
        if (r && r.session && r.session.id) {
          D.session = r.session;
          pos.sessionId = r.session.id;
          savePos();
          cb(r.session.id);
        }
      })
      .catch(function () {});
  }

  var cacheSaveTimer = null;
  function saveCache() {
    clearTimeout(cacheSaveTimer);
    cacheSaveTimer = setTimeout(function () {
      saveJSON(LS_CACHE, {
        at: D.checkedAt || Date.now(),
        balance: D.balance,
        usage: D.usage,
        peak: D.peak,
        vendors: D.vendors,
      });
    }, 1500);
  }
  function animateBalance(from, to) {
    if (balanceAnim) cancelAnimationFrame(balanceAnim);
    if (!isFinite(from) || !isFinite(to) || from === to) {
      lineAmount.textContent = fmtMoney(to);
      return;
    }
    var start = 0;
    function step(ts) {
      if (!start) start = ts;
      var t = Math.min(1, (ts - start) / 900);
      var eased = 1 - Math.pow(1 - t, 3);
      lineAmount.textContent = fmtMoney(from + (to - from) * eased);
      if (t < 1) balanceAnim = requestAnimationFrame(step);
      else { balanceAnim = 0; lineAmount.textContent = fmtMoney(to); }
    }
    balanceAnim = requestAnimationFrame(step);
  }

  function checkWarnings() {
    var now = Date.now();
    var b = D.balance;
    if (b && b.total != null) {
      if (opts.lowBalance > 0 && b.total < opts.lowBalance) {
        if (!warnBook.lowAt || now - warnBook.lowAt > 6 * 3600 * 1000) {
          warnBook.lowAt = now;
          saveJSON('ocw.warn.v1', warnBook);
          showAlert({ label: '余额预警', amount: fmtMoney(b.total), hint: '低于 ¥' + opts.lowBalance, sound: 'approve' });
        }
      } else if (warnBook.lowAt) {
        delete warnBook.lowAt;
        saveJSON('ocw.warn.v1', warnBook);
      }
    }
    var u = D.usage;
    if (opts.budget > 0 && u && u.today) {
      if (u.today.cost >= opts.budget && warnBook.budgetDay !== u.today.date) {
        warnBook.budgetDay = u.today.date;
        saveJSON('ocw.warn.v1', warnBook);
        showAlert({ label: '今日预算', amount: fmtCost(u.today.cost), hint: '预算 ¥' + opts.budget + ' 已用完', sound: 'ask' });
      }
    }
  }

  function refreshVendors(force) {
    if (isLocked()) return;
    return getJSON('/vendors' + (force ? '?refresh=1' : ''))
      .then(function (r) {
        if (r && r.ok) {
          D.vendors = r;
          saveCache();
          buildMenu();
          if (menuOpen) positionMenu();
        }
      })
      .catch(function () {});
  }

  var lastTitleAt = 0;
  function refreshSessionTitle(force) {
    if (isLocked()) return;
    var id = sessionId();
    if (!id) return;
    if (!force && Date.now() - lastTitleAt < 60000) return;
    lastTitleAt = Date.now();
    getJSON('/session?id=' + encodeURIComponent(id))
      .then(function (r) {
        if (r && r.ok && r.session) {
          D.sessionTitle = r.session.title || '';
          if (r.session.cost != null) D.sessionCost = r.session.cost;
        }
      })
      .catch(function () {});
  }

  function refreshBalance(force) {
    return getJSON('/balance' + (force ? '?refresh=1' : ''))
      .then(function (r) {
        if (r) {
          var prevTotal = D.balance && D.balance.total != null ? Number(D.balance.total) : null;
          D.balance = r;
          D.offline = !r.ok;
          if (r.ok) D.checkedAt = r.at;
          saveCache();
          if (r.ok) {
            if (prevTotal != null && r.total != null && bubbleOpen && !alertInfo && bubbleStep === 0) {
              animateBalance(prevTotal, Number(r.total));
            }
            checkWarnings();
          }
        }
      })
      .catch(function () { D.offline = true; });
  }
  function refreshUsage() {
    return getJSON('/usage?days=7')
      .then(function (r) { if (r && r.ok) { D.usage = r; saveCache(); checkWarnings(); if (bubbleOpen) bubbleContent(); } })
      .catch(function () {});
  }
  function refreshPeak() {
    return getJSON('/peak')
      .then(function (r) { if (r && r.ok) { D.peak = r; saveCache(); } })
      .catch(function () {});
  }
  function refreshTurn(show) {
    var id = sessionId();
    if (!id) {
      resolveSession(function (sid) { pollTurn(sid, show); });
      return;
    }
    pollTurn(id, show);
  }
  function pollTurn(id, show) {
    getJSON('/turn?id=' + encodeURIComponent(id) + '&model=' + encodeURIComponent(currentModelLabel()))
      .then(function (r) {
        if (r && r.ok && !r.turn) {
          D.turn = null;
          saveCache();
          if (bubbleOpen) bubbleContent();
          return;
        }
        if (!r || !r.ok || !r.turn) return;
        var t = r.turn;
        var key = 'ocw.turn.' + id;
        var seen = localStorage.getItem(key);
        if (!seen) {
          // 首次见到这个会话：只记录基线，不弹旧账
          if (!show) { try { localStorage.setItem(key, t.id); } catch (err) {} }
        } else if (seen !== t.id) {
          try { localStorage.setItem(key, t.id); } catch (err) {}
          if (show) {
            D.turn = t;
            showTurn(t);
          }
        }
        D.turn = t;
      })
      .catch(function () {});
  }

  // ---- 授权 / 提问提醒 ----
  var alerted = loadJSON('ocw.alerted.v1', {});
  function pruneAlerted() {
    var now = Date.now();
    var changed = false;
    for (var k in alerted) {
      if (!alerted[k] || now - alerted[k] > 3600000) { delete alerted[k]; changed = true; }
    }
    if (changed) saveJSON('ocw.alerted.v1', alerted);
  }
  function markAlerted(key) {
    alerted[key] = Date.now();
    pruneAlerted();
    saveJSON('ocw.alerted.v1', alerted);
  }
  function wasAlerted(key) { return !!alerted[key]; }

  function refreshPending() {
    if (isLocked()) return;
    var sid = sessionId();
    return getJSON('/pending' + (sid ? '?sessionId=' + encodeURIComponent(sid) : ''))
      .then(function (r) {
        if (!r || !r.ok) return;
        var sessions = r.sessions || {};
        var ids = Object.keys(sessions);
        if (!ids.length) return;
        var useId = sid && sessions[sid] ? sid : ids[0];
        var entry = sessions[useId];
        if (!entry) return;
        if (opts.notifyPermission && entry.permissions && entry.permissions.length) {
          var p = entry.permissions[0];
          var key = 'perm:' + useId + ':' + p.id;
          if (!wasAlerted(key)) {
            markAlerted(key);
            var what = [p.action, p.resource].filter(Boolean).join(' ');
            showAlert({
              kind: 'permission',
              label: '需要授权',
              amount: truncate(what || '工具调用', 20),
              hint: p.message ? truncate(p.message, 26) : '在 OpenChamber 里允许或拒绝',
              sound: 'approve',
            });
          }
          return;
        }
        if (opts.notifyQuestion && entry.forms && entry.forms.length) {
          var f = entry.forms[0];
          var key2 = 'form:' + useId + ':' + f.id;
          if (!wasAlerted(key2)) {
            markAlerted(key2);
            showAlert({
              kind: 'question',
              label: '需要回答',
              amount: truncate(f.title || '有一个问题', 20),
              hint: '在 OpenChamber 里回答',
              sound: 'ask',
            });
          }
        }
      })
      .catch(function () {});
  }

  function tick(list, force) {
    if (document.hidden) return;
    (function next(i) {
      if (i >= list.length) return;
      list[i](force).then(function () { next(i + 1); }, function () { next(i + 1); });
    })(0);
  }

  function refreshAll(force) {
    // boot 已经过网页鉴权；这里不再用 isLocked 拦截，避免解锁后残留登录 DOM 导致永远不刷新
    tick([refreshBalance, refreshUsage, refreshPeak], !!force);
    refreshTurn(false);
  }

  // 周期
  setInterval(function () { if (!document.hidden) refreshBalance(false); }, 60000);
  setInterval(function () { if (!document.hidden) refreshUsage(); }, 60000);
  setInterval(function () { if (!document.hidden) refreshPeak(); }, 30000);
  setInterval(function () { if (!document.hidden) refreshTurn(true); }, 3000);
  setInterval(function () { if (!document.hidden) refreshPending(); }, 4000);
  setInterval(function () { if (!document.hidden) refreshSessionTitle(); }, 60000);
  setInterval(function () { if (!document.hidden) refreshVendors(false); }, 60000);
  setInterval(function () { if (bubbleOpen && bubbleStep === 2) bubbleContent(); }, 1000);

  // ---------- 菜单 ----------
  var menuOpen = false;
  function menuRow(label, value, onClick) {
    var row = document.createElement('div');
    row.className = 'ocw-menu-row';
    var l = document.createElement('span');
    l.textContent = label;
    row.appendChild(l);
    if (value) {
      var v = document.createElement('span');
      v.className = 'ocw-menu-val';
      v.textContent = value;
      row.appendChild(v);
    }
    row.addEventListener('click', function (e) {
      e.stopPropagation();
      onClick();
    });
    return row;
  }
  function addSep() {
    var sep = document.createElement('div');
    sep.className = 'ocw-menu-sep';
    menu.appendChild(sep);
  }
  function buildMenu() {
    menu.innerHTML = '';
    var title = document.createElement('div');
    title.className = 'ocw-menu-title';
    title.textContent = '小鲸鱼 · OpenChamber';
    menu.appendChild(title);

    menu.appendChild(menuRow('刷新余额与用量', '', function () {
      closeMenu();
      refreshBalance(true);
      refreshUsage();
      refreshPeak();
      refreshTurn(false);
      refreshSessionTitle(true);
      openBubble(0);
    }));
    menu.appendChild(menuRow('用量记录', '7 天', function () { openPanel(); }));
    var vendorCount = D.vendors && D.vendors.status ? D.vendors.status.configured : 0;
    menu.appendChild(menuRow('多厂商余额', vendorCount ? vendorCount + ' 个' : '未配置', function () { openVendorPanel(); }));
    menu.appendChild(menuRow('设置…', '', function () { openSettingsPanel(); }));
    menu.appendChild(menuRow('台词', flavorLines().length + ' 句', function () { openLinePanel(); }));
    menu.appendChild(menuRow('隐藏到刷新', '', function () {
      closeMenu();
      try { sessionStorage.setItem('ocw.hidden', '1'); } catch (err) {}
      root.style.display = 'none';
    }));

    var meta = document.createElement('div');
    meta.className = 'ocw-menu-foot';
    meta.textContent = 'v1.6.21 · ' + (D.balance && D.balance.ok ? '已连接' : '未连接') + ' sidecar';
    menu.appendChild(meta);
  }

  // ---------- 用量记录面板 ----------
  var panelOpen = false;
  var usageModel = null;
  try { usageModel = localStorage.getItem('ocw.usageModel.v1') || null; } catch (err) {}
  function node(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function saveUsageModel() {
    try {
      if (usageModel) localStorage.setItem('ocw.usageModel.v1', usageModel);
      else localStorage.removeItem('ocw.usageModel.v1');
    } catch (err) {}
  }
  function buildPanel() {
    panel.innerHTML = '';
    var u = D.usage;
    var detail = null;
    if (u && usageModel && Array.isArray(u.modelDetail)) {
      for (var di = 0; di < u.modelDetail.length; di += 1) {
        if (u.modelDetail[di].model === usageModel) { detail = u.modelDetail[di]; break; }
      }
    }
    if (usageModel && !detail) { usageModel = null; saveUsageModel(); }
    var head = node('div', 'ocw-panel-head');
    head.appendChild(node('span', '', '用量记录 · 近 7 天' + (detail ? ' · ' + shortModel(detail.model) : '')));
    var x = node('span', 'ocw-panel-x', '×');
    x.title = '关闭';
    x.addEventListener('click', function (e) { e.stopPropagation(); closePanel(); });
    head.appendChild(x);
    panel.appendChild(head);

    var chips = node('div', 'ocw-chips');
    function addChip(label, value) {
      var c = node('span', 'ocw-chip' + ((value || null) === (usageModel || null) ? ' ocw-chip-on' : ''), label);
      c.addEventListener('click', function (e) {
        e.stopPropagation();
        usageModel = value;
        saveUsageModel();
        buildPanel();
      });
      chips.appendChild(c);
    }
    addChip('全部', null);
    if (u && Array.isArray(u.modelDetail)) {
      for (var ci = 0; ci < u.modelDetail.length; ci += 1) addChip(shortModel(u.modelDetail[ci].model), u.modelDetail[ci].model);
    }
    panel.appendChild(chips);

    var sum = node('div', 'ocw-panel-sum');
    var todayCost = detail ? detail.today.cost : (u && u.today ? u.today.cost : null);
    var weekCost = detail ? detail.week.cost : (u && u.week ? u.week.cost : null);
    sum.appendChild(node('span', '', '今日 ' + (todayCost != null ? fmtCost(todayCost) : '--')));
    sum.appendChild(node('span', '', '7 天 ' + (weekCost != null ? fmtCost(weekCost) : '--')));
    panel.appendChild(sum);

    var daySource = detail ? detail.days : (u && Array.isArray(u.days) ? u.days : []);
    var days = daySource.slice().reverse();
    var maxCost = 1e-9;
    for (var i = 0; i < days.length; i += 1) maxCost = Math.max(maxCost, Number(days[i].cost) || 0);
    panel.appendChild(node('div', 'ocw-panel-sec', '按日（北京时间）'));
    for (var j = 0; j < days.length; j += 1) {
      var d = days[j];
      var row = node('div', 'ocw-prow');
      row.appendChild(node('span', 'd', String(d.date || '').slice(5)));
      var bar = node('div', 'bar');
      var fill = node('i', '');
      fill.style.width = Math.max(2, Math.round(((Number(d.cost) || 0) / maxCost) * 100)) + '%';
      bar.appendChild(fill);
      row.appendChild(bar);
      row.appendChild(node('span', 'v', fmtCost(d.cost) + ' · ' + (d.requests || 0) + ' 次'));
      panel.appendChild(row);
    }

    var models = u && Array.isArray(u.models) ? u.models : [];
    if (models.length) {
      var total = 0;
      for (var k = 0; k < models.length; k += 1) total += Number(models[k].cost) || 0;
      panel.appendChild(node('div', 'ocw-panel-sec', '模型占比'));
      for (var m = 0; m < models.length; m += 1) {
        var mm = models[m];
        var mrow = node('div', 'ocw-prow');
        mrow.appendChild(node('span', 'd', shortModel(mm.model)));
        var mbar = node('div', 'bar');
        var mfill = node('i', '');
        var pct = total > 0 ? Math.round((Number(mm.cost) || 0) / total * 100) : 0;
        mfill.style.width = Math.max(2, pct) + '%';
        mbar.appendChild(mfill);
        mrow.appendChild(mbar);
        mrow.appendChild(node('span', 'v', fmtCost(mm.cost) + ' · ' + pct + '%'));
        panel.appendChild(mrow);
      }
    }
    panel.appendChild(node('div', 'ocw-panel-foot', '数据源 opencode.db · 按每条消息峰谷价重算'));
  }
  function positionPanel() {
    if (!panelOpen) return;
    var ir = img.getBoundingClientRect();
    var pw = panel.offsetWidth || 320;
    var ph = panel.offsetHeight || 300;
    var left = Math.min(window.innerWidth - pw - 8, Math.max(8, ir.right - pw));
    var top = ir.top - ph - 8;
    if (top < 8) top = Math.min(window.innerHeight - ph - 8, ir.bottom + 8);
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
  }
  function openPanel() {
    buildPanel();
    closeMenu();
    closeSoundPanel();
    closeImagePanel();
    closeSettingsPanel();
    closeLinePanel();
    panelOpen = true;
    panel.classList.add('ocw-open');
    positionPanel();
  }
  function closePanel() {
    panelOpen = false;
    panel.classList.remove('ocw-open');
  }

  // ---------- 音效设置面板 ----------
  var soundPanelOpen = false;
  function volLabel(v) {
    return v == null ? '跟随 ' + Math.round(opts.volume * 100) + '%' : Math.round(v * 100) + '%';
  }
  function cycleVol(cur) {
    var order = [null, 0.3, 0.6, 1.0];
    var i = 0;
    for (var k = 0; k < order.length; k += 1) {
      if (order[k] === cur || (order[k] != null && cur != null && Math.abs(order[k] - cur) < 0.01)) i = k;
    }
    return order[(i + 1) % order.length];
  }
  function soundRow(label, value, onClick) {
    var row = node('div', 'ocw-srow');
    row.appendChild(node('span', 'ocw-slabel', label));
    row.appendChild(node('span', 'ocw-sval', value));
    row.addEventListener('click', function (e) { e.stopPropagation(); onClick(); });
    return row;
  }
  function buildSoundPanel() {
    soundPanel.innerHTML = '';
    var head = node('div', 'ocw-panel-head');
    head.appendChild(node('span', '', '音效设置'));
    var x = node('span', 'ocw-panel-x', '×');
    x.title = '关闭';
    x.addEventListener('click', function (e) { e.stopPropagation(); closeSoundPanel(); });
    head.appendChild(x);
    soundPanel.appendChild(head);

    for (var i = 0; i < EVENT_ROWS.length; i += 1) {
      (function (kind, label) {
        soundPanel.appendChild(soundRow(label, soundLabel(eventSoundValue(kind)), function () {
          var order = SOUND_LIB.map(function (s) { return s.id; }).concat(['off']);
          var cur = eventSoundValue(kind);
          var idx = order.indexOf(cur);
          var next = order[(idx + 1) % order.length];
          setEventSound(kind, next);
          saveOpts();
          buildSoundPanel();
          positionSoundPanel();
          if (next !== 'off') playSound(kind);
        }));
      })(EVENT_ROWS[i][0], EVENT_ROWS[i][1]);
    }
    soundPanel.appendChild(node('div', 'ocw-panel-foot', '每类提示音都可选任意音效 · 音量在菜单统一设置（' + Math.round(opts.volume * 100) + '%）'));
  }
  function positionSoundPanel() {
    if (!soundPanelOpen) return;
    var ir = img.getBoundingClientRect();
    var pw = soundPanel.offsetWidth || 300;
    var ph = soundPanel.offsetHeight || 320;
    var left = Math.min(window.innerWidth - pw - 8, Math.max(8, ir.right - pw));
    var top = ir.top - ph - 8;
    if (top < 8) top = Math.min(window.innerHeight - ph - 8, ir.bottom + 8);
    soundPanel.style.left = Math.round(left) + 'px';
    soundPanel.style.top = Math.round(top) + 'px';
  }
  function openSoundPanel() {
    buildSoundPanel();
    closeMenu();
    closePanel();
    closeLinePanel();
    closeImagePanel();
    closeSettingsPanel();
    closeSoundPanel();
    soundPanelOpen = true;
    soundPanel.classList.add('ocw-open');
    positionSoundPanel();
  }
  function closeSoundPanel() {
    soundPanelOpen = false;
    soundPanel.classList.remove('ocw-open');
  }
  // ---------- 模型形象面板 ----------
  var imagePanelOpen = false;
  var IMAGE_ROWS = [['deepseek', 'DeepSeek'], ['claude', 'Claude'], ['gemini', 'Gemini'], ['gpt', 'GPT'], ['grok', 'Grok'], ['glm', 'GLM'], ['kimi', 'Kimi'], ['qwen', 'Qwen'], ['opencode', 'OpenCode（默认）']];
  function buildImagePanel() {
    imagePanel.innerHTML = '';
    var head = node('div', 'ocw-panel-head');
    head.appendChild(node('span', '', '模型形象'));
    var x = node('span', 'ocw-panel-x', '×');
    x.title = '关闭';
    x.addEventListener('click', function (e) { e.stopPropagation(); closeImagePanel(); });
    head.appendChild(x);
    imagePanel.appendChild(head);

    for (var i = 0; i < IMAGE_ROWS.length; i += 1) {
      (function (key, label) {
        var row = node('div', 'ocw-irow');
        row.appendChild(node('span', 'ocw-ilabel', label));
        row.appendChild(node('span', 'ocw-ival', opts.modelImages && opts.modelImages[key] ? '自定义' : '默认'));
        var pick = node('button', 'ocw-btn', '选择');
        pick.type = 'button';
        var reset = node('button', 'ocw-btn', '还原');
        reset.type = 'button';
        var input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.className = 'ocw-in';
        input.addEventListener('change', function () {
          var f = input.files && input.files[0];
          if (!f) return;
          if (f.size > 1.5 * 1024 * 1024) { alert('图片请小于 1.5MB'); input.value = ''; return; }
          var reader = new FileReader();
          reader.onload = function () {
            var dataUrl = String(reader.result || '');
            fetch(API + '/images/' + key, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ dataUrl: dataUrl }),
            })
              .then(function (r) { return r.json(); })
              .then(function (j) {
                if (j && j.ok && j.url) {
                  opts.modelImages = opts.modelImages || {};
                  opts.modelImages[key] = j.url;
                  saveOpts();
                }
                applyModelImage(false);
                buildImagePanel();
                positionImagePanel();
              })
              .catch(function () {
                applyModelImage();
                buildImagePanel();
                positionImagePanel();
              });
          };
          reader.readAsDataURL(f);
          input.value = '';
        });
        pick.addEventListener('click', function (e) { e.stopPropagation(); input.click(); });
        reset.addEventListener('click', function (e) {
          e.stopPropagation();
          if (opts.modelImages) delete opts.modelImages[key];
          saveOpts();
          fetch(API + '/images/' + key, { method: 'DELETE' }).catch(function () {});
          applyModelImage();
          buildImagePanel();
          positionImagePanel();
        });
        row.appendChild(pick);
        row.appendChild(reset);
        row.appendChild(input);
        imagePanel.appendChild(row);
      })(IMAGE_ROWS[i][0], IMAGE_ROWS[i][1]);
    }
    imagePanel.appendChild(node('div', 'ocw-panel-foot', '按当前对话模型自动切换 · 自定义图片只存在本机浏览器'));
  }
  function positionImagePanel() {
    if (!imagePanelOpen) return;
    var ir = img.getBoundingClientRect();
    var pw = imagePanel.offsetWidth || 300;
    var ph = imagePanel.offsetHeight || 300;
    var left = Math.min(window.innerWidth - pw - 8, Math.max(8, ir.right - pw));
    var top = ir.top - ph - 8;
    if (top < 8) top = Math.min(window.innerHeight - ph - 8, ir.bottom + 8);
    imagePanel.style.left = Math.round(left) + 'px';
    imagePanel.style.top = Math.round(top) + 'px';
  }
  function openImagePanel() {
    buildImagePanel();
    closeMenu();
    closePanel();
    closeSoundPanel();
    closeLinePanel();
    closeSettingsPanel();
    closeImagePanel();
    imagePanelOpen = true;
    imagePanel.classList.add('ocw-open');
    positionImagePanel();
  }
  function closeImagePanel() {
    imagePanelOpen = false;
    imagePanel.classList.remove('ocw-open');
  }
  // ---------- 设置面板 ----------
  var settingsPanelOpen = false;
  function setSection(label) {
    settingsPanel.appendChild(node('div', 'ocw-set-sec', label));
  }
  function checkRow(label, checked, onChange) {
    var row = node('div', 'ocw-set-row');
    row.appendChild(node('span', 'ocw-set-label', label));
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!checked;
    cb.addEventListener('change', function () { onChange(cb.checked); });
    row.appendChild(cb);
    return row;
  }
  function rangeRow(label, min, max, step, value, onInput) {
    var row = node('div', 'ocw-set-row');
    row.appendChild(node('span', 'ocw-set-label', label));
    var input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    var val = node('span', 'ocw-set-val', String(value));
    input.addEventListener('input', function () {
      val.textContent = input.value;
      onInput(Number(input.value));
    });
    row.appendChild(input);
    row.appendChild(val);
    return row;
  }
  function linkRow(label, value, onClick) {
    var row = node('div', 'ocw-set-row ocw-set-link');
    row.appendChild(node('span', 'ocw-set-label', label));
    row.appendChild(node('span', 'ocw-set-val', value || ''));
    row.addEventListener('click', function (e) { e.stopPropagation(); onClick(); });
    return row;
  }
  function buildSettingsPanel() {
    settingsPanel.innerHTML = '';
    var head = node('div', 'ocw-panel-head');
    head.appendChild(node('span', '', '设置'));
    var x = node('span', 'ocw-panel-x', '×');
    x.title = '关闭';
    x.addEventListener('click', function (e) { e.stopPropagation(); closeSettingsPanel(); });
    head.appendChild(x);
    settingsPanel.appendChild(head);

    setSection('形象');
    var customImages = Object.keys(opts.modelImages || {}).length;
    settingsPanel.appendChild(linkRow('模型形象', customImages ? customImages + ' 个自定义' : '默认', function () { openImagePanel(); }));
    settingsPanel.appendChild(linkRow('台词', flavorLines().length + ' 句', function () { openLinePanel(); }));

    setSection('大小');
    settingsPanel.appendChild(rangeRow('尺寸', 1, 2, 0.1, opts.scale, function (v) {
      opts.scale = Math.round(v * 10) / 10;
      saveOpts();
      resize();
    }));

    setSection('气泡');
    settingsPanel.appendChild(checkRow('气泡开关', opts.bubble !== false, function (v) {
      opts.bubble = v;
      saveOpts();
      if (!v) closeBubble();
    }));
    settingsPanel.appendChild(checkRow('余额', opts.showBalance !== false, function (v) { opts.showBalance = v; saveOpts(); }));
    settingsPanel.appendChild(checkRow('今日已用', opts.showToday !== false, function (v) { opts.showToday = v; saveOpts(); }));
    settingsPanel.appendChild(checkRow('当前时段', opts.showPeak !== false, function (v) { opts.showPeak = v; saveOpts(); }));
    settingsPanel.appendChild(checkRow('本轮消耗', opts.showTurn !== false, function (v) { opts.showTurn = v; saveOpts(); }));
    settingsPanel.appendChild(checkRow('吸附', opts.snap !== false, function (v) { opts.snap = v; saveOpts(); settle(); }));

    setSection('音效');
    settingsPanel.appendChild(checkRow('提示音', opts.muted !== true, function (v) { opts.muted = !v; saveOpts(); }));
    settingsPanel.appendChild(rangeRow('音量', 0, 100, 1, Math.round(opts.volume * 100), function (v) {
      opts.volume = v / 100;
      saveOpts();
    }));
    settingsPanel.appendChild(linkRow('音效设置', '5 类事件', function () { openSoundPanel(); }));

    setSection('提醒');
    settingsPanel.appendChild(linkRow('余额预警', opts.lowBalance > 0 ? '¥' + opts.lowBalance : '关', function () {
      var order = [0, 10, 20, 50];
      var i = order.indexOf(Number(opts.lowBalance));
      opts.lowBalance = order[(i + 1) % order.length];
      saveOpts();
      buildSettingsPanel();
    }));
    settingsPanel.appendChild(linkRow('今日预算', opts.budget > 0 ? '¥' + opts.budget : '关', function () {
      var order = [0, 1, 5, 10];
      var i = order.indexOf(Number(opts.budget));
      opts.budget = order[(i + 1) % order.length];
      saveOpts();
      buildSettingsPanel();
    }));
    settingsPanel.appendChild(checkRow('授权提醒', opts.notifyPermission !== false, function (v) { opts.notifyPermission = v; saveOpts(); }));
    settingsPanel.appendChild(checkRow('提问提醒', opts.notifyQuestion !== false, function (v) { opts.notifyQuestion = v; saveOpts(); }));

    setSection('位置');
    settingsPanel.appendChild(linkRow('回到右下角', '', function () {
      closeSettingsPanel();
      pos = { h: 'right', hOff: 0, v: 'bottom', vOff: 0, left: null, top: null, flip: false, sessionId: pos.sessionId };
      settle();
    }));
    settingsPanel.appendChild(linkRow('隐藏到刷新', '', function () {
      closeSettingsPanel();
      try { sessionStorage.setItem('ocw.hidden', '1'); } catch (err) {}
      root.style.display = 'none';
    }));

    settingsPanel.appendChild(node('div', 'ocw-panel-foot', '设置会同步到 sidecar，重启后保留'));
  }
  function positionSettingsPanel() {
    if (!settingsPanelOpen) return;
    var ir = img.getBoundingClientRect();
    var pw = settingsPanel.offsetWidth || 320;
    var ph = settingsPanel.offsetHeight || 420;
    var left = Math.min(window.innerWidth - pw - 8, Math.max(8, ir.right - pw));
    var top = ir.top - ph - 8;
    if (top < 8) top = Math.min(window.innerHeight - ph - 8, ir.bottom + 8);
    settingsPanel.style.left = Math.round(left) + 'px';
    settingsPanel.style.top = Math.round(top) + 'px';
  }
  function openSettingsPanel() {
    buildSettingsPanel();
    closeMenu();
    closePanel();
    closeSoundPanel();
    closeLinePanel();
    closeImagePanel();
    closeVendorPanel();
    closeVendorEditor();
    settingsPanelOpen = true;
    settingsPanel.classList.add('ocw-open');
    positionSettingsPanel();
  }
  function closeSettingsPanel() {
    settingsPanelOpen = false;
    settingsPanel.classList.remove('ocw-open');
  }

  // ---------- 台词编辑面板（Electron 没有 window.prompt，必须自绘）----------
  var linePanelOpen = false;
  function buildLinePanel() {
    linePanel.innerHTML = '';
    var head = node('div', 'ocw-panel-head');
    head.appendChild(node('span', '', '随机台词'));
    var x = node('span', 'ocw-panel-x', '×');
    x.title = '关闭';
    x.addEventListener('click', function (e) { e.stopPropagation(); closeLinePanel(); });
    head.appendChild(x);
    linePanel.appendChild(head);
    var ta = document.createElement('textarea');
    ta.className = 'ocw-ta';
    ta.rows = 7;
    ta.value = flavorLines().join('\n');
    ta.placeholder = '每行一句';
    linePanel.appendChild(ta);
    linePanel.appendChild(node('div', 'ocw-panel-foot', '每行一句；清空保存 = 恢复默认'));
    var actions = node('div', 'ocw-actions');
    var cancel = node('span', 'ocw-btn', '取消');
    cancel.addEventListener('click', function (e) { e.stopPropagation(); closeLinePanel(); });
    var save = node('span', 'ocw-btn ocw-btn-primary', '保存');
    save.addEventListener('click', function (e) {
      e.stopPropagation();
      var arr = ta.value.split(/\r?\n/).map(function (v) { return v.trim(); }).filter(Boolean);
      opts.lines = arr.length ? arr : null;
      saveOpts();
      buildMenu();
      closeLinePanel();
    });
    actions.appendChild(cancel);
    actions.appendChild(save);
    linePanel.appendChild(actions);
  }
  function positionLinePanel() {
    if (!linePanelOpen) return;
    var ir = img.getBoundingClientRect();
    var pw = linePanel.offsetWidth || 320;
    var ph = linePanel.offsetHeight || 260;
    var left = Math.min(window.innerWidth - pw - 8, Math.max(8, ir.right - pw));
    var top = ir.top - ph - 8;
    if (top < 8) top = Math.min(window.innerHeight - ph - 8, ir.bottom + 8);
    linePanel.style.left = Math.round(left) + 'px';
    linePanel.style.top = Math.round(top) + 'px';
  }
  function openLinePanel() {
    buildLinePanel();
    closeMenu();
    closePanel();
    closeSoundPanel();
    closeImagePanel();
    closeSettingsPanel();
    closeLinePanel();
    linePanelOpen = true;
    linePanel.classList.add('ocw-open');
    positionLinePanel();
    try { var ta = linePanel.querySelector('textarea'); if (ta) ta.focus(); } catch (e) {}
  }
  function closeLinePanel() {
    linePanelOpen = false;
    linePanel.classList.remove('ocw-open');
  }

  // ---------- 多厂商余额 ----------
  var vendorPanelOpen = false;
  var vendorEditorOpen = false;

  function vendorRow(name, value, sub, bad) {
    var row = node('div', 'ocw-vrow');
    row.appendChild(node('span', 'ocw-vname', name));
    var right = node('div', 'ocw-vright');
    right.appendChild(node('span', 'ocw-vval' + (bad ? ' ocw-bad' : ''), value));
    if (sub) right.appendChild(node('span', 'ocw-vsub', sub));
    row.appendChild(right);
    return row;
  }
  function buildVendorPanel() {
    vendorPanel.innerHTML = '';
    var head = node('div', 'ocw-panel-head');
    head.appendChild(node('span', '', '多厂商余额'));
    var x = node('span', 'ocw-panel-x', '×');
    x.addEventListener('click', function (e) { e.stopPropagation(); closeVendorPanel(); });
    head.appendChild(x);
    vendorPanel.appendChild(head);

    var list = vendorList();
    var okCount = list.filter(function (x) { return x && x.ok; }).length;
    vendorPanel.appendChild(node('div', 'ocw-panel-sum', list.length ? okCount + ' / ' + list.length + ' 可用' : '未配置'));

    if (!list.length) {
      vendorPanel.appendChild(node('div', 'ocw-panel-foot', '点「编辑配置」添加厂商；密钥读环境变量'));
    } else {
      for (var i = 0; i < list.length; i += 1) {
        var v = list[i];
        var sub = '';
        if (v.quota && v.quota.pct != null) {
          sub = v.quota.label + ' ' + v.quota.pct + '%' + (v.quota.resetAt ? ' · ' + fmtCountdown(v.quota.resetAt - Date.now()) : '');
        }
        var value = v.ok
          ? (v.balance != null ? fmtVendor(v) : '可用 · ' + String(v.note || '无余额接口'))
          : v.error === 'no-key'
            ? '未设置 ' + (v.keyEnv || v.credential || 'KEY')
            : String(v.error || '失败');
        vendorPanel.appendChild(vendorRow(v.name || v.id, value, sub, !v.ok));
      }
    }

    var actions = node('div', 'ocw-actions');
    var refresh = node('span', 'ocw-btn', '刷新');
    refresh.addEventListener('click', function (e) {
      e.stopPropagation();
      refreshVendors(true).then(buildVendorPanel);
    });
    var edit = node('span', 'ocw-btn ocw-btn-primary', '编辑配置');
    edit.addEventListener('click', function (e) { e.stopPropagation(); openVendorEditor(); });
    actions.appendChild(refresh);
    actions.appendChild(edit);
    vendorPanel.appendChild(actions);
    vendorPanel.appendChild(node('div', 'ocw-panel-foot', '密钥来自环境变量 / OpenCode 凭据 · 每 60 秒刷新'));
  }
  function positionVendorPanel() {
    if (!vendorPanelOpen) return;
    var ir = img.getBoundingClientRect();
    var pw = vendorPanel.offsetWidth || 320;
    var ph = vendorPanel.offsetHeight || 260;
    var left = Math.min(window.innerWidth - pw - 8, Math.max(8, ir.right - pw));
    var top = ir.top - ph - 8;
    if (top < 8) top = Math.min(window.innerHeight - ph - 8, ir.bottom + 8);
    vendorPanel.style.left = Math.round(left) + 'px';
    vendorPanel.style.top = Math.round(top) + 'px';
  }
  function openVendorPanel() {
    buildVendorPanel();
    closeMenu();
    closePanel();
    closeSoundPanel();
    closeImagePanel();
    closeLinePanel();
    closeVendorEditor();
    vendorPanelOpen = true;
    vendorPanel.classList.add('ocw-open');
    positionVendorPanel();
    refreshVendors(false).then(buildVendorPanel);
  }
  function closeVendorPanel() {
    vendorPanelOpen = false;
    vendorPanel.classList.remove('ocw-open');
  }

  function buildVendorEditor(config) {
    vendorEditor.innerHTML = '';
    var head = node('div', 'ocw-panel-head');
    head.appendChild(node('span', '', '多厂商配置'));
    var x = node('span', 'ocw-panel-x', '×');
    x.addEventListener('click', function (e) { e.stopPropagation(); closeVendorEditor(); });
    head.appendChild(x);
    vendorEditor.appendChild(head);

    var ta = document.createElement('textarea');
    ta.className = 'ocw-ta';
    ta.rows = 12;
    ta.spellcheck = false;
    ta.value = JSON.stringify({ vendors: (config && config.vendors) || [] }, null, 2);
    vendorEditor.appendChild(ta);

    var err = node('div', 'ocw-error', '');
    vendorEditor.appendChild(err);
    vendorEditor.appendChild(node('div', 'ocw-panel-foot', '密钥不写这里：keyEnv 填环境变量名，或 credential 填 OpenCode 凭据 id（如 moonshot_ai）'));

    var actions = node('div', 'ocw-actions');
    var tpl = node('span', 'ocw-btn', '插入模板');
    tpl.addEventListener('click', function (e) {
      e.stopPropagation();
      fetch(API + '/vendors/templates', { cache: 'no-store', mode: 'cors' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          var cur = { vendors: [] };
          try { cur = JSON.parse(ta.value); } catch {}
          var list = Array.isArray(cur.vendors) ? cur.vendors : [];
          var ids = {};
          list.forEach(function (v) { ids[v.id] = true; });
          (j.templates || []).forEach(function (t) { if (!ids[t.id]) list.push(t); });
          cur.vendors = list;
          ta.value = JSON.stringify(cur, null, 2);
        })
        .catch(function () { err.textContent = '模板读取失败'; });
    });
    var cancel = node('span', 'ocw-btn', '取消');
    cancel.addEventListener('click', function (e) { e.stopPropagation(); closeVendorEditor(); });
    var save = node('span', 'ocw-btn ocw-btn-primary', '保存');
    save.addEventListener('click', function (e) {
      e.stopPropagation();
      var body;
      try { body = JSON.parse(ta.value); } catch (ex) { err.textContent = 'JSON 解析失败'; return; }
      if (!body || !Array.isArray(body.vendors)) { err.textContent = '需要 {"vendors": [...]}'; return; }
      fetch(API + '/vendors', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vendors: body.vendors }),
        mode: 'cors',
      })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j || !j.ok) { err.textContent = (j && j.error) || '保存失败'; return; }
          closeVendorEditor();
          refreshVendors(true).then(function () { buildVendorPanel(); });
        })
        .catch(function () { err.textContent = '保存请求失败'; });
    });
    actions.appendChild(tpl);
    actions.appendChild(cancel);
    actions.appendChild(save);
    vendorEditor.appendChild(actions);
  }
  function positionVendorEditor() {
    if (!vendorEditorOpen) return;
    var ir = img.getBoundingClientRect();
    var pw = vendorEditor.offsetWidth || 380;
    var ph = vendorEditor.offsetHeight || 380;
    var left = Math.min(window.innerWidth - pw - 8, Math.max(8, ir.right - pw));
    var top = ir.top - ph - 8;
    if (top < 8) top = Math.min(window.innerHeight - ph - 8, ir.bottom + 8);
    vendorEditor.style.left = Math.round(left) + 'px';
    vendorEditor.style.top = Math.round(top) + 'px';
  }
  function openVendorEditor() {
    closeVendorPanel();
    closeMenu();
    vendorEditorOpen = true;
    vendorEditor.classList.add('ocw-open');
    positionVendorEditor();
    fetch(API + '/vendors/config', { cache: 'no-store', mode: 'cors' })
      .then(function (r) { return r.json(); })
      .then(function (j) { buildVendorEditor(j); positionVendorEditor(); })
      .catch(function () { buildVendorEditor({ vendors: [] }); positionVendorEditor(); });
  }
  function closeVendorEditor() {
    vendorEditorOpen = false;
    vendorEditor.classList.remove('ocw-open');
  }

  function positionMenu() {
    if (!menuOpen) return;
    // 以「鲸鱼立绘」而不是含透明泡泡的挂件盒为锚点：菜单贴着鲸鱼头顶。
    var ir = img.getBoundingClientRect();
    var mw = menu.offsetWidth || 190;
    var mh = menu.offsetHeight || 200;
    var left = Math.min(window.innerWidth - mw - 8, Math.max(8, ir.right - mw));
    var top = ir.top - mh - 8;
    if (top < 8) top = Math.min(window.innerHeight - mh - 8, ir.bottom + 8);
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';
  }
  function openMenu() {
    closePanel();
    closeSoundPanel();
    closeLinePanel();
    closeImagePanel();
    closeSettingsPanel();
    closeVendorPanel();
    closeVendorEditor();
    buildMenu();
    menuOpen = true;
    menu.classList.add('ocw-open');
    positionMenu();
    closeBubble();
  }
  function closeMenu() {
    menuOpen = false;
    menu.classList.remove('ocw-open');
  }

  menu.addEventListener('click', function (e) { e.stopPropagation(); });

  // ---------- 事件绑定 ----------
  root.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  root.addEventListener('contextmenu', function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (menuOpen) closeMenu(); else openMenu();
  });
  document.addEventListener('pointerdown', function (e) {
    if (menuOpen && !menu.contains(e.target) && !root.contains(e.target)) closeMenu();
    if (panelOpen && !panel.contains(e.target) && !root.contains(e.target)) closePanel();
    if (soundPanelOpen && !soundPanel.contains(e.target) && !root.contains(e.target)) closeSoundPanel();
    if (linePanelOpen && !linePanel.contains(e.target) && !root.contains(e.target)) closeLinePanel();
    if (vendorPanelOpen && !vendorPanel.contains(e.target) && !root.contains(e.target)) closeVendorPanel();
    if (vendorEditorOpen && !vendorEditor.contains(e.target) && !root.contains(e.target)) closeVendorEditor();
    if (bubbleOpen && !root.contains(e.target)) closeBubble();
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closePanel(); closeSoundPanel(); closeLinePanel(); closeVendorPanel(); closeVendorEditor(); closeMenu(); }
  });
  window.addEventListener('resize', function () { resize(); positionMenu(); positionPanel(); positionSoundPanel(); positionLinePanel(); positionVendorPanel(); positionVendorEditor(); });
  window.addEventListener('hashchange', function () { D.turnBaseline = false; });
  try {
    ['pushState', 'replaceState'].forEach(function (m) {
      var orig = history[m];
      history[m] = function () {
        var r = orig.apply(this, arguments);
        setTimeout(function () { D.turnBaseline = false; }, 0);
        return r;
      };
    });
  } catch (err) {}

  // 保活：宿主重渲染时把自己挂回去（只动 body 下的自有节点）
  setInterval(function () {
    if (!root.isConnected && document.body) {
      document.body.appendChild(root);
      if (!menu.isConnected) document.body.appendChild(menu);
    if (!panel.isConnected) document.body.appendChild(panel);
    if (!soundPanel.isConnected) document.body.appendChild(soundPanel);
    if (!linePanel.isConnected) document.body.appendChild(linePanel);
    if (!vendorPanel.isConnected) document.body.appendChild(vendorPanel);
    if (!vendorEditor.isConnected) document.body.appendChild(vendorEditor);
      settle();
    }
  }, 3000);

  // ---------- 可见性 & 侧栏面板开关 ----------
  function whaleVisible() { return opts.whaleVisible !== false; }
  function applyWhaleVisibility() {
    if (!document.body) return;
    document.body.classList.toggle('ocw-whale-hidden', !whaleVisible());
  }
  function setWhaleVisible(v) {
    opts.whaleVisible = !!v;
    applyWhaleVisibility();
    saveOpts();
    var row = document.querySelector('[data-ocw-whale-row="1"]');
    if (row) syncWhaleRow(row);
  }
  function syncWhaleRow(row) {
    var on = whaleVisible();
    var box = row.querySelector('[role="checkbox"]');
    var item = row.querySelector('[data-settings-item]');
    var input = row.querySelector('input[type="checkbox"]');
    if (box) {
      box.setAttribute('aria-checked', on ? 'true' : 'false');
      if (on) box.setAttribute('data-checked', ''); else box.removeAttribute('data-checked');
      var icon = box.querySelector('span[data-checked], span[data-unchecked]');
      if (icon) icon.style.display = on ? '' : 'none';
    }
    if (item) item.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (input) input.checked = on;
  }
  function injectWhaleSidebarRow() {
    var dialogs = document.querySelectorAll('[role="dialog"]');
    var dlg = null;
    for (var i = 0; i < dialogs.length; i += 1) {
      if (String(dialogs[i].textContent || '').indexOf('侧栏面板') >= 0) { dlg = dialogs[i]; break; }
    }
    if (!dlg) return;
    var existing = dlg.querySelector('[data-ocw-whale-row="1"]');
    if (existing) { syncWhaleRow(existing); return; }
    var items = dlg.querySelectorAll('[data-settings-item]');
    if (!items.length) return;
    var last = items[items.length - 1];
    var wrap = last.closest('.relative.flex.items-center.gap-2');
    if (!wrap || !wrap.parentNode) return;
    var clone = wrap.cloneNode(true);
    clone.setAttribute('data-ocw-whale-row', '1');
    clone.removeAttribute('id');
    var drag = clone.querySelector('[aria-roledescription="sortable"]');
    if (drag) {
      drag.style.visibility = 'hidden';
      drag.style.pointerEvents = 'none';
      drag.removeAttribute('tabindex');
      drag.removeAttribute('aria-describedby');
      drag.removeAttribute('id');
    }
    var item = clone.querySelector('[data-settings-item]');
    if (item) { item.setAttribute('data-settings-item', 'ocw.whale.visible'); item.removeAttribute('id'); }
    var box = clone.querySelector('[role="checkbox"]');
    if (box) { box.setAttribute('aria-label', '小鲸鱼'); box.removeAttribute('id'); }
    var labelSpan = clone.querySelector('.typography-settings-field-label');
    if (labelSpan) labelSpan.textContent = '小鲸鱼';
    clone.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      setWhaleVisible(!whaleVisible());
    });
    clone.addEventListener('keydown', function (e) {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        setWhaleVisible(!whaleVisible());
      }
    });
    wrap.parentNode.appendChild(clone);
    syncWhaleRow(clone);
  }

  // ---------- 启动 ----------
  function boot() {
    if (isLocked()) { waitUnlocked(); return; }
    mount();
    applyWhaleVisibility();
    applyModelImage();
    if (isLocked()) { root.classList.add('ocw-locked'); waitUnlocked(); return; }
    var lastLocked = isLocked();
    var lockWatch = new MutationObserver(function () {
      var l = isLocked();
      if (l === lastLocked) return;
      lastLocked = l;
      if (!root) return;
      var hidden = sessionStorage.getItem('ocw.hidden') === '1';
      root.classList.toggle('ocw-locked', l);
      if (l || hidden) hideRoot(); else showRoot();
      if (!l && !hidden) { refreshAll(false); refreshVendors(false); }
    });
    lockWatch.observe(document.documentElement, { childList: true, subtree: true });
    loadServerConfig();
    if (sessionStorage.getItem('ocw.hidden') === '1') {
      root.style.display = 'none';
    }
    settle();
    resize();
    showRoot();
    // 宿主窗口是「先隐藏建窗、后 show」的，初次 settle 可能拿到 0 尺寸；多补几次
    [0, 60, 200, 600, 1500].forEach(function (ms) {
      setTimeout(function () { resize(); }, ms);
    });
    // 数据先就绪，泡泡由点击唤起（与上游一致，避免每次刷新都弹一次）
    refreshAll(false);
    setTimeout(function () { refreshTurn(false); }, 1200);
    setTimeout(function () { refreshPending(); }, 1800);
    setInterval(injectWhaleSidebarRow, 800);
    setTimeout(function () { refreshSessionTitle(true); }, 2200);
    setTimeout(function () { refreshVendors(false); }, 2600);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(measureBubbleCenter).catch(function () {});
    }
  }

  window.addEventListener('load', function () { setTimeout(measureBubbleCenter, 120); });

  // 网页端有 UI 密码时，未解锁前页面只显示「解锁 OpenChamber」。
  // 此时不挂载小鲸鱼、也不读 sidecar，避免未登录访客看到余额/用量。
  function isLocked() {
    if (!document.body) return false;
    var pw = document.querySelector('input[type="password"]');
    if (!pw) return false;
    var text = document.body.innerText || '';
    return /解锁 OpenChamber|Unlock OpenChamber/i.test(text);
  }
  function waitUnlocked() {
    var mo = new MutationObserver(function () {
      if (!isLocked()) { mo.disconnect(); boot(); }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }
  // 网页端是否已通过 OpenChamber 的 UI 密码：/api/settings 未登录时返回 401。
  // 桌面端（openchamber-ui://app）没有这一步，直接挂载。
  function checkWebAuth(cb) {
    if (!/^https?:$/.test(location.protocol)) { cb(true); return; }
    fetch('/api/settings', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { cb(r.status !== 401 && r.status !== 403); })
      .catch(function () { cb(false); });
  }
  function start() {
    if (!/^https?:$/.test(location.protocol)) { boot(); return; }
    setTimeout(function () {
      checkWebAuth(function (ok) {
        if (!ok) { pollAuth(); return; }
        // 服务端鉴权状态可能比页面晚就绪，隔 600ms 再确认一次
        setTimeout(function () {
          checkWebAuth(function (ok2) { if (ok2) boot(); else pollAuth(); });
        }, 600);
      });
    }, 2000);
  }
  function pollAuth() {
    var timer = setInterval(function () {
      checkWebAuth(function (ok) { if (ok) { clearInterval(timer); boot(); } });
    }, 2000);
  }
  var lastModelLabel = currentModelLabel();
  function watchModelSwitch() {
    var label = currentModelLabel();
    if (label === lastModelLabel) return;
    lastModelLabel = label;
    applyModelImage(true);
    D.turn = null;
    saveCache();
    if (bubbleOpen) { bubbleContent(); closeBubble(); }
    refreshTurn(false);
  }
  try {
    new MutationObserver(watchModelSwitch).observe(document.body, { childList: true, subtree: true });
  } catch (err) {}

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);

  // 对外暴露极小的调试接口（不提供写能力）
  window.__ocWhale = {
    refresh: function () { refreshAll(true); },
    state: function () { return { pos: pos, opts: opts, data: D }; },
    demoTurn: function () {
      showTurn({ id: 'demo', cost: 0.0138748, model: 'deepseek-flash', tokens: { input: 213, cacheRead: 92288, output: 1776, reasoning: 1178 } });
    },
    version: '1.6.21',
  };
})();
