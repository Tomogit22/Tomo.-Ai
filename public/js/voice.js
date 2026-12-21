'use strict';
/** Mikrofon, matnga o'tkazish, ovozli o'qish va ovozli suhbat */
(function () {
  const { $, t, toast, state, ask, input, autosize } = Tomo;
  let curAudio = null;

  // ---------- Yozib olish (jim qolganda avtomatik to'xtaydi) ----------
  let rec = null; // { stop() }
  function pickMime() {
    const c = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    return c.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  }
  async function record(opts) {
    opts = opts || {};
    if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('Brauzer ovoz yozishni qo\'llamaydi.');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { throw new Error(t('micDenied')); }
    const mime = pickMime();
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    let ctx, timer, spoke = false, lastLoud = Date.now(), startedAt = Date.now();
    return new Promise(resolve => {
      let finished = false;
      const finish = () => {
        if (finished) return; finished = true;
        clearInterval(timer); try { ctx && ctx.close(); } catch (e) {}
        if (mr.state !== 'inactive') mr.stop();
      };
      mr.onstop = () => {
        stream.getTracks().forEach(tr => tr.stop()); rec = null;
        const blob = new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' });
        resolve(opts.vad && !spoke ? null : blob);
      };
      rec = { stop: finish };
      mr.start();
      if (opts.vad) {
        try {
          ctx = new (window.AudioContext || window.webkitAudioContext)();
          const an = ctx.createAnalyser(); an.fftSize = 1024;
          ctx.createMediaStreamSource(stream).connect(an);
          const buf = new Uint8Array(an.fftSize);
          timer = setInterval(() => {
            an.getByteTimeDomainData(buf);
            let s = 0; for (const v of buf) { const x = (v - 128) / 128; s += x * x; }
            const rms = Math.sqrt(s / buf.length), now = Date.now();
            if (rms > 0.03) { spoke = true; lastLoud = now; }
            if ((spoke && now - lastLoud > 1500) || (!spoke && now - startedAt > 9000) || now - startedAt > 40000) finish();
          }, 120);
        } catch (e) { spoke = true; timer = setTimeout(finish, 8000); }
      } else { spoke = true; timer = setTimeout(finish, 120000); }
    });
  }
  async function transcribe(blob) {
    const r = await fetch('/api/transcribe', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': blob.type || 'audio/webm' }, body: blob });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Xato ' + r.status);
    return j.text || '';
  }

  // ---------- Ovozli o'qish ----------
  function plain(md) {
    return String(md).replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[#*_>~|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 3500);
  }
  function stopAudio() { if (curAudio) { curAudio.pause(); curAudio = null; } }
  async function speak(text) {
    stopAudio();
    const body = plain(text); if (!body) return;
    const r = await fetch('/api/speak', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: body, voice: state.voice }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'Xato ' + r.status); }
    const url = URL.createObjectURL(await r.blob());
    const a = curAudio = new Audio(url);
    return new Promise((resolve, reject) => {
      a.onended = () => { URL.revokeObjectURL(url); if (curAudio === a) curAudio = null; resolve(); };
      a.onpause = () => { if (curAudio !== a) resolve(); };
      a.onerror = () => reject(new Error('Ovozni ijro etib bo\'lmadi.'));
      a.play().catch(reject);
    });
  }

  // ---------- Matn kiritish uchun mikrofon ----------
  const micBtn = $('micBtn');
  micBtn.addEventListener('click', async () => {
    if (rec) { rec.stop(); return; }
    try {
      micBtn.classList.add('rec');
      const blob = await record({ vad: false });
      micBtn.classList.remove('rec');
      if (!blob || blob.size < 500) return;
      micBtn.disabled = true;
      const text = await transcribe(blob);
      if (text) { input.value = (input.value ? input.value + ' ' : '') + text; autosize(); input.focus(); } else toast(t('micNone'), true);
    } catch (e) { toast(e.message, true); }
    micBtn.classList.remove('rec'); micBtn.disabled = false;
  });

  // ---------- Ovozli suhbat ----------
  const ov = $('voiceOv'), orb = $('orb');
  let active = false, phase = 'idle', token = 0;
  function setPhase(p) {
    phase = p; orb.className = 'big-orb' + (p === 'listen' ? ' listening' : p === 'think' ? ' thinking' : p === 'speak' ? ' speaking' : '');
    $('voiceState').textContent = t({ idle: 'vIdle', listen: 'vListen', think: 'vThink', speak: 'vSpeak' }[p]);
  }
  async function turn() {
    const my = ++token;
    try {
      setPhase('listen'); $('voiceText').textContent = '';
      const blob = await record({ vad: true });
      if (my !== token || !active) return;
      if (!blob) { setPhase('idle'); return; }
      setPhase('think');
      const text = await transcribe(blob);
      if (my !== token || !active) return;
      if (!text) { toast(t('micNone'), true); setPhase('idle'); return; }
      $('voiceText').textContent = text;
      const reply = await ask(text, { voice: true });
      if (my !== token || !active) return;
      if (!reply) { setPhase('idle'); return; }
      setPhase('speak'); $('voiceText').textContent = reply;
      await speak(reply);
      if (my === token && active) turn();
      return;
    } catch (e) { if (my === token) { toast(e.message, true); setPhase('idle'); } }
  }
  function openVoice() {
    active = true; ov.classList.remove('hidden'); setPhase('idle'); turn();
  }
  function closeVoice() {
    active = false; token++; stopAudio(); if (rec) rec.stop(); Tomo.abortGen();
    ov.classList.add('hidden'); setPhase('idle');
  }
  function tap() {
    if (phase === 'listen' && rec) rec.stop();
    else if (phase === 'speak') { stopAudio(); }
    else if (phase === 'idle') turn();
  }
  $('voiceBtn').addEventListener('click', openVoice);
  $('voiceClose').addEventListener('click', closeVoice);
  orb.addEventListener('click', tap); $('voiceTalk').addEventListener('click', tap);

  Tomo.speak = speak;
})();
