// 기기 사이에 같이 쓰는 화면 설정 (테마·예약 시각·로마자 줄·PDF)
// 원본은 서버(settings.json — 기기 연동 중이면 연동 폴더), 이 브라우저 localStorage는 첫 화면을 바로 그리는 사본 (theme.js가 <head>에서 읽음)
import * as BOOT from './boot.js';

// 이름 → [localStorage 키, 사본 글 → 값, 값 → 사본 글(null이면 지움)]
const LOCAL = {
  theme: ['theme', (s) => s, (v) => (v === 'time' ? null : v)], // theme.js: 기본(예약)은 키 없음
  themeSched: ['theme-sched', (s) => s.split('-').map(Number), (v) => v.join('-')],
  rom: ['show-rom', (s) => s !== '0', (v) => (v ? '1' : '0')],
  stress: ['show-stress', (s) => s !== '0', (v) => (v ? '1' : '0')], // 스페인어 강세 점
  pdf: ['pdf-opts', (s) => JSON.parse(s), (v) => JSON.stringify(v)],
};
const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const put = (key, s) => { try { if (s === null) localStorage.removeItem(key); else localStorage.setItem(key, s); } catch {} };
const post = (body) => fetch('/api/prefs', {
  method: 'POST', headers: { ...BOOT.LAB_HEADERS, 'content-type': 'application/json' }, body: JSON.stringify(body),
});

let busy = null;
const pending = new Set(); // 바꿨는데 아직 서버에 안 보낸 이름 (그사이 옛 값으로 되돌리지 않게)
/** 서버 설정을 이 브라우저에 맞춤. 이 브라우저에만 있던 예전 값은 서버로 (처음 한 번). 바뀐 이름 목록 */
export function syncPrefs() {
  return (busy ||= (async () => {
    let prefs;
    try {
      const r = await fetch('/api/prefs', { cache: 'no-store' });
      if (!r.ok) return [];
      ({ prefs } = await r.json());
    } catch { return []; }
    const changed = [], seed = {};
    for (const [name, [key, parse, show]] of Object.entries(LOCAL)) {
      if (pending.has(name)) continue;
      const cur = read(key);
      if (name in prefs) {
        const want = show(prefs[name]);
        if (cur !== want) { put(key, want); changed.push(name); }
      } else if (cur !== null) {
        try { seed[name] = parse(cur); } catch {}
      }
    }
    if (Object.keys(seed).length) post({ seed }).catch(() => {});
    if (changed.some((n) => n.startsWith('theme'))) window.appTheme?.apply();
    return changed;
  })().finally(() => { busy = null; }));
}

const timers = {}, turn = {};
/** 바꾼 설정을 서버로 (끌기·키보드로 여러 번 바꿔도 마지막 것만) */
export function savePref(name, value) {
  clearTimeout(timers[name]);
  pending.add(name);
  const n = (turn[name] = (turn[name] || 0) + 1);
  timers[name] = setTimeout(() => {
    post({ set: { [name]: value } }).catch(() => {}) // 서버가 잠깐 없으면 다음에 바꿀 때 (이 브라우저 사본은 이미 바뀜)
      .finally(() => { if (turn[name] === n) pending.delete(name); });
  }, 400);
}
