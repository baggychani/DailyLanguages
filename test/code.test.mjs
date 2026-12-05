// 표시 코드(dhcode)와 공용 함수(shared) 테스트 — 서버 없이 돌아감
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCode, parseCode, planApply } from '../public/dhcode.js';
import { tokenize, wordsOf, parsePaste, noteToHTML, noteToPlain, lastOpenStr, remapNoteChips, parseDateInput, DATE_CHARS } from '../public/shared.js';

const HI = 'उलटे, करने को इतने सारे काम हैं कि किसी एक काम पर भी ध्यान लगाना मुश्किल है।';
const full = () => ({
  id: 99, hi: HI, ko: '',
  words: [{ idx: 0, gender: 'm', gloss: '오히려', lemma: 'उलटा', note: '메모', tags: '부사,강조' }, { idx: 16, gloss: '이다', novocab: 1 }],
  phrases: [{ id: 1, a: 9, b: 12, gloss: '어느 한 일에', note: '- 글머리 **굵게**', tags: '후치사구' }, { id: 2, a: 1, b: 2, gloss: '하기에', vocab: true }],
  marks: [
    { kind: 'clause', color: '', a: 8, b: 14 }, { kind: 'circle', color: '', a: 2, b: 3 }, { kind: 'strike', color: '', a: 5, b: 5 },
    { kind: 'hl', color: 'g', a: 4, b: 6 }, { kind: 'ul', color: '', a: 0, b: 0 },
  ],
  links: [
    { a: [13], b: [9, 10, 11, 12], dir: 'fwd', label: '초점', aPh: false, bPh: true, style: 'dash' },
    { a: [9, 10, 11, 12], b: [15], dir: 'both', label: '', aPh: true, bPh: false, style: '' },
    { a: [0], b: [1], dir: 'none', label: '', aPh: false, bPh: false, style: '' },
  ],
  breaks: [{ after: 7, level: 1 }],
  note: '- 첫 줄 **굵게** *기울임* __밑줄__ ==형광==\n\\- 그대로 \\-> 그대로 \\cf. 그대로\nex. [[ध्यान|99:14]] -> 집중',
});

test('표시 코드: 모든 표시가 코드로 갔다가 그대로 돌아옴', () => {
  const s = full();
  const code = toCode([s], null, { full: true });
  const { blocks, errors } = parseCode(code, [s]);
  assert.deepEqual(errors, []);
  const [plan] = planApply([s], blocks);
  assert.equal(plan.changed, false, JSON.stringify(plan.parts));
  assert.equal(blocks[0].memo, s.note);
  assert.match(code, /to=phrase style=dash label="초점"/);
  assert.match(code, /from=phrase/);
  assert.match(code, /word उलटे g=m gloss="오히려" lemma="उलटा"/);
  assert.match(code, /word है gloss="이다" vocab=no/);
  assert.match(code, /phrase "करने को" gloss="하기에" vocab=yes/);
  assert.doesNotMatch(code, /gloss="어느 한 일에".*vocab/); // 구 기본은 단어장 밖 → 안 씀
  assert.match(code, /phrase "एक काम पर भी" gloss="어느 한 일에" tag="후치사구"/);
});

test('표시 코드: 틀린 줄은 줄 번호와 함께 알려 줌', () => {
  const s = full();
  const bad = (line) => parseCode(`sentence 1\n${line}`, [s]).errors[0];
  assert.equal(bad('link उलटे -> करने to=phrase').line, 2); // 한 단어에 to=phrase
  assert.ok(bad('link उलटे -> करने style=wavy'));
  assert.ok(bad('clause "उलटे को"'));               // 이어지지 않은 절
  assert.ok(bad('phrase "उलटे करने"'));              // 뜻·태그·메모 없음
  assert.ok(bad('cut "उलटे // करने"'));              // 빗금 두 개
  assert.ok(bad('word 없는단어 gloss="x"'));
});

test('표시 코드: 바꾼 것만 바뀜으로 잡힘', () => {
  const s = full();
  const code = toCode([s], null, { full: true }).replace('gloss="오히려"', 'gloss="반대로"');
  const [plan] = planApply([s], parseCode(code, [s]).blocks);
  assert.equal(plan.changed, true);
  assert.deepEqual(plan.parts.map((p) => p.name), ['단어']);
});

test('토큰: 구두점은 단어에서 떨어지고 단어 번호는 이어짐', () => {
  const t = tokenize('उलटे, करने।');
  assert.deepEqual(t.filter((x) => x.type === 'word').map((x) => [x.idx, x.text]), [[0, 'उलटे'], [1, 'करने']]);
  assert.equal(wordsOf(HI).length, 17);
});

test('붙여넣기: 탭 줄과 한국어/힌디어 번갈아 쓴 줄 모두', () => {
  assert.deepEqual(parsePaste('안녕\tनमस्ते'), [{ ko: '안녕', hi: 'नमस्ते' }]);
  assert.deepEqual(parsePaste('안녕\nनमस्ते\n고마워\nधन्यवाद'), [{ ko: '안녕', hi: 'नमस्ते' }, { ko: '고마워', hi: 'धन्यवाद' }]);
});

test('메모 표시: 자동 서식·글씨 서식·escape·HTML 막기', () => {
  const h = noteToHTML('- a **b** cf. x -> y\n\\- c \\-> d <script>');
  assert.match(h, /^<span class="li"><span class="bul"/);
  assert.match(h, /<b>b<\/b>/);
  assert.match(h, /class="cfx"/);
  assert.match(h, /class="arr"/);
  assert.match(h, /- c -&gt; d &lt;script&gt;/);
  assert.ok(!h.includes('<script>'));
  assert.equal(noteToPlain('- a ==b== 2*3*4'), '• a b 2*3*4');
});

test('메모 칩: 단어 위치가 바뀌면 따라가고, 없어지면 글자로', () => {
  const n = 'x [[गया|5:2]] y [[था|5:3]] z [[और|6:1]]';
  assert.equal(remapNoteChips(n, 5, new Map([[2, 4]])), 'x [[गया|5:4]] y था z [[और|6:1]]');
});

test('밤 9시부터 다음 날까지 열림', () => {
  assert.equal(lastOpenStr(new Date(2026, 10, 29, 20, 59)), '2026-11-29');
  assert.equal(lastOpenStr(new Date(2026, 10, 29, 21, 0)), '2026-11-30');
  assert.equal(lastOpenStr(new Date(2026, 11, 31, 23, 0)), '2027-01-01');
});

test('날짜 타이핑: 여러 형식 · 연도·달을 안 쓰면 지나간 가장 가까운 날', () => {
  const now = new Date(2026, 11, 5, 14, 0); // 2026-12-05 오후
  const p = (s) => parseDateInput(s, now);
  for (const s of ['2026-12-03', '2026.12.3', '26.12.3', '2026 . 12 . 3', '20261203', '261203', '12.3', '12/3', '12-03', '12 . 3', '1203', '3', '03', ' 12.3. ']) assert.equal(p(s), '2026-12-03', s);
  assert.equal(p('12.25'), '2025-12-25'); // 올해는 아직 안 옴 → 작년
  assert.equal(p('31'), '2026-10-31'); // 12월 31일은 미래, 11월 31일은 없음
  assert.equal(p('2026-12-25'), '2026-12-25'); // 연도를 쓰면 그대로 (여는 쪽이 미래를 막음)
  // 한국어(오늘·어제·12월 3일)는 받지 않음 — 칸에서 숫자·. / - 말고는 지움
  for (const s of ['', '2.30', '13.1', '123', 'abc', '2026', '오늘', '어제', '12월 3일', '3일']) assert.equal(p(s), null, s);
  assert.equal('12월 3일어제'.replace(DATE_CHARS, ''), '12 3');
  // 밤 9시부터는 내일까지 열림 → 연도 없는 6일은 올해
  assert.equal(parseDateInput('12.6', new Date(2026, 11, 5, 21, 30)), '2026-12-06');
  assert.equal(parseDateInput('1.2', new Date(2027, 0, 1, 10)), '2026-01-02');
});

test('표시 코드: 단어 안에 -- -> <- .. 이 있어도 왕복되고, 메모 속 글자 그대로 {…}는 칩이 안 됨', () => {
  const s = { id: 7, hi: 'a--b x->y c<-d e..f चाय', ko: '', words: [{ idx: 0, gloss: '가' }, { idx: 1, gloss: '나' }], phrases: [], marks: [{ kind: 'hl', color: 'y', a: 2, b: 3 }], links: [{ a: [0], b: [2], dir: 'fwd', label: '', aPh: false, bPh: false, style: '' }], breaks: [], note: '글자 {चाय} 그대로 \{चाय}' };
  const code = toCode([s], null, { full: true });
  const { blocks, errors } = parseCode(code, [s]);
  assert.deepEqual(errors, []);
  assert.equal(blocks[0].memo, s.note);
  assert.equal(planApply([s], blocks)[0].changed, false);
});

test('stressIndex: 스페인어 강세 모음 위치', async () => {
  const { stressIndex } = await import('../public/stress.js');
  // 단어 → 강세 모음 글자 (표시 안 하면 null)
  const cases = {
    casa: 'a', comer: 'e', ciudad: 'a', tengo: 'e', mañana: 'a', hablan: 'a', examen: 'a', gusta: 'u', mucho: 'u',
    desayuno: 'u', reloj: 'o', cuidado: 'a', agua: 'a', aeropuerto: 'e', estoy: 'o', queso: 'e', guerra: 'e', 'Hablan,': 'a',
    Me: null, té: null, café: null, lingüística: null, hoy: null, muy: null, rey: null,
  };
  for (const [w, want] of Object.entries(cases)) {
    const i = stressIndex(w);
    assert.equal(i < 0 ? null : w[i], want, w);
  }
  assert.equal(stressIndex('aeropuerto'), 6); // puer의 e
});

test('표시 코드: 오류 메시지에 그 줄 원문이 붙고 40자에서 잘림', () => {
  const s = full();
  const e1 = parseCode('sentence 1\n  word 없는단어 gloss="x"  ', [s]).errors[0];
  assert.match(e1.msg, /"없는단어": 1번 문장에 없어요/);
  assert.ok(e1.msg.endsWith('← word 없는단어 gloss="x"'));
  const long = 'word ' + 'ग'.repeat(60) + ' gloss="x"';
  const e2 = parseCode(`sentence 1\n${long}`, [s]).errors[0];
  assert.ok(e2.msg.endsWith('← ' + long.slice(0, 40) + '…'));
});

test('표시 코드: 여러 줄 메모 뒤의 오류 줄 번호가 맞음', () => {
  const s = full();
  const code = 'sentence 1\nmemo """\n첫 줄\n둘째 줄\n"""\nword 없는단어 gloss="x"';
  const r = parseCode(code, [s]);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].line, 6);
  const r2 = parseCode('sentence 1\nmemo """\n아직 안 닫힘\n', [s]);
  assert.equal(r2.errors[0].line, 2);
});

test('표시 코드: 형태소 나누기(parts) 읽기·쓰기·왕복·지우기', () => {
  const s = { id: 7, hi: 'எனக்கு தேநீர் பிடிக்கும்', ko: '', words: [{ idx: 2, gloss: '좋아하다', parts: 'பிடி=좋아하다|க்க|உம்=미래·습관' }], phrases: [], marks: [], links: [] };
  const code = toCode([s]);
  assert.match(code, /word பிடிக்கும் gloss="좋아하다" parts="பிடி=좋아하다 \| க்க \| உம்=미래·습관"/);
  const { blocks, errors } = parseCode(code, [s]);
  assert.deepEqual(errors, []);
  assert.equal(blocks[0].words[0].parts, s.words[0].parts); // 왕복
  assert.equal(planApply([s], blocks)[0].changed, false);
  // 한국어 별칭 · 조각 앞뒤 공백 · 빈 조각
  const k = parseCode('sentence 1\nword தேநீர் 형태소="  தேநீர் = 차 | | "', [s]);
  assert.deepEqual(k.errors, []);
  assert.equal(k.blocks[0].words.find((w) => w.idx === 1).parts, 'தேநீர்=차');
  // parts="" 는 지우기
  const del = parseCode('sentence 1\nword பிடிக்கும் gloss="좋아하다" parts=""', [s]);
  assert.deepEqual(del.errors, []);
  assert.equal(del.blocks[0].words[0].parts, '');
  assert.deepEqual(planApply([s], del.blocks)[0].parts.map((p) => p.name), ['단어']);
  assert.doesNotMatch(toCode([{ ...s, words: [{ idx: 2, gloss: '좋아하다', parts: '' }] }]), /parts=/);
  // 최대 12조각
  const many = parseCode(`sentence 1\nword தேநீர் parts="${Array.from({ length: 15 }, (_, i) => `a${i}`).join(' | ')}"`, [s]);
  assert.equal(many.blocks[0].words[0].parts.split('|').length, 12);
});
