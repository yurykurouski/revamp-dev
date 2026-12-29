/**
 * Deterministic rules for what counts as a phone and as opening hours (REV-313). The page only collects
 * candidate texts; these pure functions decide. When unsure, the field stays empty.
 */

/**
 * The whole run of digits and separators: an over-long one is rejected, never cut back to a shorter piece.
 * A line break ends a candidate, so callers must not collapse line breaks.
 */
const PHONE_CANDIDATE = /(?<![\p{L}\d])(?:\+|00)?\(?\d(?:[ \u00a0.()\-–/]{0,3}\d){6,}/gu;
const MAX_DIGITS = 15;

/** Digits, country code included, of the numbering plans with one length (REV-313) */
const PLAN_LENGTHS: ReadonlyArray<readonly [code: string, digits: number]> = [
  ['370', 11],
  ['371', 11],
  ['375', 12],
  ['380', 12],
  ['48', 11],
  ['7', 11],
];

/** A spaced slash or dash between two whole numbers separates them; inside one number it stays */
const NUMBER_SEPARATOR =
  /(?<=(?:\d[ \u00a0.()-]{0,3}){6}\d)[ \u00a0][/\-–][ \u00a0](?=\+?\(?(?:\d[ \u00a0.()-]{0,3}){6}\d)/g;

/** Labels of company, tax and bank numbers */
const NOT_A_PHONE_LABEL = /(?<!\p{L})(?:NIP|REGON|KRS|VAT|PVM|IBAN|kodas|ИНН|УНП)(?!\p{L})/iu;
const LABEL_WINDOW = 20;

const DAY = '(?:0?[1-9]|[12]\\d|3[01])';
const MONTH = '(?:0?[1-9]|1[0-2])';
const YEAR = '(?:19|20)\\d\\d';
const SEP = '[-./ ]';
const DATE = new RegExp(
  `(?<!\\d)(?:${DAY}${SEP}${MONTH}${SEP}${YEAR}|${MONTH}${SEP}${DAY}${SEP}${YEAR}|${YEAR}${SEP}${MONTH}${SEP}${DAY})(?!\\d)`,
);
const YEAR_RANGE = new RegExp(`(?<!\\d)${YEAR} ?[-–] ?${YEAR}(?!\\d)`);
const CLOCK = '(?:[01]?\\d|2[0-4])[.:][0-5]\\d';
const CLOCK_RANGE = new RegExp(`(?<!\\d)${CLOCK} ?[-–] ?${CLOCK}(?!\\d)`);

/** What is certainly not a part of a phone, though it may stand right after one */
const NOT_PART_OF_A_PHONE: readonly RegExp[] = [
  // A date written with dashes, dots or slashes
  new RegExp(
    `(?<![\\d.\\-/])(?:${DAY}[-./]${MONTH}[-./]${YEAR}|${MONTH}[-./]${DAY}[-./]${YEAR}|${YEAR}[-./]${MONTH}[-./]${DAY})(?!\\d|[.\\-/]\\d)`,
    'g',
  ),
  // A time range with minutes, then a bracketed range of hours
  new RegExp(`(?<![\\d.:])${CLOCK} ?[-–] ?${CLOCK}(?!\\d|[.:]\\d)`, 'g'),
  /\((?:[01]?\d|2[0-4]) ?[-–] ?(?:[01]?\d|2[0-4])\)/g,
  // A single time and "24/7"
  /(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)/g,
  /(?<![\d/])24\/7(?![\d/])/g,
  // A Polish postcode before its town
  /(?<![\d-])\d\d-\d{3}(?=[ \u00a0]\p{Lu})/gu,
];

/**
 * A number of a fixed-length plan ends at its national length; what follows is something else. Undefined
 * when that length ends inside a group of digits, which is not a number we can tell apart.
 */
function atPlanLength(candidate: string): string | undefined {
  if (!isInternational(candidate)) return candidate;
  // "(0)" is the trunk prefix some sites write, not a digit of the international number
  const positions = [...candidate.replace(/\(0\)/g, '(-)').matchAll(/\d/g)].map((d) => d.index);
  const prefix = /^\(?00/.test(candidate) ? 2 : 0;
  const number = positions.slice(prefix).map((i) => candidate[i]);
  const plan = PLAN_LENGTHS.find(([code]) => number.join('').startsWith(code));
  if (!plan || number.length <= plan[1]) return candidate;
  // `(-)` keeps the length of `(0)`, so the positions are those of the candidate
  const end = positions[prefix + plan[1] - 1]! + 1;
  return /\d/.test(candidate[end] ?? '') ? undefined : candidate.slice(0, end);
}

export function looksLikePhone(value: string): boolean {
  const text = value.replace(/\s+/g, ' ');
  const digits = text.replace(/\D/g, '').length;
  if (digits < 7 || digits > 18) return false;
  return !DATE.test(text) && !YEAR_RANGE.test(text) && !CLOCK_RANGE.test(text);
}

const isInternational = (phone: string): boolean => /^\(?(?:\+|00)/.test(phone);

function phonesIn(text: string): string[] {
  const found: string[] = [];
  const cleaned = NOT_PART_OF_A_PHONE.reduce((rest, noise) => rest.replace(noise, '\n'), text);
  for (const part of cleaned.split(NUMBER_SEPARATOR)) {
    for (const match of part.matchAll(PHONE_CANDIDATE)) {
      const before = part.slice(Math.max(0, match.index - LABEL_WINDOW), match.index);
      if (NOT_A_PHONE_LABEL.test(before)) continue;
      const phone = atPlanLength(match[0]);
      if (!phone || phone.replace(/\D/g, '').length > MAX_DIGITS || !looksLikePhone(phone))
        continue;
      found.push(phone.replace(/\s+/g, ' ').trim());
    }
  }
  return found;
}

/** `marked`: texts of elements marked as a phone; `general`: contact, footer and header texts, in that order */
export function findPhone(texts: { marked: string[]; general: string[] }): string | undefined {
  const marked = texts.marked.flatMap(phonesIn);
  // Loose text holds prices and counters, so a local number there must be long
  const general = texts.general
    .flatMap(phonesIn)
    .filter((phone) => isInternational(phone) || phone.replace(/\D/g, '').length >= 9);
  return marked.find(isInternational) ?? marked[0] ?? general.find(isInternational) ?? general[0];
}

/** Weekday words in en, pl, lt, ru and be, full and short */
const WEEKDAYS = [
  'mon(?:days?)?',
  'tue(?:s(?:days?)?)?',
  'wed(?:s|nesdays?)?',
  'thu(?:rs?(?:days?)?)?',
  'fri(?:days?)?',
  'sat(?:urdays?)?',
  'sun(?:days?)?',
  'poniedziałek',
  'wtorek',
  'środa',
  'czwartek',
  'piątek',
  'sobota',
  'niedziela',
  'pon',
  'pn',
  'wt',
  'śr',
  'czw',
  'pt',
  'sob',
  'niedz',
  'ndz',
  'nd',
  'pirmadien\\p{L}*',
  'antradien\\p{L}*',
  'trečiadien\\p{L}*',
  'ketvirtadien\\p{L}*',
  'penktadien\\p{L}*',
  'šeštadien\\p{L}*',
  'sekmadien\\p{L}*',
  'pr',
  // "an" is also an English article
  'an(?=[.\\-–])',
  'tr',
  'kt',
  'št',
  'sk',
  'понедельник',
  'вторник',
  'среда',
  'четверг',
  'пятница',
  'суббота',
  'воскресенье',
  'панядзелак',
  'аўторак',
  'серада',
  'чацвер',
  'пятніца',
  'субота',
  'нядзеля',
  'пн',
  'вт',
  'аў',
  'ср',
  'чт',
  'чц',
  'пт',
  'сб',
  'вс',
  'нд',
];
const WEEKDAY = new RegExp(`(?<!\\p{L})(?:${WEEKDAYS.join('|')})(?!\\p{L})`, 'iu');

const AM_PM = '(?: ?[ap]\\.?m\\.?(?!\\p{L}))';
const SIDE = `(?:[01]?\\d|2[0-4])(?:[.:][0-5]\\d)?${AM_PM}?`;
/** Not a part of a date, a longer number or a time with seconds */
const TIME_RANGE = new RegExp(
  `(?<![\\d.:/\\-])(${SIDE}) ?[-–—] ?(${SIDE})(?![\\d/\\-]|[.:]\\d)`,
  'giu',
);
const MINUTES_OR_AM_PM = /[.:]\d\d|[ap]\.?m/i;
/** Without a weekday, `10.12-12.12` reads as two dates unless the minutes are a quarter of an hour */
const DOTTED = /^\d{1,2}\.\d\d$/;
const QUARTER = /\.(?:00|15|30|45)$/;
/** A month name directly before a bare range makes it days of that month (en, pl, lt, ru, be) */
const MONTH_BEFORE = new RegExp(
  `(?<!\\p{L})(?:${[
    'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?',
    'oct(?:ober)?|nov(?:ember)?|dec(?:ember)?',
    'stycz\\p{L}*|luty|lutego|marzec|marca|kwie[cć]\\p{L}*|maja?|czerw\\p{L}*|lip(?:iec|ca)',
    'sierp\\p{L}*|wrze[sś]\\p{L}*|październik\\p{L}*|listopad\\p{L}*|grud\\p{L}*',
    'sty|lut|kwi|cze|lip|sie|wrz|paź|lis|gru',
    'saus\\p{L}*|vasar\\p{L}*|kov\\p{L}*|baland\\p{L}*|geguž\\p{L}*|biržel\\p{L}*|liep\\p{L}*',
    'rugpj\\p{L}*|rugsėj\\p{L}*|spal\\p{L}*|lapkri\\p{L}*|gruod\\p{L}*',
    'янв\\p{L}*|фев\\p{L}*|мар(?:та?)?|апр\\p{L}*|ма[йя]|июн\\p{L}*|июл\\p{L}*|авг\\p{L}*',
    'сен\\p{L}*|окт\\p{L}*|ноя\\p{L}*|дек\\p{L}*',
    'студзен\\p{L}*|лют\\p{L}*|сакавік\\p{L}*|красавік\\p{L}*|чэрв\\p{L}*|ліпен\\p{L}*|ліпеня',
    'жнів\\p{L}*|верас\\p{L}*|кастрычнік\\p{L}*|лістапад\\p{L}*|снеж\\p{L}*',
  ].join('|')})\\.?\\s*$`,
  'iu',
);

const AROUND_THE_CLOCK = /(?<![\d/])24\/7(?![\d/])/;

export function looksLikeOpeningHours(value: string): boolean {
  const text = value.replace(/\s+/g, ' ');
  if (AROUND_THE_CLOCK.test(text)) return true;
  const hasWeekday = WEEKDAY.test(text);
  return [...text.matchAll(TIME_RANGE)].some((range) => {
    const sides = [range[1]!, range[2]!];
    if (sides.some((side) => MINUTES_OR_AM_PM.test(side))) {
      const couldBeDates = sides.every((side) => DOTTED.test(side));
      return hasWeekday || !couldBeDates || sides.every((side) => QUARTER.test(side));
    }
    return hasWeekday && !MONTH_BEFORE.test(text.slice(0, range.index));
  });
}
