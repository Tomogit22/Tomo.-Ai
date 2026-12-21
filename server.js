'use strict';
/**
 * TOMO AI - server
 * Barcha maxfiy kalitlar faqat shu yerda (muhit o'zgaruvchilarida) saqlanadi.
 */
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ---------- Sozlamalar ----------
const PORT = process.env.PORT || 3000;
const OPENAI_KEY = process.env.OPENAI_API_KEY || '';
// Bepul chat rejimi: OpenAI'ga mos boshqa xizmat (masalan Google Gemini). Faqat chat uchun.
const CHAT_KEY = process.env.CHAT_API_KEY || process.env.GEMINI_API_KEY || '';
const CHAT_BASE = (process.env.CHAT_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, '');
const CHAT_MODEL = process.env.CHAT_MODEL || 'gemini-flash-latest';
const CHAT_READY = !!CHAT_KEY || !!OPENAI_KEY;
const BASE = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const IMAGE_MODEL = process.env.IMAGE_MODEL || 'gpt-image-1';
const STT_MODEL = process.env.STT_MODEL || 'gpt-4o-mini-transcribe';
const TTS_MODEL = process.env.TTS_MODEL || 'gpt-4o-mini-tts';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.RENDER;

let SECRET = process.env.SESSION_SECRET || '';
if (!SECRET) {
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[!] SESSION_SECRET berilmagan: server qayta ishga tushganda hamma qayta kiradi.');
}

// Maxfiy kodlar: "kod1:Ali,kod2:Vali" yoki bitta "kod"
const USERS = [];
(process.env.ACCESS_CODES || process.env.ACCESS_CODE || '')
  .split(',').map(s => s.trim()).filter(Boolean).forEach((entry, i) => {
    const idx = entry.lastIndexOf(':');
    const code = idx > 0 ? entry.slice(0, idx) : entry;
    const name = idx > 0 ? entry.slice(idx + 1) : (i === 0 ? 'Egasi' : 'Foydalanuvchi ' + (i + 1));
    USERS.push({
      name: name.slice(0, 30),
      id: crypto.createHash('sha256').update('tomo:' + code).digest('hex').slice(0, 20),
      hash: crypto.createHash('sha256').update(code).digest(),
    });
  });
if (!USERS.length) console.warn('[!] ACCESS_CODE berilmagan: hech kim kira olmaydi.');
if (!OPENAI_KEY && !CHAT_KEY) console.warn('[!] Na OPENAI_API_KEY, na CHAT_API_KEY berilgan: AI ishlamaydi.');

fs.mkdirSync(path.join(DATA_DIR, 'chats'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'images'), { recursive: true });

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// ---------- Xavfsizlik sarlavhalari ----------
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; " +
    "media-src 'self' blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});

// Boshqa saytdan keladigan o'zgartiruvchi so'rovlarni to'xtatish (CSRF)
app.use((req, res, next) => {
  if (['POST', 'PUT', 'DELETE'].includes(req.method)) {
    const origin = req.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Taqiqlangan so\'rov.' });
      } catch (e) { return res.status(403).json({ error: 'Taqiqlangan so\'rov.' }); }
    }
  }
  next();
});

// ---------- Yordamchilar ----------
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return body + '.' + mac;
}
function verify(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const good = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(good);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch (e) { return null; }
}
function setSession(req, res, user) {
  const maxAge = 30 * 24 * 3600;
  const token = sign({ u: user.id, exp: Date.now() + maxAge * 1000 });
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie',
    `tomo_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}
function auth(req, res, next) {
  const p = verify(parseCookies(req).tomo_session);
  const user = p && USERS.find(u => u.id === p.u);
  if (!user) return res.status(401).json({ error: 'Avval tizimga kiring.' });
  req.user = user;
  next();
}

// Oddiy tezlik cheklovi (xotirada)
const buckets = new Map();
function limiter(name, max, windowMs, byUser) {
  return (req, res, next) => {
    const key = name + ':' + (byUser && req.user ? req.user.id : req.ip);
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || b.reset < now) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
    b.n++;
    if (b.n > max) {
      res.setHeader('Retry-After', Math.ceil((b.reset - now) / 1000));
      return res.status(429).json({ error: 'Juda ko\'p so\'rov. Biroz kutib, qayta urinib ko\'ring.' });
    }
    next();
  };
}
setInterval(() => { const n = Date.now(); for (const [k, v] of buckets) if (v.reset < n) buckets.delete(k); }, 60000).unref();

function friendlyError(status, text) {
  let msg = '';
  try { const j = JSON.parse(text); msg = (j.error && j.error.message) || ''; } catch (e) { msg = (text || '').slice(0, 200); }
  const low = msg.toLowerCase();
  if (status === 401) return 'OpenAI API kaliti noto\'g\'ri yoki o\'chirilgan. Render\'da OPENAI_API_KEY ni tekshiring.';
  if (status === 429 && (low.includes('quota') || low.includes('billing')))
    return 'OpenAI hisobingizda mablag\' yo\'q. platform.openai.com da Billing bo\'limidan hisobni to\'ldiring.';
  if (status === 429) return 'OpenAI so\'rovlar limitiga yetdi. Bir oz kutib qayta urinib ko\'ring.';
  if (low.includes('must be verified')) return 'Bu rasm modeli uchun OpenAI tashkilot tasdiqlashi (Organization Verification) kerak. Yoki Render\'da IMAGE_MODEL=dall-e-3 qilib qo\'ying.';
  if (status === 404 || low.includes('does not exist') || low.includes('model'))
    return 'Model topilmadi yoki ruxsat yo\'q: ' + msg.slice(0, 160);
  if (low.includes('content_policy') || low.includes('safety')) return 'So\'rov OpenAI xavfsizlik qoidalariga to\'g\'ri kelmadi. Boshqacha yozib ko\'ring.';
  return 'OpenAI xatosi (' + status + '): ' + msg.slice(0, 200);
}
function needKey(res) {
  if (!OPENAI_KEY) { res.status(503).json({ error: 'Serverda OPENAI_API_KEY sozlanmagan.' }); return false; }
  return true;
}

// ---------- Kirish ----------
app.use(express.json({ limit: '30mb' }));

app.get('/api/health', (req, res) => res.json({ ok: true, ai: CHAT_READY }));

app.post('/api/login', limiter('login', 10, 15 * 60 * 1000), (req, res) => {
  const code = req.body && typeof req.body.code === 'string' ? req.body.code.trim() : '';
  if (!USERS.length) return res.status(503).json({ error: 'Server sozlanmagan: ACCESS_CODE kiritilmagan.' });
  const h = crypto.createHash('sha256').update(code).digest();
  let found = null;
  for (const u of USERS) if (crypto.timingSafeEqual(h, u.hash)) found = u;
  if (!found || !code) return res.status(401).json({ error: 'Kod noto\'g\'ri.' });
  setSession(req, res, found);
  res.json({ ok: true, name: found.name });
});
app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'tomo_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/me', (req, res) => {
  const p = verify(parseCookies(req).tomo_session);
  const user = p && USERS.find(u => u.id === p.u);
  if (!user) return res.status(401).json({ error: 'Kirish kerak.' });
  res.json({ name: user.name, ai: CHAT_READY, caps: { chat: CHAT_READY, search: !!OPENAI_KEY && !CHAT_KEY, image: !!OPENAI_KEY, voice: !!OPENAI_KEY }, models: { chat: CHAT_KEY ? CHAT_MODEL : MODEL, image: IMAGE_MODEL } });
});

// ---------- Chat tarixi ----------
const ID_RE = /^[a-zA-Z0-9_-]{6,60}$/;
const chatFile = u => path.join(DATA_DIR, 'chats', u.id + '.json');
function readChats(u) {
  try { return JSON.parse(fs.readFileSync(chatFile(u), 'utf8')); } catch (e) { return {}; }
}
function writeChats(u, obj) {
  const f = chatFile(u), tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, f);
}
app.get('/api/chats', auth, (req, res) => {
  const all = readChats(req.user);
  res.json(Object.values(all).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
});
app.put('/api/chats/:id', auth, limiter('chatsave', 120, 60000, true), (req, res) => {
  const id = req.params.id, chat = req.body;
  if (!ID_RE.test(id) || !chat || chat.id !== id || !Array.isArray(chat.messages)) return res.status(400).json({ error: 'Noto\'g\'ri chat.' });
  const all = readChats(req.user);
  if (!all[id] && Object.keys(all).length >= 300) return res.status(400).json({ error: 'Chatlar soni limitga yetdi.' });
  const clean = {
    id, title: String(chat.title || 'Yangi chat').slice(0, 80), mode: String(chat.mode || 'chat').slice(0, 10),
    updatedAt: Number(chat.updatedAt) || Date.now(),
    messages: chat.messages.slice(-200).map(m => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || '').slice(0, 60000),
      kind: m.kind === 'image' ? 'image' : undefined,
      image: typeof m.image === 'string' && m.image.startsWith('/api/images/') ? m.image : undefined,
      files: Array.isArray(m.files) ? m.files.slice(0, 5).map(f => String(f).slice(0, 80)) : undefined,
      sources: Array.isArray(m.sources) ? m.sources.slice(0, 10).map(s => ({ url: String(s.url || '').slice(0, 500), title: String(s.title || '').slice(0, 200) })) : undefined,
    })),
  };
  if (JSON.stringify(clean).length > 2000000) return res.status(413).json({ error: 'Chat juda katta.' });
  all[id] = clean;
  writeChats(req.user, all);
  res.json({ ok: true });
});
app.delete('/api/chats/:id', auth, (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ error: 'Noto\'g\'ri id.' });
  const all = readChats(req.user);
  delete all[req.params.id];
  writeChats(req.user, all);
  res.json({ ok: true });
});

// ---------- AI: chat (oqim bilan) ----------
const PROMPTS = {
  chat: 'Sen TOMO AI san — "Your World of Intelligence" shiorli aqlli yordamchi. Foydalanuvchi qaysi tilda yozsa, shu tilda javob ber; til aniq bo\'lmasa o\'zbek tilida (lotin yozuvi) javob ber. Aniq, foydali va do\'stona bo\'l. Kerak bo\'lsa Markdown ishlat.',
  writer: 'Sen TOMO AI Writer — professional kopirayter va muharrirsan. Foydalanuvchi so\'ragan matnni to\'liq, tayyor holda yoz: qiziqarli sarlavha, aniq tuzilma, tabiiy til. Foydalanuvchi tilida (aniq bo\'lmasa o\'zbek tilida) yoz. Ortiqcha tushuntirish qo\'shma; faqat matnning o\'zini ber.',
  coding: 'Sen TOMO AI Coding — tajribali senior dasturchisan. To\'liq, ishlaydigan kodni Markdown kod bloklarida (til nomi bilan) ber. Qisqa va oddiy tilda tushuntir (foydalanuvchi tilida, aniq bo\'lmasa o\'zbek tilida). Xavfsizlik va xatolarni hisobga ol. Kodni qisqartirib "..." qoldirma.',
};
const clip = (s, n) => String(s || '').slice(0, n);

function buildInput(messages) {
  const msgs = messages.slice(-30);
  return msgs.map(m => {
    if (m.role === 'assistant') return { role: 'assistant', content: clip(m.content, 30000) || '...' };
    const parts = [];
    let text = clip(m.content, 30000);
    for (const a of (Array.isArray(m.attachments) ? m.attachments.slice(0, 4) : [])) {
      if (a.type === 'text') text += `\n\n[Fayl: ${clip(a.name, 80)}]\n${clip(a.data, 120000)}`;
    }
    parts.push({ type: 'input_text', text: text || '(bo\'sh)' });
    for (const a of (Array.isArray(m.attachments) ? m.attachments.slice(0, 4) : [])) {
      if (a.type === 'image' && /^data:image\/(png|jpe?g|webp|gif);base64,/.test(a.data || ''))
        parts.push({ type: 'input_image', image_url: a.data });
      else if (a.type === 'pdf' && /^data:application\/pdf;base64,/.test(a.data || ''))
        parts.push({ type: 'input_file', filename: clip(a.name || 'fayl.pdf', 80), file_data: a.data });
    }
    return { role: 'user', content: parts };
  });
}

function buildCompatMessages(messages, system) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages.slice(-30)) {
    if (m.role === 'assistant') { out.push({ role: 'assistant', content: clip(m.content, 30000) || '...' }); continue; }
    let text = clip(m.content, 30000);
    const parts = [];
    for (const a of (Array.isArray(m.attachments) ? m.attachments.slice(0, 4) : [])) {
      if (a.type === 'text') text += `\n\n[Fayl: ${clip(a.name, 80)}]\n${clip(a.data, 120000)}`;
      else if (a.type === 'pdf') text += `\n\n[PDF fayl "${clip(a.name, 80)}" biriktirilgan, lekin bu rejimda PDF o'qilmaydi. Foydalanuvchiga matnni nusxalab yuborishni ayt.]`;
    }
    parts.push({ type: 'text', text: text || "(bo'sh)" });
    for (const a of (Array.isArray(m.attachments) ? m.attachments.slice(0, 4) : [])) {
      if (a.type === 'image' && /^data:image\/(png|jpe?g|webp|gif);base64,/.test(a.data || '')) parts.push({ type: 'image_url', image_url: { url: a.data } });
    }
    out.push({ role: 'user', content: parts.length > 1 ? parts : text || "(bo'sh)" });
  }
  return out;
}

async function compatChat(req, res, mode, voice) {
  let sys = PROMPTS[mode];
  if (voice) sys += ' Bu ovozli suhbat: javobni qisqa yoz.';
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  let started = false;
  const send = o => res.write('data: ' + JSON.stringify(o) + '\n\n');
  try {
    const r = await fetch(CHAT_BASE + '/chat/completions', {
      method: 'POST', signal: ac.signal,
      headers: { Authorization: 'Bearer ' + CHAT_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: CHAT_MODEL, messages: buildCompatMessages(req.body.messages, sys), stream: true }),
    });
    if (!r.ok) {
      const txt = await r.text();
      let msg = friendlyError(r.status, txt);
      if (r.status === 429) msg = 'Bepul limit tugadi yoki juda tez yozdingiz. Bir ozdan keyin qayta urinib ko\'ring.';
      else if (r.status === 400 || r.status === 403) msg = 'Chat kaliti yoki model nomi noto\'g\'ri (CHAT_API_KEY, CHAT_MODEL). ' + clip(txt, 160);
      return res.status(502).json({ error: msg });
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    started = true;
    const dec = new TextDecoder(); let buf = '';
    const handle = line => {
      if (!line.startsWith('data:')) return;
      const d = line.slice(5).trim();
      if (!d || d === '[DONE]') return;
      try { const j = JSON.parse(d); const t = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content; if (t) send({ t: 'delta', text: t }); } catch (e) {}
    };
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
    }
    if (buf) handle(buf);
    send({ t: 'done' }); res.end();
  } catch (e) {
    if (ac.signal.aborted) return;
    if (!started) return res.status(502).json({ error: 'Chat xizmati bilan ulanib bo\'lmadi.' });
    send({ t: 'error', message: 'Ulanish uzildi.' }); res.end();
  }
}

app.post('/api/chat', auth, limiter('chat', 40, 60000, true), async (req, res) => {
  const b = req.body || {};
  if (CHAT_KEY) {
    if (!Array.isArray(b.messages) || !b.messages.length) return res.status(400).json({ error: 'Xabar yo\'q.' });
    return compatChat(req, res, PROMPTS[b.mode] ? b.mode : 'chat', !!b.voice);
  }
  if (!needKey(res)) return;
  if (!Array.isArray(b.messages) || !b.messages.length) return res.status(400).json({ error: 'Xabar yo\'q.' });
  const mode = PROMPTS[b.mode] ? b.mode : 'chat';
  let instructions = PROMPTS[mode];
  if (b.voice) instructions += ' Bu ovozli suhbat: javobni qisqa (2-4 gap), og\'zaki nutq kabi yoz, Markdown va kod ishlatma.';
  const payload = { model: MODEL, instructions, input: buildInput(b.messages), stream: true, store: false };
  if (b.search) payload.tools = [{ type: 'web_search' }];

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  let started = false;
  const send = o => res.write('data: ' + JSON.stringify(o) + '\n\n');
  const startSSE = () => {
    if (started) return; started = true;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  };
  try {
    const r = await fetch(BASE + '/responses', {
      method: 'POST', signal: ac.signal,
      headers: { Authorization: 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!r.ok) return res.status(502).json({ error: friendlyError(r.status, await r.text()) });
    startSSE();
    const dec = new TextDecoder();
    let buf = '';
    const handle = line => {
      if (!line.startsWith('data:')) return;
      const d = line.slice(5).trim();
      if (!d || d === '[DONE]') return;
      let ev; try { ev = JSON.parse(d); } catch (e) { return; }
      if (ev.type === 'response.output_text.delta' && ev.delta) send({ t: 'delta', text: ev.delta });
      else if (ev.type === 'response.completed' && ev.response) {
        const seen = new Set(), sources = [];
        for (const it of ev.response.output || []) {
          if (it.type !== 'message') continue;
          for (const c of it.content || []) for (const an of c.annotations || []) {
            if (an.type === 'url_citation' && an.url && !seen.has(an.url)) { seen.add(an.url); sources.push({ url: an.url, title: an.title || an.url }); }
          }
        }
        if (sources.length) send({ t: 'sources', sources: sources.slice(0, 8) });
      } else if (ev.type === 'response.failed' || ev.type === 'error') {
        const m = (ev.response && ev.response.error && ev.response.error.message) || ev.message || 'noma\'lum xato';
        send({ t: 'error', message: friendlyError(500, JSON.stringify({ error: { message: m } })) });
      }
    };
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
    }
    if (buf) handle(buf);
    send({ t: 'done' });
    res.end();
  } catch (e) {
    if (ac.signal.aborted) return;
    if (!started) return res.status(502).json({ error: 'OpenAI bilan ulanib bo\'lmadi.' });
    send({ t: 'error', message: 'Ulanish uzildi.' }); res.end();
  }
});

// ---------- AI: rasm yaratish ----------
const SIZES = ['1024x1024', '1024x1536', '1536x1024'];
app.post('/api/image', auth, limiter('image', 12, 10 * 60 * 1000, true), async (req, res) => {
  if (!needKey(res)) return;
  const prompt = clip(req.body && req.body.prompt, 4000).trim();
  if (!prompt) return res.status(400).json({ error: 'Rasm tavsifini yozing.' });
  const size = SIZES.includes(req.body.size) ? req.body.size : '1024x1024';
  const isDalle = IMAGE_MODEL.startsWith('dall-e');
  const payload = { model: IMAGE_MODEL, prompt, n: 1, size: isDalle ? (size === '1024x1536' ? '1024x1792' : size === '1536x1024' ? '1792x1024' : size) : size };
  if (isDalle) payload.response_format = 'b64_json';
  try {
    const r = await fetch(BASE + '/images/generations', {
      method: 'POST', headers: { Authorization: 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const text = await r.text();
    if (!r.ok) return res.status(502).json({ error: friendlyError(r.status, text) });
    const j = JSON.parse(text);
    const item = j.data && j.data[0];
    if (!item) return res.status(502).json({ error: 'Rasm qaytmadi.' });
    let buf;
    if (item.b64_json) buf = Buffer.from(item.b64_json, 'base64');
    else if (item.url) buf = Buffer.from(await (await fetch(item.url)).arrayBuffer());
    else return res.status(502).json({ error: 'Rasm qaytmadi.' });
    const isJpg = buf[0] === 0xff, isWebp = buf[0] === 0x52;
    const ext = isJpg ? 'jpg' : isWebp ? 'webp' : 'png';
    const name = crypto.randomBytes(12).toString('hex') + '.' + ext;
    const dir = path.join(DATA_DIR, 'images', req.user.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), buf);
    res.json({ url: '/api/images/' + name });
  } catch (e) { res.status(502).json({ error: 'Rasm yaratishda xato: ' + clip(e.message, 100) }); }
});
app.get('/api/images/:name', auth, (req, res) => {
  if (!/^[a-f0-9]{24}\.(png|jpg|webp)$/.test(req.params.name)) return res.status(404).end();
  const f = path.join(DATA_DIR, 'images', req.user.id, req.params.name);
  if (!fs.existsSync(f)) return res.status(404).json({ error: 'Rasm topilmadi (server qayta ishga tushganda o\'chib ketgan bo\'lishi mumkin).' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(f);
});

// ---------- Ovoz: matnga va nutqqa ----------
app.post('/api/transcribe', auth, limiter('stt', 30, 60000, true), express.raw({ type: () => true, limit: '20mb' }), async (req, res) => {
  if (!needKey(res)) return;
  if (!Buffer.isBuffer(req.body) || req.body.length < 200) return res.status(400).json({ error: 'Ovoz yozuvi bo\'sh.' });
  const ct = String(req.headers['content-type'] || 'audio/webm').split(';')[0];
  const ext = ct.includes('mp4') ? 'mp4' : ct.includes('ogg') ? 'ogg' : ct.includes('wav') ? 'wav' : 'webm';
  try {
    const form = new FormData();
    form.append('file', new Blob([req.body], { type: ct }), 'audio.' + ext);
    form.append('model', STT_MODEL);
    const lang = String(req.query.lang || '');
    if (/^[a-z]{2}$/.test(lang)) form.append('language', lang);
    const r = await fetch(BASE + '/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + OPENAI_KEY }, body: form });
    const text = await r.text();
    if (!r.ok) return res.status(502).json({ error: friendlyError(r.status, text) });
    res.json({ text: (JSON.parse(text).text || '').trim() });
  } catch (e) { res.status(502).json({ error: 'Ovozni matnga o\'tkazib bo\'lmadi.' }); }
});
const VOICES = ['alloy', 'ash', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'];
app.post('/api/speak', auth, limiter('tts', 40, 60000, true), async (req, res) => {
  if (!needKey(res)) return;
  const input = clip(req.body && req.body.text, 4000).trim();
  if (!input) return res.status(400).json({ error: 'Matn yo\'q.' });
  const voice = VOICES.includes(req.body.voice) ? req.body.voice : 'nova';
  try {
    const r = await fetch(BASE + '/audio/speech', {
      method: 'POST', headers: { Authorization: 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: TTS_MODEL, voice, input, response_format: 'mp3' }),
    });
    if (!r.ok) return res.status(502).json({ error: friendlyError(r.status, await r.text()) });
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.status(502).json({ error: 'Ovoz yaratib bo\'lmadi.' }); }
});

// ---------- Statik fayllar ----------
app.use(express.static(path.join(__dirname, 'public'), { maxAge: IS_PROD ? '1h' : 0, index: 'index.html' }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Topilmadi.' }));

// Kutilmagan xatolar
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Fayl juda katta (30 MB gacha).' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Noto\'g\'ri so\'rov.' });
  console.error(err);
  res.status(500).json({ error: 'Server xatosi.' });
});

app.listen(PORT, () => console.log('TOMO AI ishga tushdi: port ' + PORT));
