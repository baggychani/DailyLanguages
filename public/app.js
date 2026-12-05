import { VERSION, lastOpenStr, parseDateInput, DATE_CHARS, wordsOf, parsePaste, renderHindi, esc, fmtDate, weekday, todayStr, noteToHTML, noteToPlain, tagList, partList, partsStr, remapNoteChips, setHtmlLang, setStudyTime } from './shared.js';
import * as BOOT from './boot.js'; // 이름으로 꺼내면 예전 서버의 boot.js에 없는 값 하나로 화면 전체가 멈춤
import { langOf, APP_NAME } from './lang.js';
import { initLangMenu, langSettingsHTML, bindLangSettings, titleLangHTML, bindTitleLang } from './langmenu.js';
import { safeReload } from './reload.js';
import { $, $$, debounce, ask } from './dom.js';
import { renderRoman, romanizeWord } from './roman.js';
import { stressIndex } from './stress.js';
import { initMemo, memoToolbarHTML, serializeNote, refreshEmpty, reapplySelection, clearSelection, refreshSelBand, refreshMemoLinks } from './memo.js';
import { drawLinks, linkWords } from './links.js';
import { loadSync, syncSettingsHTML, openSyncModal, showSyncWall, releaseOnClose } from './sync.js';
import { drawMarks, hasMark, drawBand, applyBreakSpace, drawGaps, fitGloss } from './marks.js';
import { parseCode, toCode, promptFor, planApply, exampleCode } from './dhcode.js';
import { themeSettingsHTML, bindThemeSettings } from './themeset.js';
import { syncPrefs, savePref } from './prefs.js';
import { profileButton, loadProfile, identitySettings, bindIdentity, currentNickname } from './profile.js';
import { bookHTML, createGuide, trackStudy, BOOK_ON } from './book.js';
import { ttsSettingsHTML, bindTTSSettings, makeLabel } from './ttsset.js';
import { loadTTS, ttsState, speak, playFile, stopSpeak, nowPlaying, onNow, needsVoiceFile } from './tts.js';
import { renderAudioPage } from './audiopage.js';
import { ai, initAI, loadAI, syncAI, toggleAI, aiSelect, askForCode, askAboutSentence, settingsHTML as aiSettingsHTML, bindSettings as bindAISettings, AI_ICON } from './ai.js';

const { BOOT_LANG, BOOT_START, BOOT_PICK, BOOT_FP } = BOOT;
if (BOOT.LAB_HEADERS) setStudyTime(BOOT.LAB_TIME);

// 지금 언어 (lang.js). 힌디어 전용이던 것은 전부 L에서
const L = langOf(BOOT_LANG), E = L.ex;
setHtmlLang(L.html);
document.documentElement.dataset.lang = L.id;
document.title = `${APP_NAME} - ${L.name}를 하루에 5문장씩`; // 앱은 하나, 언어는 그 안의 공간 (DailyHindi 같은 이름은 파일 이름에만)
initLangMenu(L, { beforeSwitch: (task) => withSavedNotes(task), headers: BOOT.LAB_HEADERS });
let simulation = '';
const labCheck = BOOT.LAB_HEADERS && document.documentElement.dataset.labCheck;
if (labCheck) {
  window.appTheme.set(labCheck === 'dark' ? 'dark' : 'light');
  const style = document.createElement('style');
  style.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';
  document.head.append(style);
}
if (BOOT.LAB_HEADERS && !labCheck) import('./lab.js').then(({ initLab }) => initLab(BOOT.LAB_HEADERS, BOOT.LAB_TIME, withSavedNotes, mode => {
  const old = simulation;
  simulation = mode;
  if (old === 'save') { retryNotes(); retrySaves(); }
  if (old === 'empty' && state.route.name === 'search') go();
  if (mode === 'empty') {
    const hash = '#/search?q=' + encodeURIComponent('연습');
    if (location.hash === hash) go(); else location.hash = hash;
  }
  if (mode.startsWith('ai-') || mode === 'offline' || old.startsWith('ai-') || old === 'offline') {
    loadAI().then(() => { if (mode && mode === simulation && (mode.startsWith('ai-') || mode === 'offline')) toggleAI(true); });
  }
}));

const main = $('#main');
const pop = $('#pop');

const state = { days: [], stats: null, day: null, route: {} };
const guide = createGuide({ api, lang: L, nickname: currentNickname, state });
let phState = null; // 열려 있는 구 뜻 팝업 { sid, id, gloss, note }

// ───────────────────────── api
async function api(method, url, body) {
  if (simulation === 'empty' && url.startsWith('/api/search?')) return { items: [] };
  if (simulation === 'save' && method !== 'GET') {
    const msg = '저장 실패 실험 중이에요. 상단에서 실험을 끝낸 뒤 다시 저장하세요.';
    toast(msg);
    throw Object.assign(new Error(msg), { status: 503 });
  }
  let r;
  const file = body instanceof Blob || body instanceof ArrayBuffer; // 파일 그대로 보내기 (불러오기)
  const json = body && !file ? JSON.stringify(body) : null;
  try {
    r = await fetch(url, {
      method,
      headers: { ...BOOT.LAB_HEADERS, 'x-dh-lang': L.id, ...(body ? { 'content-type': file ? 'application/octet-stream' : 'application/json' } : {}) },
      body: body ? (file ? body : json) : undefined,
      keepalive: !!json && new TextEncoder().encode(json).length < 60000, // 한글도 바이트 단위로 계산
    });
  } catch (e) {
    $('#offline').hidden = false;
    throw e;
  }
  $('#offline').hidden = true;
  // 기기 연동: 다른 컴퓨터가 쓰는 중 등 → 가림막 (오류 알림 대신)
  if (r.status === 423) {
    showSyncWall((await r.json().catch(() => null))?.sync);
    throw Object.assign(new Error('sync'), { status: 423 });
  }
  // 다른 창에서 언어를 바꿈 → 이 화면은 낡았으니 새로 불러옴 (메모 초안은 언어별로 보관돼 있음)
  if (r.headers.get('x-dh-lang-changed')) { safeReload(); throw Object.assign(new Error('lang'), { status: 409 }); }
  if (!r.ok) {
    const msg = await r.text();
    toast(esc(msg || '오류가 났어요'));
    throw Object.assign(new Error(msg), { status: r.status });
  }
  return r.json();
}

// 저장 실패(연결 끊김·서버 오류) → 같은 것(key)을 나중에 다시 보냄. 새로 저장하면 예전 재시도는 버림
const pendingSaves = new Map();
const retryable = (e) => !e?.status || e.status >= 500;
function keepForRetry(key, e, fn) {
  if (retryable(e)) pendingSaves.set(key, fn);
}
async function retrySaves() {
  for (const [key, fn] of [...pendingSaves]) {
    if (pendingSaves.get(key) !== fn) continue;
    pendingSaves.delete(key);
    try { await fn(); } catch { break; } // 실패하면 fn이 다시 넣어 둠
  }
}

let toastTimer;
function toast(html, ms = 2600) {
  const t = $('#toast');
  t.innerHTML = html;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

function autosize(el) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

// ───────────────────────── routing
function parseRoute() {
  const h = location.hash.slice(1);
  if (h.startsWith('/search')) return { name: 'search', q: new URLSearchParams(h.split('?')[1] || '').get('q') || '' };
  if (h.startsWith('/vocab')) return { name: 'vocab' };
  if (h === '/saved') return { name: 'saved' };
  if (h === '/book' && BOOK_ON) return { name: 'book' }; // 숨긴 동안은 오늘로
  if (h === '/audio' || h === '/settings/ai/tts/files') return { name: 'audio' };
  if (h.startsWith('/help')) return { name: 'help' };
  if (h === '/settings' || h.startsWith('/settings/')) {
    const [, , sec, target] = h.split('/');
    const legacy = new Map([['tts', 'ai'], ['lang', 'learning'], ['files', 'data'], ['theme', 'appearance'], ['devices', 'profile']]);
    return { name: 'settings', sec: legacy.get(sec) || sec, target: legacy.has(sec) ? sec : target };
  }
  // focus=문장-단어 (단어 팝업) 또는 문장-시작-끝 (구 뜻 팝업)
  const m = h.match(/^\/day\/(\d{4}-\d{2}-\d{2})(?:\?(?:focus=(\d+)-(\d+)(?:-(\d+))?|sent=(\d+)))?/);
  return { name: 'day', date: m ? m[1] : todayStr(), focus: m?.[2] ? { sid: Number(m[2]), idx: Number(m[3]), b: m[4] != null ? Number(m[4]) : null } : null, sent: m?.[5] };
}

// 화면 이동 순번: 느린 응답이 나중에 도착해도 이미 다른 화면으로 넘어갔으면 그리지 않음
let navSeq = 0;
const stale = (my) => my !== navSeq;
const dayViewCurrent = (my, date) => {
  const route = parseRoute();
  return !stale(my) && route.name === 'day' && route.date === date;
};

function refreshCurrentDay(day, my) {
  if (!dayViewCurrent(my, day.date)) return;
  state.day = day;
  renderDay();
}

async function go() {
  const my = ++navSeq;
  const saving = retryNotes();
  closePop();
  closePhrase();
  clearSelection();
  state.route = parseRoute();
  guide.clear();
  if (state.route.name === 'book') {
    await saving;
    const { days, stats } = await api('GET', '/api/days');
    if (stale(my)) return;
    main.innerHTML = bookHTML(L, days, stats, currentNickname());
    main.scrollTop = 0;
    $('#book-tour').onclick = guide.replay;
    trackStudy('book');
  } else if (state.route.name === 'help') {
    renderHelp();
  } else if (state.route.name === 'settings') {
    await renderSettings(my);
  } else if (state.route.name === 'search') {
    $('#q').value = state.route.q;
    await renderSearch(state.route.q, my);
  } else if (state.route.name === 'audio') {
    await renderAudioPage(main, { api, toast, L, stale: () => stale(my) });
  } else if (state.route.name === 'vocab') {
    await renderVocab(my);
  } else if (state.route.name === 'saved') {
    main.scrollTop = 0;
    await renderSaved(my);
  } else {
    // 미래 날짜는 열 수 없음 (미리 채워 넣기 금지, 밤 9시부터는 다음 날만 미리) → 오늘로
    if (state.route.date > lastOpenStr()) { location.replace(`#/day/${todayStr()}`); return; }
    const date = state.route.date;
    await saving;
    if (!dayViewCurrent(my, date) || !(await openDay(date, my))) return;
    if (state.route.focus) focusWord(state.route.focus);
    if (state.route.sent) {
      const el = $(`.sent[data-id="${state.route.sent}"]`, main);
      if (el) {
        el.scrollIntoView({ block: 'start' });
        $('.bookmark', el)?.focus({ preventScroll: true });
      }
    }
  }
  renderSide();
  drawNow();
  if (!stale(my)) syncAI(); // ChatGPT 패널: 날짜 화면에서만
}

// 지금 재생 중: 그 문장이 안 보이는 화면으로 넘어가면 사이드바 아래에 작은 카드 (누르면 그 문장으로, ■ 정지)
const STOP_IC = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor"/></svg>';
function drawNow() {
  const el = $('#nowplay'), p = nowPlaying(), r = state.route;
  const here = p && (p.from === 'audio' ? r?.name === 'audio' : r?.name === 'day' && r.date === p.date);
  if (!p || here) { el.hidden = true; el.innerHTML = ''; return; }
  el.innerHTML = `<a class="np-go" href="#/day/${p.date}?sent=${p.sid}" title="이 문장으로">
      <span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
      <span class="np-t"><b lang="${L.html}">${esc(p.text)}</b><small>${fmtDate(p.date, 'short')} · ${p.n}번</small></span></a>
    <button class="np-x" data-np="stop" title="정지" aria-label="정지">${STOP_IC}</button>`;
  el.hidden = false;
}
onNow(drawNow);
$('#nowplay').addEventListener('click', (e) => { if (e.target.closest('[data-np="stop"]')) stopSpeak(); });

/** 단어장에서 넘어왔을 때: 해당 단어로 스크롤하고 팝업 열기 (b가 있으면 그 구의 구 뜻 팝업) */
function focusWord({ sid, idx, b }) {
  const el = $(`.sent[data-id="${sid}"] .w[data-i="${idx}"]`, main);
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  const p = b != null ? findSent(sid)?.phrases?.find((x) => x.a === idx && x.b === b) : null;
  const my = navSeq;
  setTimeout(() => {
    if (!stale(my) && el.isConnected) p ? openPhrase(sid, p.id) : openPop(sid, idx, el);
  }, 180);
}
window.addEventListener('hashchange', go);

// ───────────────────────── sidebar
async function loadDays() {
  const r = await api('GET', '/api/days');
  state.guide = BOOK_ON && r.guide; // 안내를 숨긴 동안은 붙여넣기 칸에 바로 커서
  guide.progress(state.stats, r.stats);
  state.days = r.days;
  // 오늘 5문장을 채운 바로 그 순간에만 점화 애니메이션 (다른 언어로 이미 켜져 있으면 그대로)
  if (state.stats && !state.stats.done && r.stats.done) state.ignite = true;
  state.stats = r.stats;
  renderSide();
  guide.draw();
}

function renderSide() {
  const cur = state.route.name === 'day' ? state.route.date : null;
  const today = todayStr();
  $('#todayLabel').textContent = fmtDate(today, 'short');
  $('#goToday').classList.toggle('on', cur === today);
  $('#goVocab').classList.toggle('on', state.route.name === 'vocab');
  $('#goSaved').classList.toggle('on', state.route.name === 'saved');
  $('#goBook').classList.toggle('on', state.route.name === 'book');
  $('#bookCount').textContent = state.stats?.sentences || '';
  $('#goHelp').classList.toggle('on', state.route.name === 'help');
  $('#goSettings').classList.toggle('on', state.route.name === 'settings' || state.route.name === 'audio'); // TTS 파일 관리는 설정 안
  $('#vocabLabel').textContent = state.stats?.words || '';

  let html = '', month = '';
  for (const d of state.days) {
    const m = d.date.slice(0, 7);
    if (m !== month) {
      month = m;
      html += `<div class="month">${m.slice(0, 4)}년 ${Number(m.slice(5))}월</div>`;
    }
    html += `<button class="nav day ${d.date === cur ? 'on' : ''}" data-date="${d.date}">
      <span>${fmtDate(d.date, 'short')}</span><span class="day-wd">${weekday(d.date)}</span>
      ${d.ontime >= 5 ? '<span class="full" title="5문장 완료"></span>' : d.n >= 5 ? '<span class="full late" title="5문장 · 늦게 채움"></span>' : ''}
      <span class="n">${d.n}</span></button>`;
  }
  $('#days').innerHTML = html || `<div class="month">아직 기록이 없어요</div>`;

  const s = state.stats;
  if (s) {
    $('#foot').innerHTML = streakHTML(s) + profileButton();
    if (state.ignite) { state.ignite = false; $('#foot .streak')?.classList.add('ignite'); }
  }
}

// ───────────────────────── 연속 기록 카드
// 불꽃은 앱 전체에 하나: 그날 한 언어에서 5문장이면 완료 (언어를 합쳐 세지 않음). "오늘 n/5"와 아래 숫자는 지금 언어.
// 이정표: 7일 → 속불, 30일 → 빛번짐, 100일 → 더 큰 불꽃
const FLAME = `<svg class="flame" viewBox="0 0 24 24" aria-hidden="true">
  <path class="outer" d="M12.3 2c.5 3-1.1 4.7-2.7 6.4C8 10.1 6.3 12 6.3 15.1c0 3.6 2.6 6.4 5.9 6.4s5.9-2.8 5.9-6.4c0-2.5-1.1-4.4-2.5-5.9-.2 1.4-.9 2.4-2 3 .5-3.9-.7-7.6-1.3-10.2z"/>
  <path class="core" d="M12.2 12.6c-1.4 1.3-2.4 2.4-2.4 4 0 1.5 1.1 2.7 2.4 2.7s2.4-1.2 2.4-2.7c0-1.5-1-2.7-2.4-4z"/>
</svg>`;
const WK = ['월', '화', '수', '목', '금', '토', '일'];

function streakHTML(s) {
  const lit = s.done ?? s.today >= s.goal; // 어느 언어든 오늘 완료
  const mineDone = s.today >= s.goal;       // 지금 언어로 완료
  const tier = s.streak >= 100 ? 3 : s.streak >= 30 ? 2 : s.streak >= 7 ? 1 : 0;
  const today = todayStr();
  const dots = s.week.map((w, i) => {
    const st = w.st === 'none' && w.date > today ? 'future' : w.st;
    // 다른 언어도 쓴 날은 언어별로 (힌디어 3 · 스페인어 5)
    const by = (w.by || []).filter((x) => langOf(x.id));
    const what = by.length && (by.length > 1 || by[0].id !== L.id) ? by.map((x) => `${langOf(x.id).name} ${x.n}`).join(' · ') : `${w.n}문장`;
    const tip = `${fmtDate(w.date, 'short')} · ${what}${st === 'late' ? ' · 늦게 채움' : ''}`;
    return `<span class="wd ${st}${w.date === today ? ' today' : ''}" title="${esc(tip)}"><i></i><em>${WK[i]}</em></span>`;
  }).join('');
  return `
    <div class="streak ${lit ? 'lit' : ''} tier-${tier}">
      <div class="st-top">
        ${FLAME}
        <div class="st-num"><b>${s.streak}</b><span>일 연속</span></div>
        <div class="st-today ${mineDone ? 'done' : ''}">${mineDone ? '오늘 완료' : `오늘 <b>${s.today}</b>/${s.goal}`}</div>
      </div>
      <div class="st-week">${dots}</div>
      <div class="st-meta">최고 ${s.best}일 · 문장 ${s.sentences} · 단어 ${s.words}</div>
    </div>`;
}

$('#days').addEventListener('click', (e) => {
  const b = e.target.closest('[data-date]');
  if (b) location.hash = `/day/${b.dataset.date}`;
});
$('#goToday').addEventListener('click', () => (location.hash = `/day/${todayStr()}`));
$('#goVocab').addEventListener('click', () => (location.hash = '/vocab'));
$('#goSaved').addEventListener('click', () => (location.hash = '/saved'));
$('#goBook').addEventListener('click', () => (location.hash = '/book'));
$('#goBook').hidden = !BOOK_ON;
$('#goHelp').addEventListener('click', () => (location.hash = '/help'));
$('#goSettings').addEventListener('click', () => (location.hash = '/settings'));
// 다른 날짜 열기: 그 자리에 날짜 칸 + 아래에 달력. 숫자로 치면(12.3 · 1203 · 3) 달력이 그 날로 따라가고 Enter로 열기,
// 달력 날짜를 눌러도 열림. Esc·다른 곳 누르면 닫힘. 칸에는 숫자·. / - 만 (한글은 조합 끝날 때 지움 — Enter 두 번 막기)
// 미래(열 수 있는 마지막 날 뒤)는 막음 — 앱을 켜 둔 채 날이 바뀌어도 열 때마다 다시 계산
const goDate = $('#goDate'), dateForm = $('#dateForm'), dateIn = $('#dateIn'), dateCal = $('#dateCal');
let calMonth = ''; // 달력에 보이는 달 'YYYY-MM'
const shownDate = () => (state.route.name === 'day' ? state.route.date : todayStr());
function drawCal(pick) {
  const last = lastOpenStr(), today = todayStr();
  const [y, mo] = calMonth.split('-').map(Number);
  const dots = new Map((state.days || []).map((d) => [d.date, d.ontime >= 5 ? 'full' : d.n >= 5 ? 'full late' : d.n ? 'has' : '']));
  const first = new Date(y, mo - 1, 1), lead = first.getDay();
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const x = new Date(y, mo - 1, 1 - lead + i), d = todayStr(x), dot = dots.get(d);
    const cls = [x.getMonth() !== mo - 1 && 'out', d === today && 'today', d === pick && 'on'].filter(Boolean).join(' ');
    cells += `<button type="button" class="${cls}" data-d="${d}" ${d > last ? 'disabled' : ''}>${x.getDate()}${dot ? `<i class="${dot}"></i>` : ''}</button>`;
  }
  dateCal.innerHTML = `<div class="dc-head"><b>${y}년 ${mo}월</b>
    <button type="button" class="ibtn" data-m="-1" aria-label="이전 달">‹</button>
    <button type="button" class="ibtn" data-m="1" aria-label="다음 달" ${todayStr(new Date(y, mo, 1)) > last ? 'disabled' : ''}>›</button></div>
    <div class="dc-wd">${[...'일월화수목금토'].map((w) => `<span>${w}</span>`).join('')}</div>
    <div class="dc-grid">${cells}</div>`;
}
function readDate() {
  const v = parseDateInput(dateIn.value);
  if (v) calMonth = v.slice(0, 7);
  drawCal(v || shownDate());
  return v;
}
function pickDay(v) {
  if (v > lastOpenStr()) { toast('미래 날짜는 열 수 없어요'); return; }
  closeDate();
  location.hash = `/day/${v}`;
}
function closeDate() { dateForm.hidden = dateCal.hidden = true; goDate.hidden = false; dateIn.value = ''; }
goDate.addEventListener('click', () => {
  goDate.hidden = true;
  dateForm.hidden = dateCal.hidden = false;
  dateCal.style.top = `${dateForm.offsetTop + dateForm.offsetHeight + 4}px`;
  calMonth = shownDate().slice(0, 7);
  readDate();
  dateIn.focus();
});
function onlyDateChars() {
  const v = dateIn.value.replace(DATE_CHARS, '');
  if (v !== dateIn.value) dateIn.value = v;
  readDate();
}
dateIn.addEventListener('input', (e) => { if (!e.isComposing) onlyDateChars(); });
dateIn.addEventListener('compositionend', onlyDateChars);
dateIn.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeDate(); } });
dateIn.addEventListener('blur', closeDate);
dateCal.addEventListener('mousedown', (e) => e.preventDefault()); // 달력을 눌러도 칸에서 포커스가 안 빠지게 (빠지면 닫힘)
dateCal.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  if (b.dataset.d) { pickDay(b.dataset.d); return; }
  const [y, mo] = calMonth.split('-').map(Number);
  calMonth = todayStr(new Date(y, mo - 1 + Number(b.dataset.m), 1)).slice(0, 7);
  drawCal(parseDateInput(dateIn.value) || shownDate());
});
dateForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const v = readDate();
  if (v) pickDay(v);
});
$('#foot').addEventListener('click', (e) => {
  if (e.target.closest('.profile-link')) {
    if (location.hash === '#/settings/profile') main.scrollTop = 0;
    else location.hash = '/settings/profile';
  }
});

async function fileAction(e) {
  const a = e.target.closest('[data-act]');
  if (!a) return;
  if (a.dataset.act === 'folder') api('POST', '/api/open-folder');
  // 백업: 파일 하나(DailyHindi-날짜.db)로 내려받기 → 다른 컴퓨터에서 "불러오기"
  if (a.dataset.act === 'backup') {
    try {
      await withSavedNotes(async () => {
        const r = await fetch('/api/backup', { headers: { 'x-dh-lang': L.id } });
        if (!r.ok) throw new Error('backup failed');
        const url = URL.createObjectURL(await r.blob());
        Object.assign(document.createElement('a'), { href: url, download: `${L.app}-${todayStr()}.db` }).click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      });
      toast('백업 파일을 내려받았어요');
    } catch { toast('백업을 완료하지 못했어요. 메모 저장 상태와 연결을 확인해 주세요.'); }
  }
  if (a.dataset.act === 'restore') pickRestore();
}

// 불러오기: 파일 고르기 → 서버가 검사해서 요약 → 확인 창 → 교체 → 새로고침
function pickRestore() {
  const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.db' });
  inp.addEventListener('change', async () => {
    const f = inp.files?.[0];
    if (!f) return;
    const buf = await f.arrayBuffer();
    const r = await api('POST', '/api/restore?apply=0', buf);
    openRestoreModal(f.name, buf, r.incoming, r.current);
  });
  inp.click();
}

function openRestoreModal(name, buf, inc, cur) {
  closePop();
  const span = (x) => (x?.sentences ? `${fmtDate(x.first, 'short')} – ${fmtDate(x.last, 'short')}` : '');
  const row = (label, x) => `
    <div class="rs-row"><span class="rs-k">${label}</span>
      <span class="rs-v"><b>${x?.sentences ?? 0}</b>문장 · ${x?.days ?? 0}일${x?.sentences ? ` <em>${span(x)}</em>` : ''}<br>
      <small>단어 표시 ${x?.words ?? 0} · 화살표 ${x?.links ?? 0}</small></span></div>`;
  const wrap = document.createElement('div');
  wrap.className = 'overlay';
  wrap.innerHTML = `
    <div class="modal rs">
      <h2>백업 불러오기</h2>
      <p class="sub">${esc(name)}</p>
      ${row('불러올 파일', inc)}
      ${row('지금 데이터', cur)}
      <p class="rs-note">지금 데이터는 지워지지 않고 <code>data/backups</code>에 보관한 뒤 바꿔요.</p>
      <div class="row"><button class="btn primary" data-act="go">불러오기</button><button class="btn ghost" data-act="close">취소</button></div>
    </div>`;
  document.body.appendChild(wrap);
  wrap.addEventListener('click', async (e) => {
    if (e.target === wrap || e.target.closest('[data-act="close"]')) return wrap.remove();
    const go = e.target.closest('[data-act="go"]');
    if (!go) return;
    go.disabled = true;
    go.textContent = '불러오는 중…';
    try {
      await withSavedNotes(async () => {
        await api('POST', '/api/restore?apply=1', buf);
        noteSavers.clear();
        persistNoteDrafts();
        location.reload();
      });
    } catch { go.disabled = false; go.textContent = '불러오기'; }
  });
}
const doSearch = debounce((q) => {
  location.hash = q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : `/day/${todayStr()}`;
}, 350);
$('#q').addEventListener('input', (e) => doSearch(e.target.value));

// ───────────────────────── day page
async function openDay(date, my) {
  const [day] = await Promise.all([api('GET', `/api/day/${date}`), ttsState() ? null : loadTTS(L.id).catch(() => null)]);
  if (stale(my)) return false;
  state.day = day;
  renderDay();
  return true;
}

const findSent = (id) => state.day?.sentences.find((s) => s.id === Number(id));

function renderDay() {
  const d = state.day;
  const n = d.sentences.length;
  const range = n ? ` · 문장 #${d.offset + 1}${n > 1 ? `–${d.offset + n}` : ''}` : '';
  main.innerHTML = `
    <div class="page">
      <div class="crumb">Day ${d.dayNo}${range}</div>
      <h1 class="title">${fmtDate(d.date, 'short')} <span class="title-wd">${weekday(d.date)}요일</span><span class="dayarrows">
          <button class="ibtn" data-act="prev" title="이전 날">‹</button>
          <button class="ibtn" data-act="next" title="다음 날" ${d.date >= lastOpenStr() ? 'disabled' : ''}>›</button>
        </span></h1>
      <div class="meta">
        ${n ? aidButton() : ''}
        <span class="saving" id="saving"></span>
        <span class="sp"></span>
        ${n ? ttsBtnHTML() : ''}
        <button class="btn ai-tog" data-act="ai" title="ChatGPT (Ctrl+J)">${AI_ICON}ChatGPT</button>
        <button class="btn primary" data-act="pdf" ${n ? '' : 'disabled'}>
          <svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 1.8h5.2L12.4 5v9.2H4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M9 1.8V5.3h3.4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
          PDF 생성</button>
      </div>
      <section id="day-guide" hidden></section>
      <div id="sents">${d.sentences.map(sentHTML).join('')}</div>
      <div id="pastebox">${n ? ADD_ROW : pasteHTML(true)}</div>
    </div>`;
  $$('.note', main).forEach((n) => { refreshEmpty(n); markXref(n); });
  updateNoteStatus();
  closeLinkMenu();
  $$('.sent .hi', main).forEach(watchHi);
  drawAllLinks();
  refreshMemoLinks();
  bindPaste();
  guide.draw();
  syncAI();
}

function sentHTML(s, i) {
  return `
  <section class="sent" data-id="${s.id}">
    <div class="gut">
      <div class="num">${i + 1}</div>
      ${bookmarkHTML(s.id, !!s.saved_at)}
      <button class="more" data-act="menu" title="문장 메뉴">⋯</button>
    </div>
    <div class="body">${sentBodyHTML(s)}</div>
    ${speakerHTML(s)}
  </section>`;
}

const STAR_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m8 1.5 2 4.1 4.5.7-3.2 3.2.7 4.5L8 11.9 4 14l.7-4.5-3.2-3.2 4.5-.7z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';

// ───────────────────────── 문장 소리 (Azure로 만든 파일, 연결 전에는 브라우저 음성으로 듣기만)
// 설정의 TTS 엔진으로 만듦: Azure(기본 음성 남성·여성) · Google 번역 · 브라우저(파일 없이 읽기만). 재생은 지금 엔진 파일, 없으면 다른 파일
const SPK_ICON = '<svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path class="spk-b" d="M2.6 6.1v3.8h2.5l3.3 2.8V3.3L5.1 6.1z"/><path class="spk-w" d="M10.7 6a2.9 2.9 0 0 1 0 4M12.5 4.3a5.4 5.4 0 0 1 0 7.4"/></svg>';
/** 만들 음성 자리 m·f(Azure)·g(Google), 못 만들면 null — 서버가 정해 줌 */
const makeV = () => ttsState()?.make || null;
/** 이 문장에서 들을 소리 { v, a } (없으면 null) */
const pickAudio = (s) => {
  const u = makeV(), v = u && s?.audio?.[u] ? u : ['m', 'f', 'g'].find((x) => s?.audio?.[x]);
  return v ? { v, a: s.audio[v] } : null;
};
const audioUrl = (sid, v, a) => `/api/audio/${sid}/${v}?lang=${L.id}&v=${encodeURIComponent(a.at || '')}`;
/** 만들 문장: 소리가 없거나 문장이 바뀐 것 */
const needAudio = (sents, voice = makeV()) => sents.filter((s) => needsVoiceFile(s, voice));

function speakerHTML(s) {
  const a = pickAudio(s)?.a;
  const title = a ? (a.changed ? '재생 · 문장이 바뀜' : '재생') : makeV() ? 'TTS 생성' : '듣기';
  const np = nowPlaying(), on = np?.from === 'day' && np.sid === s.id; // 다른 화면에 갔다 와도 재생 중 표시 유지
  return `<button type="button" class="spk${a ? ' has' : ''}${a?.changed ? ' changed' : ''}${on ? ' playing' : ''}" data-act="speak" data-sid="${s.id}" title="${title}" aria-label="${title}">${SPK_ICON}</button>`;
}
// 날짜 머리 오른쪽 TTS 버튼 (둘로 나뉨): 왼쪽 = 그날 TTS 생성 N (다 있으면 ✓), 오른쪽 = 지금 음성 이름 → 설정 TTS
// 엔진·남성/여성 고르기는 설정 카드에만 (메타 줄에 설정 토글을 두지 않고, 같은 고르기를 두 군데 두지 않음)
// 파일을 못 만드는 엔진: 브라우저는 버튼 없음(스피커가 바로 읽음), Azure 연결 전이면 "Azure 연결"만
const TTS_IC = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2.6 6.1v3.8h2.5l3.3 2.8V3.3L5.1 6.1z" fill="currentColor"/><path d="M10.7 6a2.9 2.9 0 0 1 0 4M12.5 4.3a5.4 5.4 0 0 1 0 7.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
const GO_IC = '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="m6 3.8 4.2 4.2L6 12.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHECK = '<svg class="ck" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function ttsA() {
  const v = makeV(), need = needAudio(state.day.sentences).length;
  const title = need ? `${need}문장 TTS 생성` : '모두 만들었어요';
  return `<button class="btn split-a${need ? '' : ' idle'}" data-act="mkaudio" ${need ? '' : 'aria-disabled="true"'} title="${title}">${TTS_IC}${need ? `TTS 생성 ${need}` : 'TTS'}${!need && v ? CHECK : ''}</button>`;
}
function ttsB() {
  const lab = makeLabel(ttsState());
  return `<a class="btn split-b" href="#/settings/ai/tts" title="${esc(lab.full)} · TTS 설정">${esc(lab.name)}${GO_IC}</a>`;
}
function ttsBtnHTML() {
  const st = ttsState();
  if (makeV()) return `<span class="split ttsbtn">${ttsA()}${ttsB()}</span>`;
  if (st?.provider === 'azure') return `<span class="ttsbtn"><a class="btn" href="#/settings/ai/tts" title="Azure 연결 필요 · TTS 설정">${TTS_IC}Azure 연결</a></span>`;
  return '<span class="ttsbtn"></span>';
}
/** TTS 버튼 다시 그림. 만드는 중에는 왼쪽(진행)은 그대로 */
function drawTtsBtn() {
  const tb = $('.meta .ttsbtn', main);
  if (!tb) return;
  if (audioJob && $('.split-a', tb)) { $('.split-b', tb)?.replaceWith(document.createRange().createContextualFragment(ttsB())); return; }
  tb.outerHTML = ttsBtnHTML();
}
/** 스피커·머리 TTS 버튼만 다시 그림 (문장 본문은 그대로) */
function refreshAudioUI() {
  if (state.route.name !== 'day' || !state.day) return;
  for (const s of state.day.sentences) { const b = $(`.sent[data-id="${s.id}"] .spk`, main); if (b) b.outerHTML = speakerHTML(s); }
  drawTtsBtn();
}
const spkState = (sid) => (st) => {
  const b = $(`.sent[data-id="${sid}"] .spk`, main);
  b?.classList.toggle('playing', st === 'playing');
  b?.classList.toggle('busy', st === 'loading');
};
async function makeSentAudio(sid, voice = makeV()) {
  const r = await api('POST', `/api/audio/${sid}`, { voice });
  const s = findSent(sid);
  if (s) s.audio = r.audio;
  return r;
}
/** 재생 중 카드에 보일 것: 어느 날 몇 번 문장인지 (그날 안의 번호 — 문장 옆 숫자·TTS 파일 화면과 같게) */
const sentInfo = (s) => ({ sid: s.id, date: state.day.date, n: state.day.sentences.indexOf(s) + 1, text: s.hi, from: 'day' });
async function onSpeak(sid) {
  if (simulation === 'voice' || simulation === 'offline') return toast('음성을 만들지 못했어요. 연결을 확인한 뒤 다시 시도하세요.');
  if (simulation === 'key') return toast('음성 서비스 API 키가 없어요. 개발실에는 실제 키를 입력하지 마세요.');
  const s = findSent(sid);
  if (!s?.hi.trim()) return;
  const p = pickAudio(s), info = sentInfo(s);
  if (p) return playFile(audioUrl(sid, p.v, p.a), { key: `s${sid}${p.v}`, onState: spkState(sid), info }).catch(() => {});
  if (!makeV()) return speak(s.hi, { lang: L.id, provider: 'browser', onState: spkState(sid), info }).catch((e) => toast(esc(e.message)));
  const b = $(`.sent[data-id="${sid}"] .spk`, main);
  b?.classList.add('busy');
  try {
    await makeSentAudio(sid);
    refreshAudioUI();
    const made = pickAudio(findSent(sid));
    if (made) playFile(audioUrl(sid, made.v, made.a), { key: `s${sid}${made.v}`, onState: spkState(sid), info }).catch(() => {});
  } catch {} finally { $(`.sent[data-id="${sid}"] .spk`, main)?.classList.remove('busy'); }
}
// 하루치 한 번에 (머리의 "소리 만들기 N"). 만드는 중에 다시 누르면 멈춤
let audioJob = null;
async function makeDayAudio(btn) {
  if (audioJob) { audioJob.stop = true; return; }
  const voice = makeV();
  const list = voice ? needAudio(state.day.sentences, voice) : [];
  if (!list.length) return;
  const job = (audioJob = { stop: false });
  let done = 0;
  try {
    for (const s of list) {
      if (job.stop || !findSent(s.id)) break;
      btn.textContent = `멈춤 ${done}/${list.length}`;
      $(`.sent[data-id="${s.id}"] .spk`, main)?.classList.add('busy');
      try { await makeSentAudio(s.id, voice); } catch { break; }
      done++;
      const b = $(`.sent[data-id="${s.id}"] .spk`, main);
      if (b) b.outerHTML = speakerHTML(findSent(s.id));
    }
  } finally {
    audioJob = null;
    refreshAudioUI();
    if (done) toast(`TTS ${done}개를 만들었어요`);
  }
}

function bookmarkHTML(id, saved) {
  const title = saved ? '즐겨찾기 해제' : '즐겨찾기 추가';
  return `<button type="button" class="bookmark" data-act="bookmark" data-sid="${id}" aria-pressed="${saved}" aria-label="문장 즐겨찾기" title="${title}">${STAR_ICON}</button>`;
}

// ───────────────────────── 설정
const settingsTabs = [
  ['profile', '프로필 및 기기'], ['appearance', '화면 및 모양'], ['learning', '학습'],
  ['ai', 'AI 및 음성'], ['data', '데이터 관리'],
];

async function renderSettings(my) {
  const { sec, target } = state.route;
  const active = settingsTabs.find(([id]) => id === sec)?.[0] || 'profile';
  // 탭을 오갈 때 입력 중인 프로필을 유지하고, 처음 여는 탭만 그린다.
  if (!$('.settings-page', main)) {
    main.innerHTML = `<div class="page settings-page">
      <h1 class="title">설정</h1>
      <nav class="settings-tabs" aria-label="설정 섹션">
        ${settingsTabs.map(([id, label]) => `<a href="#/settings/${id}" data-tab="${id}">${label}</a>`).join('')}
      </nav>
      ${settingsTabs.map(([id, label]) => `<section data-settings="${id}" aria-label="${label}" hidden></section>`).join('')}
    </div>`;
  }
  for (const link of $$('.settings-tabs a', main)) {
    if (link.dataset.tab === active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const group of $$('[data-settings]', main)) group.hidden = group.dataset.settings !== active;
  const panel = $(`[data-settings="${active}"]`, main);
  main.scrollTop = 0;
  if (!panel.childElementCount) {
    if (active === 'profile') {
      const info = await api('GET', '/api/devices').catch(() => null);
      if (stale(my)) return;
      panel.innerHTML = identitySettings(info) + syncSettingsHTML();
      $('#set-sync button', panel).onclick = () => openSyncModal({ beforeSwitch: task => withSavedNotes(task) });
      bindIdentity(panel, { api, toast });
    } else if (active === 'appearance') {
      panel.innerHTML = themeSettingsHTML();
      bindThemeSettings(panel);
    } else if (active === 'learning') {
      const langs = await api('GET', '/api/lang').catch(() => ({ start: BOOT_START }));
      if (stale(my)) return;
      panel.innerHTML = langSettingsHTML(langs, L);
      bindLangSettings(panel, { api, toast, L });
    } else if (active === 'ai') {
      if (BOOT.LAB_HEADERS) {
        panel.innerHTML = '<section class="set" id="set-tts"><h2>AI와 TTS</h2><p>개발실: ChatGPT·Azure·Google 꺼짐 · TTS는 브라우저 음성만</p></section>';
        return;
      }
      panel.innerHTML = aiSettingsHTML() + ttsSettingsHTML();
      bindAISettings(panel);
      const ready = bindTTSSettings(panel, { api, L });
      if (target === 'tts') {
        await ready;
        if (stale(my)) return;
      }
    } else {
      panel.innerHTML = `<section class="set" id="set-files"><h2>파일 관리</h2>
        <div class="profile-actions"><button class="btn" data-act="folder">PDF 폴더</button><button class="btn" data-act="backup">백업</button><button class="btn" data-act="restore">불러오기</button></div>
      </section>
      <div class="app-credit">© 2026 Bae Gichan · v${VERSION}</div>`;
      $('#set-files', panel).addEventListener('click', fileAction);
    }
  }
  if (active === 'ai' && target === 'tts') $('#set-tts', panel).scrollIntoView({ block: 'nearest' });
  if (active === 'profile' && target === 'devices') $('#set-devices', panel)?.scrollIntoView({ block: 'nearest' });
}

async function renderSaved(my) {
  const { items } = await api('GET', '/api/saved');
  if (stale(my)) return;
  main.innerHTML = `<div class="page">
    <h1 class="title">즐겨찾기</h1>
    ${items.length ? `<div class="meta">${items.length}문장</div>
      ${items.map((s) => `<article class="saved-row">
        <a href="#/day/${esc(s.date)}?sent=${s.id}">
          <div class="saved-date">${fmtDate(s.date, 'full')} · ${s.pos}번</div>
          <p class="hi" lang="${L.html}">${esc(s.hi)}</p>
          <p class="ko">${esc(s.ko)}</p>
        </a>
        ${bookmarkHTML(s.id, true)}
      </article>`).join('')}` : '<div class="empty">문장 옆 별을 누르면 여기에 모여요.</div>'}
  </div>`;
}

async function toggleBookmark(button) {
  const id = button.dataset.sid;
  const saved = button.getAttribute('aria-pressed') === 'false';
  button.disabled = true;
  try {
    const { saved_at } = await api('PUT', `/api/sentences/${id}/saved`, { saved });
    if (saved_at && state.route.name === 'day') guide.saved();
    const s = findSent(id);
    if (s) s.saved_at = saved_at;
    if (state.route.name === 'saved') {
      await renderSaved(navSeq);
    } else {
      const current = $(`.sent[data-id="${id}"] .bookmark`, main);
      current?.setAttribute('aria-pressed', String(!!saved_at));
      current?.setAttribute('title', saved_at ? '즐겨찾기 해제' : '즐겨찾기 추가');
    }
  } finally {
    button.disabled = false;
  }
}

// 문장 메뉴: 번호 아래 ⋯ (문장에 마우스를 올렸을 때만 흐리게 보임) → 클릭하면 작은 메뉴
// 아이콘은 모두 16×16 같은 칸 → 글자 시작이 줄 맞춤
const SENT_MENU = [
  ['up', '위로 이동', 'M8 13V3M3.8 7.2 8 3l4.2 4.2'],
  ['down', '아래로 이동', 'M8 3v10M3.8 8.8 8 13l4.2-4.2'],
  ['edit', '문장 수정', 'M10.6 2.9l2.5 2.5-7.6 7.6-3.2.7.7-3.2zM9.2 4.3l2.5 2.5'],
  ['scode', '표시 코드', 'M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3 7 13'],
  ['gpt', 'ChatGPT에게 묻기', 'M6.5 1.8l1.1 3.1 3.1 1.1-3.1 1.1-1.1 3.1-1.1-3.1-3.1-1.1 3.1-1.1zM12 9.2l.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6z'],
  ['del', '삭제', 'M2.8 4.5h10.4M6.3 4.5V3h3.4v1.5M4.2 4.5l.6 8.5h6.4l.6-8.5M6.8 7v3.8M9.2 7v3.8'],
];
function toggleSentMenu(sentEl) {
  const open = $('.smenu', sentEl);
  closeSentMenu();
  if (open) return;
  const m = document.createElement('div');
  m.className = 'smenu';
  // 소리: Azure가 연결돼 있으면 만들기·다시 만들기, 파일이 있으면 받기 (삭제 바로 위)
  const s = findSent(sentEl.dataset.id), a = pickAudio(s);
  const audioItems = [
    ...(makeV() && s?.hi.trim() ? [['aremake', a ? 'TTS 다시 생성' : 'TTS 생성', 'M2.6 6.1v3.8h2.5l3.3 2.8V3.3L5.1 6.1zM10.7 6a2.9 2.9 0 0 1 0 4M12.5 4.3a5.4 5.4 0 0 1 0 7.4']] : []),
    ...(a ? [['adl', 'TTS 파일 받기', 'M8 2.5v7.5M4.8 7 8 10.2 11.2 7M3 13.2h10']] : []),
  ];
  const items = [...SENT_MENU.slice(0, -1), ...audioItems, SENT_MENU.at(-1)];
  m.innerHTML = items.map(([act, label, d]) =>
    `<button data-act="${act}"${act === 'del' ? ' class="danger"' : ''}><svg class="mi" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>${label}</button>`).join('');
  $('.gut', sentEl).appendChild(m);
  sentEl.classList.add('menu-open');
}
function closeSentMenu() {
  $$('.smenu', main).forEach((m) => { m.closest('.sent')?.classList.remove('menu-open'); m.remove(); });
}
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.smenu, .more')) closeSentMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSentMenu(); });

// 단어 꾸미기(언어별): 힌디어 후치사 색 · 스페인어 강세 점. 부를 때마다 지금 언어 L로 만듦
function wordDeco() {
  const post = L.post ? new Set(L.post) : null;
  if (!post && !L.stress) return null;
  return (text) => {
    if (post) {
      const k = text.normalize('NFC').replace(/[‌‍]/g, '');
      if (post.has(k)) return { cls: 'post' };
    }
    if (L.stress) {
      const t = text.normalize('NFC'), i = stressIndex(t);
      if (i >= 0) return { html: `${esc(t.slice(0, i))}<span class="st">${esc(t[i])}</span>${esc(t.slice(i + 1))}` };
    }
    return null;
  };
}

function sentBodyHTML(s) {
  return `
    <p class="hi" lang="${L.html}">${renderHindi(s.hi, s.words, { word: wordDeco(), showParts: !!L.parts })}</p>
    ${L.rom ? `<p class="rom">${renderRoman(s.hi, state.day?.pron)}</p>` : ''}
    <p class="ko">${esc(s.ko)}</p>
    <div class="note-wrap">
      ${memoToolbarHTML()}
      <div class="note" contenteditable="true" role="textbox" aria-label="문장 메모" aria-multiline="true" aria-autocomplete="list" spellcheck="false" data-ph="메모 쓰기">${noteToHTML(noteSavers.get(s.id)?.text ?? s.note)}</div>
    </div>`;
}

function rerenderHi(sid) {
  const s = findSent(sid);
  const el = $(`.sent[data-id="${sid}"] .hi`, main);
  if (!s || !el) return;
  el.innerHTML = renderHindi(s.hi, s.words, { word: wordDeco(), showParts: !!L.parts });
  if (popState && popState.sid === s.id) $(`.w[data-i="${popState.idx}"]`, el)?.classList.add('active');
  reapplySelection();
  drawSent(s.id);
}

// ───────────────────────── 연결 화살표
// 만들기: 단어를 끌어서 같은 문장의 다른 단어 위에 놓기 (memo.js의 끌기와 공유)
// 클릭: 작은 메뉴(방향 · 라벨 · 삭제) / 마우스 올리기: 양 끝 단어 강조
let lkSel = null;   // { sid, id } 메뉴가 열린 화살표
let lkFresh = null; // 방금 만든 화살표 (그려지는 애니메이션 한 번)
let brkHov = null, brkTimer = 0; // 끊어 읽기: 마우스를 오래 올린 단어 사이 { sid, after, el }
const BREAK_MOTION_MS = 150;
const breakMotions = new WeakMap();
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

function breakAmount(motion) {
  const t = Math.min(1, (performance.now() - motion.start) / BREAK_MOTION_MS);
  return motion.from + (motion.to - motion.from) * (1 - (1 - t) ** 3);
}

function animateBreak(sid, after, to) {
  const hi = $(`.sent[data-id="${sid}"] .hi`, main);
  const s = findSent(sid);
  if (!s || !hi) return;
  if (reduceMotion.matches || s.breaks?.some((b) => b.after === after)) {
    drawSent(sid);
    return;
  }
  const prev = breakMotions.get(hi);
  if (prev) cancelAnimationFrame(prev.frame);
  const motion = { after, to, from: prev?.after === after ? breakAmount(prev) : 1 - to, start: performance.now() };
  breakMotions.set(hi, motion);
  const tick = () => {
    if (!hi.isConnected) return;
    if (performance.now() - motion.start >= BREAK_MOTION_MS) breakMotions.delete(hi);
    else motion.frame = requestAnimationFrame(tick);
    drawSent(sid);
  };
  tick();
}

function drawSent(sid, extra = {}) {
  const s = findSent(sid);
  const hi = $(`.sent[data-id="${sid}"] .hi`, main);
  if (!s || !hi) return;
  if (brkHov && !brkHov.el.isConnected) brkHov = null;
  fitGloss(hi); // 긴 뜻만큼 단어 사이 벌리기 (줄바꿈이 정해지는 단계라 맨 먼저)
  // 빗금 자리를 먼저 벌려야 화살표·펜이 맞는 위치에 (오래 올린 단어 사이도 벌림)
  const motion = breakMotions.get(hi);
  applyBreakSpace(hi, s.breaks || [], brkHov?.sid === s.id ? brkHov.after : null,
    motion && { after: motion.after, amount: breakAmount(motion) }, s.marks || []);
  drawLinks(hi, s.links || [], {
    selected: lkSel?.sid === s.id ? lkSel.id : null, fresh: lkFresh,
    phrases: s.phrases || [], marks: s.marks || [], phSel: phState?.sid === s.id ? phState.id : null, ...extra,
  });
  drawMarks(hi, s.marks || []); // 화살표가 줄 간격을 바꾼 뒤에 잼
  drawGaps(hi, s.breaks || []);
  refreshSelBand(hi, s.id);     // 선택 띠는 펜 표시보다 아래 층이라 펜 표시 다음에
}

// 끊어 읽기: 단어 사이를 누르면 / ↔ 없음.
// 단어 사이에 마우스를 0.8초 머물러야 그 자리가 벌어지고 흐린 빗금이 보이며 누를 수 있음.
// 그 전에는 빗금도 안 보이고 클릭은 단어로 감 (단어 누르려다 빗금이 눌리지 않게)
const BRK_WAIT = 800;
let brkCand = null;
const gapAt = (hi, x, y) => [...hi.querySelectorAll(':scope > .gap-layer > .gap:not([hidden])')].find((g) => {
  const r = g.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}) || null;
function disarmBrk() {
  if (!brkHov) return;
  const { sid, after, el } = brkHov;
  brkHov = null;
  el.classList.remove('armed');
  animateBreak(sid, after, 0);
}
main.addEventListener('mouseover', (e) => {
  // 문장에 들어올 때 위치를 다시 잼 (글꼴이 늦게 로딩돼 단어 폭이 바뀐 경우 등)
  const hi = e.target.closest?.('.sent .hi');
  if (hi && !hi.contains(e.relatedTarget)) drawSent(Number(hi.closest('.sent').dataset.id));
});
main.addEventListener('mousemove', (e) => {
  if (e.buttons) return;
  const hi = e.target.closest?.('.sent .hi');
  const g = hi ? gapAt(hi, e.clientX, e.clientY) : null;
  if (g === brkCand) return;
  brkCand = g;
  clearTimeout(brkTimer);
  if (brkHov && brkHov.el !== g) disarmBrk();
  if (!g || brkHov) return;
  brkTimer = setTimeout(() => {
    if (brkCand !== g || !g.isConnected) return;
    brkHov = { sid: Number(g.closest('.sent').dataset.id), after: Number(g.dataset.after), el: g };
    g.classList.add('armed');
    animateBreak(brkHov.sid, brkHov.after, 1);
  }, BRK_WAIT);
});
main.addEventListener('mouseleave', () => { brkCand = null; clearTimeout(brkTimer); disarmBrk(); });
main.addEventListener('click', async (e) => {
  const g = e.target.closest?.('.sent .hi .gap');
  if (!g) return;
  const sid = Number(g.closest('.sent').dataset.id), after = Number(g.dataset.after);
  const s = findSent(sid);
  if (!s) return;
  const had = (s.breaks || []).some((b) => b.after === after);
  const list = (s.breaks || []).filter((b) => b.after !== after);
  if (!had) list.push({ after, level: 1 });
  s.breaks = list.sort((a, b) => a.after - b.after); // 바로 그려 보이고, 서버 값으로 맞춤
  drawSent(sid);
  const r = await api('PUT', `/api/sentences/${sid}/breaks`, { breaks: s.breaks });
  s.breaks = r.breaks;
  drawSent(sid);
});
// 단어·구 메모 글 상자: 줄 맨 앞 "- " → "• ", -> <- => → → ← ⇒ (바로 Backspace면 되돌림)
let taAuto = null;
document.addEventListener('input', (e) => {
  const ta = e.target;
  if (!ta.matches?.('textarea.pop-note') || e.inputType !== 'insertText' || e.isComposing) return;
  const off = ta.selectionStart;
  if (off !== ta.selectionEnd) return;
  const t = ta.value.slice(0, off);
  let rep = '';
  if (e.data === ' ' && t.endsWith('- ') && (off === 2 || t[off - 3] === '\n')) rep = '• ';
  else if (/(?:->|=>|<-)$/.test(t) && t[off - 3] !== '\\') rep = { '->': '→', '=>': '⇒', '<-': '←' }[t.slice(-2)];
  if (!rep) return;
  ta.setSelectionRange(off - 2, off);
  document.execCommand('insertText', false, rep);
  taAuto = { ta, pos: ta.selectionStart, literal: t.slice(-2), n: rep.length };
});
document.addEventListener('keydown', (e) => {
  const a = taAuto;
  taAuto = null;
  // 글머리 줄에서 Enter: 다음 줄도 글머리, 빈 글머리면 글머리 끝내기 (Shift+Enter는 그냥 줄바꿈)
  const ta = e.target;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && ta.matches?.('textarea.pop-note') && ta.selectionStart === ta.selectionEnd) {
    const off = ta.selectionStart, ls = ta.value.lastIndexOf('\n', off - 1) + 1;
    let le = ta.value.indexOf('\n', off);
    if (le < 0) le = ta.value.length;
    if (!ta.value.startsWith('• ', ls) || off < ls + 2) return;
    e.preventDefault();
    if (!ta.value.slice(ls + 2, le).trim()) { ta.setSelectionRange(ls, le); document.execCommand('insertText', false, ''); }
    else document.execCommand('insertText', false, '\n• ');
    return;
  }
  if (e.key !== 'Backspace' || a?.ta !== e.target || a.ta.selectionStart !== a.pos || a.ta.selectionEnd !== a.pos) return;
  e.preventDefault();
  a.ta.setSelectionRange(a.pos - a.n, a.pos);
  document.execCommand('insertText', false, a.literal);
}, true);
function drawAllLinks() { for (const s of state.day?.sentences || []) drawSent(s.id); }
// 글꼴이 늦게 로딩되면 단어 폭이 바뀌어도 .hi 크기는 그대로일 수 있어 따로 다시 그림
document.fonts?.addEventListener('loadingdone', () => drawAllLinks());
document.fonts?.ready.then(() => drawAllLinks());

// 창 크기·글꼴 로딩으로 줄바꿈이 바뀌면 다시 그림
const hiRO = new ResizeObserver((ents) => {
  for (const e of ents) { const sid = e.target.closest('.sent')?.dataset.id; if (sid) drawSent(Number(sid)); }
});
const watchHi = (hi) => hiRO.observe(hi);

async function createLink(sid, link) {
  const s = findSent(sid);
  if (!s) return;
  const r = await api('POST', `/api/sentences/${sid}/links`, link);
  s.links = r.links;
  lkFresh = r.id;
  drawSent(sid);
  setTimeout(() => { if (lkFresh === r.id) lkFresh = null; }, 450);
}

async function patchLink(sid, id, body) {
  const r = await api('PATCH', `/api/links/${id}`, body);
  const s = findSent(r.sid);
  if (s) { s.links = r.links; drawSent(s.id); }
}

async function deleteLink(sid, id) {
  lkFlush = null; // 지울 거라 라벨 저장 안 함
  closeLinkMenu();
  const r = await api('DELETE', `/api/links/${id}`);
  const s = findSent(r.sid);
  if (s) { s.links = r.links; drawSent(s.id); }
}

const lkMenu = document.createElement('div');
lkMenu.className = 'lkmenu';
lkMenu.hidden = true;
document.body.appendChild(lkMenu);
const DIR_BTNS = [['fwd', '→'], ['back', '←'], ['both', '↔'], ['none', '—']];

let lkFlush = null; // 라벨 입력 중이던 것 저장

function openLinkMenu(sid, id, x, y) {
  closePop();
  hidePenBar();
  lkFlush?.();
  const l = findSent(sid)?.links?.find((k) => k.id === id);
  if (!l) return;
  const prev = lkSel;
  lkSel = { sid, id };
  if (prev && prev.sid !== sid) drawSent(prev.sid);
  drawSent(sid);
  lkMenu.innerHTML = `
    <div class="lk-dirs">${DIR_BTNS.map(([v, t]) => `<button data-dir="${v}" class="${l.dir === v ? 'on' : ''}">${t}</button>`).join('')}<button class="lk-dash${l.style === 'dash' ? ' on' : ''}" title="점선">┅</button></div>
    <input class="lk-label" maxlength="40" spellcheck="false" value="${esc(l.label)}" placeholder="라벨" />
    <button class="lk-del" title="삭제 (Delete)">
      <svg viewBox="0 0 16 16" width="14" height="14"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>
    </button>`;
  lkMenu.hidden = false;
  const mw = lkMenu.offsetWidth, mh = lkMenu.offsetHeight;
  const left = Math.min(Math.max(12, x - mw / 2), innerWidth - mw - 12);
  const top = y - mh - 14 > 12 ? y - mh - 14 : y + 18;
  Object.assign(lkMenu.style, { left: `${left}px`, top: `${top}px` });

  const inp = $('.lk-label', lkMenu);
  let saved = l.label;
  const saveLabel = debounce(() => {
    const v = inp.value.replace(/\s+/g, ' ').trim();
    if (v === saved) return;
    saved = v;
    patchLink(sid, id, { label: v });
  }, 400);
  lkFlush = () => saveLabel.flush();
  inp.addEventListener('input', saveLabel);
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); closeLinkMenu(); }
  });
  $('.lk-dash', lkMenu).addEventListener('click', (e) => {
    const on = !e.currentTarget.classList.contains('on');
    e.currentTarget.classList.toggle('on', on);
    patchLink(sid, id, { style: on ? 'dash' : '' });
  });
  $$('.lk-dirs button[data-dir]', lkMenu).forEach((b) => b.addEventListener('click', () => {
    $$('.lk-dirs button[data-dir]', lkMenu).forEach((x) => x.classList.toggle('on', x === b));
    patchLink(sid, id, { dir: b.dataset.dir });
  }));
  $('.lk-del', lkMenu).addEventListener('click', () => deleteLink(sid, id));
}

function closeLinkMenu() {
  if (lkMenu.hidden) return;
  lkFlush?.();
  lkFlush = null;
  if (document.activeElement?.closest?.('.lkmenu')) document.activeElement.blur();
  lkMenu.hidden = true;
  const was = lkSel;
  lkSel = null;
  if (was) drawSent(was.sid);
  if (penSel) showPenBar(penSel);
}

main.addEventListener('click', (e) => {
  const g = e.target.closest?.('.lk:not(.pv)');
  if (!g) return;
  const sid = Number(g.closest('.sent').dataset.id), id = Number(g.dataset.id);
  if (lkSel?.id === id) return closeLinkMenu();
  const r = g.getBoundingClientRect();
  openLinkMenu(sid, id, e.clientX, r.top);
});
document.addEventListener('mousedown', (e) => {
  if (!lkMenu.hidden && !e.target.closest('.lkmenu, .lk')) closeLinkMenu();
});
document.addEventListener('keydown', (e) => {
  if (lkMenu.hidden) return;
  if (e.key === 'Escape') closeLinkMenu();
  else if ((e.key === 'Delete' || e.key === 'Backspace') && !e.target.closest?.('input, textarea, [contenteditable="true"]')) {
    e.preventDefault();
    deleteLink(lkSel.sid, lkSel.id);
  }
});
main.addEventListener('scroll', () => closeLinkMenu(), { passive: true });

// ───────────────────────── 펜 도구 막대
// 단어를 선택하면 그 위에 뜸: 형광펜 4색 · 밑줄 · 동그라미 · 절 괄호 · 취소선 · 지우기
// 이미 다 칠해진 표시를 다시 누르면 지움. 선택은 그대로 남아서 여러 표시를 겹쳐 줄 수 있음
const PEN_COLORS = [['y', '노랑'], ['g', '초록'], ['p', '분홍'], ['o', '주황']];
const penBar = document.createElement('div');
penBar.className = 'penbar';
penBar.hidden = true;
penBar.innerHTML = `
  ${PEN_COLORS.map(([c, t]) => `<button data-pen="hl" data-c="${c}" title="형광펜 ${t}"><i class="sw sw-${c}"></i></button>`).join('')}
  <span class="pb-sep"></span>
  <button data-pen="ul" title="밑줄"><svg viewBox="0 0 20 20" width="18" height="18"><path d="M6 4v5.5a4 4 0 0 0 8 0V4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M4.5 16.5h11" stroke="var(--pen)" stroke-width="1.8" stroke-linecap="round"/></svg></button>
  <button data-pen="circle" title="동그라미"><svg viewBox="0 0 20 20" width="18" height="18"><path d="M13.8 4.6C12.6 3.9 11.3 3.6 10 3.6 5.9 3.6 3 6.4 3 10s2.9 6.4 7 6.4 7-2.8 7-6.4c0-1.8-.7-3.2-2-4.4-.9-.8-2.3-1.4-3.6-1.6" fill="none" stroke="var(--pen)" stroke-width="1.6" stroke-linecap="round"/></svg></button>
  <button data-pen="clause" title="절 괄호"><svg viewBox="0 0 20 20" width="18" height="18"><path d="M7 4H4.5v12H7M13 4h2.5v12H13" fill="none" stroke="var(--structure-pen)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 10h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-dasharray="0.1 2.4"/></svg></button>
  <button data-pen="strike" title="취소선"><svg viewBox="0 0 20 20" width="18" height="18"><path d="M13.5 6c-.6-1.3-1.9-2-3.6-2-2 0-3.4 1.1-3.4 2.6 0 3.3 7.2 2 7.2 5.8 0 1.6-1.5 2.9-3.7 2.9-1.9 0-3.3-.8-3.9-2.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M3.5 10h13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
  <span class="pb-sep"></span>
  <button data-pen="phrase" class="pb-txt" title="구로 묶기">구</button>
  <span class="pb-sep"></span>
  <button data-pen="clear" title="표시 지우기"><svg viewBox="0 0 20 20" width="18" height="18"><path d="M8.2 15.5 3.9 11.2a1.4 1.4 0 0 1 0-2l5.5-5.5a1.4 1.4 0 0 1 2 0l4.3 4.3a1.4 1.4 0 0 1 0 2l-6 6M7 7l6.2 6.2M8.2 15.5H16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
document.body.appendChild(penBar);
let penSel = null; // { sid, idxs }

function showPenBar(selInfo) {
  penSel = selInfo;
  if (!selInfo || popState || phState || !lkMenu.hidden) { penBar.hidden = true; return; }
  syncPenBar();
  placePenBar();
}
function hidePenBar() { penBar.hidden = true; }

function syncPenBar() {
  const s = penSel && findSent(penSel.sid);
  if (!s) return;
  const marks = s.marks || [];
  const span = phraseSpan(penSel.idxs);
  $$('button', penBar).forEach((b) => {
    const k = b.dataset.pen;
    if (k === 'phrase') {
      b.disabled = !span;
      b.classList.toggle('on', !!span && (s.phrases || []).some((p) => p.a === span[0] && p.b === span[1]));
      return;
    }
    b.classList.toggle('on', k !== 'clear' && hasMark(marks, penSel.idxs, k, k === 'hl' ? b.dataset.c : undefined));
  });
}
/** 구가 될 수 있는 선택: 이어진 단어 두 개 이상 → [a, b] */
function phraseSpan(idxs) {
  const u = [...new Set(idxs)].sort((x, y) => x - y);
  if (u.length < 2 || u[u.length - 1] - u[0] !== u.length - 1) return null;
  return [u[0], u[u.length - 1]];
}

/** 선택한 단어들 위(첫 줄 기준) 가운데. 위에 자리가 없으면 아래 */
function placePenBar() {
  const sent = $(`.sent[data-id="${penSel.sid}"]`, main);
  const rs = penSel.idxs.map((i) => $(`.hi .w[data-i="${i}"]`, sent)?.getBoundingClientRect()).filter(Boolean);
  if (!rs.length) return hidePenBar();
  const first = rs.filter((r) => Math.abs(r.top - rs[0].top) < 6);
  const l = Math.min(...first.map((r) => r.left)), r = Math.max(...first.map((r) => r.right));
  penBar.hidden = false;
  const bw = penBar.offsetWidth, bh = penBar.offsetHeight;
  const mb = main.getBoundingClientRect();
  let top = rs[0].top - bh - 12;
  if (top < mb.top + 8) top = Math.max(...rs.map((x) => x.bottom)) + 24; // 뜻 아래로
  const left = Math.min(Math.max(mb.left + 8, (l + r) / 2 - bw / 2), innerWidth - bw - 12);
  Object.assign(penBar.style, { left: `${left}px`, top: `${top}px` });
}

penBar.addEventListener('mousedown', (e) => e.preventDefault()); // 메모 커서·선택 유지
penBar.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-pen]');
  if (!b || !penSel) return;
  const s = findSent(penSel.sid);
  if (!s) return;
  const kind = b.dataset.pen, color = b.dataset.c;
  if (kind === 'phrase') {
    const span = phraseSpan(penSel.idxs);
    if (!span) return;
    const r = await api('POST', `/api/sentences/${s.id}/phrases`, { a: span[0], b: span[1] });
    s.phrases = r.phrases;
    openPhrase(s.id, r.id);
    return;
  }
  const on = kind === 'clear' ? false : !b.classList.contains('on');
  const r = await api('POST', `/api/sentences/${s.id}/marks`, { kind, color, idxs: penSel.idxs, on });
  s.marks = r.marks;
  drawSent(s.id);
  syncPenBar();
});
main.addEventListener('scroll', () => { if (!penBar.hidden) placePenBar(); }, { passive: true });
window.addEventListener('resize', () => { if (!penBar.hidden) placePenBar(); });

// 화살표에 마우스 → 양 끝 단어 강조
let lkHover = null;
main.addEventListener('mouseover', (e) => {
  const g = e.target.closest?.('.lk:not(.pv)') || null;
  if (g === lkHover) return;
  lkHover = g;
  $$('.sent .hi > svg.bd-lka, .sent .hi > svg.bd-lkb', main).forEach((b) => b.remove());
  if (!g) return;
  const sent = g.closest('.sent');
  const l = findSent(sent.dataset.id)?.links?.find((k) => k.id === Number(g.dataset.id));
  // 양 끝을 따로 강조 (출발 묶음 / 도착 묶음이 붙어 있어도 한 띠로 합쳐지지 않게)
  if (l) { drawBand($('.hi', sent), l.a, 'lka'); drawBand($('.hi', sent), l.b, 'lkb'); }
});

/** 메모 속 칩 중 다른 문장에서 온 것에 출처 표시 (같은 날이면 문장 번호, 다른 날이면 날짜) */
function markXref(noteEl) {
  const own = Number(noteEl.closest('.sent')?.dataset.id);
  for (const c of $$('.mchip', noteEl)) {
    const sid = Number(c.dataset.ref.split(':')[0]);
    const i = state.day?.sentences.findIndex((s) => s.id === sid) ?? -1;
    const cross = sid !== own;
    c.classList.toggle('xref', cross);
    if (cross) {
      c.dataset.n = i >= 0 ? String(i + 1) : '다른 날';
      c.title = i >= 0 ? `${i + 1}번 문장에서` : '다른 날 문장에서';
    } else { delete c.dataset.n; c.removeAttribute('title'); }
  }
}

/** 발음 수정값이 바뀌면 그 단어가 있는 모든 문장의 로마자 줄을 다시 그림 */
function rerenderRoms() {
  for (const s of state.day?.sentences || []) {
    const el = $(`.sent[data-id="${s.id}"] .rom`, main);
    if (el) el.innerHTML = renderRoman(s.hi, state.day.pron);
  }
}

// 로마자 보이기/숨기기 (기기별 설정)
const romOn = () => { try { return localStorage.getItem('show-rom') !== '0'; } catch { return true; } };
document.body.classList.toggle('no-rom', !romOn());
const stressOn = () => { try { return localStorage.getItem('show-stress') !== '0'; } catch { return true; } };
document.body.classList.toggle('no-stress', !stressOn());
/** 날짜 머리의 읽기 도움 켜고 끄기 (언어마다 하나: 로마자 줄 또는 스페인어 강세 점). ON·OFF가 글자로 보임 */
const AIDS = { rom: ['로마자', '로마자 발음 줄', romOn], stress: ['강세', '강세 음절 점', stressOn] };
function aidButton() {
  const act = L.rom ? 'rom' : L.stress ? 'stress' : null;
  if (!act) return '';
  const [label, what, isOn] = AIDS[act], on = isOn();
  return `<button class="metabtn tog ${on ? 'on' : ''}" data-act="${act}" aria-pressed="${on}" title="${what} 켜기 / 끄기">${label}<span class="sw">${on ? 'ON' : 'OFF'}</span></button>`;
}
function setAid(act, on) {
  document.body.classList.toggle(act === 'rom' ? 'no-rom' : 'no-stress', !on);
  const b = $(`.metabtn[data-act="${act}"]`, main);
  if (!b) return;
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', on);
  b.querySelector('.sw').textContent = on ? 'ON' : 'OFF';
}

// 힌디어 단어 ↔ 로마자 단어: 어느 쪽에 마우스를 올려도 짝을 강조
main.addEventListener('mouseover', (e) => {
  $$('.rom .rw.on, .hi .w.rhl', main).forEach((x) => x.classList.remove('on', 'rhl'));
  const w = e.target.closest('.sent .hi .w');
  const r = e.target.closest('.sent .rom .rw');
  if (w) $(`.rom .rw[data-i="${w.dataset.i}"]`, w.closest('.sent'))?.classList.add('on');
  if (r) { r.classList.add('on'); $(`.hi .w[data-i="${r.dataset.i}"]`, r.closest('.sent'))?.classList.add('rhl'); }
});

// 문장 목록 끝의 조용한 추가 행 (노션의 '+ 새로 만들기'처럼)
const ADD_ROW = `<button class="addrow" data-act="paste">＋ 문장 추가</button>`;

function pasteHTML(first) {
  return `
    <div class="paste${first ? '' : ' closable'}">
      ${first ? '' : '<button class="ibtn paste-x" data-act="pastecancel" title="닫기 (Esc)">✕</button>'}
      <h3>${first ? '오늘의 다섯 문장' : '문장 추가'}</h3>
      <p class="sub">한국어와 ${L.name} 문장을 그대로 붙여넣으면 알아서 짝을 지어요.</p>
      <textarea id="pasteText" placeholder="${esc(E.ko)}&#10;${esc(E.sent)}"></textarea>
      <div class="prev" id="pastePrev"></div>
      <div class="row">
        <button class="btn primary" id="pasteGo" disabled>추가하기</button>
        ${first ? '' : '<button class="btn" data-act="pastecancel">취소</button><span class="paste-hint">Esc로 닫기</span>'}
      </div>
    </div>`;
}

function bindPaste() {
  const ta = $('#pasteText');
  if (!ta) return;
  const prev = $('#pastePrev');
  const go = $('#pasteGo');
  const update = () => {
    const rows = parsePaste(ta.value);
    go.disabled = !rows.length;
    go.textContent = rows.length ? `${rows.length}문장 추가하기` : '추가하기';
    const total = (state.day?.sentences.length || 0) + rows.length;
    prev.innerHTML = rows.length
      ? rows.map((r, i) => `
          <div class="pi"><span class="n">${i + 1}</span>
            <span class="h">${r.hi ? esc(r.hi) : `<span class="miss">${L.name} 없음</span>`}</span>
            <span class="k">${r.ko ? esc(r.ko) : '<span class="miss">한국어 없음</span>'}</span></div>`).join('') +
        `<div class="cnt">추가하면 이 날짜에 총 ${total}문장${total > 5 ? ' (목표 5문장 초과)' : ''}</div>`
      : '';
  };
  ta.addEventListener('input', update);
  // 추가용으로 연 칸(문장이 이미 있는 날)은 Esc, 또는 비어 있는 채로 바깥을 누르면 닫힘
  const box = ta.closest('.paste');
  if (box.classList.contains('closable')) {
    const close = () => { if ($('#pastebox')) $('#pastebox').innerHTML = ADD_ROW; };
    ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
    ta.addEventListener('blur', () => setTimeout(() => {
      if (box.isConnected && !ta.value.trim() && !box.contains(document.activeElement)) close();
    }, 150));
  }
  go.addEventListener('click', async () => {
    const my = navSeq, date = state.day.date;
    go.disabled = true;
    try {
      const day = await api('POST', `/api/day/${date}/import`, { text: ta.value });
      refreshCurrentDay(day, my);
      loadDays();
      toast('저장했어요');
    } catch { go.disabled = false; }
  });
  if (!state.guide || box.classList.contains('closable')) ta.focus();
}

// 초안은 화면과 따로 보관하고, 같은 문장의 저장은 한 번에 하나씩 보냄.
const NOTE_DRAFTS_KEY = `${L.app.toLowerCase()}-note-drafts` + (BOOT.LAB_HEADERS?.['x-dl-lab'] || ''); // 초기화 전 초안도 분리
const noteSavers = new Map();
try {
  for (const [sid, base, text, attempts] of JSON.parse(sessionStorage.getItem(NOTE_DRAFTS_KEY) || '[]')) {
    if (Number.isSafeInteger(sid) && typeof base === 'string' && typeof text === 'string') {
      noteSavers.set(sid, { base, text, attempts: Array.isArray(attempts) ? attempts.filter((value) => typeof value === 'string') : [] });
    }
  }
} catch {}
let noteWritesPaused = false;
let noteOperation = Promise.resolve();

function persistNoteDrafts() {
  try { sessionStorage.setItem(NOTE_DRAFTS_KEY, JSON.stringify([...noteSavers].map(([id, d]) => [id, d.base, d.text, d.attempts]))); }
  catch {}
}

function updateNoteStatus() {
  const el = $('#saving');
  if (!el) return;
  const drafts = [...noteSavers.values()];
  el.textContent = drafts.some((d) => d.failed) ? '메모 저장 실패 · 초안 보관 중' : drafts.length ? '메모 저장 대기 중' : '';
}

function saveNote(sid, el) {
  sid = Number(sid);
  const sentence = findSent(sid);
  if (!sentence) return;
  const draft = noteSavers.get(sid) || { base: sentence.note, attempts: [] };
  draft.text = serializeNote(el);
  draft.failed = false;
  noteSavers.set(sid, draft);
  persistNoteDrafts();
  updateNoteStatus();
  clearTimeout(draft.timer);
  draft.timer = setTimeout(() => {
    if (!noteWritesPaused) drainNote(sid, draft).catch(() => {});
  }, 500);
}

function drainNote(sid, draft) {
  clearTimeout(draft.timer);
  if (draft.request) return draft.request;
  draft.request = Promise.resolve().then(async () => {
    draft.failed = false;
    while (draft.text !== draft.base || draft.attempts.length) {
      const text = draft.text, previousAttempts = draft.attempts;
      // 응답이 끊겼어도 서버에 반영됐을 수 있으므로 가능한 직전 값들을 함께 확인.
      draft.attempts = [...new Set([...previousAttempts, text])];
      persistNoteDrafts();
      await api('PATCH', `/api/sentences/${sid}`, { note: text, noteBefore: draft.base, previousAttempts });
      draft.base = text;
      draft.attempts = [];
      const sentence = findSent(sid);
      if (sentence) sentence.note = text;
      persistNoteDrafts();
    }
    noteSavers.delete(sid);
  }).catch((error) => {
    draft.failed = true;
    throw error;
  }).finally(() => {
    draft.request = null;
    persistNoteDrafts();
    updateNoteStatus();
  });
  return draft.request;
}

async function flushNotes() {
  // 새 입력이 들어와도 기존 요청이 모두 끝난 다음에 본문 수정이나 복원을 실행.
  while (noteSavers.size) {
    const results = await Promise.allSettled([...noteSavers].map(([id, draft]) => drainNote(id, draft)));
    const failure = results.find((r) => r.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

function retryNotes() {
  if (!noteWritesPaused) return flushNotes().catch(() => {});
}

function withSavedNotes(task) {
  const run = noteOperation.then(async () => {
    noteWritesPaused = true;
    let flushed = false;
    try {
      await flushNotes();
      flushed = true;
      return await task();
    } finally {
      noteWritesPaused = false;
      if (flushed) retryNotes();
    }
  });
  noteOperation = run.catch(() => {});
  return run;
}

function applyNoteRemap(remap, deleted = false) {
  if (!remap) return;
  const indices = new Map(remap.indices);
  const notes = new Map(remap.notes.map(({ id, note }) => [id, note]));
  if (deleted) noteSavers.delete(remap.sid);
  for (const [id, draft] of noteSavers) {
    if (draft.base === notes.get(id)) continue; // 편집 뒤에 다시 연 화면은 이미 바뀐 위치를 씀
    draft.base = remapNoteChips(draft.base, remap.sid, indices);
    draft.text = remapNoteChips(draft.text, remap.sid, indices);
  }
  for (const [id, note] of notes) {
    const sentence = findSent(id);
    if (sentence) sentence.note = note;
  }
  for (const el of $$('.sent .note', main)) {
    const id = Number(el.closest('.sent').dataset.id);
    const mapped = noteSavers.get(id)?.text ?? notes.get(id);
    if (mapped === undefined || mapped === serializeNote(el)) continue;
    el.innerHTML = noteToHTML(mapped);
    refreshEmpty(el);
    markXref(el);
  }
  refreshMemoLinks();
  persistNoteDrafts();
}
// 창을 닫거나 숨길 때: 기다리던 저장을 바로 보냄
// 구 뜻 팝업은 닫을 때처럼 저장 (뜻·메모가 비었으면 구도 지움 → 빈 괄호가 남지 않게)
const flushAll = () => {
  retryNotes(); saveWordSoon.flush(); saveRomSoon.flush();
  if (phState) { savePhraseSoon.cancel(); savePhrase({ ...phState }, false); }
};
if (!labCheck) addEventListener('pagehide', () => { flushAll(); releaseOnClose(); navigator.sendBeacon?.('/api/bye'); }); // 창을 닫으면 서버가 45분 뒤 꺼짐
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll(); });
addEventListener('online', () => { retryNotes(); retrySaves(); });

initMemo({
  root: main, scroller: main,
  onDragStart: () => { closePop(); closeLinkMenu(); hidePenBar(); },
  onLinkPreview: (sid, pv) => drawSent(sid, { preview: pv, fixLk: true }),
  onLink: (sid, link) => createLink(sid, link),
  onSelect: (info) => { showPenBar(info); aiSelect(info); },
});

main.addEventListener('input', (e) => {
  const note = e.target.closest?.('.note');
  if (note) {
    refreshEmpty(note);
    markXref(note);
    saveNote(note.closest('.sent').dataset.id, note);
  }
  if (e.target.classList.contains('ed')) autosize(e.target);
});

// 단어 더블클릭 → 성별·뜻·발음·메모 팝업 (한 번 클릭은 선택)
main.addEventListener('dblclick', (e) => {
  const w = e.target.closest('.sent .hi .w');
  if (!w) return;
  openPop(Number(w.closest('.sent').dataset.id), Number(w.dataset.i), w);
});

main.addEventListener('click', async (e) => {
  const sentEl = e.target.closest('.sent');

  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  const sid = sentEl?.dataset.id;
  const d = state.day;
  const my = navSeq;

  if (act === 'pdf') return openPdfModal();
  if (act === 'ai') return toggleAI();
  if (act === 'bookmark') { await toggleBookmark(b).catch(() => {}); return; }
  if (act === 'speak') return onSpeak(Number(b.dataset.sid));
  if (act === 'mkaudio') return makeDayAudio(b);
  if (act === 'aremake' || act === 'adl') {
    closeSentMenu();
    const p = pickAudio(findSent(sid));
    if (act === 'adl') { if (p) location.href = audioUrl(sid, p.v, p.a) + '&dl=1'; return; }
    const sp = $(`.sent[data-id="${sid}"] .spk`, main);
    sp?.classList.add('busy');
    try { await makeSentAudio(Number(sid)); refreshAudioUI(); toast('TTS를 다시 생성했어요'); } catch {} finally { $(`.sent[data-id="${sid}"] .spk`, main)?.classList.remove('busy'); }
    return;
  }
  if (act === 'scode') { closeSentMenu(); return openCodeModal(Number(sid)); }
  if (act === 'gpt') { closeSentMenu(); return askAboutSentence(Number(sid)); }
  if (act === 'rom' || act === 'stress') {
    const on = !AIDS[act][2]();
    try { localStorage.setItem(act === 'rom' ? 'show-rom' : 'show-stress', on ? '1' : '0'); } catch {}
    savePref(act, on);
    setAid(act, on);
    return;
  }
  if (act === 'hidehint') { localStorage.setItem('hint-word', '1'); b.closest('.hint').remove(); return; }
  if (act === 'prev' || act === 'next') {
    const t = new Date(d.date + 'T00:00:00');
    t.setDate(t.getDate() + (act === 'prev' ? -1 : 1));
    location.hash = `/day/${todayStr(t)}`;
    return;
  }
  if (act === 'paste') { $('#pastebox').innerHTML = pasteHTML(false); bindPaste(); $('#pastebox').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  if (act === 'pastecancel') { $('#pastebox').innerHTML = ADD_ROW; return; }
  if (act === 'menu') { toggleSentMenu(sentEl); return; }
  if (['up', 'down', 'edit', 'del'].includes(act)) closeSentMenu();
  if (act === 'up' || act === 'down') {
    try {
      const day = await api('POST', `/api/sentences/${sid}/move`, { dir: act === 'up' ? -1 : 1 });
      refreshCurrentDay(day, my);
    } catch {}
    return;
  }
  if (act === 'del') {
    const s = findSent(sid);
    if (!(await ask('이 문장을 삭제할까요?', { sub: `${s.hi}\n\n단어 표시와 메모도 함께 지워져요.`, ok: '삭제', danger: true }))) return;
    try {
      await withSavedNotes(async () => {
        const day = await api('DELETE', `/api/sentences/${sid}`);
        applyNoteRemap(day.noteRemap, true);
        refreshCurrentDay(day, my);
        loadDays();
      });
    } catch {}
    return;
  }
  if (act === 'edit') {
    const s = findSent(sid);
    const body = $('.body', sentEl);
    body.innerHTML = `
      <textarea class="ed ed-hi" lang="${L.html}">${esc(s.hi)}</textarea>
      <textarea class="ed ed-ko">${esc(s.ko)}</textarea>
      <div class="row"><button class="btn primary" data-act="editsave">저장</button><button class="btn ghost" data-act="editcancel">취소</button>
      <span class="saving">단어 표시는 같은 단어를 찾아 자동으로 옮겨져요</span></div>`;
    $$('.ed', body).forEach(autosize);
    $('.ed-hi', body).focus();
    return;
  }
  if (act === 'editcancel') {
    $('.body', sentEl).innerHTML = sentBodyHTML(findSent(sid));
    $$('.note', sentEl).forEach((n) => { refreshEmpty(n); markXref(n); });
    watchHi($('.hi', sentEl));
    drawSent(sid);
    return;
  }
  if (act === 'editsave') {
    const input = $('.ed-hi', sentEl);
    const fields = { hi: input.value.trim(), ko: $('.ed-ko', sentEl).value.trim() };
    b.disabled = true;
    try {
      await withSavedNotes(async () => {
        const { noteRemap, ...fresh } = await api('PATCH', `/api/sentences/${sid}`, fields);
        applyNoteRemap(noteRemap);
        const sentence = findSent(sid);
        if (sentence) Object.assign(sentence, fresh);
        if (!sentence || !dayViewCurrent(my, d.date) || !input.isConnected) return;
        $('.body', sentEl).innerHTML = sentBodyHTML(sentence);
        $$('.note', sentEl).forEach((n) => { refreshEmpty(n); markXref(n); });
        watchHi($('.hi', sentEl));
        drawSent(sid);
      });
    } catch { b.disabled = false; }
  }
});

// ───────────────────────── word popover
let popState = null;

async function openPop(sid, idx, el) {
  closePop();
  hidePenBar();
  const s = findSent(sid);
  const tok = wordsOf(s.hi).find((t) => t.idx === idx);
  if (!tok) return;
  guide.word();
  const a = s.words.find((w) => w.idx === idx) || { idx, gender: null, gloss: '', note: '', lemma: '', tags: '', parts: '' };
  const romAuto = romanizeWord(tok.text);
  const romNow = state.day.pron?.[tok.text] || romAuto;
  popState = { sid, idx, surface: tok.text, gender: a.gender, gloss: a.gloss || '', note: a.note || '', tags: tagList(a.tags).join(', '), lemma: a.lemma || '', parts: partsStr(partList(a.parts), ' | '), rom: romNow, romStart: romNow, romAuto };
  popState.savedKey = wordKey(popState);
  el.classList.add('active');

  pop.innerHTML = `
    <div class="pop-h"><span class="pop-w" lang="${L.html}">${esc(tok.text)}</span><button class="pop-x" id="popClear" title="표시 지우기" aria-label="표시 지우기"><svg viewBox="0 0 20 20" width="16" height="16"><path d="M8.2 15.5 3.9 11.2a1.4 1.4 0 0 1 0-2l5.5-5.5a1.4 1.4 0 0 1 2 0l4.3 4.3a1.4 1.4 0 0 1 0 2l-6 6M7 7l6.2 6.2M8.2 15.5H16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>
    ${L.gender ? `<div class="lbl"><span>성별</span></div>
    <div class="seg">
      <button data-g="" title="단축키 0">없음</button>
      <button data-g="m" title="단축키 M"><span class="g g-m">m</span>남성</button>
      <button data-g="f" title="단축키 F"><span class="g g-f">f</span>여성</button>
    </div>` : ''}
    <div class="lbl"><span>뜻</span></div>
    <input class="in" id="popGloss" maxlength="120" value="${esc(popState.gloss)}" />
    <div class="pop-2">
      <div><label class="lbl" for="popLemma">원형</label><input class="in" id="popLemma" lang="${L.html}" maxlength="120" value="${esc(popState.lemma)}" spellcheck="false" autocomplete="off" /></div>
      <div><label class="lbl" for="popTags">태그</label><input class="in" id="popTags" value="${esc(popState.tags)}" spellcheck="false" autocomplete="off" /></div>
    </div>
    ${L.parts ? `<div class="lbl"><span>형태소</span></div>
    <input class="in" id="popParts" lang="${L.html}" value="${esc(popState.parts)}" placeholder="${esc(partsStr(partList(E.parts), ' | '))}" spellcheck="false" autocomplete="off" />` : ''}
    ${L.rom ? `<div class="lbl"><span>발음</span><kbd id="romState">${romNow === romAuto ? '자동' : '수정됨'}</kbd></div>
    <input class="in" id="popRom" value="${esc(romNow)}" spellcheck="false" />` : ''}
    <div class="lbl"><span>메모</span></div>
    <textarea class="in pop-note" id="popNote">${esc(popState.note)}</textarea>
    <div class="sugg" id="popSugg"></div>`;
  pop.hidden = false;
  syncSeg();
  placePop(el);

  $('#popGloss').addEventListener('input', (e) => { popState.gloss = e.target.value; saveWordSoon(); });
  $('#popTags').addEventListener('input', (e) => { popState.tags = e.target.value; saveWordSoon(); });
  $('#popLemma').addEventListener('input', (e) => { popState.lemma = e.target.value; saveWordSoon(); });
  $('#popParts')?.addEventListener('input', (e) => { popState.parts = e.target.value; saveWordSoon(); });
  const note = $('#popNote');
  const grow = () => { note.style.height = 'auto'; note.style.height = Math.min(note.scrollHeight + 2, 260) + 'px'; };
  grow();
  note.addEventListener('input', (e) => { popState.note = e.target.value; grow(); saveWordSoon(); });
  $('#popRom')?.addEventListener('input', (e) => { popState.rom = e.target.value; saveRomSoon(); });
  for (const id of ['#popGloss', '#popLemma', '#popTags', '#popParts', '#popRom'])
    $(id)?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      closePop();
    });
  $('#popClear').addEventListener('click', () => {
    Object.assign(popState, { gender: null, gloss: '', note: '', tags: '', lemma: '', parts: '' });
    saveWordSoon.flush();
    closePop();
  });
  $$('.seg button', pop).forEach((b) => b.addEventListener('click', () => setGender(b.dataset.g || null)));

  const { items } = await api('GET', `/api/lookup?w=${encodeURIComponent(tok.text)}&sid=${sid}&idx=${idx}`);
  if (!popState || popState.sid !== sid || popState.idx !== idx || !items.length) return;
  const seen = new Set();
  $('#popSugg').innerHTML =
    `<div class="lbl" style="margin:0"><span>이전에 표시한 기록</span></div>` +
    items.map((it, i) => ({ it, i }))
      .filter(({ it }) => { const k = `${it.gender}|${it.gloss}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .map(({ it, i }) => `<button data-i="${i}">${it.gender ? `<span class="g g-${esc(it.gender)}">${esc(it.gender)}</span>` : ''}${esc(it.gloss || '(뜻 없음)')}<span class="when">${fmtDate(it.date, 'short')} · 적용</span></button>`)
      .join('');
  $$('#popSugg button').forEach((b) => b.addEventListener('click', () => {
    const it = items[Number(b.dataset.i)];
    popState.gender = it.gender;
    popState.gloss = it.gloss || popState.gloss;
    $('#popGloss').value = popState.gloss;
    if (it.lemma && !popState.lemma.trim()) { popState.lemma = it.lemma; $('#popLemma').value = it.lemma; }
    syncSeg();
    saveWordSoon.flush();
  }));
  placePop(el);
}

/** el: 팝업 기준 단어. 저장 등으로 문장이 다시 그려져 el이 화면에서 빠졌으면 지금 단어를 다시 찾음 */
function placePop(el) {
  if (!el?.isConnected && popState) el = $(`.sent[data-id="${popState.sid}"] .hi .w[data-i="${popState.idx}"]`, main);
  if (!el?.isConnected) return;
  const r = el.getBoundingClientRect();
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let left = Math.min(Math.max(12, r.left + r.width / 2 - pw / 2), innerWidth - pw - 12);
  let top = r.bottom + 8;
  if (top + ph > innerHeight - 12) top = Math.max(12, r.top - ph - 8);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}

function syncSeg() {
  $$('.seg button', pop).forEach((b) => b.classList.toggle('on', (b.dataset.g || null) === (popState.gender || null)));
}

function setGender(g) {
  popState.gender = g;
  syncSeg();
  saveWordSoon.flush();
}

// 팝업에서 실제로 바뀐 게 있을 때만 저장 (열고 닫기만 하면 저장·다시 그리기·최근 표시 시각 갱신 없음)
const wordKey = (p) => JSON.stringify([p.gender || null, p.gloss.trim(), p.note.trim(), tagList(p.tags), p.lemma.trim() === p.surface ? '' : p.lemma.trim(), partsStr(partList(p.parts))]);
// 저장은 한 줄로 차례대로 (앞 저장이 끝난 값을 before로 보내야 서버의 "다른 창에서 바뀜" 검사가 맞음)
let wordChain = Promise.resolve();
const saveWordSoon = debounce(() => {
  if (!popState) return;
  const p = { ...popState };
  const key = wordKey(p);
  if (key === p.savedKey) return;
  const before = p.savedKey;
  popState.savedKey = key;
  pendingSaves.delete(`w${p.sid}:${p.idx}`);
  wordChain = wordChain.then(() => putWord(p, key, before)).catch(() => {});
}, 450);
async function putWord(p, key, before) {
  try {
    const r = await api('PUT', `/api/sentences/${p.sid}/words/${p.idx}`, { gender: p.gender, gloss: p.gloss, note: p.note, tags: tagList(p.tags), lemma: p.lemma, parts: partsStr(partList(p.parts)), before: JSON.parse(before) });
    const s = findSent(p.sid);
    if (s) { s.words = r.words; rerenderHi(p.sid); }
    loadDays();
  } catch (e) {
    // 아직 같은 팝업이면 "저장 안 됨"으로 되돌려 다음 저장 때 다시 보냄
    if (popState?.sid === p.sid && popState.idx === p.idx && popState.savedKey === key) popState.savedKey = before;
    keepForRetry(`w${p.sid}:${p.idx}`, e, () => {
      const job = wordChain.then(() => putWord(p, key, before));
      wordChain = job.catch(() => {});
      return job;
    });
    throw e;
  }
}

// 발음은 단어 표기형 단위로 저장 → 같은 단어가 나오는 모든 문장에 적용. 자동 변환과 같으면 수정값 삭제
const saveRomSoon = debounce(async () => {
  if (!popState || popState.rom.trim() === popState.romStart) return;
  const { surface, romAuto } = popState;
  const v = popState.rom.trim() || romAuto;
  const prevStart = popState.romStart;
  popState.romStart = v;
  pendingSaves.delete(`r${surface}`);
  const put = () => api('PUT', '/api/pron', { surface, rom: v === romAuto ? '' : v }).catch((e) => {
    if (popState?.surface === surface && popState.romStart === v) popState.romStart = prevStart;
    keepForRetry(`r${surface}`, e, put);
    throw e;
  });
  const r = await put();
  state.day.pron = r.pron;
  const st = $('#romState');
  if (st) st.textContent = v === romAuto ? '자동' : '수정됨';
  rerenderRoms();
}, 450);

function closePop() {
  if (!popState) return;
  saveWordSoon.flush();
  saveRomSoon.flush();
  popState = null;
  pop.hidden = true;
  $$('.w.active').forEach((w) => w.classList.remove('active'));
  if (penSel) showPenBar(penSel); // 선택이 남아 있으면 도구 막대 다시
}

document.addEventListener('mousedown', (e) => {
  if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('.w')) closePop();
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') { closePop(); closeModal(); return; }
  if (!popState) return;
  const typing = /INPUT|TEXTAREA/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if (typing) return;
  const k = e.key.toLowerCase();
  if (L.gender && (k === 'm' || k === 'f')) { e.preventDefault(); setGender(k); }
  if (L.gender && (k === '0' || k === 'backspace')) { e.preventDefault(); setGender(null); }
  if (k === 'enter') { e.preventDefault(); closePop(); }
});
window.addEventListener('resize', closePop);
main.addEventListener('scroll', closePop);

// ───────────────────────── 구 뜻 팝업
// 만들기: 이어진 단어 두 개 이상 선택 → 도구 막대 "구 뜻" / 고치기: 구 뜻 글자 클릭
// 뜻·메모를 다 비우고 닫으면 구도 지워짐
const phEl = (sid, id) => $(`.sent[data-id="${sid}"] .hi .phg[data-id="${id}"]`, main);

// 책갈피: 비어 있으면 단어장 밖, 채워지면 단어장 안
const VB_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M4.5 2.5h7v11L8 11l-3.5 2.5z"/></svg>';
async function openPhrase(sid, id) {
  closePop();
  closeLinkMenu();
  closePhrase();
  hidePenBar();
  const s = findSent(sid);
  const p = s?.phrases?.find((x) => x.id === id);
  if (!p) return;
  phState = { sid, id, gloss: p.gloss || '', note: p.note || '', tags: tagList(p.tags).join(', '), surface: p.surface, vocab: !!p.vocab };
  drawSent(sid);
  pop.innerHTML = `
    <div class="pop-h"><span class="pop-w" lang="${L.html}">${esc(p.surface)}</span><span class="pop-k">구</span><button class="ph-vb${phState.vocab ? ' on' : ''}" id="phVocab" aria-pressed="${phState.vocab}" title="단어장에 넣기">${VB_ICON}단어장</button><button class="pop-x" id="phDel" title="구 지우기" aria-label="구 지우기"><svg viewBox="0 0 20 20" width="16" height="16"><path d="M8.2 15.5 3.9 11.2a1.4 1.4 0 0 1 0-2l5.5-5.5a1.4 1.4 0 0 1 2 0l4.3 4.3a1.4 1.4 0 0 1 0 2l-6 6M7 7l6.2 6.2M8.2 15.5H16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>
    <div class="lbl"><span>뜻</span></div>
    <input class="in" id="phGloss" maxlength="80" value="${esc(phState.gloss)}" />
    <label class="lbl" for="phTags">태그</label>
    <input class="in" id="phTags" value="${esc(phState.tags)}" spellcheck="false" autocomplete="off" />
    <div class="lbl"><span>메모</span></div>
    <textarea class="in pop-note" id="phNote">${esc(phState.note)}</textarea>
    <div class="sugg" id="phSugg"></div>
`;
  pop.hidden = false;
  placePhrasePop();
  const gl = $('#phGloss'), note = $('#phNote');
  gl.focus();
  gl.addEventListener('input', () => { phState.gloss = gl.value; savePhraseSoon(); });
  const tg = $('#phTags');
  tg.addEventListener('input', () => { phState.tags = tg.value; savePhraseSoon(); });
  for (const x of [gl, tg]) x.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); closePhrase(); } });
  const grow = () => { note.style.height = 'auto'; note.style.height = Math.min(note.scrollHeight + 2, 260) + 'px'; };
  grow();
  note.addEventListener('input', () => { phState.note = note.value; grow(); savePhraseSoon(); });
  // 단어장 토글: 바로 저장 (구는 기본으로 단어장에 안 들어감)
  const vb = $('#phVocab');
  vb.addEventListener('click', () => {
    phState.vocab = !phState.vocab;
    vb.classList.toggle('on', phState.vocab);
    vb.setAttribute('aria-pressed', phState.vocab);
    vb.title = phState.vocab ? '단어장에서 빼기' : '단어장에 넣기';
    savePhraseSoon.flush();
  });
  if (phState.vocab) vb.title = '단어장에서 빼기';
  $('#phDel').addEventListener('click', async () => {
    const st = phState;
    savePhraseSoon.cancel();
    phState = null;
    pop.hidden = true;
    const r = await api('DELETE', `/api/phrases/${st.id}`);
    const t = findSent(r.sid);
    if (t) { t.phrases = r.phrases; drawSent(t.id); }
    if (penSel) showPenBar(penSel);
  });

  const { items } = await api('GET', `/api/phrase-lookup?s=${encodeURIComponent(p.surface)}&id=${id}`);
  if (phState?.id !== id || !items.length) return;
  const seen = new Set();
  $('#phSugg').innerHTML =
    `<div class="lbl" style="margin:0"><span>이전에 단 뜻</span></div>` +
    items.map((it, i) => ({ it, i }))
      .filter(({ it }) => it.gloss && !seen.has(it.gloss) && seen.add(it.gloss))
      .map(({ it, i }) => `<button data-i="${i}">${esc(it.gloss)}<span class="when">${fmtDate(it.date, 'short')} · 적용</span></button>`)
      .join('');
  $$('#phSugg button').forEach((b) => b.addEventListener('click', () => {
    phState.gloss = items[Number(b.dataset.i)].gloss;
    gl.value = phState.gloss;
    savePhraseSoon.flush();
  }));
  placePhrasePop();
}

function placePhrasePop() {
  if (!phState) return;
  const lab = phEl(phState.sid, phState.id);
  const p = findSent(phState.sid)?.phrases?.find((x) => x.id === phState.id);
  const w = p && $(`.sent[data-id="${phState.sid}"] .hi .w[data-i="${p.a}"]`, main);
  if (lab || w) placePop(lab || w);
}

/** keep: 입력 중에는 비어도 지우지 않음 (닫을 때 비어 있으면 서버가 지움) */
async function savePhrase(st, keep) {
  pendingSaves.delete(`p${st.id}`);
  let r;
  try { r = await api('PATCH', `/api/phrases/${st.id}`, { gloss: st.gloss, note: st.note, tags: tagList(st.tags), vocab: !!st.vocab, keep }); }
  catch (e) { keepForRetry(`p${st.id}`, e, () => savePhrase(st, keep)); throw e; }
  const s = findSent(r.sid);
  if (s) { s.phrases = r.phrases; drawSent(s.id); }
  if (keep) placePhrasePop();
}
const savePhraseSoon = debounce(() => { if (phState) savePhrase({ ...phState }, true); }, 450);

function closePhrase() {
  if (!phState) return;
  const st = { ...phState };
  phState = null;
  pop.hidden = true;
  savePhraseSoon.cancel();
  savePhrase(st, false);
  if (penSel) showPenBar(penSel);
}

main.addEventListener('click', (e) => {
  const g = e.target.closest?.('.phg');
  if (!g) return;
  const sid = Number(g.closest('.sent').dataset.id), id = Number(g.dataset.id);
  if (phState?.id === id) return closePhrase();
  openPhrase(sid, id);
});
document.addEventListener('mousedown', (e) => {
  if (phState && !pop.contains(e.target) && !e.target.closest('.phg, .penbar')) closePhrase();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && phState) closePhrase(); });
window.addEventListener('resize', () => { if (phState) placePhrasePop(); });
main.addEventListener('scroll', () => { if (phState) closePhrase(); }, { passive: true });

// 구 뜻에 마우스 → 그 구의 단어들 강조
main.addEventListener('mouseover', (e) => {
  const g = e.target.closest?.('.phg');
  $$('.sent .hi > svg.bd-phh', main).forEach((b) => b.remove());
  if (!g) return;
  const sent = g.closest('.sent');
  const p = findSent(sent.dataset.id)?.phrases?.find((x) => x.id === Number(g.dataset.id));
  if (p) drawBand($('.hi', sent), Array.from({ length: p.b - p.a + 1 }, (_, k) => p.a + k), 'phh');
});

// ───────────────────────── search
async function renderSearch(q, my) {
  const { items } = await api('GET', `/api/search?q=${encodeURIComponent(q)}`);
  if (stale(my)) return;
  const query = q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = query ? new RegExp(`(${query})`, 'gi') : null;
  const hl = (text) => pattern
    ? String(text ?? '').split(pattern).map((part, i) => i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)).join('')
    : esc(text);
  const excerpt = (text) => {
    const at = text.search(pattern);
    const from = Math.max(0, at - 24);
    const to = Math.min(text.length, Math.max(from + 100, at + q.length));
    return (from ? '…' : '') + hl(text.slice(from, to)) + (to < text.length ? '…' : '');
  };
  main.innerHTML = `
    <div class="page">
      <div class="crumb">검색</div>
      <h1 class="title">“${esc(q)}”</h1>
      <div class="meta"><span>${items.length}개 문장</span></div>
      ${items.length ? items.map((s) => `
        <a class="res" href="#/day/${esc(s.date)}?sent=${s.id}">
          <div class="d">${fmtDate(s.date, 'full')} · ${s.pos}번</div>
          <p class="hi" lang="${L.html}">${hl(s.hi)}</p>
          <p class="ko">${hl(s.ko)}</p>
          ${s.note ? `<p class="ko" style="font-size:13.5px">📝 ${hl(noteToPlain(s.note))}</p>` : ''}
          ${s.matches?.length ? `<p class="res-matches">${s.matches.map(({ label, text }) =>
            `<span><b>${esc(label)}</b> ${excerpt(text)}</span>`).join('')}</p>` : ''}
        </a>`).join('') : '<div class="empty">일치하는 문장이 없어요</div>'}
    </div>`;
}

// ───────────────────────── 사용법 (탭: 기본 · 표시 · 표시 코드 · 그 밖에)
const kbd = (s) => s.split('+').map((x) => `<kbd>${x}</kbd>`).join('+');
const helpSec = (title, rows) => `
  <h2>${title}</h2>
  <div class="hrows">${rows.map(([a, b]) => `<div class="hrow"><div class="hk">${a}</div><div>${b}</div></div>`).join('')}</div>`;
const hc = (s) => `<code class="hcode">${esc(s)}</code>`;

/** 표시 코드 문법 (사용법 탭과 코드 창의 "문법"에서 같이 씀) */
function codeRefHTML() {
  return `
    ${helpSec('기본', [
      ['한 줄에 하나', '명령 하나 + 가리킬 단어 + 필요하면 <code>이름=값</code>'],
      ['문장 고르기', `${hc('sentence 2')} 아래 줄들은 2번 문장. 문장 하나 창에서는 생략`],
      ['주석', '<code>#</code> 으로 시작하는 줄은 무시'],
      ['값에 띄어쓰기', `따옴표로: ${hc('gloss="내 생각엔"')}. 따옴표 안의 따옴표는 <code>\\"</code>, 줄바꿈은 <code>\\n</code>`],
      ['적용하면', '코드에 나온 문장의 표시가 코드 그대로. 지운 줄은 표시도 지워짐 (발음은 적은 것만)'],
    ])}
    ${helpSec('명령', [
      L.gender
        ? [hc('word'), `단어 성별·뜻·태그·메모. ${hc(`word ${E.word} g=${E.g} gloss="${E.gloss}" note="${E.note}"`)} · 성별 지우기는 <code>g=-</code>`]
        : [hc('word'), `단어 뜻·태그·메모. ${hc(`word ${E.word} gloss="${E.gloss}" note="${E.note}"`)}`],
      [hc('lemma='), `원형 (사전형). 단어장은 원형으로 묶임. ${hc(`word ${E.lemmaWord} gloss="${E.lemmaGloss}" lemma="${E.lemma}"`)}`],
      ...(L.parts ? [[hc('parts='), `형태소 (형태=뜻, | 로 나눔, 빈 값이면 지우기). ${hc(`word ${E.partsWord} parts="${partsStr(partList(E.parts), ' | ')}"`)}`]] : []),
      [hc('tag='), `태그 (쉼표로 여러 개, 빈 값이면 지우기). ${hc(`word ${E.tagWord} gloss="${E.tagGloss}" tag="${E.tag}"`)}`],
      [hc('vocab=no'), `word 줄 끝에 붙이면 단어장에 안 넣음. 뜻 없는 단어는 원래 안 들어감. ${hc(`word ${E.word} gloss="${E.gloss}" vocab=no`)}`],
      [hc('phrase'), `구: 뜻·태그·메모 (이어진 단어 둘 이상). ${hc(`phrase "${E.phrase}" gloss="${E.phraseGloss}"`)}`],
      [hc('vocab=yes'), `구는 기본으로 단어장에 안 넣음. 넣을 구에만. ${hc(`phrase "${E.phrase}" gloss="${E.phraseGloss}" vocab=yes`)}`],
      [hc('hl'), `형광펜. <code>color=</code> y 노랑 · g 초록 · p 분홍 · o 주황 (없으면 노랑). ${hc(`hl "${E.span}" color=g`)}`],
      [hc('ul') + ' ' + hc('strike'), `밑줄 · 취소선. ${hc(`ul ${E.rangeA}..${E.rangeB}`)}`],
      [hc('circle'), `동그라미 (이어진 단어). ${hc(`circle "${E.span}"`)}`],
      [hc('clause'), `절 괄호 [ ] (이어진 단어, 안에 또 넣을 수 있음). ${hc(`clause "${E.span}"`)}`],
      [hc('link'), `화살표. 방향 <code>-&gt;</code> <code>&lt;-</code> <code>&lt;-&gt;</code> <code>--</code>. ${hc(`link ${E.from} -> ${E.to} label="주어"`)}`],
      [hc('to=phrase') + ' ' + hc('style=dash'), `화살표 끝을 구로 · 점선. ${hc(`link ${E.one} -> "${E.phrase}" to=phrase`)}`],
      [hc('memo'), `문장 메모. 한 줄은 ${hc('memo "…"')}, 여러 줄은 <code>memo """</code> 와 <code>"""</code> 사이. 글씨: <code>**굵게**</code> <code>*기울임*</code> <code>__밑줄__</code> <code>==형광펜==</code>, 줄 맨 앞 <code>- </code> 글머리, <code>-&gt;</code> 화살표, <code>cf.</code> <code>ex.</code> 강조 (그대로 쓰려면 앞에 <code>\\</code>)`],
      [hc('cut'), `끊어 읽기. 문장(또는 일부)에 <code>/</code> 를 끼워 씀. ${hc(`cut "${E.cut}"`)}`],
      ...(L.rom ? [[hc('pron'), `로마자 발음 고치기 (그 단어가 나오는 모든 문장). ${hc(`pron ${E.word} ${E.rom}`)}`]] : []),
    ])}
    ${helpSec('단어 가리키기', [
      [hc(E.word), '문장에 쓰인 글자 그대로 (구두점 빼고). 여러 번 나오면 첫 번째'],
      [hc(`${E.word}#2`), `두 번째로 나오는 ${esc(E.word)}`],
      [hc('@3'), '3번째 단어'],
      [hc('"a b c"') + ' · ' + hc('a b c'), '이어진 단어들. 뒤에 <code>#2</code>를 붙이면 두 번째로 나오는 곳'],
      [hc('a..c'), 'a부터 c까지'],
      [hc('a + b'), '떨어진 단어 묶음 (화살표 끝, 칩 등)'],
    ])}
    ${helpSec('메모 속 칩', [
      [hc(`{${E.phrase}}`), '이 문장 단어 칩'],
      [hc(`{2:${E.word}}`), '같은 날 2번 문장 단어 칩'],
      ['못 찾으면', '칩 대신 그냥 글자로 둠 (아래에 알려 줌)'],
    ])}
    <h2>예시</h2>
    <p class="hex">문장: <span lang="${L.html}">${esc(E.sent)}</span> (${esc(E.ko)})</p>
    <pre class="hpre">${esc(exampleCode(L).split('\n').slice(1).join('\n'))}</pre>`;
}

const HELP_TABS = [['basic', '기본'], ['mark', '표시'], ['code', '표시 코드'], ['etc', '그 밖에']];

function renderHelp() {
  const k = kbd, sec = helpSec;
  let tab = 'basic';
  try { tab = localStorage.getItem('help-tab') || 'basic'; } catch {}
  if (!HELP_TABS.some(([v]) => v === tab)) tab = 'basic';
  const body = {
    basic: () => `
      ${sec('문장', [
        ['붙여넣기', `한국어와 ${L.name} 문장을 그대로 붙여넣으면 알아서 짝을 지어요. 엑셀 두 칸 복사도 돼요`],
        ['문장 수정', '문장 번호 옆 ⋯ 버튼 → 위로 / 아래로 이동 · 문장 수정 · 표시 코드 · 삭제'],
        ['날짜 이동', '사이드바 날짜, 제목 옆 ‹ ›, "다른 날짜 열기"(달력 또는 12.3 · 1203처럼 타이핑). 지난 날은 채울 수 있고, 미래 날짜는 열 수 없음'],
      ])}
      ${sec('단어 선택', [
        ['클릭', '단어 하나 선택'],
        [k('Ctrl+클릭'), '선택에 추가 / 빼기 (떨어진 단어도 가능)'],
        [k('Shift+클릭'), '마지막으로 고른 단어부터 여기까지 범위 선택'],
        ['빈 곳에서 끌기', '사각형에 걸친 단어 한꺼번에 선택 (한 문장 안). ' + k('Ctrl') + ' · ' + k('Shift') + '를 누르고 시작하면 추가'],
        [k('Esc') + ' · 빈 곳 클릭', '선택 해제'],
      ])}
      ${sec(L.gender ? '성별 · 뜻 · 메모' : '뜻 · 메모', [
        ['더블클릭', '단어 팝업 열기'],
        ...(L.gender ? [[`${k('M')} ${k('F')} ${k('0')}`, '팝업에서 남성 / 여성 / 없음']] : []),
        [k('Enter') + ' · ' + k('Esc'), '팝업 닫기 (입력 내용은 자동 저장)'],
        ['원형', '활용된 단어의 사전형. 적으면 단어장에서 원형으로 묶임'],
        ['태그', `${L.tagHint} 같은 짧은 꼬리표. 쉼표로 여러 개 적을 수 있고, 단어 뜻 아래에 작게 표시`],
        ['메모', '변화형·용법 등 자유롭게. 단어장 검색에도 걸림'],
        ...(L.rom ? [['발음', '로마자는 자동 변환. 틀리면 팝업의 발음 칸에서 고치면 그 단어가 나오는 모든 문장에 적용. 지우면 자동으로 돌아감'],
          ['로마자 버튼', '날짜 제목 아래 "로마자"로 보이기 / 숨기기']] : []),
      ])}`,
    mark: () => `
      ${sec('펜 표시', [
        ['단어 선택', '위에 도구 막대: 형광펜 4색 · 밑줄 · 동그라미 · 절 괄호 · 취소선 · 지우기'],
        ['같은 버튼 다시', '그 표시 지우기 (선택은 그대로라 여러 표시를 겹칠 수 있음)'],
      ])}
      ${sec('구', [
        ['이어진 단어 선택', '도구 막대 "구" → 여러 단어를 묶어 뜻·태그·메모'],
        ['자리', '단어 뜻이 없으면 단어 뜻 자리에, 있으면 그 아래 줄에 괄호와 함께'],
        ['괄호 아래 글자 클릭', '고치기 · 지우기. 뜻·태그·메모를 다 비우면 구도 지워짐'],
      ])}
      ${sec('끊어 읽기', [
        ['단어 사이 누르기', '잠깐 머무르면 흐린 빗금. 누르면 넣기 · 빼기'],
        ['PDF', '펜 표시를 넣으면 같이 나옴'],
      ])}
      ${sec('연결 화살표', [
        ['단어를 다른 단어 위에 놓기', '같은 문장 안에서 끌어다 놓으면 화살표. 여러 단어를 선택해서 끌면 그 묶음에서 출발'],
        ['화살표 클릭', '방향 (→ ← ↔ —) · 라벨 · 삭제'],
        [k('Delete'), '메뉴가 열린 화살표 삭제'],
        ['마우스 올리기', '양 끝 단어 강조'],
      ])}
      ${sec('메모에 단어 넣기', [
        [k('@'), '현재 문장의 단어를 띄움. 단어나 뜻으로 좁히고 ' + k('↑') + ' ' + k('↓') + '로 이동, ' + k('Enter') + '로 삽입, ' + k('Esc') + '로 닫기'],
        ['끌어서 놓기', '단어(또는 선택한 단어 전체)를 메모로 끌면 삽입 막대가 단어 사이에 붙음. 마지막 줄 아래에 놓으면 새 줄'],
        [k('Shift') + ' 누른 채 끌기', '글자 단위로 위치 잡기 (조사 바로 앞 등)'],
        ['"메모에 넣기"', '단어를 선택하면 그 문장 메모 칸 오른쪽 위에 나타남. 그 메모에 커서가 있으면 커서 자리, 없으면 메모 끝'],
        ['여러 단어', `이어진 단어는 한 칩으로, 떨어진 단어는 <span lang="${L.html}" style="font-family:var(--hi)">${esc(E.far)}</span> 처럼 … 로 이어짐`],
        [k('Esc'), '끌던 중 취소'],
      ])}
      ${sec('메모 글씨', [
        ['편집 도구', '메모 칸에 커서를 놓으면 굵게 · 기울임 · 밑줄 · 형광펜 · 현재 줄 글머리 버튼이 나타남'],
        [k('Ctrl+B') + ' · ' + k('Ctrl+I') + ' · ' + k('Ctrl+U'), '굵게 · 기울임 · 밑줄'],
        [k('Ctrl+Shift+H'), '형광펜 (형광펜 안에서 다시 누르면 풂)'],
        ['기호로 쓰기', '<code>**굵게**</code> <code>*기울임*</code> <code>__밑줄__</code> <code>==형광펜==</code>'],
        ['자동 변환', '줄 맨 앞 <code>- </code> → 글머리 •, <code>-&gt;</code> <code>&lt;-</code> <code>=&gt;</code> → 화살표, <code>cf.</code> <code>ex.</code> → 강조. 바뀐 바로 뒤 ' + k('Backspace') + '면 되돌림'],
        ['그대로 쓰기', '앞에 <code>\\</code> (예: <code>\\-&gt;</code> <code>\\cf.</code> 줄 맨 앞 <code>\\- </code>)'],
        ['단어·구 메모', '<code>- </code> → • 와 화살표만 (글자로 바뀜)'],
      ])}
      ${sec('메모 속 칩', [
        ['칩 클릭', '원문 단어 강조를 켜고 끔. 칩 앞(왼쪽 절반)이나 뒤(오른쪽 절반)에 커서'],
        ['원문 단어 선택', '그 단어를 참조하는 메모 줄을 강조'],
        ['끌기', '메모 안에서 위치 이동, 다른 문장 메모로도 이동'],
        [k('Backspace'), '칩 통째로 삭제'],
        ['더블클릭', '칩 글자 수정. ' + k('Enter') + ' · 바깥 클릭이면 저장(칩 유지), ' + k('Esc') + '면 취소, 글자를 다 지우면 칩 삭제'],
        ['마우스 올리기', '원문 단어 강조'],
        [k('Ctrl+Z'), '넣기 · 옮기기 · 풀기 되돌리기'],
      ])}`,
    code: () => `
      ${sec('표시 코드 창', [
        ['열기', '문장 번호 아래 ⋯ → "표시 코드". 지금 표시가 코드로 들어 있음'],
        ['변경사항 적용', '코드 그대로 표시됨. 지운 줄은 표시도 지워짐. ' + k('Ctrl+Enter')],
        ['아래 줄', '바뀌는 문장과 내용 (줄어드는 것은 빨강), 틀린 줄과 이유'],
        ['AI용 요청문 복사', '문법 + 문장 + 지금 표시를 담은 요청문. 받은 코드를 붙여넣고 적용'],
        ['되돌리기', '적용 직후 아래 알림의 "되돌리기"'],
        ['닫기', '✕ 버튼으로만'],
      ])}
      ${codeRefHTML()}`,
    etc: () => `
      ${sec('그 밖에', [
        ['PDF 생성', '날짜 페이지 오른쪽 위. 구성·배치·줄 수·줄 모양을 고르면 오른쪽에 미리보기'],
        ['단어장', '표시한 단어와 구 모음. 태그로 골라 보기. 펼치면 예문, 예문 클릭하면 그 단어로 이동. 등장 = 그 단어가 나온 문장 수'],
        ['즐겨찾기', '문장 옆 별을 누르면 사이드바의 즐겨찾기에 모여요. 목록에서 문장을 누르면 그 문장으로 이동해요.'],
        ['백업', `설정 → 데이터 관리 → 파일 관리 → 백업 → 다운로드 폴더에 <code>${L.app}-날짜.db</code> 파일 하나`],
        ['다른 컴퓨터로 옮기기', '거기서 "불러오기" → 그 파일 선택. 원래 있던 데이터는 <code>data/backups</code>에 보관됨'],
      ])}`,
  };
  main.innerHTML = `
    <div class="page help">
      <h1 class="title">사용법</h1>
      <div class="htabs">${HELP_TABS.map(([v, l]) => `<button data-tab="${v}" class="${v === tab ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="hbody">${body[tab]()}</div>
      <div class="credit"><span class="cn">${esc(APP_NAME)}</span><span>made by Bae Gichan · 2026 · v${VERSION}</span></div>
    </div>`;
  $('.htabs', main).addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    try { localStorage.setItem('help-tab', tab); } catch {}
    $$('.htabs button', main).forEach((x) => x.classList.toggle('on', x === b));
    $('.hbody', main).innerHTML = body[tab]();
  });
}


// ───────────────────────── vocab
const vocabUI = { q: '', gs: [], tag: '', sort: 'recent', open: new Set() };
try { Object.assign(vocabUI, JSON.parse(localStorage.getItem('vocab-ui') || '{}'), { open: new Set() }); } catch {}
if (!Array.isArray(vocabUI.gs)) vocabUI.gs = [];
delete vocabUI.g; // 예전 저장값 (전체/하나만)

const badge = (g) => `<span class="g g-${g}">${g}</span>`;

async function renderVocab(my) {
  const data = await api('GET', '/api/vocab');
  if (stale(my)) return;
  const items = data.items;
  const nph = items.filter((i) => i.phrase).length;
  const byKey = new Map(items.map((i) => [i.key, i]));
  if (!nph) vocabUI.gs = vocabUI.gs.filter((g) => g !== 'ph');
  const allTags = [...new Set(items.flatMap((i) => i.tags || []))].sort((a, b) => a.localeCompare(b, 'ko'));
  if (vocabUI.tag && !allTags.includes(vocabUI.tag)) vocabUI.tag = '';
  const chip = (v, label) => `<button class="chip ${vocabUI.gs.includes(v) ? 'on' : ''}" data-vg="${v}" aria-pressed="${vocabUI.gs.includes(v)}">${label}</button>`;
  main.innerHTML = `
    <div class="page wide">
      <h1 class="title tl-title">단어장${titleLangHTML(L, data.mine)}</h1>
      <div class="meta">
        <span>단어 ${items.length - nph}개</span><span class="dot"></span><span>구 ${nph}개</span>
      </div>
      ${items.length ? `
      <div class="vbar">
        <label class="search vsearch">
          <svg viewBox="0 0 16 16" width="14" height="14"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.4 10.4 14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          <input id="vq" type="search" placeholder="검색" value="${esc(vocabUI.q)}" autocomplete="off" />
        </label>
        <div class="chips">${L.gender ? `${chip('m', `${badge('m')} 남성`)}${chip('f', `${badge('f')} 여성`)}${chip('none', '성별 없음')}` : ''}${nph ? chip('ph', '구') : ''}</div>
        <span class="sp"></span>
        ${allTags.length ? `<select id="vtag" class="sel"><option value="">모든 태그</option>${allTags.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}</select>` : ''}
        <select id="vsort" class="sel">
          <option value="recent">최근 표시순</option>
          <option value="alpha">${L.alpha} 순</option>
          <option value="freq">많이 나온 순</option>
          <option value="first">처음 나온 순</option>
        </select>
      </div>
      <div class="vtable">
        <div class="vhead"><span>단어</span><span>뜻</span><span title="이 단어가 나온 문장 수">등장</span><span>마지막</span></div>
        <div id="vlist"></div>
      </div>` : `<div class="empty">아직 표시한 단어가 없어요.<br>문장에서 ${L.name} 단어를 더블클릭해 ${L.gender ? '성별·' : ''}뜻·메모를 적으면 여기에 모여요.</div>`}
    </div>`;
  bindTitleLang(main, { L, mine: data.mine || [], hash: '#/vocab' });
  if (!items.length) return;

  $('#vsort').value = vocabUI.sort;
  if ($('#vtag')) $('#vtag').value = vocabUI.tag;
  const save = () => { try { localStorage.setItem('vocab-ui', JSON.stringify({ q: vocabUI.q, gs: vocabUI.gs, tag: vocabUI.tag, sort: vocabUI.sort })); } catch {} };

  const draw = () => {
    const q = vocabUI.q.trim().toLowerCase();
    let list = items.filter((it) => {
      const kinds = { m: it.genders.includes('m'), f: it.genders.includes('f'), none: !it.genders.length && !it.phrase, ph: !!it.phrase };
      if (vocabUI.gs.length && !vocabUI.gs.some((g) => kinds[g])) return false;
      if (vocabUI.tag && !(it.tags || []).includes(vocabUI.tag)) return false;
      if (!q) return true;
      return [it.key, ...it.forms, ...it.glosses, ...it.notes, ...(it.tags || [])].some((s) => s.toLowerCase().includes(q));
    });
    const cmp = {
      recent: (a, b) => b.updated.localeCompare(a.updated),
      alpha: (a, b) => a.key.localeCompare(b.key, L.locale),
      freq: (a, b) => b.seen - a.seen || b.updated.localeCompare(a.updated),
      first: (a, b) => a.first.localeCompare(b.first) || a.key.localeCompare(b.key, L.locale),
    }[vocabUI.sort];
    list = list.sort(cmp);
    $('#vlist').innerHTML = list.length
      ? list.map((it) => vrowHTML(it, data.sentences)).join('')
      : `<div class="empty">조건에 맞는 단어가 없어요</div>`;
  };

  $('#vq').addEventListener('input', (e) => { vocabUI.q = e.target.value; save(); draw(); });
  $('#vsort').addEventListener('change', (e) => { vocabUI.sort = e.target.value; save(); draw(); });
  $('#vtag')?.addEventListener('change', (e) => { vocabUI.tag = e.target.value; save(); draw(); });
  $('.vbar .chips').addEventListener('click', (e) => {
    const c = e.target.closest('[data-vg]');
    if (!c) return;
    const g = c.dataset.vg, on = !vocabUI.gs.includes(g);
    vocabUI.gs = on ? [...vocabUI.gs, g] : vocabUI.gs.filter((x) => x !== g);
    c.classList.toggle('on', on);
    c.setAttribute('aria-pressed', on);
    save(); draw();
  });
  $('#vlist').addEventListener('click', (e) => {
    const exMore = e.target.closest('.vex-more');
    if (exMore) {
      for (let el = exMore.previousElementSibling; el?.classList.contains('vocc'); el = el.previousElementSibling) el.hidden = false;
      exMore.remove();
      return;
    }
    const occ = e.target.closest('.vocc');
    if (occ) { location.hash = `/day/${occ.dataset.date}?focus=${occ.dataset.sid}-${occ.dataset.idx}${occ.dataset.b ? `-${occ.dataset.b}` : ''}`; return; }
    const row = e.target.closest('.vrow');
    if (!row) return;
    const k = row.dataset.key;
    vocabUI.open.has(k) ? vocabUI.open.delete(k) : vocabUI.open.add(k);
    row.classList.toggle('open');
    const det = row.nextElementSibling;
    if (vocabUI.open.has(k) && !det.childElementCount) det.innerHTML = vdetailHTML(byKey.get(k), data.sentences);
    det.hidden = !vocabUI.open.has(k);
  });
  draw();
}

// 단어장 정리: 같은 단어라도 문장마다 뜻이 다를 수 있음 → 뜻(sense)별로 묶음
// 줄에는 많이 쓴 뜻 VSENSE개만 (+n), 펼치면 뜻마다 메모·예문, 예문은 최근 VEX개만 (나머지는 '더 보기')
const VSENSE = 3, VEX = 3;
/** 펼친 내용(뜻별 메모·예문). 예문 그리기가 무거워서 펼칠 때만 만듦 (검색 글자마다 전체를 다시 그리지 않게) */
function vdetailHTML(it, sentences) {
  const senses = it.senses || [];
  const occOne = ({ sid, idx, b }, hidden) => {
    const s = sentences[sid];
    const tmp = document.createElement('p');
    tmp.innerHTML = renderHindi(s.hi, s.words, { showTags: false, showNoteDots: false });
    for (let i = idx; i <= (b ?? idx); i++) $(`.w[data-i="${i}"]`, tmp)?.classList.add('hl');
    return `<div class="vocc" data-date="${s.date}" data-sid="${sid}" data-idx="${idx}"${b != null ? ` data-b="${b}"` : ''}${hidden ? ' hidden' : ''} title="이 문장으로 이동">
      <div class="d">${fmtDate(s.date, 'short')} · ${s.pos}번 <span class="go">문장으로 →</span></div>
      <p class="hi" lang="${L.html}">${tmp.innerHTML}</p>
      <p class="ko">${esc(s.ko)}</p></div>`;
  };
  // 예문 묶음: 최근 것부터 VEX개, 나머지는 숨겨 두고 '더 보기'
  const exHTML = (occ) => {
    const list = [...occ].reverse();
    const rest = list.length - VEX;
    return list.map((o, i) => occOne(o, i >= VEX)).join('') + (rest > 0 ? `<button class="vex-more" type="button">${rest}개 더 보기</button>` : '');
  };
  const notesHTML = (ns) => (ns.length ? `<div class="vnotes">${ns.map((n) => `<div>📝 ${noteToHTML(n)}</div>`).join('')}</div>` : '');
  return senses.length > 1
    ? senses.map((s, i) => `<div class="vsense">
        <div class="vs-h"><span class="vs-n">${i + 1}</span><b>${esc(s.gloss)}</b><span class="vs-c">${new Set(s.occ.map((k) => it.occ[k].sid)).size}문장</span></div>
        ${notesHTML(s.notes)}${exHTML(s.occ.map((k) => it.occ[k]))}</div>`).join('')
    : notesHTML(senses[0]?.notes || it.notes) + exHTML(it.occ);
}

function vrowHTML(it, sentences) {
  const open = vocabUI.open.has(it.key);
  const others = it.forms.filter((f) => f !== it.key);
  const senses = it.senses || [];
  const shown = senses.slice(0, VSENSE).map((s) => esc(s.gloss)).join(', ');
  const more = senses.length - VSENSE;
  return `
    <div class="vrow ${open ? 'open' : ''}" data-key="${esc(it.key)}">
      <div class="vword">
        <span class="caret">›</span>
        ${it.phrase ? '<span class="vph">구</span>' : it.genders.map(badge).join('')}
        <b lang="${L.html}">${esc(it.key)}</b>
        ${others.length ? `<span class="vforms" lang="${L.html}">${others.map(esc).join(' · ')}</span>` : ''}
      </div>
      <div class="vgl">${shown || ((it.tags || []).length ? '' : '<span class="faint">—</span>')}${more > 0 ? `<span class="vmore" title="뜻 ${senses.length}개">+${more}</span>` : ''}${(it.tags || []).map((t) => `<i class="tg">${esc(t)}</i>`).join('')}</div>
      <div class="vcnt">${it.seen}문장</div>
      <div class="vdate">${fmtDate(it.last, 'short')}</div>
    </div>
    <div class="vdetail" ${open ? '' : 'hidden'}>${open ? vdetailHTML(it, sentences) : ''}</div>`;
}

// ───────────────────────── PDF modal
const DEFAULT_OPTS = { mode: 'both', ann: '1', rom: '1', notes: '1', links: '1', marks: '1', layout: 'flow', lines: '6', rule: 'line', gap: '9', size: '16' };
const loadOpts = () => { try { return { ...DEFAULT_OPTS, ...JSON.parse(localStorage.getItem('pdf-opts') || '{}') }; } catch { return { ...DEFAULT_OPTS }; } };
const saveOpts = (o) => {
  const s = JSON.stringify(o);
  try { if (localStorage.getItem('pdf-opts') === s) return; localStorage.setItem('pdf-opts', s); } catch {}
  savePref('pdf', o); // 미리보기를 새로 그릴 때마다 부르지만 바뀐 때만 보냄
};

async function openPdfModal() {
  const my = navSeq, day = state.day;
  try { await withSavedNotes(() => {}); } catch { return; }
  if (!dayViewCurrent(my, day.date)) return;
  closePop();
  const o = loadOpts();
  const chips = (key, list) => `<div class="chips">${list.map(([v, l]) => `<button class="chip ${o[key] === v ? 'on' : ''}" data-k="${key}" data-v="${v}">${l}</button>`).join('')}</div>`;
  const wrap = document.createElement('div');
  wrap.className = 'overlay';
  wrap.innerHTML = `
    <div class="modal">
      <div class="mopts">
        <h2>PDF 생성</h2>
        <p class="sub">${fmtDate(day.date, 'full')} · ${day.sentences.length}문장</p>
        <div class="opt"><div class="lbl">구성</div>
          ${chips('mode', [['both', `${L.name} + 한국어`], ['hi', `${L.name}만 (해석 연습)`], ['ko', '한국어만 (작문 연습)']])}
          <div class="sub" style="margin-top:6px;font-size:12px">연습 모드에서는 숨긴 쪽이 마지막 장에 정답으로 들어가요.</div>
        </div>
        <div class="opt"><div class="lbl">배치</div>
          ${chips('layout', [['flow', '이어서'], ['half', '한 장에 2문장'], ['full', '한 장에 1문장']])}</div>
        <div class="opt" id="linesOpt"><div class="lbl">문장마다 필기 줄</div>
          <div class="range"><input type="range" min="2" max="16" data-k="lines" value="${o.lines}"><b>${o.lines}줄</b></div></div>
        <div class="opt"><div class="lbl">줄 간격</div>
          <div class="range"><input type="range" min="6" max="13" step="0.5" data-k="gap" value="${o.gap}"><b>${o.gap}mm</b></div></div>
        <div class="opt"><div class="lbl">${L.name} 글자 크기</div>
          <div class="range"><input type="range" min="12" max="22" data-k="size" value="${o.size}"><b>${o.size}pt</b></div></div>
        <div class="opt"><div class="lbl">필기 공간</div>
          ${chips('rule', [['line', '줄'], ['dot', '점선'], ['grid', '모눈'], ['blank', '빈칸']])}</div>
        <div class="opt">
          <label class="chk"><input type="checkbox" data-k="ann" ${o.ann === '1' ? 'checked' : ''}> 단어 표시 (성별·뜻) 넣기</label>
          <label class="chk"><input type="checkbox" data-k="marks" ${o.marks === '1' ? 'checked' : ''}> 펜 표시 (형광펜·밑줄 등) 넣기</label>
          <label class="chk"><input type="checkbox" data-k="links" ${o.links === '1' ? 'checked' : ''}> 연결 화살표 넣기</label>
          ${L.rom ? `<label class="chk"><input type="checkbox" data-k="rom" ${o.rom === '1' ? 'checked' : ''}> 로마자 발음 넣기</label>` : ''}
          <label class="chk"><input type="checkbox" data-k="notes" ${o.notes === '1' ? 'checked' : ''}> 앱에 적은 메모 넣기</label>
        </div>
        <div class="mfoot">
          <button class="btn primary" data-act="save">PDF 저장하고 열기</button>
          <div class="row"><button class="btn" data-act="print">바로 인쇄…</button><button class="btn" data-act="folder">폴더 열기</button></div>
        </div>
      </div>
      <div class="mprev">
        <iframe id="prevFrame" title="미리보기"></iframe>
        <button class="ibtn mclose" data-act="close" title="닫기 (Esc)">✕</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);

  const frame = $('#prevFrame', wrap);
  const refresh = () => {
    const qs = new URLSearchParams({ ...o, date: day.date, lang: L.id, preview: '1' });
    frame.src = `/print.html?${qs}`;
    $('#linesOpt', wrap).style.display = o.layout === 'flow' ? '' : 'none';
    saveOpts(o);
  };
  const refreshSoon = debounce(refresh, 250);

  wrap.addEventListener('click', async (e) => {
    if (e.target === wrap) return closeModal();
    const chip = e.target.closest('.chip');
    if (chip) {
      o[chip.dataset.k] = chip.dataset.v;
      $$(`.chip[data-k="${chip.dataset.k}"]`, wrap).forEach((c) => c.classList.toggle('on', c === chip));
      refresh();
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'close') closeModal();
    if (b.dataset.act === 'print') {
      if (frame.contentDocument?.body?.dataset.ready === '1') frame.contentWindow.print();
      else toast('인쇄할 미리보기가 아직 준비되지 않았어요.');
    }
    if (b.dataset.act === 'folder') api('POST', '/api/open-folder');
    if (b.dataset.act === 'save') {
      b.disabled = true;
      b.textContent = '만드는 중…';
      try {
        const options = { ...o };
        const r = await withSavedNotes(() => api('POST', `/api/pdf/${day.date}`, { opts: options }));
        toast(`저장했어요 · <span style="opacity:.7">${esc(r.file)}</span>`, 4000);
      } catch {} finally {
        b.disabled = false;
        b.textContent = 'PDF 저장하고 열기';
      }
    }
  });
  wrap.addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    if (e.target.type === 'checkbox') o[k] = e.target.checked ? '1' : '0';
    else {
      o[k] = e.target.value;
      e.target.nextElementSibling.textContent = k === 'lines' ? `${o[k]}줄` : k === 'gap' ? `${o[k]}mm` : `${o[k]}pt`;
    }
    refreshSoon();
  });
  refresh();
}

function closeModal() {
  $('.overlay:not(.sticky)')?.remove(); // 표시 코드 창은 ✕로만 닫힘
}

// ───────────────────────── 표시 코드
// 창을 열면 지금 표시가 코드로 들어 있음 → 고치거나 다른 코드를 붙여넣고 적용
// 적용 = 코드에 나온 문장의 표시를 코드 그대로로 (문법: dhcode.js)
// sid가 있으면 그 문장만, 없으면 그 날 전체. 바깥 클릭·Esc로는 안 닫힘 (✕만)
let undoCode = null;

// opts.gpt: 열자마자 ChatGPT로 채우기 / opts.code: 이 코드로 채워서 열기 (패널 답의 코드 블록)
async function openCodeModal(sid, opts = {}) {
  const my = navSeq, date = state.day.date;
  try { await withSavedNotes(() => {}); } catch { return; }
  if (!dayViewCurrent(my, date)) return;
  closePop();
  closePhrase();
  hidePenBar();
  const d = state.day;
  const sents = d.sentences;
  const source = sents.map((s) => [s.id, s.hi]);
  const no = sid != null ? sents.findIndex((s) => s.id === sid) + 1 : 0;
  const initial = toCode(sents, sid);
  const wrap = document.createElement('div');
  wrap.className = 'overlay sticky';
  wrap.innerHTML = `
    <div class="modal cm">
      <div class="cm-h">
        <div><h2><svg class="mi" viewBox="0 0 16 16" aria-hidden="true"><path d="${SENT_MENU.find((m) => m[0] === 'scode')[2]}"/></svg>표시 코드</h2><p class="sub">${fmtDate(d.date, 'full')} · ${no ? `${no}번 문장` : `${sents.length}문장 전체`}</p></div>
        <button class="ibtn" data-act="close" title="닫기">✕</button>
      </div>
      <div class="cm-tools">
        ${ai.connected ? `<button class="btn" data-act="gpt" title="오늘 ChatGPT와 나눈 대화까지 바탕으로 코드를 받아 아래에 채워요">${AI_ICON}<span>ChatGPT로 채우기</span></button>` : ''}
        <button class="btn ${ai.connected ? 'ghost' : ''}" data-act="prompt">${ai.connected ? '' : AI_ICON}AI용 요청문 복사</button>
        <span class="cm-ai" aria-live="polite"></span>
        <span class="sp"></span>
        <button class="btn ghost" data-act="ref">문법</button>
      </div>
      <div class="cm-body">
        <div class="cm-main"><textarea class="cm-code" spellcheck="false"></textarea><div class="cm-prev"></div></div>
        <aside class="cm-ref help" hidden>${codeRefHTML()}</aside>
      </div>
      <div class="cm-foot"><span class="sp"></span><button class="btn primary" data-act="apply" disabled>변경사항 적용</button></div>
    </div>`;
  document.body.appendChild(wrap);
  const ta = $('.cm-code', wrap), prev = $('.cm-prev', wrap), go = $('[data-act="apply"]', wrap);
  ta.value = initial;

  let applying = false;
  const check = () => {
    const r = parseCode(ta.value, sents, { sid });
    const plan = r.errors.length ? [] : planApply(sents, r.blocks, d.pron);
    // 바뀌는 문장만: 개수가 같으면 "수정", 다르면 "4 → 5" (줄면 빨강)
    const row = (p) => {
      const s = sents[p.no - 1];
      const parts = p.parts.map((x) => x.before === x.after
        ? `<span>${x.name} 수정</span>`
        : `<span class="${x.after < x.before ? 'cm-del' : ''}">${x.name} ${x.before} → ${x.after}</span>`);
      if (p.pron) parts.push(`<span>발음 ${p.pron}</span>`);
      return `<div class="cm-row"><b>${p.no}번</b><span class="cm-hi" lang="${L.html}">${esc(s.hi)}</span><span class="cm-chg">${parts.join('')}</span></div>`;
    };
    prev.innerHTML =
      r.errors.map((e) => `<div class="cm-err">${e.line}번째 줄 · ${esc(e.msg)}</div>`).join('') +
      r.warnings.map((e) => `<div class="cm-warn">${e.line}번째 줄 · ${esc(e.msg)}</div>`).join('') +
      plan.filter((p) => p.changed).map(row).join('');
    go.disabled = applying || !!r.errors.length || !plan.some((p) => p.changed);
  };
  const checkSoon = debounce(check, 200);
  ta.addEventListener('input', checkSoon);
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation(); // Esc 등 앱 단축키가 창을 건드리지 않게
    if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !go.disabled) { e.preventDefault(); go.click(); }
  });

  wrap.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'close') {
      if (ta.value !== initial && !(await ask('적용하지 않은 내용이 있어요. 닫을까요?', { ok: '닫기' }))) return;
      gptRun?.abort();
      return wrap.remove();
    }
    if (act === 'gpt') return gptRun ? gptRun.abort() : fillFromGPT();
    if (act === 'ref') {
      const ref = $('.cm-ref', wrap);
      ref.hidden = !ref.hidden;
      b.classList.toggle('on', !ref.hidden);
      $('.modal', wrap).classList.toggle('ref-open', !ref.hidden);
      return;
    }
    if (act === 'prompt') {
      try { await navigator.clipboard.writeText(promptFor(sents, sid, d.pron, L, d.known)); toast('요청문을 복사했어요'); }
      catch { toast('복사하지 못했어요'); }
      return;
    }
    if (act === 'apply') {
      checkSoon.cancel();
      check();
      if (go.disabled) return;
      const code = ta.value;
      applying = true;
      go.disabled = true;
      try {
        const { undoToken, ...day } = await withSavedNotes(() => api('POST', `/api/day/${d.date}/code`, { code, sid, source }));
        undoCode = { date: d.date, token: undoToken };
        wrap.remove();
        refreshCurrentDay(day, my);
        loadDays();
        toast(`적용했어요 <a data-undo>되돌리기</a>`, 8000);
      } catch {
        applying = false;
        check();
      }
    }
  });
  // ChatGPT로 채우기: 그날 대화 + AI용 요청문을 보내고, 받은 코드 블록을 그대로 칸에 (적용은 직접)
  let gptRun = null;
  const aiSt = $('.cm-ai', wrap);
  async function fillFromGPT() {
    const gb = $('[data-act="gpt"]', wrap);
    if (!gb || gptRun) return;
    if (ta.value !== initial && !(await ask('고친 내용을 ChatGPT가 만든 코드로 바꿀까요?', { ok: '바꾸기' }))) return;
    const ac = new AbortController();
    gptRun = ac;
    gb.classList.add('on');
    $('span', gb).textContent = '멈추기';
    ta.readOnly = true;
    go.disabled = true;
    aiSt.className = 'cm-ai';
    aiSt.textContent = 'ChatGPT가 쓰는 중…';
    try {
      const code = await askForCode(d, sid, (t) => { aiSt.textContent = `ChatGPT가 쓰는 중… ${t.length.toLocaleString()}자`; }, ac.signal);
      if (!wrap.isConnected) return;
      ta.value = code;
      aiSt.textContent = '채웠어요. 아래에서 바뀌는 것을 확인하고 적용하세요.';
    } catch (e) {
      if (!wrap.isConnected) return;
      aiSt.className = `cm-ai ${e.code === 'abort' ? '' : 'err'}`;
      aiSt.textContent = e.message;
    } finally {
      gptRun = null;
      if (wrap.isConnected) {
        gb.classList.remove('on');
        $('span', gb).textContent = 'ChatGPT로 채우기';
        ta.readOnly = false;
        check();
      }
    }
  }
  if (opts.code != null) { // ChatGPT 패널 답의 "표시 코드 창에 넣기"
    ta.value = opts.code;
    aiSt.textContent = 'ChatGPT 답의 코드예요. 바뀌는 것을 확인하고 적용하세요.';
  }
  check();
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  if (opts.gpt) fillFromGPT();
}

$('#toast').addEventListener('click', async (e) => {
  if (!e.target.closest('[data-undo]') || !undoCode) return;
  const u = undoCode;
  undoCode = null;
  $('#toast').hidden = true;
  const my = navSeq;
  try {
    const day = await withSavedNotes(() => api('POST', `/api/day/${u.date}/code/undo`, { token: u.token }));
    refreshCurrentDay(day, my);
    loadDays();
    toast('되돌렸어요');
  } catch {}
});


// ───────────────────────── ChatGPT 패널 (ai.js)
initAI({
  L, api, toast,
  labMode: BOOT.LAB_HEADERS ? () => simulation : null,
  getDay: () => (state.route.name === 'day' && state.day?.date === state.route.date ? state.day : null),
  openCode: (sid, opts) => openCodeModal(sid, opts),
  dayChanged: (day) => { refreshCurrentDay(day, navSeq); loadDays(); }, // ChatGPT 답의 문장을 넣었을 때
  // ChatGPT 답의 "N번 문장 고치기": 문장 ⋯ 메뉴의 수정 저장과 같은 길
  editSentence: (sid, fields) => withSavedNotes(async () => {
    const my = navSeq;
    const { noteRemap, ...fresh } = await api('PATCH', `/api/sentences/${sid}`, fields);
    applyNoteRemap(noteRemap);
    const sentence = findSent(sid);
    if (sentence) Object.assign(sentence, fresh);
    if (state.day && dayViewCurrent(my, state.day.date)) renderDay();
  }),
  // ChatGPT 답의 "메모에 넣기": 쓰던 메모를 먼저 저장하고 그 메모 끝에 덧붙임
  appendNote: (sid, text) => withSavedNotes(async () => {
    const my = navSeq;
    const sentence = findSent(sid);
    if (!sentence) throw new Error('no sentence');
    const base = sentence.note || '';
    const note = base.trim() ? `${base.replace(/\s+$/, '')}\n\n${text}` : text;
    const { noteRemap, ...fresh } = await api('PATCH', `/api/sentences/${sid}`, { note, noteBefore: base });
    applyNoteRemap(noteRemap);
    Object.assign(sentence, fresh);
    if (state.day && dayViewCurrent(my, state.day.date)) renderDay();
  }),
});
loadAI();

// ───────────────────────── 새 버전
// 앱 파일이 바뀌면 서버가 스스로 새로 켜지고 버전(fp)이 달라짐 → 이 화면도 새 파일로 새로 고침.
// 창이 열려 있거나 입력 중·ChatGPT 답을 받는 중이면 하던 것을 날리지 않게 알림만 (누르면 새로 고침)
function checkVersion(p) {
  if (!p?.fp || p.fp === BOOT_FP || $('#updated') || $('#stuck')) return;
  const busy = $('.overlay') || document.activeElement?.closest?.('input, textarea, select, [contenteditable="true"]') || $('#ai.busy');
  if (!busy && safeReload()) return;
  if ($('#stuck')) return;
  const el = document.createElement('div');
  el.id = 'updated';
  el.innerHTML = '앱이 새 버전으로 바뀌었어요. <button type="button">새로 고침</button>';
  el.querySelector('button').addEventListener('click', () => location.reload());
  document.body.appendChild(el);
}
window.addEventListener('focus', () => fetch('/api/ping').then((r) => r.json()).then(checkVersion).catch(() => {}));

// ───────────────────────── boot
setInterval(() => fetch('/api/ping').then((r) => {
  if (!r.ok) throw new Error('ping failed');
  $('#offline').hidden = true;
  retryNotes();
  retrySaves();
  if (!document.hidden) { loadProfile(api); screenPrefs(); }
  loadSync();
  r.json().then(checkVersion).catch(() => {});
}).catch(() => ($('#offline').hidden = false)), 60 * 1000);
// 바로가기로 켬(?start): 시작 언어를 정해 뒀고 지금과 다르면 그 언어로 바꾸고 다시 불러옴 (서버가 이미 켜져 있던 경우)
const startReq = new URLSearchParams(location.search).has('start');
if (startReq) history.replaceState(null, '', location.pathname + location.hash);
/** 다른 컴퓨터에서 바꾼 화면 설정(테마·로마자 줄 등) 맞추기. 화면 검수는 정해 둔 모드 그대로 */
async function screenPrefs() {
  if (labCheck) return;
  const changed = await syncPrefs();
  if (changed.includes('rom')) setAid('rom', romOn());
  if (changed.includes('stress')) setAid('stress', stressOn());
  if (changed.some((n) => n.startsWith('theme')) && $('.seg-theme', main)) { // 설정 > 테마를 보고 있으면 다시 그림
    const panel = $('[data-settings="appearance"]', main);
    panel.innerHTML = themeSettingsHTML();
    bindThemeSettings(panel);
  }
}
window.addEventListener('focus', () => screenPrefs()); // 다른 컴퓨터에서 바꾸고 돌아왔을 때
const boot = () => Promise.all([loadSync(), loadProfile(api), screenPrefs()]).finally(() => {
  const days = loadDays(), view = go();
  if (labCheck) Promise.all([days, view]).then(async () => {
    await document.fonts.ready;
    await Promise.allSettled([...document.images].map(img => img.decode()));
    requestAnimationFrame(() => requestAnimationFrame(() => { document.body.dataset.checkReady = 'yes'; }));
  }).catch(() => { document.body.dataset.checkReady = 'error'; });
});
if (startReq && !BOOT_PICK && BOOT_START !== 'last' && BOOT_START !== L.id) {
  // 반복 막기를 거쳐 새로 고침 (막히면 지금 언어 그대로 열어 둠)
  fetch('/api/lang', { method: 'POST', headers: { ...BOOT.LAB_HEADERS, 'content-type': 'application/json' }, body: JSON.stringify({ lang: BOOT_START }) })
    .finally(() => { if (!safeReload()) boot(); });
} else boot();
