'use strict';
{
const APP_VERSION = '1.7.0';
const WHATS_NEW = 'เพิ่มภาษาอาข่าแล้ว ใส่ความหมายไทยและอัดเสียงต้นแบบไว้ฟังก่อนพูดตามได้';

/* ---------- helpers ---------- */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const dkey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const parseKey = k => { const [y,m,d] = k.split('-').map(Number); return new Date(y, m-1, d); };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const fmtDur = s => `${Math.floor(s/60)}:${pad(Math.round(s%60))}`;
const TH_M = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
const TH_MS = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
function dayLabel(k){
  const t = dkey(); if (k === t) return 'วันนี้';
  const y = new Date(); y.setDate(y.getDate()-1); if (k === dkey(y)) return 'เมื่อวาน';
  const d = parseKey(k); return `${d.getDate()} ${TH_MS[d.getMonth()]}`;
}
const toast = m => { const t = $('to'); t.textContent = m; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 2000); };
const LS = {
  get(k, d){ try { const v = localStorage.getItem('fp_'+k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v){ try { localStorage.setItem('fp_'+k, JSON.stringify(v)); } catch {} }
};

/* ---------- database (IndexedDB) ---------- */
let db;
function openDB(){
  return new Promise((res, rej) => {
    const r = indexedDB.open('fukpood', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('phrases', {keyPath:'id'});
      const rs = d.createObjectStore('recs', {keyPath:'id'});
      rs.createIndex('phraseId', 'phraseId');
      d.createObjectStore('days', {keyPath:'date'});
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const tx = (store, mode='readonly') => db.transaction(store, mode).objectStore(store);
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const all = store => req(tx(store).getAll());
const put = (store, v) => req(tx(store, 'readwrite').put(v));
const del = (store, k) => req(tx(store, 'readwrite').delete(k));
const get = (store, k) => req(tx(store).get(k));

/* ---------- state ---------- */
const LANGS = ['ไทย','English','อาข่า'];
const normLang = v => { v = String(v ?? '').trim(); return /^(en|eng|english|อังกฤษ)/i.test(v) ? 'English' : /^(th|thai|ไทย)/i.test(v) ? 'ไทย' : /^(akha|aka|ahk|อาข่า|อาค่า|อีก้อ)/i.test(v) ? 'อาข่า' : ''; };
const DEFAULT_CATS = ['ขายบ๊วย','เช่าชุด','ทักลูกค้า','TikTok','ทั่วไป'];
let phrases = [], recMeta = [], days = {}, refMap = {}; // refMap: phraseId -> id ของเสียงต้นแบบ
let cats = LS.get('cats', DEFAULT_CATS);
let goalN = LS.get('goal', 100);
if (LS.get('goalV', 0) < 2){ goalN = 100; LS.set('goal', 100); LS.set('goalV', 2); }
let enGoal = LS.get('enGoal', 100);
let keepDays = LS.get('keepDays', 1); // 1 = เก็บแค่วันนี้, 0 = ไม่ลบ
const wc = t => String(t).trim().split(/\s+/).filter(w => /[A-Za-z]/.test(w)).length;
let filter = 'ทั้งหมด';
let calMonth = new Date(); calMonth.setDate(1);

async function loadAll(){
  phrases = await all('phrases');
  phrases.sort((a,b) => b.created - a.created);
  const recs = await all('recs');
  refMap = {}; recs.filter(r => r.ref).forEach(r => refMap[r.phraseId] = r.id);
  recMeta = recs.filter(r => !r.ref).map(r => ({id:r.id, phraseId:r.phraseId, date:r.date, at:r.at, dur:r.dur, text:r.text}));
  recMeta.sort((a,b) => b.at - a.at);
  days = {}; (await all('days')).forEach(d => days[d.date] = d);
}

/* ---------- auto-delete old recordings ---------- */
async function cleanupRecs(){
  if (!keepDays) return 0;
  const cut = new Date(); cut.setDate(cut.getDate() - (keepDays - 1)); const ck = dkey(cut);
  const old = recMeta.filter(r => r.date < ck);
  for (const r of old) await del('recs', r.id);
  if (old.length) recMeta = recMeta.filter(r => r.date >= ck);
  return old.length;
}

/* ---------- today plan ---------- */
// คิวประโยควันนี้ (วนซ้ำได้ ถ้าคลังมีน้อยกว่าเป้า)
const prio = list => list.map(x => ({x, r: Math.random()}))
  .sort((a,b) => (a.x.ok - b.x.ok) || ((a.x.last||0) - (b.x.last||0)) || (a.r - b.r)).map(o => o.x.id);
function pushCycle(p, order, n){
  if (!order.length) return;
  let i = 0, guard = 0; const lim = n * 3 + 10;
  while (n > 0 && guard < lim){
    const id = order[i % order.length]; i++; guard++;
    if (order.length > 1 && p.q[p.q.length-1] === id) continue;
    p.q.push(id); n--;
  }
}
function getPlan(){
  const today = dkey();
  let p = LS.get('plan', null);
  const ids = new Set(phrases.map(x => x.id));
  if (!p || p.date !== today || !Array.isArray(p.q)) p = {date: today, q: [], pos: 0};
  p.q = p.q.slice(0, p.pos).concat(p.q.slice(p.pos).filter(id => ids.has(id)));
  if (p.q.length < goalN) fillPlan(p, goalN - p.q.length);
  if (enGoal){
    const byId = Object.fromEntries(phrases.map(x => [x.id, x]));
    const enW = () => p.q.reduce((s, id) => s + (byId[id]?.l === 'English' ? wc(byId[id].t) : 0), 0);
    let w = enW();
    if (w < enGoal){
      const order = prio(phrases.filter(x => x.l === 'English'));
      for (let k = 0; k < 300 && w < enGoal && order.length; k++){ const id = order[k % order.length]; p.q.push(id); w += wc(byId[id].t); }
    }
  }
  LS.set('plan', p);
  return p;
}
function fillPlan(p, n){ pushCycle(p, prio(phrases), n); }
function streak(){
  let n = 0; const d = new Date();
  if (!days[dkey(d)]) d.setDate(d.getDate()-1);
  while (days[dkey(d)]) { n++; d.setDate(d.getDate()-1); }
  return n;
}

/* ---------- recording ---------- */
let recPid = null, mr = null, chunks = [], recStart = 0, tick = null, lastBlob = null, lastDur = 0, audio = null;
function pickMime(){
  if (!window.MediaRecorder) return '';
  for (const m of ['audio/mp4','audio/webm;codecs=opus','audio/webm','audio/aac'])
    if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) return m;
  return '';
}
async function startRec(){
  if (!navigator.mediaDevices || !window.MediaRecorder){ toast('เครื่องนี้อัดเสียงไม่ได้ ลองเปิดใน Safari นะคะ'); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({audio:true}); }
  catch { toast('ต้องอนุญาตให้ใช้ไมค์ก่อนนะคะ'); return; }
  stopAudio();
  recPid = curId;
  const mime = pickMime();
  mr = new MediaRecorder(stream, mime ? {mimeType: mime} : undefined);
  chunks = [];
  mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  mr.onstop = async () => {
    stream.getTracks().forEach(t => t.stop());
    lastDur = (Date.now() - recStart) / 1000;
    lastBlob = new Blob(chunks, {type: mr.mimeType || mime || 'audio/mp4'});
    mr = null;
    await saveRec();
  };
  mr.start();
  recStart = Date.now();
  $('rec').classList.add('live');
  $('tm').textContent = 'กำลังอัด… 0:00 (กดอีกครั้งเพื่อหยุด)';
  tick = setInterval(() => { $('tm').textContent = `กำลังอัด… ${fmtDur((Date.now()-recStart)/1000)} (กดอีกครั้งเพื่อหยุด)`; }, 500);
}
function stopRec(){
  clearInterval(tick); tick = null;
  $('rec')?.classList.remove('live');
  if (mr && mr.state !== 'inactive') mr.stop();
}
async function saveRec(){
  const p = phrases.find(x => x.id === recPid); if (!p || !lastBlob || lastBlob.size < 500){ toast('เสียงสั้นไป ลองใหม่นะคะ'); renderToday(); return; }
  const r = {id: uid(), phraseId: p.id, text: p.t, date: dkey(), at: Date.now(), dur: lastDur, mime: lastBlob.type, blob: lastBlob};
  await put('recs', r);
  recMeta.unshift({id:r.id, phraseId:r.phraseId, date:r.date, at:r.at, dur:r.dur, text:r.text});
  justRecorded = r.id;
  renderToday();
  toast('อัดแล้ว กดฟังเสียงตัวเองได้เลย');
}
function stopAudio(){ if (audio){ audio.pause(); URL.revokeObjectURL(audio.src); audio = null; } }
async function playRec(id){
  stopAudio();
  const r = await get('recs', id); if (!r){ toast('ไม่พบไฟล์เสียง'); return; }
  audio = new Audio(URL.createObjectURL(r.blob));
  audio.play().catch(() => toast('เล่นเสียงไม่ได้'));
}

/* ---------- today screen ---------- */
let justRecorded = null, curId = null, curPos = -1;
function curPhrase(){ return phrases.find(x => x.id === curId); }
function renderToday(){
  const st = streak();
  $('streak').textContent = st ? `🔥 ${st} วันติด` : 'เริ่มวันแรกกัน';
  const body = $('todayBody');
  if (!phrases.length){
    $('gt').textContent = `0/${goalN} ประโยค`; $('gb').style.width = '0';
    body.innerHTML = `<div class="empty"><div class="e">🎙️</div><b>ยังไม่มีประโยคในคลัง</b><p>จดประโยคที่หม่ำพูดบ่อยจริงๆ ก่อน เช่น ตอนขายของ ตอนทักลูกค้า หรือตอนอัดคลิป</p><button class="btn co wide" id="goAdd">+ เพิ่มประโยคแรก</button></div>`;
    $('goAdd').onclick = () => openEdit(null);
    return;
  }
  const plan = getPlan();
  const doneN = plan.pos;
  const tgt = plan.q.length || 1;
  $('gt').textContent = `${Math.min(doneN, tgt)}/${tgt} ประโยค`;
  $('gb').style.width = Math.min(100, doneN/tgt*100) + '%';
  const enDone = days[dkey()]?.en || 0;
  $('eg').hidden = !enGoal;
  $('et').textContent = `อังกฤษ ${enDone}/${enGoal} คำ`;
  $('eb').style.width = Math.min(100, enDone/(enGoal||1)*100) + '%';
  const nextId = plan.q[plan.pos];
  if (curPos !== plan.pos) justRecorded = null;
  curPos = plan.pos; curId = nextId;
  if (!nextId){
    body.innerHTML = `<div class="empty"><div class="e">🎉</div><b>วันนี้ฝึกครบแล้ว เก่งมาก!</b><p>${enGoal && enDone < enGoal ? `อังกฤษได้ ${enDone} คำ ยังไม่ถึง ${enGoal} เพราะประโยคอังกฤษในคลังยังไม่พอ ลองนำเข้าเพิ่มนะคะ` : 'พรุ่งนี้แอปจะหยิบประโยคชุดใหม่มาให้'}</p><button class="btn wide" id="more">ฝึกเพิ่มอีก 10 ประโยค</button></div>`;
    $('more').onclick = () => { const p = getPlan(); fillPlan(p, 10); LS.set('plan', p); renderToday(); };
    return;
  }
  const p = curPhrase();
  const prev = recMeta.find(r => r.phraseId === p.id && r.date !== dkey());
  const mine = justRecorded || recMeta.find(r => r.phraseId === p.id && r.date === dkey())?.id;
  body.innerHTML = `
    <div class="big"><div class="tags"><span class="tag">${esc(p.l)}</span><span class="tag">${esc(p.c)}</span>${p.ok?'<span class="tag">คล่องแล้ว</span>':''}</div>
      <div class="say">${esc(p.t)}</div>${p.m ? `<div class="mean">🇹🇭 ${esc(p.m)}</div>` : ''}<div class="hint">${p.n ? '💡 ' + esc(p.n) : ''}</div></div>
    ${phrases.length < goalN ? `<p class="small" style="margin:14px 2px 0">คลังมี ${phrases.length} ประโยค แอปจะวนซ้ำให้ครบ ${goalN} ครั้ง ยิ่งนำเข้าเยอะ ยิ่งได้ประโยคหลากหลาย</p>` : ''}
    <div class="mic"><button class="rec" id="rec" aria-label="อัดเสียง"><svg viewBox="0 0 24 24"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11z"/></svg></button>
      <div class="time" id="tm">${mine ? 'อัดใหม่ได้ ถ้ายังไม่พอใจ' : 'อ่านออกเสียง แล้วกดเพื่ออัด'}</div></div>
    ${refMap[p.id] ? '<button class="btn wide" id="rf" style="margin:0 0 8px">▶ ฟังเสียงต้นแบบ</button>' : ''}
    <div class="row">
      <button class="btn" id="me" ${mine?'':'disabled'}>▶ ฟังเสียงตัวเอง</button>
      <button class="btn" id="yd" ${prev?'':'disabled'}>▶ ${prev ? 'ฟังครั้งก่อน (' + esc(dayLabel(prev.date)) + ')' : 'ยังไม่มีครั้งก่อน'}</button>
      <button class="btn" id="again">↻ ยังไม่คล่อง ไปต่อ</button>
      <button class="btn ok" id="done">✓ พูดคล่องแล้ว</button>
    </div>`;
  $('rec').onclick = () => { if (mr) stopRec(); else if (!tick) startRec(); };
  $('me').onclick = () => mine && playRec(mine);
  if ($('rf')) $('rf').onclick = () => playRec(refMap[p.id]);
  $('yd').onclick = () => prev && playRec(prev.id);
  $('again').onclick = () => markDone(false);
  $('done').onclick = () => markDone(true);
}
async function markDone(ok){
  if (mr) stopRec();
  stopAudio();
  const p = curPhrase(); if (!p) return;
  const plan = getPlan(); plan.pos++; LS.set('plan', plan);
  p.last = Date.now(); p.count = (p.count||0) + 1; if (ok) p.ok = true; else p.ok = false;
  await put('phrases', p);
  const k = dkey(); const d = days[k] || {date:k, n:0}; d.n++; if (p.l === 'English') d.en = (d.en||0) + wc(p.t); days[k] = d; await put('days', d);
  justRecorded = null;
  const left = plan.q.length - plan.pos;
  toast(left ? (ok ? 'เยี่ยม! ไปประโยคต่อไป' : 'โอเค เก็บไว้ฝึกอีกรอบ') : '🎉 ครบแล้ว เก่งมาก!');
  renderToday();
}

/* ---------- bank ---------- */
function renderBank(){
  const q = $('q').value.trim().toLowerCase();
  const opts = ['ทั้งหมด', ...LANGS, 'กำลังฝึก','คล่องแล้ว', ...cats];
  if (!opts.includes(filter)) filter = 'ทั้งหมด';
  $('ch').innerHTML = opts.map(o => `<button class="chip${o===filter?' on':''}" data-f="${esc(o)}">${esc(o)}</button>`).join('');
  const rows = phrases.filter(p => {
    if (q && !(p.t.toLowerCase().includes(q) || (p.n||'').toLowerCase().includes(q) || (p.m||'').toLowerCase().includes(q))) return false;
    if (filter === 'ทั้งหมด') return true;
    if (LANGS.includes(filter)) return p.l === filter;
    if (filter === 'กำลังฝึก') return !p.ok;
    if (filter === 'คล่องแล้ว') return p.ok;
    return p.c === filter;
  });
  $('bankCount').textContent = `${phrases.length} ประโยค`;
  $('list').innerHTML = rows.length ? rows.map(p => `<button class="item" data-id="${esc(p.id)}"><div class="t"><b>${esc(p.t)}</b><span class="m">${esc(p.l)} · ${esc(p.c)}${p.m ? ' · ' + esc(p.m) : ''}${p.count ? ' · ฝึกแล้ว ' + p.count + ' ครั้ง' : ''}</span></div><span class="lv ${p.ok?'a':'b'}">${p.ok?'คล่องแล้ว':'กำลังฝึก'}</span></button>`).join('')
    : `<div class="empty"><p>${phrases.length ? 'ไม่พบประโยคที่ค้นหา' : 'ยังไม่มีประโยค กด + เพื่อเพิ่ม'}</p></div>`;
}
$('ch').onclick = e => { const b = e.target.closest('[data-f]'); if (b){ filter = b.dataset.f; renderBank(); } };
$('q').oninput = renderBank;
$('list').onclick = e => { const b = e.target.closest('[data-id]'); if (b) openEdit(phrases.find(p => p.id === b.dataset.id)); };
$('fab').onclick = () => openEdit(null);

/* ---------- sheet ---------- */
function openSheet(html){ $('sh').innerHTML = html; $('sh').classList.add('on'); $('dim').classList.add('on'); }
let onClose = null;
function closeSheet(){ const f = onClose; onClose = null; f?.(); $('sh').classList.remove('on'); $('dim').classList.remove('on'); document.activeElement?.blur?.(); }
$('dim').onclick = closeSheet;

function openEdit(p){
  let l = p ? p.l : LS.get('lastLang', 'ไทย'), c = p ? p.c : LS.get('lastCat', cats[0]);
  if (!cats.includes(c)) c = cats[0];
  openSheet(`<h3>${p ? 'แก้ประโยค' : 'เพิ่มประโยคที่พูดบ่อย'}</h3>
    <textarea id="nt" placeholder="เช่น บ๊วยดองสูตรนี้ไม่หวานมาก ทานเพลินครับ">${esc(p?.t)}</textarea>
    <input type="text" id="nmean" placeholder="ความหมายภาษาไทย" value="${esc(p?.m)}">
    <input type="text" id="nn" placeholder="โน้ตช่วยจำ (ไม่ใส่ก็ได้) เช่น ยิ้มก่อนพูด" value="${esc(p?.n)}">
    <div class="lbl">ภาษา</div><div class="chips" id="nl"></div>
    <div class="lbl">ใช้ตอนไหน</div><div class="chips" id="nc"></div>
    ${p ? `<div class="lbl">สถานะ</div><div class="chips" id="no"></div>` : ''}
    <div class="lbl">เสียงต้นแบบ (ให้คนที่พูดเก่งอัดไว้ แล้วฟังก่อนพูดตาม)</div><div class="row" id="rfx"></div>
    <div class="row"><button class="btn" id="cx">ยกเลิก</button><button class="btn ok" id="sv">บันทึก</button></div>
    ${p ? '<button class="btn del wide" id="dl">ลบประโยคนี้</button>' : ''}`);
  let ok = p ? !!p.ok : false;
  const chipsL = () => { $('nl').innerHTML = LANGS.map(x => `<button class="chip${x===l?' on':''}" data-v="${x}">${x}</button>`).join(''); $('nmean').hidden = l !== 'อาข่า' && !$('nmean').value; };
  // เสียงต้นแบบ: เก็บไว้ในหน่วยความจำก่อน บันทึกจริงตอนกดบันทึก
  let refId = p ? refMap[p.id] : null, refNew = null, refDrop = false, rr = null;
  const drawRef = () => {
    if (!$('rfx')) return;
    const has = refNew || (refId && !refDrop);
    $('rfx').innerHTML = rr ? '<button class="btn co" id="rfr" style="grid-column:1/-1">■ หยุดอัด</button>'
      : `<button class="btn" id="rfr">🎙 ${has ? 'อัดใหม่' : 'อัดเสียงต้นแบบ'}</button>` + (has ? '<button class="btn" id="rfp">▶ ฟัง</button><button class="btn del" id="rfd" style="grid-column:1/-1">ลบเสียงต้นแบบ</button>' : '');
  };
  drawRef();
  onClose = () => { if (rr) rr.stop(); };
  $('rfx').onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'rfp'){ if (refNew){ stopAudio(); audio = new Audio(URL.createObjectURL(refNew.blob)); audio.play().catch(() => toast('เล่นเสียงไม่ได้')); } else playRec(refId); }
    if (b.id === 'rfd'){ refNew = null; refDrop = true; drawRef(); }
    if (b.id === 'rfr'){
      if (rr){ rr.stop(); return; }
      if (!navigator.mediaDevices || !window.MediaRecorder){ toast('เครื่องนี้อัดเสียงไม่ได้ ลองเปิดใน Safari นะคะ'); return; }
      let stream; try { stream = await navigator.mediaDevices.getUserMedia({audio:true}); } catch { toast('ต้องอนุญาตให้ใช้ไมค์ก่อนนะคะ'); return; }
      stopAudio();
      const mime = pickMime(), ch = [], t0 = Date.now();
      rr = new MediaRecorder(stream, mime ? {mimeType: mime} : undefined);
      rr.ondataavailable = ev => { if (ev.data && ev.data.size) ch.push(ev.data); };
      rr.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(ch, {type: rr.mimeType || mime || 'audio/mp4'}); rr = null;
        if (blob.size < 500) toast('เสียงสั้นไป ลองใหม่นะคะ'); else { refNew = {blob, dur: (Date.now() - t0) / 1000}; toast('อัดแล้ว กดบันทึกเพื่อเก็บไว้'); }
        drawRef();
      };
      rr.start(); drawRef();
    }
  };
  const chipsC = () => $('nc').innerHTML = cats.map(x => `<button class="chip${x===c?' on':''}" data-v="${esc(x)}">${esc(x)}</button>`).join('') + '<button class="chip add" data-new="1">+ หมวดใหม่</button>';
  const chipsO = () => { if ($('no')) $('no').innerHTML = [[false,'กำลังฝึก'],[true,'คล่องแล้ว']].map(([v,t]) => `<button class="chip${v===ok?' on':''}" data-v="${v}">${t}</button>`).join(''); };
  chipsL(); chipsC(); chipsO();
  $('nl').onclick = e => { const b = e.target.closest('[data-v]'); if (b){ l = b.dataset.v; chipsL(); } };
  $('nc').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    if (b.dataset.new){
      b.outerHTML = '<input type="text" id="newcat" placeholder="ชื่อหมวด แล้วกด Enter" style="margin:0;width:180px;flex:none">';
      const inp = $('newcat'); inp.focus();
      const add = () => { const v = inp.value.trim(); if (v && !cats.includes(v)){ cats.push(v); LS.set('cats', cats); } if (v) c = v; chipsC(); };
      inp.onkeydown = ev => { if (ev.key === 'Enter'){ ev.preventDefault(); add(); } };
      inp.onblur = add;
      return;
    }
    c = b.dataset.v; chipsC();
  };
  if ($('no')) $('no').onclick = e => { const b = e.target.closest('[data-v]'); if (b){ ok = b.dataset.v === 'true'; chipsO(); } };
  $('cx').onclick = closeSheet;
  $('sv').onclick = async () => {
    const t = $('nt').value.trim(); if (!t){ toast('พิมพ์ประโยคก่อนนะคะ'); return; }
    if (rr){ toast('หยุดอัดเสียงก่อนนะคะ'); return; }
    const o = p || {id: uid(), created: Date.now(), count: 0, last: 0};
    Object.assign(o, {t, n: $('nn').value.trim(), m: $('nmean').value.trim(), l, c, ok});
    await put('phrases', o);
    if ((refDrop || refNew) && refId){ await del('recs', refId); delete refMap[o.id]; }
    if (refNew){ const r = {id: uid(), ref: true, phraseId: o.id, text: t, date: dkey(), at: Date.now(), dur: refNew.dur, mime: refNew.blob.type, blob: refNew.blob}; await put('recs', r); refMap[o.id] = r.id; }
    if (!p) phrases.unshift(o);
    LS.set('lastLang', l); LS.set('lastCat', c);
    closeSheet(); renderBank(); renderToday();
    toast(p ? 'บันทึกแล้ว' : 'เพิ่มในคลังแล้ว');
  };
  if (p) $('dl').onclick = () => confirmBox('ลบประโยคนี้และเสียงที่อัดไว้ทั้งหมด?', 'ลบ', async () => {
    await del('phrases', p.id);
    for (const r of recMeta.filter(r => r.phraseId === p.id)) await del('recs', r.id);
    if (refMap[p.id]){ await del('recs', refMap[p.id]); delete refMap[p.id]; }
    recMeta = recMeta.filter(r => r.phraseId !== p.id);
    phrases = phrases.filter(x => x.id !== p.id);
    closeSheet(); renderBank(); renderToday(); renderHist(); toast('ลบแล้ว');
  });
}
function confirmBox(msg, yes, fn){
  openSheet(`<h3>${esc(msg)}</h3><p class="small">ลบแล้วเอาคืนไม่ได้ ถ้าไม่ได้สำรองไว้</p><div class="row"><button class="btn" id="cn">ไม่ลบ</button><button class="btn co" id="cy">${esc(yes)}</button></div>`);
  $('cn').onclick = closeSheet; $('cy').onclick = fn;
}

/* ---------- history ---------- */
function renderHist(){
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  $('mlabel').textContent = `${TH_M[m]} ${y + 543}`;
  const first = new Date(y, m, 1).getDay(), n = new Date(y, m+1, 0).getDate(), t = dkey();
  let s = ['อา','จ','อ','พ','พฤ','ศ','ส'].map(x => `<span class="h">${x}</span>`).join('') + '<span></span>'.repeat(first);
  for (let d = 1; d <= n; d++){ const k = `${y}-${pad(m+1)}-${pad(d)}`; s += `<span class="${days[k]?'d':''}${k===t?' td':''}">${d}</span>`; }
  $('cal').innerHTML = s;
  const total = Object.values(days).reduce((a,b) => a + b.n, 0);
  $('stats').innerHTML = `<div class="st"><b>${streak()}</b><span>วันติดกัน</span></div><div class="st"><b>${total}</b><span>ครั้งที่ฝึก</span></div><div class="st"><b>${phrases.filter(p => p.ok).length}</b><span>คล่องแล้ว</span></div><div class="st"><b>${days[dkey()]?.en || 0}</b><span>คำอังกฤษวันนี้</span></div>`;
  const list = recMeta.slice(0, 60);
  $('recTitle').textContent = `เสียงที่อัดไว้ (${recMeta.length})`;
  $('recs').innerHTML = list.length ? list.map(r => `<div class="item"><button class="play" data-p="${esc(r.id)}" aria-label="เล่น">▶</button><div class="t"><b>${esc(r.text)}</b><span class="m">${esc(dayLabel(r.date))} · ${fmtDur(r.dur||0)}</span></div><button class="x" data-x="${esc(r.id)}" aria-label="ลบเสียง">✕</button></div>`).join('')
    : '<div class="empty"><p>ยังไม่มีเสียง ไปฝึกหน้า "ฝึกวันนี้" ก่อนนะคะ</p></div>';
}
$('recs').onclick = e => {
  const p = e.target.closest('[data-p]'); if (p){ playRec(p.dataset.p); return; }
  const x = e.target.closest('[data-x]');
  if (x) confirmBox('ลบเสียงนี้?', 'ลบ', async () => { await del('recs', x.dataset.x); recMeta = recMeta.filter(r => r.id !== x.dataset.x); closeSheet(); renderHist(); renderToday(); toast('ลบเสียงแล้ว'); });
};
$('pm').onclick = () => { calMonth.setMonth(calMonth.getMonth()-1); renderHist(); };
$('nm').onclick = () => { calMonth.setMonth(calMonth.getMonth()+1); renderHist(); };

/* ---------- settings + backup ---------- */
$('gear').onclick = () => {
  openSheet(`<h3>ตั้งค่า</h3>
    <div class="lbl">ฝึกวันละกี่ประโยค</div><div class="chips" id="gl">${[10,30,50,100].map(n => `<button class="chip${n===goalN?' on':''}" data-n="${n}">${n} ประโยค</button>`).join('')}</div>
    <div class="lbl">เป้าพูดอังกฤษต่อวัน (แอปจะเพิ่มประโยคอังกฤษจนครบ)</div><div class="chips" id="egl">${[0,50,100,150].map(n => `<button class="chip${n===enGoal?' on':''}" data-n="${n}">${n ? n + ' คำ' : 'ปิด'}</button>`).join('')}</div>
    <div class="lbl">เก็บเสียงที่อัดไว้กี่วัน (เก่ากว่านี้ลบเองทุกวัน)</div><div class="chips" id="kd">${[[1,'วันนี้เท่านั้น'],[7,'7 วัน'],[30,'30 วัน'],[0,'ไม่ลบ']].map(([n,t]) => `<button class="chip${n===keepDays?' on':''}" data-n="${n}">${t}</button>`).join('')}</div>
    <div class="sep"></div>
    <h3>สำรองข้อมูล</h3>
    <p class="small">ข้อมูลและเสียงอยู่ในมือถือเครื่องนี้เท่านั้น ถ้าลบไอคอนแอป ข้อมูลจะหาย สำรองไว้ใน Files หรือส่งเข้า LINE ตัวเองบ่อยๆ นะคะ</p>
    <button class="btn ok wide" id="bz">สำรองทั้งหมด พร้อมเสียง (.zip)</button>
    <button class="btn wide" id="bj">สำรองเฉพาะประโยค (.json ไฟล์เล็ก)</button>
    <button class="btn wide" id="rs">กู้คืนจากไฟล์สำรอง</button>
    <div class="sep"></div>
    <p class="small">ฝึกพูด เวอร์ชัน ${APP_VERSION}</p>
    <button class="btn wide" id="cl">ปิด</button>`);
  $('gl').onclick = e => { const b = e.target.closest('[data-n]'); if (!b) return; goalN = +b.dataset.n; LS.set('goal', goalN); [...$('gl').children].forEach(x => x.classList.toggle('on', x === b)); renderToday(); };
  $('kd').onclick = async e => { const b = e.target.closest('[data-n]'); if (!b) return; keepDays = +b.dataset.n; LS.set('keepDays', keepDays); [...$('kd').children].forEach(x => x.classList.toggle('on', x === b)); const n = await cleanupRecs(); renderHist(); renderToday(); if (n) toast(`ลบเสียงเก่า ${n} ไฟล์แล้ว`); };
  $('egl').onclick = e => { const b = e.target.closest('[data-n]'); if (!b) return; enGoal = +b.dataset.n; LS.set('enGoal', enGoal); [...$('egl').children].forEach(x => x.classList.toggle('on', x === b)); renderToday(); };
  $('bz').onclick = () => backup(true);
  $('bj').onclick = () => backup(false);
  $('rs').onclick = () => $('fileIn').click();
  $('cl').onclick = closeSheet;
};

const extOf = mime => /webm/.test(mime) ? 'webm' : /aac/.test(mime) ? 'aac' : 'm4a';
async function backup(withAudio){
  try {
    toast('กำลังเตรียมไฟล์…');
    const data = {app:'fukpood', version: APP_VERSION, exported: Date.now(), phrases, days: Object.values(days), cats, goal: goalN, recs: []};
    const stamp = dkey().replace(/-/g, '');
    let blob, name;
    if (withAudio){
      const recs = await all('recs'); const files = [];
      for (const r of recs){
        const f = `audio/${r.id}.${extOf(r.mime)}`;
        data.recs.push({id:r.id, ref: r.ref || undefined, phraseId:r.phraseId, text:r.text, date:r.date, at:r.at, dur:r.dur, mime:r.mime, file:f});
        files.push({name: f, data: new Uint8Array(await r.blob.arrayBuffer())});
      }
      files.unshift({name:'data.json', data: new TextEncoder().encode(JSON.stringify(data, null, 1))});
      blob = new Blob([makeZip(files)], {type:'application/zip'}); name = `fukpood-backup-${stamp}.zip`;
    } else {
      blob = new Blob([JSON.stringify(data, null, 1)], {type:'application/json'}); name = `fukpood-phrases-${stamp}.json`;
    }
    await saveFile(blob, name);
    LS.set('lastBackup', Date.now());
  } catch (e){ toast('สำรองไม่สำเร็จ: ' + (e.message || e)); }
}
async function saveFile(blob, name){
  const file = new File([blob], name, {type: blob.type});
  if (navigator.canShare && navigator.canShare({files:[file]})){
    try { await navigator.share({files:[file], title: name}); toast('สำรองแล้ว'); return; }
    catch (e){ if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  toast('ดาวน์โหลดไฟล์สำรองแล้ว');
}
$('fileIn').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    let data, files = {};
    const buf = new Uint8Array(await f.arrayBuffer());
    if (buf[0] === 0x50 && buf[1] === 0x4b){
      files = await readZip(buf);
      if (!files['data.json']) throw new Error('ไม่พบ data.json ในไฟล์');
      data = JSON.parse(new TextDecoder().decode(files['data.json']));
    } else data = JSON.parse(new TextDecoder().decode(buf));
    if (data.app !== 'fukpood') throw new Error('ไม่ใช่ไฟล์สำรองของแอปนี้');
    const have = new Set(phrases.map(p => p.id)), haveText = new Set(phrases.map(p => p.t.trim()));
    let np = 0, nr = 0;
    for (const p of data.phrases || []){ if (have.has(p.id) || haveText.has((p.t||'').trim())) continue; await put('phrases', p); np++; }
    for (const d of data.days || []){ const cur = days[d.date]; if (!cur || cur.n < d.n) await put('days', d); }
    const haveR = new Set([...recMeta.map(r => r.id), ...Object.values(refMap)]), haveRef = new Set(Object.keys(refMap));
    for (const r of data.recs || []){
      if (haveR.has(r.id) || !files[r.file] || (r.ref && haveRef.has(r.phraseId))) continue;
      const {file, ...rest} = r;
      await put('recs', {...rest, blob: new Blob([files[file]], {type: r.mime})}); nr++;
    }
    for (const c of data.cats || []) if (!cats.includes(c)) cats.push(c);
    LS.set('cats', cats);
    await loadAll(); renderAll(); closeSheet();
    toast(`กู้คืนแล้ว: ประโยคใหม่ ${np} · เสียง ${nr}`);
  } catch (err){ toast('กู้คืนไม่ได้: ' + (err.message || err)); }
};


/* ---------- import phrase list ---------- */
const hasThai = s => /[฀-๿]/.test(s);
function parsePhrases(text){
  text = text.replace(/^﻿/, '').trim();
  const out = [];
  const norm = o => {
    const t = String(o.t ?? o.text ?? o['ประโยค'] ?? '').trim(); if (!t) return;
    const l = normLang(o.l ?? o.lang ?? o['ภาษา']) || (hasThai(t) ? 'ไทย' : 'English');
    const x = {t, l, c: String(o.c ?? o.cat ?? o.category ?? o['หมวด'] ?? '').trim() || 'ทั่วไป', n: String(o.n ?? o.note ?? o['โน้ต'] ?? '').trim()};
    const m = String(o.m ?? o.meaning ?? o['ความหมาย'] ?? '').trim(); if (m) x.m = m;
    out.push(x);
  };
  if (/^[\[{]/.test(text)){
    let j = JSON.parse(text);
    if (j && !Array.isArray(j)) j = j.phrases || [];
    for (const o of j) norm(typeof o === 'string' ? {t: o} : o);
    return out;
  }
  let cat = 'ทั่วไป', lang = '';
  for (let line of text.split(/\r?\n/)){
    line = line.trim();
    if (!line || /^```/.test(line)) continue;
    const lg = line.match(/^#*\s*(?:ภาษา|lang(?:uage)?)\s*[:：]\s*(.*)$/i);
    if (lg){ lang = normLang(lg[1]); continue; }
    const h = line.match(/^#+\s*(?:หมวด\s*[:：]?\s*)?(.+)$/);
    if (h){ cat = h[1].trim(); continue; }
    line = line.replace(/^([-*•]|\d+[.)])\s+/, '');
    const [t, ...rest] = line.split('|');
    // อาข่า: หลัง | คือความหมายไทย ถ้ามี | ที่สองคือโน้ต
    if (lang === 'อาข่า') norm({t, l: lang, c: cat, m: rest[0], n: rest.slice(1).join('|')});
    else norm({t, l: lang, c: cat, n: rest.join('|')});
  }
  return out;
}
async function importPhrases(text){
  let list;
  try { list = parsePhrases(text); } catch { toast('อ่านไฟล์ไม่ได้ ลองเช็กรูปแบบอีกทีนะคะ'); return; }
  if (!list.length){ toast('ไม่พบประโยคในไฟล์'); return; }
  const have = new Set(phrases.map(p => p.t.trim().toLowerCase()));
  let n = 0, dup = 0, base = Date.now();
  for (const x of list){
    const k = x.t.toLowerCase();
    if (have.has(k)){ dup++; continue; }
    have.add(k);
    if (!cats.includes(x.c)) cats.push(x.c);
    const o = {id: uid(), created: base - n, count: 0, last: 0, ok: false, ...x};
    await put('phrases', o); n++;
  }
  LS.set('cats', cats);
  await loadAll(); closeSheet(); renderAll();
  toast(`นำเข้าแล้ว ${n} ประโยค` + (dup ? ` (ข้าม ${dup} ประโยคที่มีอยู่แล้ว)` : ''));
}
$('imp').onclick = () => {
  openSheet(`<h3>นำเข้าคลังประโยค</h3>
    <p class="small">เลือกไฟล์ .txt / .csv / .json หรือคัดลอกข้อความจาก Claude มาวาง ประโยคที่มีอยู่แล้วจะไม่ซ้ำ</p>
    <button class="btn ok wide" id="pd">✨ ประโยคแนะนำวันนี้จาก Claude</button>
    <button class="btn wide" id="pf">เลือกไฟล์</button>
    <textarea id="pt" placeholder="หรือวางข้อความที่นี่"></textarea>
    <button class="btn co wide" id="pg">นำเข้าข้อความที่วาง</button>
    <div class="lbl">รูปแบบไฟล์</div>
    <pre># ขายบ๊วย
บ๊วยดองสูตรนี้ไม่หวานมาก ทานเพลินครับ | ลองชิมก่อนได้นะครับ
# ทักลูกค้า
Welcome! Would you like to try our plum juice?</pre>
    <p class="small">บรรทัดที่ขึ้นต้นด้วย # คือหมวด หนึ่งบรรทัดคือหนึ่งประโยค หลัง | คือโน้ตช่วยจำ (ไม่ใส่ก็ได้) แอปดูภาษาไทย/อังกฤษให้เอง</p>
    <div class="lbl">ประโยคอาข่า</div>
    <pre>ภาษา: อาข่า
# ทักลูกค้า
ประโยคอาข่า | ความหมายไทย | โน้ต (ไม่ใส่ก็ได้)</pre>
    <p class="small">ใส่บรรทัด “ภาษา: อาข่า” ไว้ก่อน ประโยคข้างล่างจะเป็นอาข่าทั้งหมด หลัง | คือความหมายไทย</p>
    <button class="btn wide" id="pc">ปิด</button>`);
  $('pf').onclick = () => $('phraseIn').click();
  $('pd').onclick = () => openDaily();
  $('pg').onclick = () => { const t = $('pt').value.trim(); if (!t){ toast('วางข้อความก่อนนะคะ'); return; } importPhrases(t); };
  $('pc').onclick = closeSheet;
};
$('phraseIn').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let text = await f.text();
  if (/\.csv$/i.test(f.name) || (f.type === 'text/csv')) text = csvToLines(text);
  importPhrases(text);
};
function csvToLines(text){
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++){
    const ch = text[i];
    if (q){ if (ch === '"'){ if (text[i+1] === '"'){ cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ','){ row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r'){ if (ch === '\r' && text[i+1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length){ row.push(cell); rows.push(row); }
  const head = (rows[0] || []).map(h => h.trim().replace(/^﻿/, '').toLowerCase());
  const idx = names => head.findIndex(h => names.includes(h));
  const ti = idx(['ประโยค','text','t','phrase']);
  const objs = (ti >= 0 ? rows.slice(1) : rows).map(r => ti >= 0
    ? {t: r[ti], l: r[idx(['ภาษา','lang','l','language'])], c: r[idx(['หมวด','category','cat','c'])], n: r[idx(['โน้ต','note','n'])], m: r[idx(['ความหมาย','meaning','m'])]}
    : {t: r[0], c: r[1], n: r[2]});
  return JSON.stringify(objs.filter(o => o.t && o.t.trim()));
}


/* ---------- daily suggestions from Claude ---------- */
let daily = null;
async function fetchDaily(){
  try {
    const r = await fetch('daily.json?t=' + Date.now(), {cache: 'no-store'});
    if (!r.ok) return;
    const j = await r.json();
    if (!j || !Array.isArray(j.phrases)) return;
    daily = j; showSug(); renderAi();
  } catch {}
}
function newDaily(){
  if (!daily) return [];
  const have = new Set(phrases.map(p => p.t.trim().toLowerCase()));
  return daily.phrases.filter(x => x && x.t && !have.has(String(x.t).trim().toLowerCase()));
}
function showSug(){
  const b = $('sug'); if (!b) return;
  const n = newDaily().length;
  const seen = LS.get('dailySeen', '');
  if (!daily || !n || seen === daily.date){ b.hidden = true; return; }
  b.innerHTML = `✨<span>Claude แนะนำ ${n} ประโยคใหม่วันนี้</span>ดู ›`;
  b.hidden = false;
}
$('sug').onclick = () => goTab('ai');
function openDaily(){ closeSheet(); goTab('ai'); }
function openDailySheet(){
  const list = newDaily();
  if (!daily){ toast('ยังไม่มีประโยคแนะนำ ลองใหม่ภายหลังนะคะ'); return; }
  if (!list.length){ toast('ประโยคแนะนำวันนี้อยู่ในคลังครบแล้ว'); return; }
  const on = new Set(list.map((_, i) => i));
  const d = daily.date ? dayLabel(daily.date) : '';
  const draw = () => {
    $('dl2').innerHTML = list.map((x, i) => `<button class="item pick${on.has(i)?' on':''}" data-i="${i}"><span class="ck">${on.has(i)?'✓':''}</span><div class="t"><b>${esc(x.t)}</b><span class="m">${esc(x.l || (hasThai(x.t)?'ไทย':'English'))} · ${esc(x.c || 'ทั่วไป')}${x.n ? ' · ' + esc(x.n) : ''}</span></div></button>`).join('');
    $('da').textContent = on.size ? `เพิ่ม ${on.size} ประโยคเข้าคลัง` : 'เลือกอย่างน้อย 1 ประโยค';
    $('da').disabled = !on.size;
  };
  openSheet(`<h3>✨ Claude แนะนำ ${esc(d)}</h3>
    <p class="small">เลือกเฉพาะประโยคที่หม่ำจะได้ใช้จริง อันไหนไม่ใช้ แตะเพื่อเอาออก</p>
    <div id="dl2"></div>
    <button class="btn ok wide" id="da"></button>
    <button class="btn wide" id="dx">ไม่เอาวันนี้</button>`);
  draw();
  $('dl2').onclick = e => { const b = e.target.closest('[data-i]'); if (!b) return; const i = +b.dataset.i; on.has(i) ? on.delete(i) : on.add(i); draw(); };
  $('da').onclick = async () => {
    LS.set('dailySeen', daily.date);
    await importPhrases(JSON.stringify(list.filter((_, i) => on.has(i))));
    showSug();
  };
  $('dx').onclick = () => { LS.set('dailySeen', daily.date); closeSheet(); showSug(); };
}


/* ---------- Claude แนะนำ tab ---------- */
let hist = null; // [{date, t}]
async function fetchHistory(){
  try {
    const r = await fetch('daily-history.txt?t=' + Date.now(), {cache: 'no-store'});
    if (!r.ok) return;
    hist = (await r.text()).split(/\r?\n/).map(l => l.match(/^(\d{4}-\d{2}-\d{2})\s*\|\s*(.+)$/)).filter(Boolean).map(m => ({date: m[1], t: m[2].trim()}));
    renderAi();
  } catch {}
}
let aiItems = [];
function renderAi(){
  const body = $('aiBody'); if (!body) return;
  if (!daily && !hist){ body.innerHTML = '<div class="empty"><div class="e">✨</div><p>ยังโหลดประโยคแนะนำไม่ได้ ต้องต่อเน็ตก่อน แล้วกด ↻</p></div>'; return; }
  const have = new Set(phrases.map(p => p.t.trim().toLowerCase()));
  aiItems = [];
  const row = x => { const i = aiItems.push(x) - 1; const inBank = have.has(x.t.trim().toLowerCase());
    const l = x.l || (hasThai(x.t) ? 'ไทย' : 'English');
    return `<div class="item"><div class="t"><b>${esc(x.t)}</b><span class="m">${esc(l)}${x.c ? ' · ' + esc(x.c) : ''}${x.n ? ' · ' + esc(x.n) : ''}</span></div><button class="add${inBank ? ' in' : ''}" data-a="${i}" ${inBank ? 'disabled' : ''}>${inBank ? '✓ มีแล้ว' : '+ เพิ่ม'}</button></div>`; };
  let h = '';
  if (daily){
    const today = daily.phrases.filter(x => x && x.t);
    const miss = today.filter(x => !have.has(String(x.t).trim().toLowerCase()));
    const en = today.filter(x => (x.l || (hasThai(x.t) ? 'ไทย' : 'English')) === 'English').reduce((s, x) => s + wc(x.t), 0);
    h += `<div class="small" style="margin-bottom:8px">${esc(dayLabel(daily.date))} · ${today.length} ประโยค · อังกฤษ ${en} คำ</div>`;
    if (miss.length) h += `<button class="btn ok wide" id="aiAll" style="margin:0 0 12px">+ เพิ่มทั้งหมดที่ยังไม่มี (${miss.length})</button>`;
    h += today.map(row).join('');
  }
  if (hist){
    const td = daily?.date;
    const byDay = {};
    for (const x of hist) if (x.date !== td) (byDay[x.date] ||= []).push(x);
    const ds = Object.keys(byDay).sort().reverse().slice(0, 14);
    if (ds.length){
      h += '<h3>ชุดก่อนหน้า</h3>';
      for (const d of ds) h += `<details><summary class="day">${esc(dayLabel(d))} · ${byDay[d].length} ประโยค</summary>${byDay[d].map(row).join('')}</details>`;
    }
  }
  body.innerHTML = h;
  const all = $('aiAll');
  if (all) all.onclick = () => importPhrases(JSON.stringify(daily.phrases.filter(x => x && x.t && !have.has(String(x.t).trim().toLowerCase()))));
}
$('aiBody').onclick = e => { const b = e.target.closest('[data-a]'); if (!b || b.disabled) return; const x = aiItems[+b.dataset.a]; importPhrases(JSON.stringify([{t: x.t, l: x.l, c: x.c, n: x.n}])); };
$('aiRe').onclick = async () => { toast('กำลังโหลด…'); await Promise.all([fetchDaily(), fetchHistory()]); renderAi(); toast(daily ? 'อัปเดตแล้ว' : 'โหลดไม่ได้ ลองต่อเน็ตนะคะ'); };

/* ---------- tiny zip (store) ---------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++){ let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = d => { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function makeZip(files){
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const f of files){
    const nm = enc.encode(f.name), crc = crc32(f.data), sz = f.data.length;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint32(14, crc, true); h.setUint32(18, sz, true); h.setUint32(22, sz, true); h.setUint16(26, nm.length, true);
    parts.push(new Uint8Array(h.buffer), nm, f.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, sz, true); c.setUint32(24, sz, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nm);
    off += 30 + nm.length + sz;
  }
  const cdSize = central.reduce((a,b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)]);
}
async function readZip(u){
  const v = new DataView(u.buffer, u.byteOffset, u.byteLength), dec = new TextDecoder(), out = {};
  let e = u.length - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('ไฟล์ zip เสีย');
  const n = v.getUint16(e + 10, true); let p = v.getUint32(e + 16, true);
  for (let i = 0; i < n; i++){
    const method = v.getUint16(p + 10, true), csz = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), lo = v.getUint32(p + 42, true);
    const name = dec.decode(u.subarray(p + 46, p + 46 + nl));
    const start = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true);
    let data = u.subarray(start, start + csz);
    if (method === 8){ data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()); }
    if (!name.endsWith('/')) out[name] = data;
    p += 46 + nl + xl + cl;
  }
  return out;
}

/* ---------- tabs ---------- */
function goTab(s){ document.querySelector(`.tab[data-s="${s}"]`)?.click(); }
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  if (mr) stopRec();
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x === t));
  document.querySelectorAll('.scr').forEach(s => s.classList.toggle('on', s.id === 's-' + t.dataset.s));
  $('fab').hidden = t.dataset.s !== 'bank';
  closeSheet();
  if (t.dataset.s === 'hist') renderHist();
  if (t.dataset.s === 'ai'){ renderAi(); fetchDaily(); fetchHistory(); }
});
function renderAll(){ renderToday(); renderBank(); renderHist(); showSug(); renderAi(); }

/* ---------- update banner ---------- */
function showBar(text, btn, fn){ $('uptext').textContent = text; $('upbtn').textContent = btn; $('upbtn').onclick = fn; $('upbar').hidden = false; }
const seen = LS.get('seenVersion', null);
if (seen && seen !== APP_VERSION) showBar(`อัปเดตแล้ว (เวอร์ชัน ${APP_VERSION}) ${WHATS_NEW}`, 'โอเค', () => $('upbar').hidden = true);
LS.set('seenVersion', APP_VERSION);
if ('serviceWorker' in navigator){
  navigator.serviceWorker.register('sw.js', {updateViaCache: 'none'}).then(reg => {
    const ask = w => showBar('มีเวอร์ชันใหม่', 'อัปเดต', () => { w.postMessage('skip'); $('upbar').hidden = true; });
    if (reg.waiting && navigator.serviceWorker.controller) ask(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) ask(w); });
    });
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 30 * 60 * 1000);
  }).catch(() => {});
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading) return; reloading = true; location.reload(); });
}

/* ---------- start ---------- */
document.addEventListener('dblclick', e => e.preventDefault(), {passive: false});
document.addEventListener('gesturestart', e => e.preventDefault());
(async () => {
  try {
    db = await openDB();
    navigator.storage?.persist?.().catch(() => {});
    await loadAll();
    await cleanupRecs();
  } catch (e){ toast('เปิดที่เก็บข้อมูลไม่ได้: ' + (e.message || e)); }
  renderAll();
  fetchDaily(); fetchHistory();
  let lastDay = dkey();
  document.addEventListener('visibilitychange', async () => { if (document.visibilityState === 'visible' && dkey() !== lastDay){ lastDay = dkey(); await cleanupRecs(); renderAll(); } });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') fetchDaily(); });
  const lb = LS.get('lastBackup', 0);
  if (phrases.length >= 5 && Date.now() - lb > 7 * 864e5) setTimeout(() => toast('ไม่ได้สำรองข้อมูลมา 7 วันแล้ว กด ⚙︎ ในหน้าประวัติ'), 1500);
})();
}
