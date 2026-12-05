// 스페인어 강세 모음 찾기 (DOM 없음, 서버는 불러오지 않음).
// stressIndex(word): 강세 모음의 글자 위치(NFC 기준). 표시할 필요가 없으면 -1.
//  - 철자에 강세 부호(á é í ó ú)가 이미 있으면 -1, 한 음절이면 -1
//  - 모음·n·s로 끝나면 끝에서 두 번째 음절, 아니면 마지막 음절 (끝의 y는 자음 취급)
const STRONG = 'aeo';
const VOWELS = 'aeiouü';

export function stressIndex(word) {
  const w = String(word ?? '').normalize('NFC');
  const c = w.toLowerCase();
  if (/[áéíóú]/.test(c)) return -1;
  const letters = [];
  for (let i = 0; i < c.length; i++) if (/\p{L}/u.test(c[i])) letters.push(i);
  if (!letters.length) return -1;
  const last = letters[letters.length - 1];
  const isV = (i) => {
    const ch = c[i];
    if (ch === 'y') return i === last && i > letters[0]; // 끝의 y = 모음 i (hoy, muy, rey)
    if (!VOWELS.includes(ch)) return false;
    if (ch === 'u') {
      if (c[i - 1] === 'q') return false;                         // qu-
      if (c[i - 1] === 'g' && 'ei'.includes(c[i + 1] ?? '-')) return false; // gue·gui
    }
    return true;
  };
  // 핵(음절)마다 모음 위치 모으기: 강모음끼리는 갈라짐, 약모음이 낀 이중·삼중모음은 한 음절
  const nuclei = [];
  let prev = -2;
  for (const i of letters) {
    if (!isV(i)) continue;
    const cur = nuclei[nuclei.length - 1];
    const prevCh = c[prev] === 'y' ? 'i' : c[prev];
    const ch = c[i] === 'y' ? 'i' : c[i];
    if (cur && prev === i - 1 && !(STRONG.includes(prevCh) && STRONG.includes(ch))) cur.push(i);
    else nuclei.push([i]);
    prev = i;
  }
  if (nuclei.length < 2) return -1;
  const endCh = c[last];
  const open = VOWELS.includes(endCh) || endCh === 'n' || endCh === 's';
  const nucleus = nuclei[open ? nuclei.length - 2 : nuclei.length - 1];
  const strong = nucleus.find((i) => STRONG.includes(c[i]));
  return strong ?? nucleus[nucleus.length - 1];
}
