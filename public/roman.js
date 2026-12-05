// 힌디어 → 쉽게 풀어 쓴 로마자 (aaj mein bergomi aur nayaa paik aayaa)
// 표기: आ=aa ई=ee(단어 끝은 i) ऊ=oo ए=e ऐ=ai ओ=o औ=au, 비음은 n (ें=ein, ैं=ain), 묵음 '아'는 규칙으로 탈락
import { tokenize, esc } from './shared.js';

const V_IND = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e' };
const MATRA = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e' };
const CONS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'ळ': 'l', 'व': 'v',
  'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
};
const NUKTA_C = { 'क': 'q', 'ख': 'kh', 'ग': 'gh', 'ज': 'z', 'फ': 'f', 'ड': 'r', 'ढ': 'rh', 'य': 'y' };
// 한 글자로 된 누크타 자음(क़ ख़ …) → 기본 자음 + ़
const PRECOMP = { 'क़': 'क', 'ख़': 'ख', 'ग़': 'ग', 'ज़': 'ज', 'ड़': 'ड', 'ढ़': 'ढ', 'फ़': 'फ', 'य़': 'य' };
const HALANT = '्', NUKTA = '़', ANUSVARA = 'ं', CANDRA = 'ँ', VISARGA = 'ः';

/** 데바나가리 덩어리 → 음절 단위 목록 */
function units(seg) {
  let s = '';
  for (const ch of seg) s += PRECOMP[ch] ? PRECOMP[ch] + NUKTA : ch;
  const u = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (CONS[ch]) {
      let c = CONS[ch];
      if (s[i + 1] === NUKTA) { c = NUKTA_C[ch] ?? c; i++; }
      const nx = s[i + 1];
      if (nx === HALANT) { u.push({ d: ch, c, v: '', dead: true }); i++; }
      else if (MATRA[nx]) { u.push({ d: ch, c, v: MATRA[nx] }); i++; }
      else u.push({ d: ch, c, v: 'a', inh: true });
    } else if (V_IND[ch]) u.push({ c: '', v: V_IND[ch], ind: true });
    else if (ch === ANUSVARA || ch === CANDRA) { const p = u[u.length - 1]; if (p) p.nas = ch === CANDRA ? 'c' : 'a'; }
    else if (ch === VISARGA) { const p = u[u.length - 1]; if (p) p.vis = true; }
    else if (ch >= '०' && ch <= '९') u.push({ raw: String(ch.charCodeAt(0) - 0x966) });
    else if (ch !== 'ऽ') u.push({ raw: ch }); // ऽ(아바그라하)는 생략
  }
  // ज्ञ → gy
  for (let i = 0; i < u.length - 1; i++) if (u[i].d === 'ज' && u[i].dead && u[i + 1].d === 'ञ') { u[i].c = 'g'; u[i + 1].c = 'y'; }
  return u;
}

const hasVowel = (x) => x && x.raw === undefined && !x.dead && !x.del && !!x.v;

/** 묵음 '아' 탈락: 단어 끝 + (모음)자음[아]자음(모음) 패턴, 오른쪽부터 */
function deleteSchwa(u) {
  const idx = u.map((x, i) => (x.raw === undefined ? i : -1)).filter((i) => i >= 0);
  if (idx.length < 2) return u; // 한 음절 단어는 그대로 (न = na)
  const L = idx[idx.length - 1];
  const before = u[idx[idx.length - 2]];
  if (u[L].inh && !u[L].nas && !before.dead) u[L].del = true; // मित्र 처럼 겹자음 뒤 끝 '아'는 유지
  for (let k = idx.length - 2; k >= 1; k--) {
    const x = u[idx[k]], prev = u[idx[k - 1]], next = u[idx[k + 1]];
    if (!x.inh || x.nas || x.vis) continue;
    if (!hasVowel(prev)) continue;
    if (!next.c || next.dead || !hasVowel(next)) continue;
    x.del = true;
  }
  return u;
}

function render(u) {
  const lastIdx = u.reduce((a, x, i) => (x.raw === undefined ? i : a), -1);
  let out = '';
  for (let i = 0; i < u.length; i++) {
    const x = u[i];
    if (x.raw !== undefined) { out += x.raw; continue; }
    let c = x.c;
    let v = x.dead || x.del ? '' : x.v;
    // 모음 뒤 ए → ye (लिए liye, गए gaye, भाषाएँ bhaashaayein)
    if (x.ind && x.v === 'e' && i > 0 && hasVowel(u[i - 1]) && /^(a|aa|i|ee)$/.test(u[i - 1].v)) c = 'y';
    if (v === 'ee' && i === lastIdx) v = 'i';
    if (x.nas) {
      const nx = u[i + 1];
      const nc = nx && nx.raw === undefined ? nx.c : '';
      if (/^(n|m)$/.test(nc)) out += c + v;                                    // मैंने → maine
      else if (x.nas === 'a' && /^(p|ph|b|bh|m)$/.test(nc)) out += c + v + 'm'; // संबंध → sambandh
      else out += c + (v === 'e' ? 'ein' : v === 'ai' ? 'ain' : v + 'n');
    } else out += c + v;
    if (x.vis) out += 'h';
  }
  return out;
}

// ───────── 타밀어 ─────────
// 표기는 힌디어와 같은 방식: 영문 소문자, 장모음은 겹쳐 씀 (ஆ aa · ஈ ii · ஊ uu · ஏ ee · ஓ oo). 풀리(்)는 모음 없음, 부호가 없으면 a
// 파열음 க ச ட த ப는 자리에 따라 소리가 달라지니 그대로 반영 (낱말 처음 k·s·t·t·p / 모음 사이·비음 뒤 g·s·d·d·b / 겹침 kk·cch·tt·tt·pp)
const TA_V = { 'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ii', 'உ': 'u', 'ஊ': 'uu', 'எ': 'e', 'ஏ': 'ee', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'oo', 'ஔ': 'au' };
const TA_M = { 'ா': 'aa', 'ி': 'i', 'ீ': 'ii', 'ு': 'u', 'ூ': 'uu', 'ெ': 'e', 'ே': 'ee', 'ை': 'ai', 'ொ': 'o', 'ோ': 'oo', 'ௌ': 'au' };
// 소리가 자리에 따라 변하지 않는 자음 (க ச ட த ப ற은 따로)
const TA_C = {
  'ங': 'ng', 'ஞ': 'nj', 'ண': 'n', 'ந': 'n', 'ம': 'm', 'ன': 'n', 'ய': 'y', 'ர': 'r', 'ல': 'l', 'வ': 'v', 'ழ': 'zh', 'ள': 'l',
  'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h',
};
// 파열음: [낱말 처음·그 밖, 겹침 두 번째, 비음 뒤·모음 사이]
const TA_STOP = { 'க': ['k', 'k', 'g'], 'ச': ['s', 'ch', 's'], 'ட': ['t', 't', 'd'], 'த': ['t', 't', 'd'], 'ப': ['p', 'p', 'b'], 'ற': ['r', 'r', 'r'] };
// 각 파열음 앞에서 소리를 유성으로 만드는 비음
const TA_NASAL = { 'க': 'ங', 'ச': 'ஞ', 'ட': 'ண', 'த': 'நன', 'ப': 'மணன' }; // 비음 글자들 (நண்பன் nanban)
const TA_PULLI = '்';

/** 타밀 문자 덩어리 → 음절 단위 목록 */
function taUnits(seg) {
  // 두 조각으로 나뉜 모음 부호를 한 글자로 합치고, ZWJ·ZWNJ는 뺌
  const s = seg.replace(/[‌‍]/g, '').replace(/ொ/g, 'ொ').replace(/ோ/g, 'ோ').replace(/ௌ/g, 'ௌ');
  const u = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (TA_STOP[ch] || TA_C[ch]) {
      const nx = s[i + 1];
      if (nx === TA_PULLI) { u.push({ d: ch, v: '', dead: true }); i++; }
      else if (TA_M[nx]) { u.push({ d: ch, v: TA_M[nx] }); i++; }
      else u.push({ d: ch, v: 'a' });
    } else if (TA_V[ch]) u.push({ v: TA_V[ch], ind: true });
    else if (ch === 'ஃ') u.push({ aytham: true });
    else if (ch >= '௦' && ch <= '௯') u.push({ raw: String(ch.charCodeAt(0) - 0xbe6) });
    else if (ch !== 'ௐ' && ch !== 'ௗ') u.push({ raw: ch });
  }
  return u;
}

function taRender(u) {
  let out = '';
  for (let i = 0; i < u.length; i++) {
    const x = u[i], prev = u[i - 1], nx = u[i + 1];
    if (x.raw !== undefined) { out += x.raw; continue; }
    if (x.aytham) { // ஃப = f, 그 밖은 h
      if (nx && nx.d === 'ப') { out += 'f'; i++; out += u[i].v; } else out += 'h';
      continue;
    }
    if (x.ind) { out += x.v; continue; }
    const d = x.d, st = TA_STOP[d];
    const afterVowel = prev && prev.raw === undefined && !prev.aytham && !prev.dead;
    const same = prev && prev.dead && prev.d === d;
    let c;
    if (x.dead && nx && nx.d === d && (d === 'ச' || d === 'ற')) c = d === 'ச' ? 'c' : 't'; // ச்ச cch · ற்ற tr
    else if (x.dead && d === 'ங' && nx && nx.d === 'க') c = 'n';                             // ங்க ng
    else if (x.dead && d === 'ஞ' && nx && nx.d === 'ச') c = 'n';                             // ஞ்ச nj
    else if (d === 'ற') c = prev && prev.dead && prev.d === 'ன' ? 'dr' : 'r';               // ன்ற ndr
    else if (st) {
      if (x.dead) c = st[0];                                                                  // 풀리 붙은 파열음(첫 겹침 등)은 무성
      else if (same) c = st[1];                                                                    // 겹침
      else if (prev && prev.dead && (TA_NASAL[d] || '').includes(prev.d)) c = d === 'ச' ? 'j' : st[2];      // 비음 뒤
      else if (afterVowel) c = st[2];                                                         // 모음 사이
      else c = st[0];
    } else c = TA_C[d];
    out += c + x.v;
  }
  return out;
}

const TA_SEG = /[஀-௿][஀-௿‌‍]*/g;

/** 한 단어 (라틴 글자·하이픈 등은 그대로 두고 데바나가리·타밀 부분만 변환) */
export function romanizeWord(word) {
  return String(word).replace(/[ऀ-ॿ]+/g, (seg) => render(deleteSchwa(units(seg)))).replace(TA_SEG, (seg) => taRender(taUnits(seg))).replace(/[।॥]/g, '.');
}

/** 문장 → HTML. pron = { 단어: 고친 발음 } */
export function renderRoman(hi, pron = {}) {
  return tokenize(hi).map((t) => {
    if (t.type === 'space') return ' ';
    if (t.type === 'punct') return esc(t.text.replace(/[।॥]/g, '.'));
    return `<span class="rw" data-i="${t.idx}">${esc(pron[t.text] || romanizeWord(t.text))}</span>`;
  }).join('');
}
