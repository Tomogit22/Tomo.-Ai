'use strict';
(function () {
  const $ = id => document.getElementById(id);
  const esc = TomoMD.esc;
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  };

  const state = {
    user: null, chats: {}, cur: null, mode: 'chat', search: false, busy: false, ctrl: null,
    lang: LS.get('tomo_lang', 'uz'), theme: LS.get('tomo_theme', 'dark'), voice: LS.get('tomo_voice', 'nova'),
    attach: [], opts: { size: '1024x1024', wType: 0, wTone: 0, wLen: 1, wLang: 0, cLang: '' },
  };
  const t = k => (I18N[state.lang] && I18N[state.lang][k]) || I18N.uz[k] || k;
  const uid = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function toast(msg, bad) {
    const el = $('toast'); el.textContent = msg; el.className = 'toast' + (bad ? ' bad' : '');
    clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.add('hidden'), bad ? 5000 : 2200);
  }
  async function api(url, opts) {
    let r;
    try { r = await fetch(url, Object.assign({ credentials: 'same-origin' }, opts)); } catch (e) { throw new Error(t('netErr')); }
    if (r.status === 401 && !url.includes('/login') && !url.includes('/me')) { showLogin(); throw new Error('401'); }
    let data = null;
    const ct = r.headers.get('content-type') || '';
    if (ct.includes('json')) data = await r.json().catch(() => null);
    if (!r.ok) throw new Error((data && data.error) || ('Xato ' + r.status));
    return data;
  }
  const jpost = (url, body, method) => api(url, { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // ---------- Til va mavzu ----------
  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
    document.querySelector('meta[name=theme-color]').content = state.theme === 'dark' ? '#0b0820' : '#f3f1ff';
  }
  function applyLang() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
    $('uiLang').value = state.lang; $('loginLang').value = state.lang;
    $('searchBtn').title = t('searching');
    renderModeOpts(); updatePlaceholder(); renderChatList(); renderMessages();
  }
  function updatePlaceholder() {
    $('input').placeholder = t({ chat: 'phChat', image: 'phImage', writer: 'phWriter', coding: 'phCoding' }[state.mode]);
  }

  // ---------- Kirish ----------
  function showLogin() {
    $('app').classList.add('hidden'); $('login').classList.remove('hidden');
    state.user = null; $('codeInput').value = ''; setTimeout(() => $('codeInput').focus(), 50);
  }
  async function boot() {
    applyTheme();
    try {
      const me = await api('/api/me');
      state.user = me; await enterApp();
    } catch (e) { showLogin(); applyLang(); }
  }
  async function enterApp() {
    $('login').classList.add('hidden'); $('app').classList.remove('hidden');
    $('voiceSel').value = state.voice;
    const caps = (state.user && state.user.caps) || { search: true, image: true, voice: true };
    state.caps = caps;
    $('searchBtn').classList.toggle('cap-off', !caps.search);
    $('micBtn').classList.toggle('hidden', !caps.voice);
    $('voiceBtn').classList.toggle('hidden', !caps.voice);
    document.querySelector('[data-mode=image]').classList.toggle('hidden', !caps.image);
    document.querySelector('.voice-pick').classList.toggle('hidden', !caps.voice);
    await loadChats();
    state.cur = null; state.mode = 'chat';
    setMode('chat'); applyLang();
  }
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('loginBtn'); btn.disabled = true; $('loginErr').textContent = '';
    try {
      const me = await jpost('/api/login', { code: $('codeInput').value });
      state.user = me;
      const m = await api('/api/me'); state.user = m;
      await enterApp();
    } catch (err) { $('loginErr').textContent = err.message === 'Kod noto\'g\'ri.' ? t('wrongCode') : err.message; }
    btn.disabled = false;
  });
  $('togglePw').addEventListener('click', () => { const i = $('codeInput'); i.type = i.type === 'password' ? 'text' : 'password'; });
  $('logoutBtn').addEventListener('click', async () => { try { await jpost('/api/logout', {}); } catch (e) {} location.reload(); });
  $('loginLang').addEventListener('change', e => { state.lang = e.target.value; LS.set('tomo_lang', state.lang); applyLang(); });
  $('uiLang').addEventListener('change', e => { state.lang = e.target.value; LS.set('tomo_lang', state.lang); applyLang(); });
  $('themeBtn').addEventListener('click', () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; LS.set('tomo_theme', state.theme); applyTheme(); });
  $('voiceSel').addEventListener('change', e => { state.voice = e.target.value; LS.set('tomo_voice', state.voice); });

  // ---------- Chat tarixi (server + brauzer nusxasi) ----------
  const lsKey = () => 'tomo_chats_' + (state.user ? state.user.name : '');
  function stripForSave(c) {
    return Object.assign({}, c, { messages: c.messages.filter(m => !m.pending && !m.error).map(m => {
      const o = { role: m.role, content: m.content };
      if (m.kind) o.kind = m.kind; if (m.image) o.image = m.image; if (m.files) o.files = m.files; if (m.sources) o.sources = m.sources;
      return o;
    }) });
  }
  async function loadChats() {
    let server = [];
    try { server = await api('/api/chats'); } catch (e) {}
    let local = {};
    try { local = JSON.parse(LS.get(lsKey(), '{}')); } catch (e) {}
    const merged = {};
    server.forEach(c => { merged[c.id] = c; });
    for (const id in local) {
      if (!merged[id] || (local[id].updatedAt || 0) > (merged[id].updatedAt || 0)) {
        merged[id] = local[id];
        jpost('/api/chats/' + id, stripForSave(local[id]), 'PUT').catch(() => {});
      }
    }
    state.chats = merged;
    persistLocal();
  }
  function persistLocal() {
    const o = {}; for (const id in state.chats) o[id] = stripForSave(state.chats[id]);
    LS.set(lsKey(), JSON.stringify(o));
  }
  const saveTimers = {};
  function saveChat(chat, now) {
    chat.updatedAt = Date.now(); persistLocal(); renderChatList();
    clearTimeout(saveTimers[chat.id]);
    const go = () => jpost('/api/chats/' + chat.id, stripForSave(chat), 'PUT').catch(() => {});
    if (now) go(); else saveTimers[chat.id] = setTimeout(go, 800);
  }
  function ensureChat() {
    if (state.cur && state.chats[state.cur]) return state.chats[state.cur];
    const c = { id: uid(), title: t('newTitle'), mode: state.mode, updatedAt: Date.now(), messages: [] };
    state.chats[c.id] = c; state.cur = c.id; return c;
  }
  const curChat = () => state.cur && state.chats[state.cur];

  function renderChatList() {
    const list = Object.values(state.chats).filter(c => c.messages.length).sort((a, b) => b.updatedAt - a.updatedAt);
    $('chatList').innerHTML = list.map(c =>
      `<div class="chat-item${c.id === state.cur ? ' active' : ''}" data-id="${esc(c.id)}"><span class="t">${esc(c.title)}</span><button class="del" data-del="${esc(c.id)}" aria-label="Delete">🗑</button></div>`).join('');
  }
  $('chatList').addEventListener('click', e => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      if (!confirm(t('deleteAsk'))) return;
      const id = del.dataset.del; delete state.chats[id];
      jpost('/api/chats/' + id, {}, 'DELETE').catch(() => {});
      if (state.cur === id) state.cur = null;
      persistLocal(); renderChatList(); renderMessages(); return;
    }
    const it = e.target.closest('.chat-item');
    if (it) { openChat(it.dataset.id); }
  });
  function openChat(id) {
    if (state.busy) abortGen();
    state.cur = id; closeSide(); renderChatList(); renderMessages(true);
  }
  $('newChat').addEventListener('click', () => { if (state.busy) abortGen(); state.cur = null; state.attach = []; renderAttach(); closeSide(); renderChatList(); renderMessages(); $('input').focus(); });

  // ---------- Menyu (telefon) ----------
  function closeSide() { $('sidebar').classList.remove('open'); $('scrim').classList.add('hidden'); }
  $('openSide').addEventListener('click', () => { $('sidebar').classList.add('open'); $('scrim').classList.remove('hidden'); });
  $('closeSide').addEventListener('click', closeSide); $('scrim').addEventListener('click', closeSide);

  // ---------- Rejimlar ----------
  function setMode(m) {
    state.mode = m;
    document.querySelectorAll('#modeTabs .tab').forEach(b => b.classList.toggle('active', b.dataset.mode === m));
    $('searchBtn').classList.toggle('hidden', m === 'image' || (state.caps && !state.caps.search));
    $('attachBtn').classList.toggle('hidden', m === 'image');
    updatePlaceholder(); renderModeOpts();
    if (!curChat() || !curChat().messages.length) renderMessages();
  }
  $('modeTabs').addEventListener('click', e => { const b = e.target.closest('.tab'); if (b) setMode(b.dataset.mode); });
  $('searchBtn').addEventListener('click', () => { state.search = !state.search; $('searchBtn').classList.toggle('on', state.search); });

  function sel(id, label, options, val) {
    return `<select data-opt="${id}" aria-label="${esc(label)}">` + options.map((o, i) => `<option value="${esc(String(o[0]))}"${String(o[0]) === String(val) ? ' selected' : ''}>${esc(o[1])}</option>`).join('') + '</select>';
  }
  function renderModeOpts() {
    const o = state.opts, el = $('modeOpts'); let h = '';
    if (state.mode === 'image') h = sel('size', t('sizeLbl'), [['1024x1024', '▫ ' + t('sq')], ['1024x1536', '▯ ' + t('sp')], ['1536x1024', '▭ ' + t('sl')]], o.size);
    else if (state.mode === 'writer') {
      const L = (key, arr) => arr.map((x, i) => [i, x]);
      h = sel('wType', t('wType'), L('', t('wTypes')), o.wType) + sel('wTone', t('wTone'), L('', t('wTones')), o.wTone) + sel('wLen', t('wLen'), L('', t('wLens')), o.wLen) + sel('wLang', t('wLang'), L('', t('wLangs')), o.wLang);
    } else if (state.mode === 'coding') {
      h = sel('cLang', t('cLang'), [['', t('cAuto')]].concat(['JavaScript', 'Python', 'HTML/CSS', 'TypeScript', 'Java', 'Kotlin', 'C++', 'C#', 'PHP', 'SQL', 'Go', 'Bash'].map(x => [x, x])), o.cLang);
    }
    el.innerHTML = h;
  }
  $('modeOpts').addEventListener('change', e => { const k = e.target.dataset.opt; if (k) state.opts[k] = /^(size|cLang)$/.test(k) ? e.target.value : +e.target.value; });

  // ---------- Xabarlarni chizish ----------
  const msgsEl = $('messages');
  function nearBottom() { return msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 140; }
  function scrollDown(force) { if (force || nearBottom()) msgsEl.scrollTop = msgsEl.scrollHeight; }
  msgsEl.addEventListener('scroll', () => $('toBottom').classList.toggle('hidden', nearBottom()));
  $('toBottom').addEventListener('click', () => { msgsEl.scrollTop = msgsEl.scrollHeight; });

  function welcomeHTML() {
    const cards = (t('ex')[state.mode] || I18N.uz.ex[state.mode]);
    return `<div class="welcome"><img src="/favicon.svg" alt=""><h2 class="grad">${esc(t('welcome'))}</h2><p class="muted">${esc(t('welcomeSub'))}</p>` +
      `<div class="cards">${cards.map((c, i) => `<button class="card" data-ex="${i}"><b>${esc(c[0])}</b><span>${esc(c[1].length > 70 ? c[1].slice(0, 68) + '…' : c[1])}</span></button>`).join('')}</div></div>`;
  }
  function msgHTML(m, i, last) {
    const isUser = m.role === 'user';
    let body = '';
    if (isUser) {
      const chips = (m.files || []).map(f => `<span class="chip">📎 ${esc(f)}</span>`).join('');
      body = (chips ? `<div class="chips">${chips}</div>` : '') + esc(m.content);
    } else if (m.kind === 'image') {
      if (m.pending) body = `<div class="img-wait">${esc(t('imgMaking'))}</div>`;
      else if (m.error) body = `<p class="errmsg">⚠️ ${esc(m.error)}</p>`;
      else body = `<img class="gen-img" src="${esc(m.image)}" alt="${esc(m.content.slice(0, 100))}"><div class="actions"><a class="btn ghost small" href="${esc(m.image)}" download="tomo-ai.png">⬇ ${esc(t('download'))}</a></div>`;
    } else if (m.pending && !m.content) {
      body = '<div class="dots"><i></i><i></i><i></i></div>';
    } else {
      body = `<div class="md">${TomoMD.render(m.content, t('copy'))}</div>`;
      if (m.error) body += `<p class="errmsg">⚠️ ${esc(m.error)}</p>`;
      if (m.sources && m.sources.length) body += `<div class="sources">${m.sources.map(s => { let u = s.url; if (!/^https?:\/\//.test(u)) return ''; return `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="${esc(s.title)}">🔗 ${esc(s.title)}</a>`; }).join('')}</div>`;
    }
    let acts = '';
    if (!isUser && !m.pending && last) {
      acts = `<div class="actions">` + (m.kind === 'image' ? '' : `<button data-act="copy" data-i="${i}">⧉ ${esc(t('copy'))}</button><button data-act="speak" data-i="${i}">🔊 ${esc(t('speak'))}</button>`) + `<button data-act="regen" data-i="${i}">↻ ${esc(t('regen'))}</button></div>`;
    } else if (!isUser && !m.pending && m.kind !== 'image') {
      acts = `<div class="actions"><button data-act="copy" data-i="${i}">⧉ ${esc(t('copy'))}</button><button data-act="speak" data-i="${i}">🔊 ${esc(t('speak'))}</button></div>`;
    }
    return `<div class="msg ${m.role}" data-i="${i}"><div class="ava">${isUser ? '🙂' : '<img src="/favicon.svg" alt="">'}</div><div class="bubble">${body}${acts}</div></div>`;
  }
  function renderMessages(force) {
    const c = curChat();
    if (!c || !c.messages.length) { msgsEl.innerHTML = `<div class="inner">${welcomeHTML()}</div>`; return; }
    msgsEl.innerHTML = `<div class="inner">${c.messages.map((m, i) => msgHTML(m, i, i === c.messages.length - 1)).join('')}</div>`;
    scrollDown(force !== false);
  }
  // Oqim paytida faqat oxirgi xabarni yangilaymiz
  let raf = 0;
  function updateLast() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const c = curChat(); if (!c) return;
      const i = c.messages.length - 1, m = c.messages[i];
      const el = msgsEl.querySelector(`.msg[data-i="${i}"]`);
      if (!el) { renderMessages(); return; }
      const stick = nearBottom();
      el.outerHTML = msgHTML(m, i, true);
      if (stick) scrollDown(true);
    });
  }
  msgsEl.addEventListener('click', e => {
    const ex = e.target.closest('[data-ex]');
    if (ex) { const txt = (t('ex')[state.mode])[+ex.dataset.ex][1]; $('input').value = txt; autosize(); $('input').focus(); if (!/[:]\s?$/.test(txt)) submit(); return; }
    const cc = e.target.closest('[data-copy-code]');
    if (cc) { copyText(cc.closest('.codeblock').querySelector('pre').textContent); return; }
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const c = curChat(), m = c && c.messages[+a.dataset.i];
    if (!m) return;
    if (a.dataset.act === 'copy') copyText(m.content);
    else if (a.dataset.act === 'speak') { if (window.Tomo && Tomo.speak) Tomo.speak(m.content).catch(err => toast(err.message, true)); }
    else if (a.dataset.act === 'regen') regenerate();
  });
  async function copyText(s) {
    try { await navigator.clipboard.writeText(s); }
    catch (e) { const ta = document.createElement('textarea'); ta.value = s; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (x) {} ta.remove(); }
    toast(t('copied'));
  }

  // ---------- Fayllar ----------
  function renderAttach() {
    $('attachBar').innerHTML = state.attach.map((a, i) => `<div class="att"><span>${a.type === 'image' ? '🖼' : a.type === 'pdf' ? '📄' : '📝'} ${esc(a.name)}</span><button data-rm="${i}" aria-label="Remove">✕</button></div>`).join('');
  }
  $('attachBar').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { state.attach.splice(+b.dataset.rm, 1); renderAttach(); } });
  $('attachBtn').addEventListener('click', () => $('fileInput').click());
  const readAs = (f, how) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r[how](f); });
  function shrinkImage(dataUrl) {
    return new Promise(res => {
      const img = new Image();
      img.onload = () => {
        const max = 1600, k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => res(dataUrl); img.src = dataUrl;
    });
  }
  $('fileInput').addEventListener('change', async e => {
    for (const f of Array.from(e.target.files)) {
      if (state.attach.length >= 4) break;
      if (f.size > 10 * 1024 * 1024) { toast(t('fileBig'), true); continue; }
      try {
        if (f.type.startsWith('image/')) state.attach.push({ type: 'image', name: f.name, data: await shrinkImage(await readAs(f, 'readAsDataURL')) });
        else if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) state.attach.push({ type: 'pdf', name: f.name, data: await readAs(f, 'readAsDataURL') });
        else state.attach.push({ type: 'text', name: f.name, data: await readAs(f, 'readAsText') });
      } catch (err) { toast(err.message, true); }
    }
    e.target.value = ''; renderAttach();
  });

  // ---------- Yuborish ----------
  const input = $('input');
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 180) + 'px'; }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer:coarse)').matches) { e.preventDefault(); submit(); }
  });
  $('sendBtn').addEventListener('click', () => { if (state.busy) abortGen(); else submit(); });
  function setBusy(b) { state.busy = b; const s = $('sendBtn'); s.textContent = b ? '■' : '➤'; s.classList.toggle('stop', b); s.setAttribute('aria-label', b ? t('stop') : 'Send'); }
  function abortGen() { if (state.ctrl) state.ctrl.abort(); }

  function composeUserText(raw) {
    const o = state.opts;
    if (state.mode === 'writer') {
      const T = t('wTypes'), N = t('wTones'), Ln = t('wLens'), G = I18N.uz.wLangs;
      return `[${t('wType')}: ${T[o.wType]}; ${t('wTone')}: ${N[o.wTone]}; ${t('wLen')}: ${Ln[o.wLen]}; ${t('wLang')}: ${G[o.wLang]}]\n${raw}`;
    }
    if (state.mode === 'coding' && o.cLang) return `[${t('cLang')}: ${o.cLang}]\n${raw}`;
    return raw;
  }
  function submit() {
    if (state.busy) return;
    const raw = input.value.trim();
    if (!raw && !state.attach.length) return;
    const c = ensureChat();
    const um = { role: 'user', content: state.mode === 'image' ? raw : composeUserText(raw || '(fayl)'), mode: state.mode, search: state.search };
    if (state.attach.length && state.mode !== 'image') { um.files = state.attach.map(a => a.name); um.att = state.attach; }
    c.messages.push(um);
    if (c.messages.length === 1) c.title = (raw || um.files[0]).slice(0, 40);
    input.value = ''; autosize(); state.attach = []; renderAttach();
    renderChatList(); renderMessages(true);
    runAssistant().catch(() => {});
  }

  function buildPayloadMessages(c) {
    const out = [];
    let attBudget = 2;
    for (let i = c.messages.length - 1; i >= 0; i--) {
      const m = c.messages[i];
      if (m.pending || m.error) continue;
      const o = { role: m.role, content: m.content };
      if (m.role === 'user' && m.att && attBudget > 0) { o.attachments = m.att; attBudget--; }
      out.unshift(o);
    }
    return out;
  }

  /** Oxirgi foydalanuvchi xabariga javob yaratadi. Ovozli rejimda matnni qaytaradi. */
  async function runAssistant(opts) {
    opts = opts || {};
    const c = curChat(); if (!c) return '';
    const last = c.messages[c.messages.length - 1];
    const mode = (last && last.mode) || state.mode;
    if (mode === 'image') return runImage(c, last);
    const am = { role: 'assistant', content: '', pending: true };
    c.messages.push(am); renderMessages(true);
    setBusy(true);
    const ctrl = state.ctrl = new AbortController();
    try {
      const r = await fetch('/api/chat', {
        method: 'POST', credentials: 'same-origin', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, search: !!last.search, voice: !!opts.voice, messages: buildPayloadMessages(c) }),
      });
      if (!r.ok) {
        if (r.status === 401) { showLogin(); throw new Error('401'); }
        const j = await r.json().catch(() => ({})); throw new Error(j.error || ('Xato ' + r.status));
      }
      const reader = r.body.getReader(), dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx); buf = buf.slice(idx + 2);
          const line = block.split('\n').find(l => l.startsWith('data:')); if (!line) continue;
          let ev; try { ev = JSON.parse(line.slice(5)); } catch (e) { continue; }
          if (ev.t === 'delta') { am.content += ev.text; updateLast(); }
          else if (ev.t === 'sources') { am.sources = ev.sources; updateLast(); }
          else if (ev.t === 'error') { am.error = ev.message; }
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError' && e.message !== '401') am.error = e.message || t('netErr');
    }
    am.pending = false;
    if (!am.content && !am.error) c.messages.pop();
    setBusy(false); state.ctrl = null;
    renderMessages(); saveChat(c, true);
    return am.content || '';
  }

  async function runImage(c, um) {
    const prompt = um.content;
    const am = { role: 'assistant', kind: 'image', content: '[Rasm] ' + prompt, pending: true };
    c.messages.push(am); renderMessages(true); setBusy(true);
    try {
      const j = await jpost('/api/image', { prompt, size: state.opts.size });
      am.image = j.url;
    } catch (e) { if (e.message !== '401') am.error = e.message; }
    am.pending = false; setBusy(false);
    renderMessages(); saveChat(c, true); return '';
  }

  function regenerate() {
    if (state.busy) return;
    const c = curChat(); if (!c) return;
    while (c.messages.length && c.messages[c.messages.length - 1].role === 'assistant') c.messages.pop();
    if (!c.messages.length) return;
    renderMessages(true); runAssistant().catch(() => {});
  }

  /** voice.js uchun: matnni joriy chatga yuborib, javobni qaytaradi */
  async function ask(text, opts) {
    const c = ensureChat();
    if (state.mode === 'image') setMode('chat');
    c.messages.push({ role: 'user', content: text, mode: 'chat', search: false });
    if (c.messages.length === 1) c.title = text.slice(0, 40);
    renderChatList(); renderMessages(true);
    return runAssistant(opts);
  }

  window.Tomo = { $, t, toast, api, state, ask, input, autosize, abortGen, setMode, getLang: () => state.lang };
  applyLang();
  boot();
})();
