// 연결 화살표 그리기 — 앱 화면과 PDF가 함께 씀
//
// 모양
// - 같은 줄: 두 단어 위로 둥글게 솟는 아치. 겹치면 바깥 것이 한 층 위
// - 아래 줄로: 출발 단어 "아래"(뜻 밑)에서 나와 줄 사이 빈 공간을 지나 도착 단어 "위"로 내려앉음
//   위 줄로: 반대로 출발 단어 위에서 나와 도착 단어 아래로 들어감
//   → 위로 솟았다가 글자를 뚫고 내려가는 갈고리 모양이 없음
// - 화살촉 방향은 끝부분 실제 곡선(마지막 몇 px)을 따라감
// - 단어 아래쪽 끝점은 글자 상자 바닥이 아니라 실제 글자 잉크 바닥 기준
//   (데바나가리 글꼴은 아래 여백이 커서 상자 바닥에 붙이면 선이 글자에서 멀어 보임)
// - 선은 글자 뒤에 깔림(CSS z-index)
// - 필요한 줄 사이만 넓힘: 그 줄 단어들에 margin-top
//   (inline-block의 위 여백은 줄 상자를 위로만 키우고 줄바꿈은 안 바꿈. 문단 전체 line-height는 그대로)
//
// 구 뜻(opt.phrases)도 여기서 그림 — 줄 간격을 화살표와 함께 정해야 해서
// - 구의 단어들에 뜻이 하나도 없고 옆 단어 뜻과도 안 부딪히면: 단어 뜻 자리(1층)에 구 뜻
//   (밑줄이 그어져 있으면 밑줄이 묶음 표시, 없으면 같은 자리에 └─┘ 괄호)
// - 아니면 단어 뜻 아래(2층~)에 └─┘ 괄호 + 구 뜻. 그 구 안의 단어 뜻은 흐리게
// - 구끼리 겹치면 짧은 것이 위층. 2층 이상이 있는 줄만 아래 줄과의 사이를 넓힘

import { svgEl as el } from './dom.js';

const GAP = 3;          // 단어(또는 뜻) 가장자리와 선 끝 사이
const CHANNEL = 22;     // 줄을 넘는 곡선이 지나가는 줄 사이 공간
const LANE = 10;        // 줄 넘는 곡선이 도착 단어 앞에서 가로로 지나는 높이 (도착점에서 떨어진 거리)
const LABEL_PAD = 10;   // 라벨이 있으면 더 필요한 공간
const HEAD = 7.5;       // 화살촉 길이
const UNDER = 9;        // 구로 가는 같은 줄 곡선이 사이의 글자보다 더 내려가는 깊이

/** 같은 줄 아치 높이: 층(겹침)과 거리에 따라 */
const arcHeight = (lv, dx) => 12 + Math.min(lv, 5) * 10 + Math.min(Math.abs(dx) * 0.04, 8);


/** 곡선이 높이 y를 지나는 점 (줄 넘는 곡선은 위아래로 한 방향이라 이분 탐색) */
const atY = (P, y) => {
  let lo = 0, hi = 1;
  const up = P[3][1] >= P[0][1];
  for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if ((bez(P, m)[1] < y) === up) lo = m; else hi = m; }
  return bez(P, (lo + hi) / 2);
};
const bez = (P, t) => {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * P[0][k] + 3 * u * u * t * P[1][k] + 3 * u * t * t * P[2][k] + t * t * t * P[3][k]);
};

/** 끝점에서 곡선을 따라 HEAD만큼 들어간 점 → 화살촉이 실제로 보이는 선과 같은 방향이 되게 */
function backPoint(P, atEnd) {
  const tip = atEnd ? P[3] : P[0];
  for (let i = 1; i <= 100; i++) {
    const t = atEnd ? 1 - i / 100 : i / 100;
    const q = bez(P, t);
    if (Math.hypot(q[0] - tip[0], q[1] - tip[1]) >= HEAD) return q;
  }
  return atEnd ? P[2] : P[1];
}

/** tip에 from 쪽에서 들어오는 열린 화살촉 */
function headPath(tip, from) {
  const dx = tip[0] - from[0], dy = tip[1] - from[1];
  const L = Math.hypot(dx, dy) || 1;
  const bx = -dx / L, by = -dy / L, a = 0.46;
  const rot = (t) => [bx * Math.cos(t) - by * Math.sin(t), bx * Math.sin(t) + by * Math.cos(t)];
  const [ax, ay] = rot(a), [cx, cy] = rot(-a);
  return `M${tip[0] + ax * HEAD} ${tip[1] + ay * HEAD}L${tip[0]} ${tip[1]}L${tip[0] + cx * HEAD} ${tip[1] + cy * HEAD}`;
}

/**
 * 단어 글자의 실제 잉크 바닥 (top·h는 .wt 상자, CSS px).
 * 기준선 = 상자 위 + 반쪽 행간 + 글꼴 ascent, 잉크 바닥 = 기준선 + 글자 실제 descent.
 */
let ctx2d;
function inkBottom(wt, top, h) {
  const text = [...wt.childNodes].filter((n) => !(n.nodeType === 1 && n.classList.contains('gl'))).map((n) => n.textContent).join('').trim();
  ctx2d ??= document.createElement('canvas').getContext('2d');
  if (!text || !ctx2d) return top + h;
  const cs = getComputedStyle(wt);
  ctx2d.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const mt = ctx2d.measureText(text);
  const A = mt.fontBoundingBoxAscent, D = mt.fontBoundingBoxDescent;
  if (!Number.isFinite(A) || !Number.isFinite(D)) return top + h;
  const base = top + (h - (A + D)) / 2 + A;
  return Math.min(top + h, base + Math.max(0, mt.actualBoundingBoxDescent));
}

/** 뜻이 하나도 없는 문장: 뜻 자리를 임시 .gl 하나로 잼 (앱·PDF의 CSS가 달라서 직접 잼) */
function probeGloss(hi, k) {
  const wt = hi.querySelector('.w[data-i] > .wt');
  if (!wt) return { off: 2, h: 12 };
  const s = document.createElement('span');
  s.className = 'gl';
  s.textContent = '가';
  wt.appendChild(s);
  const a = s.getBoundingClientRect(), r = wt.getBoundingClientRect();
  s.remove();
  return { off: (a.top - r.bottom) / k, h: a.height / k };
}

/**
 * hi: 힌디어 문장 요소(.hi), links: [{id, a:[idx], b:[idx], dir, label}]
 * opt.preview: {a, b} 끌기 중 미리보기 / opt.selected: 강조할 id / opt.fresh: 방금 만든 id
 * opt.fixLk: 줄 간격을 바꾸지 않음(끌기 중 글자가 움직이지 않게) / opt.base: 원래 있는 여유 공간(px)
 * opt.phrases: 구 뜻 [{id, a, b, gloss, note}] / opt.marks: 펜 표시(밑줄 확인용) / opt.phSel: 강조할 구 id
 */
export function drawLinks(hi, links = [], opt = {}) {
  hi.querySelector(':scope > svg.lk-layer')?.remove();
  hi.querySelector(':scope > .ph-layer')?.remove();
  hi.querySelectorAll('.w.in-ph').forEach((w) => w.classList.remove('in-ph'));
  const phrases = (opt.phrases || []).filter((p) => p.b > p.a);
  const list = [...links];
  if (opt.preview) list.push({ id: 'pv', ...opt.preview, dir: 'fwd', label: '', pv: true });
  // 화살표·구 뜻이 없어도 뜻 아래 태그 줄이 있으면 아래 줄과 벌려야 해서 계속
  if (!list.length && !phrases.length && !hi.querySelector('.gl > .tgs')) {
    if (!opt.fixLk) { setLineSpace(hi, new Map(), null); hi.style.paddingBottom = ''; }
    return;
  }

  // 구 뜻 글자: 먼저 넣어서 너비를 잼 (세로 위치만 나중에 정함)
  let phLayer = null;
  if (phrases.length) {
    phLayer = document.createElement('div');
    phLayer.className = 'ph-layer';
    phLayer.setAttribute('aria-hidden', 'true');
    el('svg', { class: 'ph-br-layer', width: 1, height: 1 }, phLayer);
    for (const p of phrases) {
      const s = document.createElement('span');
      s.className = `phg${opt.phSel === p.id ? ' on' : ''}`;
      s.dataset.id = p.id;
      s.dataset.a = p.a; // 화살표를 구로 끌어다 놓을 때 씀
      s.dataset.b = p.b;
      // 태그: 뜻이 있으면 그 아래 줄, 없으면 뜻 자리에 (단어 태그와 같은 방식)
      const tags = String(p.tags || '').split(',').map((t) => t.trim()).filter(Boolean).map((t) => {
        const i = document.createElement('i');
        i.className = 'tg';
        i.textContent = t;
        return i;
      });
      if (p.gloss) s.append(p.gloss);
      else s.append(...tags);
      if (p.note) s.insertAdjacentHTML('beforeend', '<i class="nd"></i>');
      if (p.gloss && tags.length) {
        const t = document.createElement('span');
        t.className = 'tgs';
        t.append(...tags);
        s.append(t);
      }
      phLayer.appendChild(s);
    }
    hi.appendChild(phLayer);
  }

  // 1) 단어 위치 (화면 확대·PDF 미리보기 축소를 되돌린 실제 CSS 픽셀). 뜻이 있으면 뜻 아래까지
  const measure = () => {
    const box = hi.getBoundingClientRect();
    const W = parseFloat(getComputedStyle(hi).width) || box.width;
    const k = box.width / W || 1;
    const X = (v) => (v - box.left) / k, Y = (v) => (v - box.top) / k;
    const words = new Map();
    let gl0 = null; // 단어 뜻 자리: 단어 상자 바닥에서 얼마나 떨어져 있고 높이가 얼마인지
    for (const w of hi.querySelectorAll('.w[data-i] > .wt')) {
      const r = w.getBoundingClientRect();
      const gl = w.querySelector(':scope > .gl')?.getBoundingClientRect();
      const t = Y(r.top);
      const b = gl ? Y(gl.bottom) : inkBottom(w, t, r.height / k);
      if (gl && !gl0 && !w.querySelector(':scope > .gl > .tgs')) gl0 = { off: (gl.top - r.bottom) / k, h: gl.height / k };
      words.set(Number(w.parentElement.dataset.i), {
        l: X(r.left), r: X(r.right), t, b, boxB: Y(r.bottom), gl: gl ? { l: X(gl.left), r: X(gl.right) } : null, glH: gl ? gl.height / k : 0,
      });
    }
    const tops = [...new Set([...words.values()].map((b) => Math.round(b.t)))].sort((x, y) => x - y);
    const lines = [];
    for (const t of tops) if (!lines.length || t - lines[lines.length - 1] > 6) lines.push(t);
    const lineOf = (t) => lines.findIndex((L, i) => t >= L - 6 && (i === lines.length - 1 || t < lines[i + 1] - 6));
    for (const b of words.values()) b.line = lineOf(b.t);
    const phW = new Map();
    if (phLayer) for (const s of phLayer.querySelectorAll('.phg')) phW.set(Number(s.dataset.id), s.getBoundingClientRect().width / k);
    return { W, words, lines: lines.length, gl: gl0 || probeGloss(hi, k), phW };
  };

  /** 구 뜻 자리 정하기. 구 안 단어들의 아래 끝(b)을 구 뜻 바닥으로 내려서 화살표가 구 뜻을 피해 나가게 함 */
  const placePhrases = (m) => {
    const PH_ROW = m.gl.h + 8; // 2층부터 한 층 높이 (괄호 + 글자)
    const lineY = new Map();   // 줄 → 단어 상자 바닥
    for (const w of m.words.values()) lineY.set(w.line, Math.max(lineY.get(w.line) ?? -Infinity, w.boxB));
    const lineGl = new Map();  // 줄 → 단어 뜻 칸 높이 (뜻 아래 태그 줄이 있으면 더 큼)
    for (const w of m.words.values()) lineGl.set(w.line, Math.max(lineGl.get(w.line) ?? m.gl.h, w.glH));
    const glOf = (line) => lineGl.get(line) ?? m.gl.h;
    const its = [];
    for (const p of phrases) {
      const segs = [];
      for (let i = p.a; i <= p.b; i++) {
        const w = m.words.get(i);
        if (!w) continue;
        let s = segs[segs.length - 1];
        if (!s || s.line !== w.line) segs.push((s = { line: w.line, l: w.l, r: w.r, idxs: [], gl: false }));
        s.l = Math.min(s.l, w.l); s.r = Math.max(s.r, w.r); s.idxs.push(i);
        if (w.gl) s.gl = true;
      }
      if (!segs.length) continue;
      const s0 = segs[0], cx = (s0.l + s0.r) / 2, tw = Math.max(14, m.phW.get(p.id) || 0);
      const ext = segs.map((s, j) => (j ? { line: s.line, lo: s.l, hi: s.r } : { line: s.line, lo: Math.min(s.l, cx - tw / 2), hi: Math.max(s.r, cx + tw / 2) }));
      let min = segs.some((s) => s.gl) ? 2 : 1;
      // 1층이어도 옆 단어 뜻과 부딪히면 2층으로
      if (min === 1) for (const [i, w] of m.words)
        if (w.gl && (i < p.a || i > p.b) && w.line === s0.line && w.gl.l < ext[0].hi + 4 && ext[0].lo - 4 < w.gl.r) { min = 2; break; }
      // 뜻과 태그가 다 있으면 두 줄 → 두 층을 차지
      const rows = p.gloss && String(p.tags || '').trim() ? 2 : 1;
      its.push({ p, segs, ext, min, cx, tw, rows, span: p.b - p.a });
    }
    its.sort((u, v) => u.span - v.span || u.p.a - v.p.a);
    const placed = [];
    for (const it of its) {
      const clash = (row) => placed.some((q) => q.row < row + it.rows && row < q.row + q.rows && q.ext.some((e) => it.ext.some((f) => e.line === f.line && e.lo < f.hi + 6 && f.lo < e.hi + 6)));
      let row = it.min;
      while (clash(row)) row++;
      it.row = row;
      placed.push(it);
    }
    const geo = (line, row) => {
      const y0 = lineY.get(line);
      if (row === 1) return { br: y0 - 1, text: y0 + m.gl.off, bottom: y0 + m.gl.off + m.gl.h };
      const top = y0 + m.gl.off + glOf(line) + 3 + (row - 2) * PH_ROW;
      return { br: top + 2, text: top + 5, bottom: top + PH_ROW };
    };
    const below = new Map(); // 줄 → 그 줄 아래에 더 필요한 높이
    for (const it of placed) for (const s of it.segs) {
      const last = it.row + it.rows - 1;
      if (last >= 2) below.set(s.line, Math.max(below.get(s.line) || 0, (last - 1) * PH_ROW + 10 + glOf(s.line) - m.gl.h));
      const g = geo(s.line, last);
      for (const i of s.idxs) { const w = m.words.get(i); w.b = Math.max(w.b, g.bottom); }
    }
    // 뜻 아래 태그 줄: 늘어난 높이만큼 아래 줄을 밀어 뜻만 있는 줄과 같은 틈을 남김 (아래 줄 모음이 위로 솟아도 안 닿게)
    for (const [line, h] of lineGl) if (h > m.gl.h + 1) below.set(line, Math.max(below.get(line) || 0, h - m.gl.h + 12));
    return { placed, below, geo };
  };

  /** 끝점: side = 'top'(단어 위) | 'bottom'(뜻 아래). phIt: 구 끝이면 아래쪽은 구 뜻 글자 바로 밑 */
  const endpoint = (m, idxs, side, phIt, ph) => {
    if (phIt && side === 'bottom') {
      const line = phIt.segs[0].line, g = ph.geo(line, phIt.row + phIt.rows - 1);
      const y = phIt.row + phIt.rows - 1 >= 2 ? g.bottom : g.bottom + GAP;
      return { key: `ph${phIt.p.id}bottom`, line, side, x: phIt.cx, y, xl: phIt.cx - phIt.tw / 2, xr: phIt.cx + phIt.tw / 2, multi: false };
    }
    const boxes = idxs.map((i) => m.words.get(i)).filter(Boolean);
    if (!boxes.length) return null;
    const line = boxes[0].line;
    const same = boxes.filter((b) => b.line === line);
    const xl = Math.min(...same.map((b) => b.l)), xr = Math.max(...same.map((b) => b.r));
    const y = side === 'top' ? Math.min(...same.map((b) => b.t)) - GAP : Math.max(...same.map((b) => b.b)) + GAP;
    return { key: `${idxs.join(',')}${side}`, line, side, x: (xl + xr) / 2, y, xl, xr, multi: same.length > 1 };
  };

  // 2) 끝점 정리 · 층 나누기 · 줄마다 필요한 공간
  const build = (m) => {
    const ph = placePhrases(m);
    const items = [];
    // 구 끝: 그 구(같은 구간)의 구 뜻이 있을 때만. 구가 지워졌으면 그냥 단어 묶음으로
    const phAt = (flag, idxs) => (flag ? ph.placed.find((it) => it.p.a === idxs[0] && it.p.b === idxs[idxs.length - 1]) : null) || null;
    for (const l of list) {
      const la = m.words.get(l.a[0])?.line, lb = m.words.get(l.b[0])?.line;
      if (la == null || lb == null) continue;
      const aP = phAt(l.aPh, l.a), bP = phAt(l.bPh, l.b);
      // 같은 줄인데 한쪽이 구면 아래로 돌아 구 뜻 밑으로 들어감 (under)
      const kind = la === lb ? (aP || bP ? 'under' : 'arc') : la < lb ? 'down' : 'up';
      const A = endpoint(m, l.a, kind === 'down' || kind === 'under' ? 'bottom' : 'top', aP, ph);
      const B = endpoint(m, l.b, kind === 'up' || kind === 'under' ? 'bottom' : 'top', bP, ph);
      if (A && B) items.push({ l, A, B, kind, xa: A.x, xb: B.x });
    }
    // 같은 단어·같은 쪽에 끝이 여러 개면 상대편 위치 순서대로 옆으로 벌림 (선끼리 꼬이지 않게)
    const ends = new Map();
    const add = (it, s) => {
      const e = it[s], k = `${e.key}@${e.line}`;
      if (!ends.has(k)) ends.set(k, []);
      const o = s === 'A' ? it.B : it.A;
      ends.get(k).push({ it, s, other: o.x + o.line * 1e4 });
    };
    items.forEach((it) => { add(it, 'A'); add(it, 'B'); });
    for (const g of ends.values()) {
      if (g.length < 2) continue;
      const e = g[0].it[g[0].s];
      g.sort((u, v) => u.other - v.other);
      const half = Math.max(0, (e.xr - e.xl) / 2 - 3);
      g.forEach((u, i) => {
        const off = Math.max(-half, Math.min(half, (i - (g.length - 1) / 2) * 9));
        u.it[u.s === 'A' ? 'xa' : 'xb'] = e.x + off;
      });
    }
    // 같은 줄 아치: 짧은 것부터, 겹치는 것보다 한 층 위
    const byLine = new Map();
    for (const it of items) if (it.kind === 'arc' || it.kind === 'under') {
      it.lo = Math.min(it.xa, it.xb); it.hi = Math.max(it.xa, it.xb);
      const k = `${it.kind}${it.A.line}`;
      if (!byLine.has(k)) byLine.set(k, []);
      byLine.get(k).push(it);
    }
    for (const arr of byLine.values()) {
      arr.sort((u, v) => (u.hi - u.lo) - (v.hi - v.lo));
      const placed = [];
      for (const it of arr) {
        it.lv = placed.filter((q) => it.lo < q.hi - 3 && q.lo < it.hi - 3).reduce((mx, q) => Math.max(mx, q.lv + 1), 0);
        placed.push(it);
      }
    }
    // need: line → 그 줄 "위" 줄 사이에 필요한 높이
    const need = new Map();
    const want = (line, h) => need.set(line, Math.max(need.get(line) || 0, h));
    // 아래로 도는 곡선(under): 사이에 있는 단어·뜻·구 뜻보다 아래로. 그 줄 아래 공간을 넓힘
    const lineBot = new Map();
    for (const w of m.words.values()) lineBot.set(w.line, Math.max(lineBot.get(w.line) ?? -Infinity, w.b));
    let tail = 0; // 마지막 줄 아래에 더 필요한 높이
    for (const it of items) {
      if (it.kind !== 'under') continue;
      let low = Math.max(it.A.y, it.B.y);
      for (const w of m.words.values()) if (w.line === it.A.line && w.r > it.lo - 2 && w.l < it.hi + 2) low = Math.max(low, w.b + GAP);
      it.ub = low + UNDER + it.lv * 9;
      const deep = it.ub - lineBot.get(it.A.line) + (it.l.label ? LABEL_PAD : 0);
      if (it.A.line + 1 < m.lines) want(it.A.line + 1, deep + 12);
      else tail = Math.max(tail, deep + 6);
    }
    for (const it of items) {
      const pad = it.l.label ? LABEL_PAD : 0;
      if (it.kind === 'under') continue;
      if (it.kind === 'arc') want(it.A.line, arcHeight(it.lv, it.xb - it.xa) + pad);
      else if (it.kind === 'down') want(it.B.line, CHANNEL + pad);     // 도착 줄 바로 위 줄 사이
      else want(it.B.line + 1, CHANNEL + pad);                         // 도착 줄 바로 아래 줄 사이
    }
    // 구 뜻 2층 이상이 있으면 그 아래 줄 위 공간에 그만큼 더함
    for (const [line, h] of ph.below) if (line + 1 < m.lines) need.set(line + 1, (need.get(line + 1) || 0) + h);
    return { items, need, ph, tail };
  };

  let m = measure();
  let { items, need, ph, tail } = build(m);

  // 3) 필요한 줄 사이만 넓히기 → 넓어지면 세로 위치만 다시 잼 (가로·줄바꿈은 그대로)
  if (!opt.fixLk) {
    const lastBelow = (ph.below.get(m.lines - 1) || 0) + tail; // 마지막 줄 아래는 문단 아래 여백으로
    hi.style.paddingBottom = lastBelow ? `${lastBelow}px` : '';
    if (setLineSpace(hi, need, m, opt.base ?? 13)) {
      m = measure();
      ({ items, ph } = build(m));
    }
  }

  // 4) 구 뜻 그리기
  if (phLayer) {
    const brs = phLayer.querySelector('svg');
    const ul = (opt.marks || []).filter((k) => k.kind === 'ul');
    const underlined = (idxs) => idxs.every((i) => ul.some((k) => k.a <= i && i <= k.b));
    for (const it of ph.placed) {
      const on = opt.phSel === it.p.id ? ' on' : '';
      it.segs.forEach((s, j) => {
        if (it.row === 1 && underlined(s.idxs)) return; // 밑줄이 묶음 표시를 대신함
        const y = ph.geo(s.line, it.row).br, l = s.l + 1, r = s.r - 1;
        const t1 = j === 0 ? -3 : 0, t2 = j === it.segs.length - 1 ? -3 : 0; // 줄이 바뀐 쪽 끝은 열어 둠
        el('path', { class: `ph-br${on}`, d: `M${l} ${y + t1}L${l} ${y}L${r} ${y}L${r} ${y + t2}` }, brs);
      });
      const lab = phLayer.querySelector(`.phg[data-id="${it.p.id}"]`);
      if (lab) Object.assign(lab.style, { left: `${it.cx}px`, top: `${ph.geo(it.segs[0].line, it.row).text}px`, visibility: 'visible' });
      if (it.row >= 2) for (let i = it.p.a; i <= it.p.b; i++) hi.querySelector(`.w[data-i="${i}"]`)?.classList.add('in-ph');
    }
  }
  if (!list.length) return;

  // 5) 화살표 그리기
  const svg = el('svg', { class: 'lk-layer', width: m.W, height: 1, 'aria-hidden': 'true' });
  hi.appendChild(svg);
  const labels = [];
  for (const it of items) {
    const { l, A, B } = it;
    const p0 = [it.xa, A.y], p3 = [it.xb, B.y];
    const dx = p3[0] - p0[0], s = Math.sign(dx) || 1;
    let c1, c2;
    if (it.kind === 'arc') {
      // 둥근 아치: 조절점을 안쪽으로 당겨서 양 끝이 비스듬히 오르내리게
      const k = Math.min(Math.max(Math.abs(dx) * 0.3, 6), 40);
      const top = Math.min(p0[1], p3[1]) - arcHeight(it.lv, dx) / 0.75;
      c1 = [p0[0] + s * k, top];
      c2 = [p3[0] - s * k, top];
    } else if (it.kind === 'under') {
      // 아래로 처진 곡선: 가운데(t=0.5)가 it.ub에 오도록 조절점 높이를 정함
      const k = Math.min(Math.max(Math.abs(dx) * 0.3, 6), 40);
      const yc = (it.ub - (p0[1] + p3[1]) / 8) / 0.75;
      c1 = [p0[0] + s * k, yc];
      c2 = [p3[0] - s * k, yc];
    } else {
      // 줄 넘기: 출발점에서 세로로 나와, 도착 단어 바로 앞 줄 사이(lane)를 지나, 세로로 내려앉음
      const dir = it.kind === 'down' ? 1 : -1;
      const lane = p3[1] - dir * Math.min(LANE, Math.abs(p3[1] - p0[1]) / 2);
      // 거의 수직으로 여러 줄을 넘으면 직선이 글자를 긋는 것처럼 보이므로 옆으로 살짝 휘게
      const bow = Math.abs(dx) < 36 && Math.abs(B.line - A.line) > 1 ? (p0[0] > m.W - 60 ? -26 : 26) : 0;
      c1 = [p0[0] + bow, lane];
      c2 = [p3[0] + bow, lane];
    }
    const P = [p0, c1, c2, p3];
    const d = `M${p0[0]} ${p0[1]}C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${p3[0]} ${p3[1]}`;

    const g = el('g', { class: `lk${l.pv ? ' pv' : ''}${l.style === 'dash' ? ' dash' : ''}${opt.selected === l.id ? ' on' : ''}${opt.fresh === l.id ? ' new' : ''}`, 'data-id': l.id }, svg);
    el('path', { class: 'lk-hit', d }, g);
    el('path', { class: 'lk-line', d, ...(opt.fresh === l.id ? { pathLength: 1 } : {}) }, g);
    for (const e of [A, B]) {
      if (!e.multi) continue;
      const t = e.side === 'top' ? 3 : -3; // 괄호 끝은 단어 쪽으로
      el('path', { class: 'lk-br', d: `M${e.xl + 1} ${e.y + t}L${e.xl + 1} ${e.y}L${e.xr - 1} ${e.y}L${e.xr - 1} ${e.y + t}` }, g);
    }
    // 화살촉은 끝부분 실제 곡선 방향
    const headAtB = () => el('path', { class: 'lk-head', d: headPath(p3, backPoint(P, true)) }, g);
    const headAtA = () => el('path', { class: 'lk-head', d: headPath(p0, backPoint(P, false)) }, g);
    if (l.dir === 'fwd') headAtB();
    else if (l.dir === 'back') headAtA();
    else if (l.dir === 'both') { headAtA(); headAtB(); }

    if (l.label) {
      // 아치는 꼭대기. 줄 넘기는 곡선 위: 바로 다음 줄이면 출발·도착 높이 가운데, 여러 줄이면 도착 앞 줄 사이(lane) 높이
      const q = it.kind === 'arc' || it.kind === 'under' ? bez(P, 0.5) : atY(P, Math.abs(B.line - A.line) <= 1 ? (p0[1] + p3[1]) / 2 : c1[1]);
      labels.push({ g, text: l.label, x: q[0], y: q[1] });
    }
  }
  for (const L of labels) {
    const bg = el('rect', { class: 'lk-lbg', rx: 4, ry: 4 }, L.g);
    const t = el('text', { class: 'lk-lt', x: L.x, y: L.y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, L.g);
    t.textContent = L.text;
    const b = t.getBBox();
    Object.entries({ x: b.x - 5, y: b.y - 1, width: b.width + 10, height: b.height + 2 }).forEach(([k, v]) => bg.setAttribute(k, v));
  }
}

/**
 * 줄별 위 여백. 단어(.w, inline-block)의 margin-top이 줄 상자 위쪽을 넘어서는 만큼만 그 줄이 위로 커진다.
 * 넘어서기 전까지의 여유 D = (문단 line-height − 단어 line-height) / 2 이므로 margin = D + 늘릴 만큼.
 * 바뀐 게 있으면 true.
 */
function setLineSpace(hi, need, m, base) {
  const ws = [...hi.querySelectorAll('.w[data-i]')];
  let D = 0;
  if (ws.length && m) D = (parseFloat(getComputedStyle(hi).lineHeight) - parseFloat(getComputedStyle(ws[0]).lineHeight)) / 2;
  let changed = false;
  for (const w of ws) {
    const line = m?.words.get(Number(w.dataset.i))?.line;
    const extra = line == null ? 0 : Math.max(0, Math.ceil((need.get(line) || 0) + 2 - base));
    const v = extra ? `${(D + extra).toFixed(1)}px` : '';
    if (w.style.marginTop !== v) { w.style.marginTop = v; changed = true; }
  }
  return changed;
}

/** 화살표 양 끝 단어 idx 모음 (마우스 올렸을 때 강조용) */
export const linkWords = (l) => [...l.a, ...l.b];
