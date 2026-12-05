// 표시 코드 — 문장 표시(단어 뜻·성별, 구, 펜, 화살표, 메모·칩, 발음)를 글자로 주고받는 작은 언어
// 브라우저(미리보기·내보내기·요청문)와 서버(실제 적용)가 함께 씀. DOM 안 씀
//
// 한 줄에 명령 하나. 빈 줄과 # 으로 시작하는 줄은 무시
//   sentence 2                          이 아래는 2번 문장 (문장 하나만 고칠 때는 생략 가능)
//   word चाय g=f gloss="차" tag="…" note="…"  단어 성별·뜻·태그·메모 (g=- 는 성별 지우기, 태그는 쉼표로 여러 개)
//   word போகிறேன் parts="போ=가다 | கிற=현재 | ஏன்"  형태소 나누기 (형태=뜻, 뜻은 없어도 됨. parts="" 는 지우기)
//   phrase "पसंद है" gloss="좋아하다"       구 (뜻·태그·메모)
//   hl 단어들 color=y|g|p|o · ul 단어들 · strike 단어들 · circle "이어진 단어" · clause "이어진 단어" (절 괄호)
//   link 단어들 -> 단어들 label="주어"     화살표 ->  <-  <->  --
//   memo "한 줄"  또는  memo """ … """   메모. 안의 {단어}는 칩, {2:단어}는 2번 문장 단어 칩
//                                         글씨: **굵게** *기울임* __밑줄__ ==형광펜==
//                                         줄 맨 앞 "- " 글머리, -> 화살표, cf. ex. 강조 (글자 그대로는 앞에 \) · 메모 안 글자 그대로의 { 는 \{…}
//   pron 단어 로마자                       로마자 발음 고치기 (그 단어가 나오는 모든 문장)
//   cut "मुझे सुबह की चाय / बहुत पसंद है"    끊어 읽기. 문장(또는 일부)에 / 를 끼워 씀
//
// 단어 가리키기
//   चाय        글자 그대로 (같은 단어가 여러 번이면 첫 번째)   है#2  두 번째 है
//   @3         3번째 단어
//   "a b c"    이어진 단어들 (뒤에 #2 를 붙이면 두 번째로 나오는 곳)   a..c 도 같음
//   a + b      떨어진 단어 묶음

import { wordsOf, chipMarkup, CHIP_RE, tagList, partList, partsStr } from './shared.js';

export const KIND_LABEL = { hl: '형광펜', ul: '밑줄', circle: '동그라미', strike: '취소선', clause: '절 괄호' };
const COLORS = { y: 'y', g: 'g', p: 'p', o: 'o', yellow: 'y', green: 'g', pink: 'p', orange: 'o', 노랑: 'y', 초록: 'g', 분홍: 'p', 주황: 'o' };
const DIRS = { '->': 'fwd', '<-': 'back', '<->': 'both', '--': 'none' };
const ARROW = Object.fromEntries(Object.entries(DIRS).map(([k, v]) => [v, k]));
const KEYS = { g: 'g', gender: 'g', 성별: 'g', gloss: 'gloss', 뜻: 'gloss', note: 'note', 메모: 'note', color: 'color', c: 'color', 색: 'color', label: 'label', 라벨: 'label', rom: 'rom', tag: 'tag', tags: 'tag', 태그: 'tag', lemma: 'lemma', 원형: 'lemma', parts: 'parts', 형태소: 'parts', to: 'to', from: 'from', style: 'style', 선: 'style', vocab: 'vocab', 단어장: 'vocab' };
/** vocab=no → 단어장에서 뺌 (단어), vocab=yes → 단어장에 넣음 (구는 기본이 안 넣음) */
const NOVOCAB = (v) => { const x = String(v).trim().toLowerCase(); if (['no', 'off', 'n', '0', 'x', '아니오', '안함', '빼기'].includes(x)) return true; if (['yes', 'on', 'y', '1', 'o', '예', '넣기', ''].includes(x)) return false; return null; };
const PH_WORDS = new Set(['phrase', '구']);
const STYLES = { dash: 'dash', 점선: 'dash', solid: '', 실선: '', '': '' };
const CMDS = {
  sentence: 'sentence', 문장: 'sentence', word: 'word', 단어: 'word', phrase: 'phrase', 구: 'phrase',
  hl: 'hl', 형광펜: 'hl', ul: 'ul', 밑줄: 'ul', circle: 'circle', 동그라미: 'circle', strike: 'strike', 취소선: 'strike', clause: 'clause', 절: 'clause',
  link: 'link', 화살표: 'link', memo: 'memo', 메모: 'memo', pron: 'pron', 발음: 'pron', cut: 'cut', 끊기: 'cut',
};

const norm = (s) => String(s).normalize('NFC').replace(/[‌‍]/g, '');
/** 오류에 붙이는 그 줄 원문: 앞뒤 공백 없이, 40자 넘으면 …로 자름 */
const excerpt = (s) => { const a = [...String(s).trim()]; return a.length > 40 ? a.slice(0, 40).join('') + '…' : a.join(''); };
const fail = (msg) => { throw Object.assign(new Error(msg), { dh: true }); };
// 앞의 \ 는 "칩 아님" (글자 그대로 {…}). 내보낼 때 글자 그대로의 {…} 앞에 \ 를 붙임
const MEMO_CHIPS = new RegExp('(\\\\)?(?:' + CHIP_RE.source + '|\\{([^{}\\n]+)\\})', 'g');

// ───────────────────────── 줄 나누기 (토큰)
/** 한 줄 → 토큰: q(따옴표 글자) · w(맨 글자) · kv(키=값) · arrow · plus · range · eq */
function lex(src) {
  const out = [];
  let i = 0;
  const readQuoted = () => {
    let v = '';
    i++; // 여는 "
    while (i < src.length && src[i] !== '"') {
      if (src[i] === '\\' && i + 1 < src.length) { const c = src[++i]; v += c === 'n' ? '\n' : c; }
      else v += src[i];
      i++;
    }
    if (src[i] !== '"') fail('따옴표(")가 닫히지 않았어요');
    i++;
    return v;
  };
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"') {
      const v = readQuoted();
      const m = /^#(\d+)/.exec(src.slice(i));
      if (m) i += m[0].length;
      out.push({ t: 'q', v, occ: m ? Number(m[1]) : 1 });
      continue;
    }
    const arrow = ['<->', '->', '<-', '--'].find((a) => src.startsWith(a, i));
    if (arrow) { out.push({ t: 'arrow', v: arrow }); i += arrow.length; continue; }
    if (c === '+') { out.push({ t: 'plus' }); i++; continue; }
    if (c === '=') { out.push({ t: 'eq' }); i++; continue; }
    if (src.startsWith('..', i)) { out.push({ t: 'range' }); i += 2; continue; }
    // 키=값
    const kv = /^([A-Za-z가-힣]+)=/.exec(src.slice(i));
    if (kv && KEYS[kv[1].toLowerCase()]) {
      i += kv[0].length;
      let v = '';
      if (src[i] === '"') v = readQuoted();
      else { while (i < src.length && !/\s/.test(src[i])) v += src[i++]; }
      out.push({ t: 'kv', k: KEYS[kv[1].toLowerCase()], v });
      continue;
    }
    let v = '';
    while (i < src.length && !/[\s+"=]/.test(src[i]) && !['..', '->', '<-', '--'].some((x) => src.startsWith(x, i))) v += src[i++];
    out.push({ t: 'w', v });
  }
  return out;
}

// ───────────────────────── 단어 가리키기
/** 문장 안 단어 목록에서 seq(단어 글자들)가 from 이후 occ번째로 이어 나오는 시작 위치 */
function findSeq(W, seq, occ, from = 0) {
  // 글자 그대로 먼저, 없으면 대소문자 무시 (스페인어 문장 첫 글자 Me ↔ me)
  for (const f of [(x) => x, (x) => x.toLowerCase()]) {
    let n = 0;
    for (let i = from; i + seq.length <= W.length; i++) {
      if (seq.every((s, k) => f(W[i + k]) === f(s)) && ++n === occ) return i;
    }
  }
  return -1;
}

/**
 * 단어 하나 또는 이어진 단어 글자 → [a, b].
 * from: a..b 의 b처럼 "이 위치 뒤에서 찾기" (몇 번째인지 #K 를 적으면 문장 처음부터 셈)
 */
function atom(tok, S, from = 0) {
  if (tok.t === 'q' || tok.t === 'w') {
    let text = tok.v, occ = tok.occ || 1, explicit = tok.occ > 1;
    if (tok.t === 'w') {
      const at = /^@(\d+)$/.exec(text);
      if (at) {
        const n = Number(at[1]);
        if (n < 1 || n > S.W.length) fail(`@${n}: 이 문장은 ${S.W.length}단어예요`);
        return [n - 1, n - 1];
      }
      const m = /^(.+)#(\d+)$/.exec(text);
      if (m) { text = m[1]; occ = Number(m[2]); explicit = true; }
    }
    const seq = wordsOf(text).map((t) => norm(t.text));
    if (!seq.length) fail(`"${text}": 단어가 없어요`);
    const at = findSeq(S.W, seq, occ, explicit ? 0 : from);
    if (at < 0) {
      const sep = tok.t === 'w' && text.includes(' ') ? ' (따로 떨어진 단어면 + 로 이어 주세요)' : '';
      fail(`"${text}"${occ > 1 ? ` (${occ}번째)` : ''}: ${S.no}번 문장에 없어요${sep}`);
    }
    return [at, at + seq.length - 1];
  }
  fail('단어가 와야 해요');
}

/** 따옴표 없이 띄어 쓴 단어들(पसंद है)은 이어진 단어 하나로 */
const PLAIN = (t) => t?.t === 'w' && !/^@\d+$/.test(t.v) && !/#\d+$/.test(t.v);

/** 토큰 i부터 단어들(a..b, a + b …)을 읽음 → { idxs, runs, next } */
function readRefs(toks, i, S) {
  const runs = [];
  for (;;) {
    let t = toks[i];
    if (!t || (t.t !== 'w' && t.t !== 'q')) fail(runs.length ? '+ 뒤에 단어가 와야 해요' : '단어를 적어 주세요');
    i++;
    if (PLAIN(t) && PLAIN(toks[i])) {
      const words = [t.v];
      while (PLAIN(toks[i])) words.push(toks[i++].v);
      t = { t: 'w', v: words.join(' ') };
    }
    let [a, b] = atom(t, S);
    if (toks[i]?.t === 'range') {
      const t2 = toks[i + 1];
      if (!t2) fail('.. 뒤에 단어가 와야 해요');
      const [, b2] = atom(t2, S, a);
      if (b2 < a) fail('.. 앞 단어가 뒤 단어보다 뒤에 있어요');
      b = b2;
      i += 2;
    }
    runs.push([a, b]);
    if (toks[i]?.t === 'plus') { i++; continue; }
    break;
  }
  const idxs = [...new Set(runs.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k)))].sort((x, y) => x - y);
  return { idxs, runs, next: i };
}

const contiguous = (idxs) => idxs.length > 0 && idxs[idxs.length - 1] - idxs[0] === idxs.length - 1;

/** 칩 글자: 이어진 단어는 공백, 떨어진 단어는 " … " (메모에 끌어 넣을 때와 같게) */
const chipText = (S, idxs) => idxs.map((i, k) => (k ? (idxs[k - 1] === i - 1 ? ' ' : ' … ') : '') + S.raw[i]).join('');

// ───────────────────────── 읽기
/**
 * code → { blocks: [{ sid, no, words, phrases, marks, links, memo, pron }], errors: [{line, msg}], warnings: [{line, msg}] }
 * sentences: 그 날 문장들 [{id, hi}] (순서 = 문장 번호), opt.sid: sentence 줄이 없을 때 쓸 문장
 */
export function parseCode(code, sentences, opt = {}) {
  const ctx = sentences.map((s, k) => {
    const ws = wordsOf(s.hi);
    return { id: s.id, no: k + 1, W: ws.map((t) => norm(t.text)), raw: ws.map((t) => t.text) };
  });
  const errors = [], warnings = [];
  const blocks = new Map(); // sid → block
  const blockOf = (S) => {
    if (!blocks.has(S.id)) blocks.set(S.id, { sid: S.id, no: S.no, words: new Map(), phrases: new Map(), marks: [], links: [], memo: null, pron: new Map(), breaks: new Map() });
    return blocks.get(S.id);
  };
  const SKIP = {};
  let cur = opt.sid != null ? ctx.find((S) => S.id === opt.sid) || null : ctx.length === 1 ? ctx[0] : null;
  if (opt.sid != null) {
    if (!cur) return { blocks: [], errors: [{ line: 1, msg: '대상 문장을 찾을 수 없어요.' }], warnings };
    blockOf(cur); // 문장 하나 창: 다 지우고 적용하면 그 문장 표시 없음
  }

  const lines = String(code ?? '').replace(/\r\n?/g, '\n').split('\n');
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln].trim();
    if (!line || line.startsWith('#') || line.startsWith('//') || line.startsWith('```')) continue;
    const at = ln + 1;
    try {
      const sp = line.search(/\s/);
      const word = (sp < 0 ? line : line.slice(0, sp)).toLowerCase();
      const cmd = CMDS[word];
      if (!cmd) fail(`모르는 명령이에요: ${word}`);
      const rest = sp < 0 ? '' : line.slice(sp + 1).trim();

      if (cmd === 'sentence') {
        cur = SKIP; // 잘못된 문장 줄 아래는 오류를 또 내지 않고 건너뜀
        const n = /^(\d+)/.exec(rest);
        if (n) {
          const S = ctx[Number(n[1]) - 1];
          if (!S) fail(`${n[1]}번 문장이 없어요 (이 날은 ${ctx.length}문장)`);
          cur = S;
        } else {
          const q = lex(rest)[0];
          const t = q ? norm(wordsOf(q.v).map((x) => x.text).join(' ')) : '';
          const S = ctx.find((x) => x.W.join(' ') === t);
          if (!S) fail('그런 문장이 없어요. sentence 다음에 문장 번호를 써 주세요');
          cur = S;
        }
        if (opt.sid != null && cur.id !== opt.sid) {
          cur = SKIP;
          fail('이 창에서는 선택한 문장만 수정할 수 있어요.');
        }
        blockOf(cur); // 아래가 비어 있어도 "이 문장은 표시 없음"
        continue;
      }
      if (cur === SKIP) {
        if (cmd === 'memo' && rest.startsWith('"""') && !rest.slice(3).includes('"""')) while (++ln < lines.length && !lines[ln].includes('"""'));
        continue;
      }
      if (!cur) fail(ctx.length ? '어느 문장인지 먼저 sentence 번호 줄을 써 주세요' : '문장이 없어요');
      const S = cur, B = blockOf(S);

      if (cmd === 'cut') {
        // 문장 글자에 / 를 끼워 쓴 것 → 어느 단어 뒤인지 찾음. 따옴표는 있어도 없어도 됨
        let text = rest, occ = 1;
        if (rest.startsWith('"')) {
          const t = lex(rest);
          if (t[0]?.t !== 'q' || t.length > 1) fail('cut "…/…" 형식이 맞지 않아요');
          text = t[0].v; occ = t[0].occ || 1;
        }
        const words = [], marks = [];
        for (const part of text.replace(/\/+/g, (m) => ` ${m} `).split(/\s+/).filter(Boolean)) {
          if (/^\/+$/.test(part)) {
            if (part.length > 1) fail('빗금은 / 하나씩만 써요');
            if (!words.length) fail('/ 앞에 단어가 있어야 해요');
            marks.push({ k: words.length - 1, level: 1 });
          } else for (const t of wordsOf(part)) words.push(norm(t.text));
        }
        if (!marks.length) fail('/ 가 없어요');
        const a = findSeq(S.W, words, occ);
        if (a < 0) fail(`"${text.replace(/\s*\/+\s*/g, ' ').trim()}": ${S.no}번 문장에 없어요`);
        for (const m of marks) {
          if (a + m.k >= S.W.length - 1) fail('문장 마지막 단어 뒤에는 / 를 넣을 수 없어요');
          B.breaks.set(a + m.k, m.level);
        }
        continue;
      }

      if (cmd === 'memo') {
        let text;
        if (rest.startsWith('"""')) {
          const body = [];
          let tail = rest.slice(3);
          let closed = false;
          for (;;) {
            const end = tail.indexOf('"""');
            if (end >= 0) { body.push(tail.slice(0, end)); closed = true; break; }
            body.push(tail);
            if (++ln >= lines.length) break;
            tail = lines[ln];
          }
          if (!closed) fail('memo """ 가 닫히지 않았어요');
          if (body.length && !body[0].trim()) body.shift();
          text = body.join('\n').replace(/\s+$/, '');
        } else if (rest.startsWith('"')) {
          const t = lex(rest);
          if (t.length !== 1 || t[0].t !== 'q') fail('memo "…" 형식이 맞지 않아요');
          text = t[0].v;
        } else text = rest;
        text = text.replace(MEMO_CHIPS, (m, esc, label, sid, list, inner) => {
          if (label != null) return m; // 저장된 칩은 이름과 참조를 그대로 유지
          if (esc) return m.slice(1); // \{…} 는 글자 그대로
          const pre = /^\s*(\d+)\s*:\s*/.exec(inner);
          const T = pre ? ctx[Number(pre[1]) - 1] : S;
          try {
            if (!T) fail(`${pre[1]}번 문장이 없어요`);
            const toks = lex(pre ? inner.slice(pre[0].length) : inner);
            const r = readRefs(toks, 0, T);
            if (r.next < toks.length) fail('칩 안에는 단어만 써 주세요');
            return chipMarkup(chipText(T, r.idxs), T.id, r.idxs.join(','));
          } catch (e) {
            if (!e.dh) throw e;
            warnings.push({ line: at, msg: `메모 {${inner}}: ${e.message} → 그냥 글자로 둠` });
            return m;
          }
        });
        B.memo = B.memo == null ? text : `${B.memo}\n${text}`;
        continue;
      }

      const toks = lex(rest);
      if (cmd === 'pron') {
        const r = readRefs(toks.slice(0, 1), 0, S); // 첫 토큰만 단어, 나머지는 로마자
        if (r.idxs.length !== 1) fail('pron은 단어 하나에만 써요');
        let i = 1;
        if (toks[i]?.t === 'eq') i++;
        const kv = toks.find((t) => t.t === 'kv' && t.k === 'rom');
        const rom = kv ? kv.v : toks.slice(i).map((t) => t.v).join(' ');
        B.pron.set(S.raw[r.idxs[0]], rom.trim());
        continue;
      }

      let r = readRefs(toks, 0, S), i = r.next;
      let r2 = null, dir = null;
      if (cmd === 'link') {
        if (toks[i]?.t !== 'arrow') fail('화살표(->, <-, <->, --)가 필요해요');
        dir = DIRS[toks[i].v];
        r2 = readRefs(toks, i + 1, S);
        i = r2.next;
      }
      const kv = {};
      for (; i < toks.length; i++) {
        const t = toks[i];
        if (t.t !== 'kv') fail(`알 수 없는 부분이에요: ${t.v ?? t.t}`);
        kv[t.k] = t.v;
      }

      if (cmd === 'word') {
        if (r.idxs.length !== 1) fail('word는 단어 하나에만 써요. 여러 단어면 phrase');
        const w = B.words.get(r.idxs[0]) || { idx: r.idxs[0] };
        if ('g' in kv) {
          const g = kv.g.toLowerCase();
          if (!['m', 'f', '-', ''].includes(g)) fail('g는 m, f, - 중 하나예요');
          w.gender = g === 'm' || g === 'f' ? g : null;
        }
        if ('gloss' in kv) w.gloss = kv.gloss.trim();
        if ('lemma' in kv) w.lemma = kv.lemma.trim();
        if ('note' in kv) w.note = kv.note.trim();
        if ('tag' in kv) w.tags = tagList(kv.tag);
        if ('parts' in kv) w.parts = partsStr(partList(kv.parts)); // 빈 값이면 지우기
        if ('vocab' in kv) { w.novocab = NOVOCAB(kv.vocab); if (w.novocab == null) fail('vocab은 no(단어장에서 빼기)나 yes예요'); }
        if (!('g' in kv || 'gloss' in kv || 'note' in kv || 'tag' in kv || 'lemma' in kv || 'parts' in kv)) fail('g, gloss, lemma, tag, parts, note 중 하나는 있어야 해요');
        B.words.set(w.idx, w);
      } else if (cmd === 'phrase') {
        if (r.idxs.length < 2 || !contiguous(r.idxs)) fail('phrase는 이어진 단어 두 개 이상이에요');
        if (!('gloss' in kv || 'note' in kv || 'tag' in kv)) fail('gloss, tag, note 중 하나는 있어야 해요');
        const a = r.idxs[0], b = r.idxs[r.idxs.length - 1], key = `${a}-${b}`;
        const p = B.phrases.get(key) || { a, b };
        if ('gloss' in kv) p.gloss = kv.gloss.replace(/\s+/g, ' ').trim().slice(0, 80);
        if ('note' in kv) p.note = kv.note.trim();
        if ('tag' in kv) p.tags = tagList(kv.tag);
        if ('vocab' in kv) { const no = NOVOCAB(kv.vocab); if (no == null) fail('vocab은 yes(단어장에 넣기)나 no예요'); p.vocab = !no; }
        B.phrases.set(key, p);
      } else if (cmd === 'link') {
        if (r.idxs.some((x) => r2.idxs.includes(x))) fail('화살표 양 끝에 같은 단어가 있어요');
        const phEnd = (k, idxs) => {
          if (!(k in kv)) return false;
          if (!PH_WORDS.has(kv[k].toLowerCase())) fail(`${k}=phrase 만 쓸 수 있어요`);
          if (idxs.length < 2 || !contiguous(idxs)) fail(`${k}=phrase 는 이어진 단어 두 개 이상(구)에만 써요`);
          return true;
        };
        const style = STYLES[(kv.style || '').toLowerCase()];
        if (style == null) fail('style은 dash(점선)만 써요');
        B.links.push({ a: r.idxs, b: r2.idxs, dir, label: (kv.label || '').replace(/\s+/g, ' ').trim().slice(0, 40), aPh: phEnd('from', r.idxs), bPh: phEnd('to', r2.idxs), style });
      } else {
        // 펜 표시
        if (cmd === 'circle' && !contiguous(r.idxs)) fail('circle은 이어진 단어에만 써요. 따로 두르려면 줄을 나눠 주세요');
        if (cmd === 'clause' && !contiguous(r.idxs)) fail('clause는 이어진 단어에만 써요. 절마다 줄을 나눠 주세요');
        let color = '';
        if (cmd === 'hl') {
          color = COLORS[(kv.color || 'y').toLowerCase()];
          if (!color) fail('color는 y, g, p, o 중 하나예요');
        }
        B.marks.push({ kind: cmd, color, idxs: r.idxs });
      }
    } catch (e) {
      if (!e.dh) throw e;
      errors.push({ line: at, msg: `${e.message} ← ${excerpt(line)}` });
    }
  }
  return {
    blocks: [...blocks.values()].map((b) => ({
      ...b, words: [...b.words.values()], phrases: [...b.phrases.values()], pron: [...b.pron].map(([surface, rom]) => ({ surface, rom })),
      breaks: [...b.breaks].sort((x, y) => x[0] - y[0]).map(([after, level]) => ({ after, level })),
    })),
    errors, warnings,
  };
}

// ───────────────────────── 적용하면 무엇이 바뀌는지
// 적용 = 코드에 나온 문장의 표시를 코드 내용 그대로로 (없는 줄은 지워짐, 메모 줄이 없으면 메모도 비움)
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);

/** 표시를 비교용 글자로 (같은 표시면 저장 방식이 달라도 같은 글자) */
function canon(x) {
  const pen = new Map(), circles = new Set();
  for (const m of x.marks) {
    const idxs = m.idxs || range(m.a, m.b);
    if (m.kind === 'circle') circles.add(`${idxs[0]}-${idxs[idxs.length - 1]}`);
    else if (m.kind === 'clause') circles.add(`c${idxs[0]}-${idxs[idxs.length - 1]}`);
    else for (const i of idxs) pen.set(`${m.kind}${i}`, m.color || '');
  }
  return {
    words: x.words.map((w) => `${w.idx}|${w.gender || ''}|${w.gloss || ''}|${w.lemma || ''}|${tagList(Array.isArray(w.tags) ? w.tags.join(',') : w.tags).join(',')}|${partsStr(partList(w.parts))}|${w.note || ''}|${w.novocab ? 1 : 0}`).sort(),
    phrases: x.phrases.map((p) => `${p.a}-${p.b}|${p.gloss || ''}|${tagList(Array.isArray(p.tags) ? p.tags.join(',') : p.tags).join(',')}|${p.note || ''}|${p.vocab ? 1 : 0}`).sort(),
    pen: [...[...pen].map(([k, c]) => `${k}${c}`), ...[...circles].map((c) => `o${c}`)].sort(),
    links: x.links.map((l) => `${l.a.join(',')}>${l.b.join(',')}|${l.dir}|${l.label || ''}|${l.aPh ? 1 : 0}${l.bPh ? 1 : 0}|${l.style || ''}`).sort(),
    breaks: (x.breaks || []).map((b) => `${b.after}:${b.level}`).sort(),
    memo: String(x.note || '').trim() ? [String(x.note).trim()] : [],
  };
}
const KIND_NAME = { words: '단어', phrases: '구', pen: '펜', links: '화살표', breaks: '끊기', memo: '메모' };

/**
 * 문장마다 [{ no, sid, changed, parts: [{name, before, after}] }] — 바뀐 종류만, 개수로
 * sentences: 지금 상태 (words, phrases, marks, links, note 포함)
 */
export function planApply(sentences, blocks, pron = {}) {
  return blocks.map((b) => {
    const s = sentences.find((x) => x.id === b.sid);
    const before = canon({
      words: (s.words || []).filter((w) => w.gender || w.gloss || w.note || w.lemma || tagList(w.tags).length || partList(w.parts).length), phrases: s.phrases || [],
      marks: s.marks || [], links: s.links || [], breaks: s.breaks || [], note: s.note,
    });
    const after = canon({
      words: b.words.filter((w) => w.gender || w.gloss || w.note || w.lemma || w.tags?.length || w.parts), phrases: b.phrases.filter((p) => p.gloss || p.note || p.tags?.length),
      marks: b.marks, links: b.links, breaks: b.breaks, note: b.memo ?? '',
    });
    const parts = Object.keys(KIND_NAME)
      .filter((k) => before[k].join('\n') !== after[k].join('\n'))
      .map((k) => ({ name: KIND_NAME[k], before: before[k].length, after: after[k].length }));
    const pr = b.pron.filter((p) => (pron[p.surface] || '') !== p.rom).length;
    return { no: b.no, sid: b.sid, changed: parts.length > 0 || pr > 0, parts, pron: pr };
  });
}

// ───────────────────────── 쓰기 (지금 표시 → 코드)
const quote = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
const SAFE = (t) => !/[\s+"=#]|\.\.|->|<-|--/.test(t) && !t.startsWith('@');

function writer(s) {
  const raw = wordsOf(s.hi).map((t) => t.text);
  const W = raw.map(norm);
  const nth = (i) => W.slice(0, i + 1).filter((x) => x === W[i]).length; // i번째 단어가 같은 글자 중 몇 번째인지
  const ref = (i) => (SAFE(raw[i]) ? (nth(i) > 1 ? `${raw[i]}#${nth(i)}` : raw[i]) : `@${i + 1}`);
  const span = (a, b) => {
    if (a === b) return ref(a);
    const words = raw.slice(a, b + 1);
    if (words.some((w) => w.includes('"') || w.includes('\\'))) return `@${a + 1}..@${b + 1}`;
    let k = 0;
    for (let i = 0; i <= a; i++) if (W.slice(i, i + b - a + 1).join(' ') === W.slice(a, b + 1).join(' ')) k++;
    return `"${words.join(' ')}"${k > 1 ? `#${k}` : ''}`;
  };
  const group = (idxs) => {
    const runs = [];
    for (const i of [...idxs].sort((x, y) => x - y)) {
      const r = runs[runs.length - 1];
      if (r && i === r[1] + 1) r[1] = i; else runs.push([i, i]);
    }
    return runs.map(([a, b]) => span(a, b)).join(' + ');
  };
  return { raw, ref, span, group };
}

/**
 * 지금 표시를 코드로. sentences: 그 날 문장 전부(칩의 문장 번호용), only: 이 문장 id만 (없으면 전부)
 * opt.pron: 발음 수정값 {surface: rom} / opt.full: 메모가 비어 있어도 memo 줄을 씀 (되돌리기용)
 */
export function toCode(sentences, only = null, opt = {}) {
  const noOf = new Map(sentences.map((s, k) => [s.id, k + 1]));
  const byId = new Map(sentences.map((s) => [s.id, s]));
  const out = [];
  for (const s of sentences) {
    if (only != null && s.id !== only) continue;
    const w = writer(s);
    const L = [`sentence ${noOf.get(s.id)}`];
    for (const a of s.words || []) {
      if (a.idx >= w.raw.length) continue;
      const kv = [];
      if (a.gender) kv.push(`g=${a.gender}`);
      if (a.gloss) kv.push(`gloss=${quote(a.gloss)}`);
      if (a.lemma) kv.push(`lemma=${quote(a.lemma)}`);
      if (tagList(a.tags).length) kv.push(`tag=${quote(tagList(a.tags).join(', '))}`);
      if (partList(a.parts).length) kv.push(`parts=${quote(partsStr(partList(a.parts), ' | '))}`);
      if (a.note) kv.push(`note=${quote(a.note)}`);
      if (kv.length && a.novocab) kv.push('vocab=no');
      if (kv.length) L.push(`word ${w.ref(a.idx)} ${kv.join(' ')}`);
    }
    for (const p of s.phrases || []) {
      const kv = [];
      if (p.gloss) kv.push(`gloss=${quote(p.gloss)}`);
      if (tagList(p.tags).length) kv.push(`tag=${quote(tagList(p.tags).join(', '))}`);
      if (p.note) kv.push(`note=${quote(p.note)}`);
      if (kv.length && p.vocab) kv.push('vocab=yes');
      if (kv.length) L.push(`phrase ${w.span(p.a, p.b)} ${kv.join(' ')}`);
    }
    for (const m of s.marks || []) {
      const idxs = Array.from({ length: m.b - m.a + 1 }, (_, k) => m.a + k);
      L.push(`${m.kind} ${w.group(idxs)}${m.kind === 'hl' && m.color && m.color !== 'y' ? ` color=${m.color}` : ''}`);
    }
    for (const l of s.links || []) L.push(`link ${w.group(l.a)} ${ARROW[l.dir] || '->'} ${w.group(l.b)}${l.aPh ? ' from=phrase' : ''}${l.bPh ? ' to=phrase' : ''}${l.style === 'dash' ? ' style=dash' : ''}${l.label ? ` label=${quote(l.label)}` : ''}`);
    if (s.breaks?.length) {
      const on = new Set(s.breaks.map((b) => b.after));
      L.push(`cut ${quote(w.raw.map((t, i) => (on.has(i) ? `${t} /` : t)).join(' '))}`);
    }
    if (opt.pron) {
      const seen = new Set();
      for (const t of w.raw) if (opt.pron[t] && !seen.has(t)) { seen.add(t); L.push(`pron ${SAFE(t) ? t : quote(t)} ${opt.pron[t]}`); }
    }
    const note = String(s.note || '').replace(new RegExp(CHIP_RE.source + '|\\{[^{}\\n]+\\}', 'g'), (m, text, sid, list) => {
      if (text == null) return `\\${m}`; // 글자 그대로의 {…} 는 칩으로 읽히지 않게 \ 를 붙임
      const T = byId.get(Number(sid));
      if (!T) return m; // 다른 날 문장 칩은 그대로
      const tw = writer(T), ids = list.split(',').map(Number);
      if (ids.some((i) => !tw.raw[i]) || chipText(tw, ids) !== text) return m;
      const g = tw.group(ids);
      return Number(sid) === s.id ? `{${g}}` : `{${noOf.get(T.id)}:${g}}`;
    });
    if (note.trim()) L.push(note.includes('\n') && !note.includes('"""') ? `memo """\n${note}\n"""` : `memo ${quote(note)}`);
    else if (opt.full) L.push('memo ""');
    out.push(L.join('\n'));
  }
  return out.join('\n\n');
}

// ───────────────────────── AI용 요청문 (예문은 언어 설정 lang.js의 ex)
/** 표시 코드 문법 설명. L: 언어 설정 */
export function specFor(L) {
  const E = L.ex;
  return `## 문법 (한 줄에 명령 하나, # 으로 시작하면 주석)
sentence 2                                  이 아래는 2번 문장
${L.gender ? 'word 단어 g=m gloss="뜻" lemma="원형" tag="태그" note="설명"  단어 성별(m/f)·뜻·원형·태그·메모. 필요한 것만 써도 됨' : 'word 단어 gloss="뜻" lemma="원형" tag="태그" note="설명"      단어 뜻·원형·태그·메모. 필요한 것만 써도 됨'}
                                            원형: 활용된 단어의 사전형 (${E.lemmaWord} → ${E.lemma}). 단어장은 원형으로 묶임. 그대로면 안 씀
                                            태그: 형태·문법 같은 아주 짧은 꼬리표 (${L.tagHint}). 하나에 한 단어, 쉼표로 여러 개
${L.parts ? `word 단어 parts="형태=뜻 | 형태=뜻 | 형태"          형태소 나누기: 붙으면서 모양이 바뀐 단어를 형태소로 (${E.partsWord} → ${partsStr(partList(E.parts), ' | ')})
                                            형태는 형태소 원래 모양, 뜻은 짧게(없어도 됨). parts="" 는 지우기
` : ''}phrase "단어 단어" gloss="뜻" tag="태그" note="설명"  이어진 여러 단어(구·숙어)의 뜻·태그
hl 단어들 color=y                             형광펜 (y 노랑, g 초록, p 분홍, o 주황)
ul 단어들                                     밑줄
circle "이어진 단어"                          동그라미
clause "이어진 단어"                          절 괄호 [ ] (관계절·종속절 등. 안에 또 넣을 수 있음)
strike 단어들                                 취소선
vocab=no                                    word 줄 끝에 붙이면 단어장에 안 넣음 (뜻 없는 단어는 원래 안 들어감)
vocab=yes                                   phrase 줄 끝에 붙이면 단어장에 넣음 (구는 기본으로 안 넣음. 외워 둘 숙어·관용구에만)
link 단어들 -> 단어들 label="라벨"             화살표. 방향은 -> <- <-> -- 중 하나
                                            to=phrase / from=phrase: 그쪽 끝을 구로. style=dash: 점선
memo """
여러 줄 메모. {단어} 는 원문 단어 칩, {3:단어} 는 3번 문장의 단어 칩
글씨는 **굵게** *기울임* __밑줄__ ==형광펜== (꼭 필요한 곳에만)
- 줄 맨 앞 "- " 는 글머리 목록, -> 는 화살표, cf. ex. 는 강조로 보임 (글자 그대로 쓰려면 앞에 \\)
"""
cut "단어 단어 / 단어 단어 / 단어"               끊어 읽기. 문장(또는 일부)에 / 를 끼워 씀${L.rom ? `
pron 단어 로마자                              로마자 발음이 틀렸을 때만` : ''}

## 단어 가리키기
- 문장에 쓰인 글자 그대로 (구두점 빼고): ${E.word}
- 같은 단어가 여러 번 나오면 몇 번째인지: ${E.word}#2
- 번호로: @3 (아래 목록의 번호)
- 이어진 단어: "${E.span}"  또는  ${E.rangeA}..${E.rangeB}
- 떨어진 단어 묶음: ${E.far.replace(' … ', ' + ')}

## 예시
${exampleCode(L)}`;
}

/** 예시 표시 코드 (사용법 화면에도 씀) */
export function exampleCode(L) {
  const E = L.ex;
  return `(문장: ${E.sent})
sentence 1
# 단어
word ${E.word}${L.gender ? ` g=${E.g}` : ''} gloss="${E.gloss}"
word ${E.tagWord} gloss="${E.tagGloss}" tag="${E.tag}"${L.parts ? `
word ${E.partsWord} parts="${partsStr(partList(E.parts), ' | ')}"` : ''}
# 구와 펜
phrase "${E.phrase}" gloss="${E.phraseGloss}"
hl "${E.span}" color=g
ul "${E.phrase}"
circle ${E.one}
# 화살표
link ${E.from} -> ${E.to} label="주어"
# 끊어 읽기
cut "${E.cut}"
memo """
${E.chips}: ${E.chipNote}
2번 문장의 {2:${E.word}}와 비교
"""`;
}

/** 앱에 들어가는 글(뜻·태그·메모)을 쓰는 법 — 모든 사용자 공통. ChatGPT 대화 문맥과 표시 코드 요청문에 함께 들어감 */
export const WRITE_RULES = `- 대화 답은 친절하게 "~어요" 말투로 써도 돼. 하지만 앱에 들어가는 글(단어·구 뜻, 태그, 단어·구 메모, 문장 메모)은 말투 없이 간결하게 핵심만.
- 뜻(gloss)은 한두 단어로 짧게. 설명·예문·괄호 덧붙임은 뜻에 넣지 마.
- 태그는 남발하지 마. 꼭 필요한 형태·문법 정보만, 단어 하나에 많아야 한두 개. 뜻이나 원형으로 이미 알 수 있는 건 태그로 쓰지 마.
- 긴 설명이 필요하면 뜻이나 태그를 늘리지 말고 그 단어·구의 메모(note)에 써.
- 메모(단어·구 메모, 문장 메모)도 짧게: 한 줄에 핵심 하나, 필요하면 "- " 글머리로. 문장으로 길게 풀어 쓰지 마.
- 같은 단어는 같은 뜻으로: 단어장에 이미 있는 뜻과 의미가 같으면 그 표현을 글자 그대로 다시 써(비슷한 말로 바꾸거나 ~를 붙였다 뗐다 하지 마). 문맥상 정말 다른 의미일 때만 새 뜻을 써. 미묘한 뉘앙스 차이는 새 뜻 대신 메모로.`;

/** 단어장에 이미 있는 뜻 (서버가 그 날 단어만 골라 줌: {단어: [뜻, …]}) → 요청문에 넣을 목록 */
export function knownList(known) {
  const lines = Object.entries(known || {}).filter(([, gs]) => gs.length).map(([w, gs]) => `${w}: ${gs.join(' / ')}`);
  return lines.length ? `## 단어장에 이미 있는 뜻 (같은 의미면 이 표현 그대로)\n${lines.join('\n')}` : '';
}

/** AI에게 붙여넣을 요청문. sentences: 그 날 문장 전부, only: 이 문장만, L: 언어 설정 */
export function promptFor(sentences, only, pron, L, known) {
  const list = sentences.map((s, k) => ({ s, no: k + 1 })).filter(({ s }) => only == null || s.id === only);
  const body = list.map(({ s, no }) => {
    const ws = wordsOf(s.hi).map((t, k) => `${t.text}@${k + 1}`).join(' ');
    return `sentence ${no}\n${s.hi}\n단어 번호: ${ws}\n한국어: ${s.ko || '(없음)'}`;
  }).join('\n\n');
  const now = list.map(({ s }) => toCode(sentences, s.id, { pron })).filter((c) => c.split('\n').length > 1).join('\n\n');
  return `내 ${L.name} 공부 앱(${L.app})에 넣을 "표시 코드"를 만들어 줘.
지금까지 우리가 같이 공부한 내용을 바탕으로, 아래 문장${list.length > 1 ? '들' : ''}에 단어 뜻·성별·원형, 구(뜻·태그), 형광펜·밑줄·동그라미, 화살표(문법 관계), 메모를 정리해 줘.

규칙
- 답은 코드 블록 하나로만. 설명은 코드 안에 # 주석으로.
- 뜻·메모는 한국어로. 메모에는 공부한 핵심(문법·용법)을 적어 줘.
${WRITE_RULES}
${L.gender ? '- 명사는 성별(g=m/f)을 꼭 적어 줘.\n' : ''}- 활용된 단어는 사전형을 lemma로 (메모가 아니라 lemma 칸에).
- 뜻이 아닌 형태·문법 정보(${L.tagHint})는 gloss가 아니라 tag로.
${L.parts ? `- 형태소가 여럿 붙어 모양이 바뀐 단어는 parts로 나눠 줘 (예: word ${L.ex.partsWord} parts="${partsStr(partList(L.ex.parts), ' | ')}"). 단순한 단어에는 쓰지 마.\n` : ''}- 단어는 문장에 쓰인 글자 그대로 쓰고, 헷갈리면 @번호를 써.
- 적용하면 이 코드가 그 문장의 표시 전체가 돼(코드에 없는 표시는 지워져). 지금 표시 중 남길 것도 빠짐없이 다시 써 줘.

${specFor(L)}

## 문장
${body}
${now ? `\n## 지금 들어 있는 표시 (이걸 바탕으로 고치거나 더해서 전부 다시 써 줘)\n${now}\n` : ''}${known && knownList(known) ? `\n${knownList(known)}\n` : ''}`;
}
