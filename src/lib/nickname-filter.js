/**
 * Локален, офлайн филтър за прякори.
 *
 * Блокира груби, сексуални, обидни и заплашителни думи на български и английски,
 * включително често срещани заобикаляния с цифри, точки, тирета и повторени букви.
 * Не използва външна услуга и не изпраща прякора извън сървъра.
 */

const CYRILLIC_LOOKALIKES = new Map(
  Object.entries({
    а: 'a',
    в: 'b',
    е: 'e',
    к: 'k',
    м: 'm',
    н: 'h',
    о: 'o',
    р: 'p',
    с: 'c',
    т: 't',
    у: 'y',
    х: 'x',
    і: 'i',
    ј: 'j',
    ѕ: 's',
    ԁ: 'd',
    ӏ: 'l',
    ɡ: 'g'
  })
);

const LEET = new Map(
  Object.entries({
    0: 'o',
    1: 'i',
    2: 'z',
    3: 'e',
    4: 'a',
    5: 's',
    6: 'g',
    7: 't',
    8: 'b',
    9: 'g',
    '@': 'a',
    $: 's',
    '!': 'i',
    '|': 'i'
  })
);

// Цели думи на български. Проверяват се за точно съвпадение на токен.
const BG_EXACT = new Set([
  'кур',
  'хуй',
  'хуи',
  'путка',
  'путко',
  'секс',
  'порно',
  'проститутка',
  'проститут',
  'гъз',
  'гъза',
  'копеле',
  'копеленце',
  'идиот',
  'идиотка',
  'идиоти',
  'дебил',
  'дебилка',
  'дебили',
  'тъпак',
  'тъпачка',
  'тъпаци',
  'глупак',
  'глупачка',
  'глупаци',
  'малоумник',
  'малоумница',
  'педал',
  'педалче',
  'педераст',
  'педофил',
  'педофилка',
  'изнасилвач',
  'убиец',
  'убийца',
  'нацист',
  'нацистка',
  'хитлер',
  'химлер',
  'сталин',
  'терорист',
  'терористка',
  'смърт',
  'самоубийство',
  'бомба',
  'оръжие',
  'циганин',
  'циганка',
  'цигани',
  '1488'
]);

// Корени на български; проверяват се в началото на токен или на слепения прякор.
const BG_PREFIX = [
  'еба',
  'еби',
  'ебе',
  'ебо',
  'наеб',
  'заеб',
  'отъеб',
  'разеб',
  'секс',
  'порно',
  'проститут',
  'путк',
  'курв',
  'говн',
  'лайно',
  'шибан',
  'шиба',
  'мамк',
  'гъз',
  'копел',
  'идиот',
  'дебил',
  'тъпак',
  'глупак',
  'малоум',
  'педал',
  'педерас',
  'педофил',
  'изнасил',
  'насил',
  'убий',
  'убива',
  'умри',
  'самоуби',
  'терорист',
  'нацист',
  'хитлер',
  'химлер',
  'смърт',
  'циган',
  'бомб',
  'оръжи'
];

// Цели английски думи. „ass“, „dick“ и „cock“ се проверяват само като отделни думи,
// за да не блокират нормални имена като Cassandra, Dickson или Hitchcock.
const EN_EXACT = new Set([
  'ass',
  'dick',
  'cock',
  'pussy',
  'slut',
  'whore',
  'cunt',
  'shit',
  'fuck',
  'bitch',
  'bastard',
  'nigger',
  'nigga',
  'faggot',
  'retard',
  'tranny',
  'kike',
  'spic',
  'chink',
  'wetback',
  'porn',
  'hentai',
  'nude',
  'nudes',
  'sex',
  'sexy',
  'prostitute',
  'stripper',
  'penis',
  'vagina',
  'rape',
  'rapist',
  'killer',
  'killing',
  'suicide',
  'nazi',
  'hitler',
  'terrorist',
  'bomb',
  'murder',
  'pedo',
  'pedophile',
  'molester',
  '1488'
]);

const EN_PREFIX = [
  'fuck',
  'shit',
  'bitch',
  'cunt',
  'whore',
  'slut',
  'nigg',
  'faggot',
  'asshole',
  'bastard',
  'motherfuck',
  'dickhead',
  'cockhead',
  'pussy',
  'retard',
  'porn',
  'hentai',
  'pedo',
  'rape',
  'rapist',
  'killer',
  'nazi',
  'hitler',
  'terror',
  'suicide',
  'murder',
  'molester'
];

// Български, изписани с латиница (шльокавица).
const BG_LATIN_EXACT = new Set([
  'kur',
  'kurec',
  'kure',
  'putka',
  'putko',
  'govno',
  'laino',
  'gez',
  'gz',
  'kopel',
  'idiot',
  'debil',
  'tapak',
  'glupak',
  'maloumnik',
  'pedal',
  'pederast',
  'pedofil',
  'iznasilvach',
  'ubiec',
  'nacist',
  'hitler',
  'terorist',
  'smurt',
  'samoubiistvo',
  'ciganin',
  'cigan',
  'bomba'
]);

const BG_LATIN_PREFIX = [
  'kurv',
  'putk',
  'govn',
  'shiban',
  'shiba',
  'mamk',
  'eba',
  'ebi',
  'ebasi',
  'naeb',
  'zaeb',
  'idiot',
  'debil',
  'tapak',
  'glupak',
  'maloum',
  'pedal',
  'pederas',
  'pedofil',
  'iznasil',
  'nasil',
  'ubii',
  'ubiva',
  'umri',
  'samoubii',
  'terorist',
  'nacist',
  'hitler',
  'smurt',
  'cigan',
  'bomb'
];

const BG_PHRASES = ['мамкати', 'майкати', 'ебисе', 'датиеба', 'датееба', 'щеубия'];
const EN_PHRASES = [
  'fuckyou',
  'fuckoff',
  'motherfucker',
  'sonofabitch',
  'killyourself',
  'dumbass',
  'jackass',
  'pieceofshit',
  'siegheil'
];

function applyLeet(text) {
  return [...text].map((char) => LEET.get(char) || char).join('');
}

function asciiFold(text) {
  return [...text].map((char) => CYRILLIC_LOOKALIKES.get(char) || char).join('');
}

function collapseRepeats(text) {
  return text.replace(/(.)\1+/gu, '$1');
}

function tokensOf(nickname) {
  const lower = nickname.normalize('NFKC').toLocaleLowerCase('bg-BG');
  return lower.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function startsWithAny(value, prefixes) {
  return prefixes.some((prefix) => value.startsWith(prefix));
}

/**
 * Връща true, ако прякорът съдържа забранена дума/фраза.
 * Не връща самата дума, за да не се подсказва на потребителя как да заобиколи филтъра.
 */
export function isNicknameInappropriate(nickname) {
  if (typeof nickname !== 'string' || nickname.length === 0) return false;
  const tokens = tokensOf(nickname);
  if (tokens.length === 0) return false;
  if (tokens.some((token) => token === '1488')) return true;

  const bgVariants = tokens.map((token) => {
    const leeted = applyLeet(token);
    return [leeted, collapseRepeats(leeted)];
  });
  const latinVariants = tokens.map((token) => {
    const folded = asciiFold(applyLeet(token));
    return [folded, collapseRepeats(folded)];
  });

  for (const variants of bgVariants) {
    for (const value of variants) {
      if (BG_EXACT.has(value) || startsWithAny(value, BG_PREFIX)) return true;
    }
  }

  for (const variants of latinVariants) {
    for (const value of variants) {
      if (EN_EXACT.has(value) || startsWithAny(value, EN_PREFIX)) return true;
      if (BG_LATIN_EXACT.has(value) || startsWithAny(value, BG_LATIN_PREFIX)) return true;
    }
  }

  const compactBg = bgVariants.map((variants) => variants[0]).join('');
  const compactLatin = latinVariants.map((variants) => variants[0]).join('');

  if (
    BG_EXACT.has(compactBg) ||
    EN_EXACT.has(compactLatin) ||
    BG_PHRASES.some((phrase) => compactBg.includes(phrase)) ||
    EN_PHRASES.some((phrase) => compactLatin.includes(phrase)) ||
    startsWithAny(compactBg, ['еба', 'еби', 'путк', 'курв', 'говн', 'шибан', 'мамк', 'циган']) ||
    startsWithAny(compactLatin, ['fuck', 'shit', 'bitch', 'cunt', 'whore', 'slut', 'nigg', 'faggot', 'asshole'])
  ) {
    return true;
  }

  return false;
}
