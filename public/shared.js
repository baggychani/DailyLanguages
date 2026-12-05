// 브라우저와 서버가 함께 쓰는 유틸 (토큰화, 붙여넣기 파싱, 렌더링)

export const DEV = /[ऀ-ॿ]/;
const HANGUL = /[가-힣ㄱ-ㅎㅏ-ㅣ]/;

// 지금 언어의 html lang (화면이 setHtmlLang으로 바꿈. 서버는 기본값)
let HTML_LANG = 'hi';
export const setHtmlLang = (l) => { HTML_LANG = l; };

// 앞뒤 구두점: 따옴표·괄호, 스페인어 ¿ ¡, 힌디어 । ॥ 등
const PUNCT_RE = /^([“"'‘(\[«¿¡]*)(.*?)([,，।॥!?.;:”"'’)\]»…]*)$/u;

/** 힌디어 문장을 단어/구두점/공백 토큰으로 나눈다. 단어에는 0부터 idx 부여 */
export function tokenize(hi = '') {
  const out = [];
  let idx = 0;
  for (const p of String(hi).split(/(\s+)/)) {
    if (!p) continue;
    if (/^\s+$/.test(p)) { out.push({ type: 'space', text: p }); continue; }
    const [, pre, core, post] = p.match(PUNCT_RE);
    if (!core) { out.push({ type: 'punct', text: p }); continue; }
    if (pre) out.push({ type: 'punct', text: pre });
    out.push({ type: 'word', text: core, idx: idx++ });
    if (post) out.push({ type: 'punct', text: post });
  }
  return out;
}

export const wordsOf = (hi) => tokenize(hi).filter((t) => t.type === 'word');

/** "한국어<TAB>힌디어" 줄들을 파싱. 탭이 없으면 한국어/힌디어 줄을 순서대로 짝짓는다 */
export function parsePaste(text = '') {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  let pending = null;
  for (const raw of lines) {
    const tab = raw.indexOf('\t');
    if (tab >= 0) {
      const ko = raw.slice(0, tab).trim();
      const hi = raw.slice(tab + 1).trim().replace(/[ \t]*\t[ \t]*/g, ' ');
      if (!ko && !hi) continue;
      out.push({ ko, hi });
      pending = null;
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    const isHi = !HANGUL.test(line); // 한글이 없으면 공부하는 언어 줄 (hi = 공부하는 언어, 힌디어·스페인어 공통)
    const key = isHi ? 'hi' : 'ko';
    if (pending && !pending[key]) { pending[key] = line; pending = null; continue; }
    pending = { ko: isHi ? '' : line, hi: isHi ? line : '' };
    out.push(pending);
  }
  return out;
}

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 닉네임과 기기 이름. 여러 문자권의 결합 문자·이모지는 허용하되 표시할 문자가 있어야 한다.
export function validDisplayName(s, max) {
  return typeof s === 'string' && s.length <= max
    && !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(s)
    && /[^\s\p{Default_Ignorable_Code_Point}\p{M}\p{Cf}]/u.test(s);
}

/** 저장된 태그 "사격,복수" → ['사격', '복수'] */
export const tagList = (s) => String(s ?? '').split(',').map((t) => t.trim()).filter(Boolean);

/** 형태소 나누기 "போ=가다 | கிற=현재 | ஏன்" → [{ form, gloss }] (앞뒤 공백·빈 조각 뺌, 최대 12조각, 뜻은 없어도 됨) */
export const partList = (s) => String(s ?? '').split('|').map((x) => {
  const sp = (t) => t.replace(/\s+/g, ' ').trim(), i = x.indexOf('=');
  return i < 0 ? { form: sp(x), gloss: '' } : { form: sp(x.slice(0, i)), gloss: sp(x.slice(i + 1)) };
}).filter((p) => p.form).slice(0, 12);

/** [{ form, gloss }] → 저장 형식 "போ=가다|கிற=현재|ஏன்" (sep: 조각 사이, 표시 코드는 " | ") */
export const partsStr = (list, sep = '|') => list.map((p) => (p.gloss ? `${p.form}=${p.gloss}` : p.form)).join(sep);

/** 힌디어 문장을 단어 span으로 렌더링 (성별 배지 + 뜻 + 태그) */
export function renderHindi(hi, anns = [], { showAnn = true, showTags = true, showNoteDots = true, showParts = false, word = null } = {}) {
  const map = new Map((anns || []).map((a) => [a.idx, a]));
  return tokenize(hi)
    .map((t) => {
      if (t.type === 'space') return ' ';
      if (t.type === 'punct') return `<span class="p">${esc(t.text)}</span>`;
      const a = showAnn ? map.get(t.idx) : null;
      const cls = ['w'];
      // 단어 꾸미기 훅(언어별): { cls, html } — html은 조각마다 esc 해서 만든 것
      const deco = word ? word(t.text) : null;
      if (deco?.cls) cls.push(deco.cls);
      if (a?.gloss) cls.push('hasgl');
      const hasNote = showNoteDots && !!a?.note;
      if (hasNote) cls.push('hasnote');
      const badge = a?.gender ? `<span class="g g-${a.gender}">${a.gender}</span>` : '';
      // 뜻 줄(단어 아래): 뜻 · 태그 · 메모 표시 점 — 글자 위·옆은 마트라와 겹침
      const tags = showTags ? tagList(a?.tags).map((x) => `<i class="tg">${esc(x)}</i>`).join('') : '';
      // 뜻이 있으면 태그는 그 아래 줄(.tgs), 뜻이 없으면 뜻 자리에
      const nd = hasNote ? '<i class="nd"></i>' : '';
      // 형태소 나누기: 형태만 + 로 이은 작은 줄 (.pts, 태그 줄 아래). 언어 표시 parts가 있는 화면만 켬
      const forms = showParts ? partList(a?.parts).map((p) => esc(p.form)) : [];
      const pts = forms.length ? `<span class="pts">${forms.join('+')}</span>` : '';
      // .gt = 뜻 글자(길면 … 로 자름), 메모 점은 가운데 맞춤에 안 들어가게 따로
      const gloss = !(a?.gloss || hasNote || tags || pts) ? ''
        : a.gloss ? `<span class="gl"><span class="gt">${esc(a.gloss)}</span>${nd}${tags ? `<span class="tgs">${tags}</span>` : ''}${pts}</span>`
        : tags ? `<span class="gl"><span class="gt">${tags}</span>${nd}${pts}</span>`
        : `<span class="gl">${nd}${pts}</span>`;
      // 뜻은 .wt 안에 넣어서 배지를 뺀 단어 글자 기준으로 가운데 정렬
      return `<span class="${cls.join(' ')}" data-i="${t.idx}">${badge}<span class="wt">${deco?.html ?? esc(t.text)}${gloss}</span></span>`;
    })
    .join('');
}

// ── 메모 속 단어 칩: 저장 형식 [[글자|문장id:단어idx,단어idx…]]
//    여러 단어면 이어진 단어는 공백, 떨어진 단어는 " … " 로 이은 글자 (예: अगर … तो)
export const CHIP_RE = /\[\[([^\]|\n]+)\|(\d+):([\d,]+)\]\]/g;
// 칩 글자에 [ ] | 줄바꿈이 들어가면 저장 형식이 깨지므로 뺌 (칩 글자를 직접 고칠 때 등)
export const chipLabel = (w) => String(w ?? '').replace(/[[\]|\n]+/g, ' ').replace(/\s+/g, ' ').trim();
export const chipMarkup = (w, sid, idx) => `[[${chipLabel(w) || '…'}|${sid}:${idx}]]`;
const UNESC = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
export const noteToPlain = (n) => noteToHTML(n).replace(/<span class="bul"[^>]*>•<\/span>/g, '• ').replace(/<[^>]+>/g, '').replace(/&(?:amp|lt|gt|quot|#39);/g, (c) => UNESC[c]);

export function remapNoteChips(note, sid, map) {
  return note.replace(CHIP_RE, (markup, label, source, indices) => {
    if (Number(source) !== sid) return markup;
    const mapped = indices.split(',').map((index) => map.get(Number(index)));
    if (mapped.some((index) => index == null)) return label;
    return chipMarkup(label, sid, [...new Set(mapped)].sort((a, b) => a - b).join(','));
  });
}
export const chipHTML = (w, sid, idx, extra = '') =>
  `<span class="mchip" contenteditable="false" lang="${HTML_LANG}" data-w="${esc(w)}" data-ref="${sid}:${idx}"${extra}>${esc(w)}</span>`;

// 메모 글씨 서식: **굵게** *기울임* __밑줄__ ==형광펜== (한 줄 안에서만)
const FMT = [
  [/\*\*([^*\n]+?)\*\*/g, 'b'],
  [/__([^_\n]+?)__/g, 'u'],
  [/==([^=\n]+?)==/g, 'mark'],
  [/(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?![*\w])/g, 'i'], // a*b, 2*3 같은 건 기울임 아님
];
const fmt = (s, wrap) => FMT.reduce((t, [re, tag]) => t.replace(re, (...m) => (tag === 'i' ? m[1] + wrap(tag, m[2]) : wrap(tag, m[1]))), s);

// 메모 자동 서식: 줄 맨 앞 "- " → 글머리 •, -> ← => → ⇒ 화살표, cf. ex. → 강조.
// 저장은 이 글자 그대로 (표시 코드에서도 똑같이 씀). 앞에 \ 를 붙이면 바꾸지 않고 글자 그대로
export const ARROWS = { '->': '→', '<-': '←', '=>': '⇒' };
export const bulHTML = '<span class="bul" contenteditable="false">•</span>';
export const arrHTML = (k) => `<span class="arr" contenteditable="false" data-k="${esc(k)}">${ARROWS[k]}</span>`;
export const cfxHTML = (t) => `<span class="cfx" contenteditable="false">${esc(t)}</span>`;

/** 저장된 메모 → HTML (칩·자동 서식은 span, 글씨 서식은 b·i·u·mark, 줄바꿈은 그대로 두고 pre-wrap으로 표시) */
export function noteToHTML(n) {
  const toks = [];
  const put = (html) => `\u0003${toks.push(html) - 1}\u0004`; // 잠시 자리표시 (서식 기호와 안 섞이게)
  const s = String(n ?? '')
    .replace(CHIP_RE, (_, w, sid, idx) => put(chipHTML(w, sid, idx)))
    .replace(/\\(->|<-|=>)/g, (_, k) => put(esc(k)))
    .replace(/\\((?:cf|ex)\.)/gi, (_, k) => put(esc(k)))
    .replace(/(^|\n)\\- /g, (_, a) => a + put('- '))
    .replace(/(^|\n)- /g, (_, a) => a + put(bulHTML))
    .replace(/->|<-|=>/g, (k) => put(arrHTML(k)))
    .replace(/(^|[^A-Za-z0-9])((?:cf|ex)\.)/gi, (_, a, k) => a + put(cfxHTML(k)));
  const html = fmt(esc(s), (tag, x) => `<${tag}>${x}</${tag}>`).replace(/\u0003(\d+)\u0004/g, (_, i) => toks[i]);
  // 글머리 줄은 줄 전체를 .li로 감쌈 → 길어서 넘어간 둘째 줄도 글머리 뒤 글자에 맞춰 들여쓰기
  return html.split('\n').map((ln) => (ln.startsWith(bulHTML) ? `<span class="li">${ln}</span>` : ln)).join('\n');
}

const WD = ['일', '월', '화', '수', '목', '금', '토'];
export function fmtDate(d, style = 'long') {
  const [y, m, dd] = d.split('-').map(Number);
  const w = WD[new Date(y, m - 1, dd).getDay()];
  if (style === 'long') return `${m}월 ${dd}일 ${w}요일`;
  if (style === 'full') return `${y}년 ${m}월 ${dd}일 (${w})`;
  return `${m}월 ${dd}일`;
}
export const weekday = (d) => { const [y, m, dd] = d.split('-').map(Number); return WD[new Date(y, m - 1, dd).getDay()]; };

export const VERSION = '0.0.0'; // 출시 전

/** 열 수 있는 마지막 날짜: 보통 오늘, 밤 9시(21시)부터는 다음 날 하루만 미리 */
export const OPEN_EARLY_HOUR = 21;
let fixedTime = null;
export function setStudyTime(value) { fixedTime = value || null; }
export function studyNow() { return fixedTime ? new Date(fixedTime) : new Date(); }
export function lastOpenStr(n = studyNow()) {
  const d = new Date(n);
  if (d.getHours() >= OPEN_EARLY_HOUR) d.setDate(d.getDate() + 1);
  return todayStr(d);
}

export function todayStr(n = studyNow()) {
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

/** 날짜 칸에 칠 수 있는 글자: 숫자와 . / - 공백만 (한글은 조합 중 Enter가 두 번 필요해서 받지 않음) */
export const DATE_CHARS = /[^\d./\- ]/g;
/**
 * 타이핑한 날짜 읽기 (다른 날짜 열기): 2026-12-03 · 26.12.3 · 12.3 · 12/3 · 12-3 · 20261203 · 261203 · 1203 · 3.
 * 연도·달을 안 쓰면 열 수 있는 마지막 날을 넘지 않는 가장 가까운 날로.
 * 'YYYY-MM-DD' 또는 못 읽으면 null (연도를 쓴 미래 날짜는 그대로 돌려줌 → 부르는 쪽이 막음)
 */
export function parseDateInput(text, now = studyNow()) {
  const t = String(text).trim().replace(/\s+/g, ' ').replace(/\.$/, '');
  if (!t) return null;
  const last = lastOpenStr(now), y0 = now.getFullYear(), m0 = now.getMonth();
  const ymd = (y, mo, d) => {
    const x = new Date(y, mo - 1, d);
    return y >= 2000 && y < 2100 && x.getMonth() === mo - 1 && x.getDate() === d ? todayStr(x) : null;
  };
  let m;
  const full = (y, mo, d) => ymd(y < 100 ? 2000 + y : y, mo, d);
  if ((m = t.match(/^(\d{4}|\d{2}) ?[-./] ?(\d{1,2}) ?[-./] ?(\d{1,2})$/))) return full(+m[1], +m[2], +m[3]);
  if ((m = t.match(/^(\d{4}|\d{2})(\d{2})(\d{2})$/))) return full(+m[1], +m[2], +m[3]);
  // 연도 없음: 올해, 넘으면 작년
  const md = (mo, d) => [y0, y0 - 1].map((y) => ymd(y, mo, d)).find((x) => x && x <= last) || null;
  if ((m = t.match(/^(\d{1,2}) ?[-./] ?(\d{1,2})$/)) || (m = t.match(/^(\d{2})(\d{2})$/))) return md(+m[1], +m[2]);
  // 날만: 이번 달, 넘거나 없는 날이면 그 전 달
  if ((m = t.match(/^(\d{1,2})$/))) {
    for (let k = 0; k < 12; k++) {
      const first = new Date(y0, m0 - k, 1), x = ymd(first.getFullYear(), first.getMonth() + 1, +m[1]);
      if (x && x <= last) return x;
    }
  }
  return null;
}
