// 언어 설정: 언어마다 다른 것은 전부 여기에. 서버와 화면이 함께 씀 (DOM 없음)
// 프로그램 이름은 APP_NAME. 어느 언어도 기본이 아님 (처음 켜면 고름, 그다음은 시작 언어 설정)
// 기록은 언어마다 다른 파일(db)이라 서로 섞이지 않음
// 화면에는 사용자가 추가한 언어만 (서버 config의 langs). app(DailyHindi 등)은 파일 이름용이라 화면 제목으로 쓰지 않음
//
// 새 언어를 넣으려면: 아래에 항목 하나 추가 (예문 ex는 표시 코드 설명·사용법·AI 요청문에 쓰임, tts는 읽어 주기 소리)
// 글꼴은 app.css·print.css의 html[data-lang="…"] { --hi } 에서, 국기는 public/flags (3:2, 비율이 다르면 flagBg로 위아래를 채움)

export const LANGS = {
  hi: {
    id: 'hi',
    app: 'DailyHindi', appIt: 'Hindi',   // 사이드바: Daily<i>Hindi</i>
    name: '힌디어',
    native: 'हिन्दी',                     // 그 언어로 쓴 이름 (언어 고르기 줄)
    glyph: 'अ',                          // 아이콘 글자
    color: { text: '#e2711d', dark: '#f39a4b', glyph: '#ff9f43' }, // 인도 국기 사프란: 이름(Hindi)·아이콘 글자 색
    flag: '/flags/india.webp', // 국기 그림 (public/flags)
    html: 'hi',                          // <… lang="hi">
    locale: 'hi',                        // 가나다 정렬 기준
    alpha: 'अ→ह',                        // 단어장 정렬 이름
    db: 'hindi.db',                      // 기록 파일 이름 (예전부터 이 이름)
    rom: true,                           // 로마자 발음 줄
    post: ['ने', 'को', 'से', 'में', 'तक'], // 따로 떨어진 후치사만. पर(그러나)·की(했다)는 동음이의어라 뺌
    fold: false,                        // 단어장에서 대소문자 같은 단어로 볼지 (라틴 문자)
    gender: true,                        // 명사 성별(m/f) 표시를 쓰는지
    tagHint: '사격, 여격, 과거분사 등',
    tts: { locale: 'hi-IN', voices: { f: 'hi-IN-SwaraNeural', m: 'hi-IN-MadhurNeural' }, google: 'hi', sample: 'नमस्ते, आज मौसम बहुत अच्छा है।' }, // 소리: Azure 지역 코드·기본 음성(여성 f·남성 m), Google 언어 코드, 미리 듣기 문장
    ex: {
      sent: 'मुझे सुबह की चाय बहुत पसंद है', ko: '나는 아침 차를 아주 좋아한다',
      word: 'चाय', g: 'f', gloss: '차', note: 'चाय पीना 차를 마시다',
      phrase: 'पसंद है', phraseGloss: '좋아하다', span: 'सुबह की चाय', one: 'बहुत',
      from: 'मुझे', to: 'पसंद', rangeA: 'पसंद', rangeB: 'है', cut: 'मुझे सुबह की चाय / बहुत पसंद है',
      lemmaWord: 'गया', lemmaGloss: '갔다', lemma: 'जाना', tagWord: 'मुझे', tagGloss: '나에게', tag: '여격',
      rom: 'chaay', far: 'अगर … तो', chips: '{मुझे + पसंद है}', chipNote: "'나에게 마음에 들다' 구조",
    },
  },
  es: {
    id: 'es',
    app: 'DailySpanish', appIt: 'Spanish',
    name: '스페인어',
    native: 'Español',
    glyph: 'Ñ',
    color: { text: '#c8102e', dark: '#ff6b74', glyph: '#f6c000' }, // 스페인 국기 빨강·노랑
    flag: '/flags/spain.webp',
    html: 'es',
    locale: 'es',
    alpha: 'A→Z',
    db: 'spanish.db',
    rom: false,                          // 소리 나는 대로 읽어서 로마자 줄이 필요 없음
    stress: true,                        // 강세 모음 아래 점 (강세 부호 없는 단어)
    fold: true,                         // Me / me 를 같은 단어로
    gender: true,
    parts: true,                         // 형태소 나누기 (dámelo = da + me + lo)
    tagHint: '시제, 인칭, 재귀 등',
    tts: { locale: 'es-ES', voices: { f: 'es-ES-ElviraNeural', m: 'es-ES-AlvaroNeural' }, google: 'es', sample: 'Hola, hoy hace muy buen tiempo.',
      variants: { 'es-ES': '스페인', 'es-MX': '멕시코', 'es-US': '미국', 'es-AR': '아르헨티나', 'es-CO': '콜롬비아' } }, // Azure 음성 고르기에 같이 보여 줄 지역 (목록에서 지역별로 묶음)
    ex: {
      sent: 'Me gusta mucho el té de la mañana', ko: '나는 아침 차를 아주 좋아한다',
      word: 'té', g: 'm', gloss: '차', note: 'tomar té 차를 마시다',
      phrase: 'me gusta', phraseGloss: '좋아하다', span: 'el té de la mañana', one: 'mucho',
      from: 'té', to: 'gusta', rangeA: 'el', rangeB: 'mañana', cut: 'Me gusta mucho / el té de la mañana',
      lemmaWord: 'fui', lemmaGloss: '갔다', lemma: 'ir', tagWord: 'gusta', tagGloss: '마음에 들다', tag: '3인칭',
      partsWord: 'gusta', parts: 'gust=마음에 들다|a=현재 3인칭 단수', // 형태소 나누기 예 (형태=뜻|형태)
      rom: '', far: 'si … entonces', chips: '{Me + gusta}', chipNote: "'나에게 마음에 들다' 구조 (gustar)",
    },
  },
  si: {
    id: 'si',
    app: 'DailySinhala', appIt: 'Sinhala',
    name: '싱할라어',
    native: 'සිංහල',
    glyph: 'අ',
    color: { text: '#8d153a', dark: '#e8698a', glyph: '#ffbe29' }, // 스리랑카 국기 적갈색·금색
    flag: '/flags/srilanka.webp', flagBg: '#ffbe29', // 2:1 국기 → 위아래를 국기 테두리 금색으로
    html: 'si',
    locale: 'si',
    alpha: 'අ→ෆ',
    db: 'sinhala.db',
    rom: false,                          // 로마자 줄은 아직 (싱할라 문자 로마자 변환기가 없음)
    fold: false,
    gender: false,                       // 남성·여성 명사 구분이 없음 (생물·무생물만)
    tagHint: '여격, 시제, 존대 등',
    tts: { locale: 'si-LK', voices: { f: 'si-LK-ThiliniNeural', m: 'si-LK-SameeraNeural' }, google: 'si', sample: 'ආයුබෝවන්, අද කාලගුණය ඉතා හොඳයි.' },
    ex: {
      sent: 'මම උදේට තේ බොන්න හරිම කැමතියි', ko: '나는 아침 차를 아주 좋아한다',
      word: 'තේ', g: '', gloss: '차', note: 'තේ කොළ 찻잎',
      phrase: 'තේ බොන්න', phraseGloss: '차 마시기', span: 'හරිම කැමතියි', one: 'උදේට',
      from: 'මම', to: 'කැමතියි', rangeA: 'තේ', rangeB: 'බොන්න', cut: 'මම උදේට / තේ බොන්න / හරිම කැමතියි',
      lemmaWord: 'ගියා', lemmaGloss: '갔다', lemma: 'යනවා', tagWord: 'උදේට', tagGloss: '아침에', tag: '여격',
      rom: '', far: 'එක්කෝ … නැත්නම්', chips: '{බොන්න + කැමතියි}', chipNote: "'~하는 걸 좋아하다' 구조 (부정사 + කැමති)",
    },
  },
  ta: {
    id: 'ta',
    app: 'DailyTamil', appIt: 'Tamil',
    name: '타밀어',
    native: 'தமிழ்',
    glyph: 'த',
    color: { text: '#1d7a3a', dark: '#5fc982', glyph: '#f2b705' }, // 타밀나두 문장 초록·금색
    flag: '/flags/tamilnadu.png',
    html: 'ta',
    locale: 'ta',
    alpha: 'அ→ன',
    db: 'tamil.db',
    rom: true,                           // 로마자 발음 줄 (타밀 문자 → 로마자, public/roman.js)
    fold: false,
    gender: false,                       // 명사에 남성·여성 문법 성이 없음 (사람·사물 구분은 동사 어미로)
    parts: true,                         // 형태소 나누기 (교착어: போகிறேன் = போ + கிற + ஏன்)
    tagHint: '여격, 시제, 인칭 등',
    tts: { locale: 'ta-IN', voices: { f: 'ta-IN-PallaviNeural', m: 'ta-IN-ValluvarNeural' }, google: 'ta', sample: 'வணக்கம், இன்று வானிலை மிகவும் நன்றாக இருக்கிறது.' },
    ex: {
      sent: 'எனக்கு காலையில் தேநீர் குடிப்பது மிகவும் பிடிக்கும்', ko: '나는 아침 차를 아주 좋아한다',
      word: 'தேநீர்', g: '', gloss: '차', note: 'தேநீர் கடை 찻집',
      phrase: 'தேநீர் குடிப்பது', phraseGloss: '차 마시기', span: 'மிகவும் பிடிக்கும்', one: 'காலையில்',
      from: 'எனக்கு', to: 'பிடிக்கும்', rangeA: 'தேநீர்', rangeB: 'குடிப்பது', cut: 'எனக்கு காலையில் / தேநீர் குடிப்பது / மிகவும் பிடிக்கும்',
      lemmaWord: 'போனேன்', lemmaGloss: '갔다', lemma: 'போ', tagWord: 'எனக்கு', tagGloss: '나에게', tag: '여격',
      partsWord: 'பிடிக்கும்', parts: 'பிடி=좋아하다|க்க|உம்=미래·습관', // 형태소 나누기 예 (형태=뜻|형태)
      rom: 'teeniir', far: 'ஒன்று … அல்லது', chips: '{எனக்கு + பிடிக்கும்}', chipNote: "'나에게 마음에 들다' 구조",
    },
  },
};
export const LANG_IDS = Object.keys(LANGS);
export const APP_NAME = 'DailyLanguages';
/** 언어 설정. 모르는 id면 null (호출하는 쪽이 정해야 함) */
export const langOf = (id) => LANGS[id] || null;

/** 언어 색 CSS 변수 (style 속성에 넣음) */
export const langVars = (L) => `--lc:${L.color.text};--lcd:${L.color.dark};--lg:${L.color.glyph}`;

/** 단어장에서 같은 단어로 볼 때 쓰는 열쇠 (라틴 문자 언어는 소문자로) */
// 악센트가 분리형(e + ◌́)으로 붙여 넣어져도 같은 단어가 되게 NFC로 맞춤 (힌디어 등은 건드리지 않음)
export const foldKey = (L, s) => (L.fold ? String(s).normalize('NFC').toLocaleLowerCase(L.locale) : String(s));
