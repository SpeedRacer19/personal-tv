// The built-in holidays, tagged with the countries and religions that keep
// them. The page's country and religion picks switch them on; anyone can
// switch one on or off by hand, edit it, or add their own.
//
// Countries use ISO codes ("*" = everywhere). Religions use the FAITHS keys.
// Dates from moon phases and the Islamic arithmetic calendar can be a day or
// two off the local observance; each holiday has a "shift" for that. (Mid-Autumn
// uses it on purpose: the 15th day of the lunar month holding the equinox.)

import type { z } from 'zod';
import type { HolidaySchema } from './holidays.js';

type In = z.input<typeof HolidaySchema>;

export const COUNTRIES: Record<string, string> = {
  US: 'United States',
  CA: 'Canada',
  MX: 'Mexico',
  BR: 'Brazil',
  GB: 'United Kingdom',
  IE: 'Ireland',
  FR: 'France',
  DE: 'Germany',
  IT: 'Italy',
  ES: 'Spain',
  AU: 'Australia',
  NZ: 'New Zealand',
  IN: 'India',
  CN: 'China',
  JP: 'Japan',
  KR: 'South Korea',
  PH: 'Philippines',
  TH: 'Thailand',
  VN: 'Vietnam',
};

export const FAITHS: Record<string, string> = {
  christian: 'Christian',
  orthodox: 'Orthodox Christian',
  jewish: 'Jewish',
  muslim: 'Muslim',
  hindu: 'Hindu',
  buddhist: 'Buddhist',
  sikh: 'Sikh',
  pagan: 'Pagan / Wiccan',
};

const fixed = (month: number, day: number) => ({ type: 'fixed' as const, month, day });
const nth = (month: number, weekday: number, n: number) => ({ type: 'nth' as const, month, weekday, n });
const easter = (offset = 0, calendar: 'western' | 'orthodox' = 'western') => ({ type: 'easter' as const, offset, calendar });
const hebrew = (month: number, day: number) => ({ type: 'hebrew' as const, month, day });
const hijri = (month: number, day: number) => ({ type: 'hijri' as const, month, day });
const moon = (phase: 'new' | 'full', from: string, mode: 'after' | 'before' | 'nearest' = 'after') => ({ type: 'moon' as const, phase, from, mode });
const SUN = 0, MON = 1, THU = 4, SAT = 6;

// Countries where Christmas, Easter and Halloween are widely kept.
const XMAS = ['US', 'CA', 'MX', 'BR', 'GB', 'IE', 'FR', 'DE', 'IT', 'ES', 'AU', 'NZ', 'PH', 'JP', 'KR'];
const EASTER = ['US', 'CA', 'MX', 'BR', 'GB', 'IE', 'FR', 'DE', 'IT', 'ES', 'AU', 'NZ', 'PH'];
const HALLOWEEN = ['US', 'CA', 'GB', 'IE', 'AU', 'NZ'];
const WAR = { genres: ['War'], keywords: ['soldier', 'military', 'veteran', 'world war', 'battle', 'platoon'] };
const LUNAR = ['CN', 'KR', 'VN', 'TH'];

export const HOLIDAY_INPUTS: In[] = [
  // ---- everywhere ----
  { id: 'new-year', name: "New Year's", rule: fixed(1, 1), countries: ['*'], leadDays: 5, greeting: 'Happy New Year', mood: "New Year's Eve parties, fresh starts, champagne and countdowns", labels: ["New Year's", 'New Year'], keywords: ["new year's eve", 'new year', 'countdown', 'midnight'] },
  { id: 'valentines', name: "Valentine's Day", rule: fixed(2, 14), countries: ['*'], leadDays: 7, greeting: "Happy Valentine's Day", mood: 'romance, love stories and romantic comedies', labels: ["Valentine's Day", 'Valentines'], genres: ['Romance'], keywords: ['valentine', 'love story', 'wedding', 'romance'] },

  // ---- Christian ----
  { id: 'christmas', name: 'Christmas', rule: fixed(12, 25), countries: XMAS, faiths: ['christian'], leadDays: 24, greeting: 'Merry Christmas', mood: 'Christmas films, festive, cozy, snow, Santa and holiday cheer', labels: ['Christmas', 'Holiday', 'Xmas'], keywords: ['christmas', 'xmas', 'santa', 'north pole', 'reindeer', 'elf', 'mistletoe', 'scrooge', 'grinch'] },
  { id: 'easter', name: 'Easter', rule: easter(), countries: EASTER, faiths: ['christian'], leadDays: 7, greeting: 'Happy Easter', mood: 'Easter, spring, family films and Bible epics', labels: ['Easter'], keywords: ['easter', 'bunny', 'resurrection', 'jesus', 'passion', 'moses', 'spring'] },
  { id: 'three-kings', name: 'Three Kings Day', rule: fixed(1, 6), countries: ['ES', 'MX'], greeting: 'Feliz Día de Reyes', mood: 'the Epiphany, the three wise men, family films', labels: ['Three Kings', 'Epiphany'], keywords: ['three kings', 'wise men', 'magi', 'epiphany'] },
  { id: 'carnival', name: 'Carnival', rule: easter(-50), countries: ['BR'], days: 5, greeting: 'Happy Carnival', mood: 'carnival, samba, parades, music and dancing', labels: ['Carnival', 'Carnaval'], genres: ['Music'], keywords: ['carnival', 'carnaval', 'samba', 'rio', 'mardi gras', 'parade'] },
  { id: 'mardi-gras', name: 'Mardi Gras', rule: easter(-47), countries: [], days: 1, greeting: 'Happy Mardi Gras', mood: 'New Orleans, jazz, parades and celebration', labels: ['Mardi Gras'], keywords: ['mardi gras', 'new orleans', 'carnival', 'jazz', 'parade'] },

  // ---- Orthodox Christian ----
  { id: 'orthodox-christmas', name: 'Orthodox Christmas', rule: fixed(1, 7), faiths: ['orthodox'], greeting: 'Merry Christmas', mood: 'Christmas films, winter, family and faith', labels: ['Christmas'], keywords: ['christmas', 'nativity', 'winter', 'russia', 'greece'] },
  { id: 'orthodox-easter', name: 'Orthodox Easter', rule: easter(0, 'orthodox'), faiths: ['orthodox'], leadDays: 7, greeting: 'Christ is risen! Happy Easter', mood: 'Easter, spring and Bible epics', labels: ['Easter'], keywords: ['easter', 'resurrection', 'jesus', 'passion', 'moses'] },

  // ---- Jewish ----
  { id: 'rosh-hashanah', name: 'Rosh Hashanah', rule: hebrew(7, 1), faiths: ['jewish'], days: 2, greeting: 'Shana Tova', mood: 'Jewish stories, family, new beginnings', labels: ['Jewish', 'Rosh Hashanah'], keywords: ['jewish', 'rabbi', 'synagogue', 'rosh hashanah', 'israel'] },
  { id: 'yom-kippur', name: 'Yom Kippur', rule: hebrew(7, 10), faiths: ['jewish'], greeting: "G'mar Chatimah Tovah", mood: 'reflective dramas about faith, forgiveness and family', labels: ['Jewish'], keywords: ['jewish', 'forgiveness', 'rabbi', 'yom kippur'] },
  { id: 'hanukkah', name: 'Hanukkah', rule: hebrew(9, 25), faiths: ['jewish'], days: 8, greeting: 'Happy Hanukkah', mood: 'Hanukkah, family, light, miracles and Jewish stories', labels: ['Hanukkah', 'Chanukah', 'Jewish'], keywords: ['hanukkah', 'chanukah', 'menorah', 'dreidel', 'maccabee', 'jewish'] },
  { id: 'purim', name: 'Purim', rule: hebrew(12, 14), faiths: ['jewish'], greeting: 'Happy Purim', mood: 'costumes, comedy, celebration and the story of Esther', labels: ['Purim', 'Jewish'], keywords: ['purim', 'esther', 'jewish'] },
  { id: 'passover', name: 'Passover', rule: hebrew(1, 15), faiths: ['jewish'], days: 8, greeting: 'Chag Pesach Sameach', mood: 'Passover, freedom, the Exodus and Bible epics', labels: ['Passover', 'Jewish'], keywords: ['passover', 'exodus', 'moses', 'egypt', 'pharaoh', 'jewish'] },

  // ---- Muslim (arithmetic calendar; use shift if your mosque's date differs) ----
  { id: 'ramadan', name: 'Ramadan', rule: hijri(9, 1), faiths: ['muslim'], days: 29, greeting: 'Ramadan Mubarak', mood: 'family films, faith, generosity and gentle stories, nothing crude', labels: ['Ramadan', 'Islamic'], keywords: ['ramadan', 'muslim', 'islam', 'mecca', 'family'] },
  { id: 'eid-al-fitr', name: 'Eid al-Fitr', rule: hijri(10, 1), faiths: ['muslim'], days: 3, greeting: 'Eid Mubarak', mood: 'celebration, family and feasting', labels: ['Eid', 'Islamic'], keywords: ['eid', 'muslim', 'islam', 'family'] },
  { id: 'eid-al-adha', name: 'Eid al-Adha', rule: hijri(12, 10), faiths: ['muslim'], days: 4, greeting: 'Eid Mubarak', mood: 'faith, sacrifice, family and the story of Abraham', labels: ['Eid', 'Islamic'], keywords: ['eid', 'abraham', 'mecca', 'hajj', 'muslim', 'islam'] },
  { id: 'islamic-new-year', name: 'Islamic New Year', rule: hijri(1, 1), faiths: ['muslim'], greeting: 'Happy Islamic New Year', mood: 'history, faith and new beginnings', labels: ['Islamic'], keywords: ['islam', 'muslim', 'mecca', 'medina'] },

  // ---- Hindu ----
  { id: 'diwali', name: 'Diwali', rule: moon('new', '10-13'), faiths: ['hindu', 'sikh'], countries: ['IN'], days: 5, leadDays: 5, greeting: 'Happy Diwali', mood: 'Indian cinema, family, light over darkness and celebration', labels: ['Diwali', 'Bollywood'], keywords: ['diwali', 'deepavali', 'india', 'indian', 'bollywood', 'lights'] },
  { id: 'holi', name: 'Holi', rule: moon('full', '02-25'), faiths: ['hindu'], countries: ['IN'], days: 2, greeting: 'Happy Holi', mood: 'Indian cinema, colour, spring, romance and fun', labels: ['Holi', 'Bollywood'], keywords: ['holi', 'india', 'indian', 'bollywood', 'colors', 'colours'] },

  // ---- Buddhist ----
  { id: 'vesak', name: 'Vesak', rule: moon('full', '05-01'), faiths: ['buddhist'], greeting: 'Happy Vesak', mood: 'calm, reflective films, Buddhism, Asia and compassion', labels: ['Buddhist', 'Vesak'], keywords: ['buddha', 'buddhist', 'monk', 'temple', 'tibet', 'zen'] },
  { id: 'obon', name: 'Obon', rule: fixed(8, 13), faiths: ['buddhist'], countries: ['JP'], days: 3, greeting: 'Happy Obon', mood: 'Japanese films, ancestors, ghosts, summer festivals and family', labels: ['Obon', 'Japanese'], keywords: ['japan', 'japanese', 'ghost', 'ancestor', 'festival', 'lantern'] },

  // ---- Sikh ----
  { id: 'vaisakhi', name: 'Vaisakhi', rule: fixed(4, 14), faiths: ['sikh'], greeting: 'Happy Vaisakhi', mood: 'Punjabi and Indian films, harvest, music and celebration', labels: ['Vaisakhi', 'Punjabi'], keywords: ['punjab', 'punjabi', 'sikh', 'harvest', 'india'] },
  { id: 'guru-nanak', name: 'Guru Nanak Jayanti', rule: moon('full', '10-28'), faiths: ['sikh'], greeting: 'Happy Gurpurab', mood: 'faith, service, Punjabi and Indian films', labels: ['Sikh', 'Punjabi'], keywords: ['sikh', 'punjab', 'punjabi', 'guru'] },

  // ---- Pagan / Wiccan ----
  { id: 'imbolc', name: 'Imbolc', rule: fixed(2, 1), faiths: ['pagan'], greeting: 'Blessed Imbolc', mood: 'folklore, late winter, hearth and renewal', labels: ['Folk Horror', 'Folklore'], keywords: ['witch', 'folklore', 'celtic', 'pagan', 'ireland'] },
  { id: 'ostara', name: 'Ostara', rule: fixed(3, 20), faiths: ['pagan'], greeting: 'Blessed Ostara', mood: 'spring, nature, fairy tales and folklore', labels: ['Folklore'], keywords: ['spring', 'fairy', 'folklore', 'pagan', 'witch'] },
  { id: 'beltane', name: 'Beltane', rule: fixed(5, 1), faiths: ['pagan'], greeting: 'Blessed Beltane', mood: 'folk horror, maypoles, fire and summer magic', labels: ['Folk Horror', 'Folklore'], keywords: ['may day', 'pagan', 'witch', 'folklore', 'wicker', 'celtic'] },
  { id: 'litha', name: 'Midsummer', rule: fixed(6, 21), faiths: ['pagan'], greeting: 'Happy Midsummer', mood: 'midsummer, fairies, magic and folk horror', labels: ['Folk Horror', 'Folklore'], keywords: ['midsummer', 'fairy', 'solstice', 'pagan', 'witch'] },
  { id: 'yule', name: 'Yule', rule: fixed(12, 21), faiths: ['pagan'], greeting: 'Blessed Yule', mood: 'winter solstice, snow, folklore and cozy fantasy', labels: ['Folklore'], keywords: ['yule', 'solstice', 'winter', 'pagan', 'viking', 'norse'] },

  // ---- Halloween (and Samhain) ----
  { id: 'halloween', name: 'Halloween', rule: fixed(10, 31), countries: HALLOWEEN, faiths: ['pagan'], leadDays: 30, greeting: 'Happy Halloween', mood: 'horror, monsters, haunted houses and spooky fun', labels: ['Halloween'], genres: ['Horror'], keywords: ['halloween', 'haunted', 'ghost', 'witch', 'vampire', 'zombie', 'monster', 'trick or treat'] },

  // ---- United States ----
  { id: 'mlk-day', name: 'Martin Luther King Jr. Day', rule: nth(1, MON, 3), countries: ['US'], greeting: 'Honoring Dr. Martin Luther King Jr.', mood: 'civil rights history, justice and courage', labels: ['Civil Rights'], keywords: ['martin luther king', 'civil rights', 'selma', 'segregation'] },
  { id: 'presidents-day', name: "Presidents' Day", rule: nth(2, MON, 3), countries: ['US'], greeting: "Happy Presidents' Day", mood: 'presidents, the White House and American history', labels: ["Presidents' Day"], keywords: ['president', 'white house', 'lincoln', 'washington', 'oval office'] },
  { id: 'st-patricks', name: "St. Patrick's Day", rule: fixed(3, 17), countries: ['US', 'IE', 'CA', 'GB', 'AU'], greeting: "Happy St. Patrick's Day", mood: 'Irish stories, luck and green', labels: ["St. Patrick's Day", 'St Patricks Day'], keywords: ['irish', 'ireland', 'dublin', 'leprechaun', 'st. patrick'] },
  { id: 'cinco-de-mayo', name: 'Cinco de Mayo', rule: fixed(5, 5), countries: ['US', 'MX'], greeting: 'Happy Cinco de Mayo', mood: 'Mexican films, westerns south of the border, music and fiesta', labels: ['Mexican'], keywords: ['mexico', 'mexican', 'fiesta', 'mariachi'] },
  { id: 'mothers-day', name: "Mother's Day", rule: nth(5, SUN, 2), countries: ['US', 'CA', 'BR', 'DE', 'IT', 'AU', 'NZ', 'IN', 'CN', 'JP', 'PH'], greeting: "Happy Mother's Day", mood: 'mothers, family and heartfelt stories', labels: ["Mother's Day"], keywords: ['mother', 'mom', 'mum', 'motherhood'] },
  { id: 'memorial-day', name: 'Memorial Day', rule: nth(5, MON, -1), countries: ['US'], greeting: 'Remembering the fallen this Memorial Day', mood: 'war films and stories of sacrifice', labels: ['Memorial Day'], ...WAR },
  { id: 'fathers-day', name: "Father's Day", rule: nth(6, SUN, 3), countries: ['US', 'CA', 'MX', 'GB', 'IE', 'FR', 'IN', 'CN', 'JP', 'PH'], greeting: "Happy Father's Day", mood: 'fathers, dads and family adventures', labels: ["Father's Day"], keywords: ['father', 'dad', 'fatherhood'] },
  { id: 'independence-day', name: 'Independence Day', rule: fixed(7, 4), countries: ['US'], leadDays: 4, greeting: 'Happy Fourth of July', mood: 'American patriotism, fireworks and summer blockbusters', labels: ['Independence Day', '4th of July', 'Fourth of July'], keywords: ['independence', 'fourth of july', 'america', 'american', 'patriot', 'fireworks', 'president'] },
  { id: 'labor-day', name: 'Labor Day', rule: nth(9, MON, 1), countries: ['US', 'CA'], greeting: 'Happy Labor Day', mood: 'working people, unions and end-of-summer fun', labels: ['Labor Day'], keywords: ['union', 'workers', 'strike', 'factory', 'working class', 'miners'] },
  { id: 'veterans-day', name: 'Veterans Day', rule: fixed(11, 11), countries: ['US'], greeting: 'Happy Veterans Day', mood: 'war films and stories honoring veterans', labels: ['Veterans Day'], ...WAR },
  { id: 'thanksgiving', name: 'Thanksgiving', rule: nth(11, THU, 4), countries: ['US'], leadDays: 4, greeting: 'Happy Thanksgiving', mood: 'family gatherings, gratitude, road trips home and comfort films', labels: ['Thanksgiving'], keywords: ['thanksgiving', 'turkey', 'pilgrim', 'family reunion', 'going home'] },

  // ---- Canada ----
  { id: 'victoria-day', name: 'Victoria Day', rule: { type: 'onOrBefore', month: 5, day: 24, weekday: MON }, countries: ['CA'], greeting: 'Happy Victoria Day', mood: 'the start of summer, fireworks and Canadian films', labels: ['Canadian'], keywords: ['canada', 'canadian', 'queen victoria', 'fireworks'] },
  { id: 'canada-day', name: 'Canada Day', rule: fixed(7, 1), countries: ['CA'], greeting: 'Happy Canada Day', mood: 'Canadian films, hockey, the great outdoors and fireworks', labels: ['Canadian', 'Canada Day'], keywords: ['canada', 'canadian', 'hockey', 'toronto', 'montreal', 'vancouver'] },
  { id: 'thanksgiving-ca', name: 'Thanksgiving (Canada)', rule: nth(10, MON, 2), countries: ['CA'], greeting: 'Happy Thanksgiving', mood: 'family gatherings, harvest, gratitude and comfort films', labels: ['Thanksgiving'], keywords: ['thanksgiving', 'turkey', 'harvest', 'family reunion'] },
  { id: 'remembrance-day', name: 'Remembrance Day', rule: fixed(11, 11), countries: ['CA', 'GB', 'AU', 'NZ'], greeting: 'Lest we forget', mood: 'war films and stories of remembrance', labels: ['Remembrance'], ...WAR },
  { id: 'boxing-day', name: 'Boxing Day', rule: fixed(12, 26), countries: ['CA', 'GB', 'AU', 'NZ', 'IE'], greeting: 'Happy Boxing Day', mood: 'cozy leftovers viewing: family favourites and big adventures', labels: ['Boxing Day'], keywords: ['boxing day', 'family', 'adventure'] },

  // ---- United Kingdom and Ireland ----
  { id: 'burns-night', name: 'Burns Night', rule: fixed(1, 25), countries: ['GB'], greeting: 'Happy Burns Night', mood: 'Scottish films, highlands, poetry and whisky', labels: ['Scottish'], keywords: ['scotland', 'scottish', 'highland', 'edinburgh', 'glasgow'] },
  { id: 'mothering-sunday', name: 'Mothering Sunday', rule: easter(-21), countries: ['GB', 'IE'], greeting: "Happy Mother's Day", mood: 'mothers, family and heartfelt stories', labels: ["Mother's Day"], keywords: ['mother', 'mum', 'mom', 'motherhood'] },
  { id: 'bonfire-night', name: 'Bonfire Night', rule: fixed(11, 5), countries: ['GB'], greeting: 'Remember, remember the fifth of November', mood: 'fireworks, rebellion, British history and conspiracies', labels: ['British'], keywords: ['guy fawkes', 'fireworks', 'parliament', 'gunpowder', 'london', 'rebellion'] },

  // ---- Australia and New Zealand ----
  { id: 'australia-day', name: 'Australia Day', rule: fixed(1, 26), countries: ['AU'], greeting: 'Happy Australia Day', mood: 'Australian films, the outback, beaches and barbecues', labels: ['Australian'], keywords: ['australia', 'australian', 'outback', 'sydney', 'melbourne'] },
  { id: 'waitangi-day', name: 'Waitangi Day', rule: fixed(2, 6), countries: ['NZ'], greeting: 'Happy Waitangi Day', mood: 'New Zealand films, Maori stories and great landscapes', labels: ['New Zealand'], keywords: ['new zealand', 'maori', 'kiwi', 'auckland'] },
  { id: 'anzac-day', name: 'Anzac Day', rule: fixed(4, 25), countries: ['AU', 'NZ'], greeting: 'Lest we forget', mood: 'war films and stories of the Anzacs', labels: ['Anzac'], genres: ['War'], keywords: ['anzac', 'gallipoli', 'soldier', 'world war'] },
  { id: 'fathers-day-au', name: "Father's Day (Australia, NZ)", rule: nth(9, SUN, 1), countries: ['AU', 'NZ'], greeting: "Happy Father's Day", mood: 'fathers, dads and family adventures', labels: ["Father's Day"], keywords: ['father', 'dad', 'fatherhood'] },

  // ---- Mexico, Brazil ----
  { id: 'mothers-day-mx', name: 'Día de las Madres', rule: fixed(5, 10), countries: ['MX'], greeting: 'Feliz Día de las Madres', mood: 'mothers, family and heartfelt stories', labels: ["Mother's Day"], keywords: ['mother', 'madre', 'mom', 'motherhood'] },
  { id: 'mexican-independence', name: 'Mexican Independence Day', rule: fixed(9, 16), countries: ['MX'], greeting: '¡Viva México!', mood: 'Mexican films, history, music and fiesta', labels: ['Mexican'], keywords: ['mexico', 'mexican', 'revolution', 'mariachi'] },
  { id: 'day-of-the-dead', name: 'Día de los Muertos', rule: fixed(11, 1), countries: ['MX'], days: 2, greeting: 'Feliz Día de los Muertos', mood: 'remembering loved ones, colourful afterlife tales and Mexican films', labels: ['Day of the Dead', 'Dia de los Muertos'], keywords: ['day of the dead', 'dia de los muertos', 'afterlife', 'mexico', 'skeleton', 'ancestors'] },
  { id: 'brazil-independence', name: 'Brazilian Independence Day', rule: fixed(9, 7), countries: ['BR'], greeting: 'Feliz Dia da Independência', mood: 'Brazilian films, football, music and history', labels: ['Brazilian'], keywords: ['brazil', 'brazilian', 'rio', 'samba', 'amazon'] },
  { id: 'fathers-day-br', name: 'Dia dos Pais', rule: nth(8, SUN, 2), countries: ['BR'], greeting: 'Feliz Dia dos Pais', mood: 'fathers, dads and family adventures', labels: ["Father's Day"], keywords: ['father', 'dad', 'fatherhood'] },

  // ---- Europe ----
  { id: 'mothers-day-fr', name: 'Fête des Mères', rule: nth(5, SUN, -1), countries: ['FR'], greeting: 'Bonne fête des mères', mood: 'mothers, family and heartfelt stories', labels: ["Mother's Day"], keywords: ['mother', 'mère', 'mom', 'motherhood'] },
  { id: 'bastille-day', name: 'Bastille Day', rule: fixed(7, 14), countries: ['FR'], greeting: 'Bonne fête nationale', mood: 'French films, revolution, Paris and romance', labels: ['French'], keywords: ['france', 'french', 'paris', 'revolution', 'bastille'] },
  { id: 'oktoberfest', name: 'Oktoberfest', rule: { type: 'onOrBefore', month: 9, day: 22, weekday: SAT }, countries: ['DE'], days: 16, leadDays: 0, greeting: "O'zapft is! Happy Oktoberfest", mood: 'German films, Bavaria, beer halls, comedy and fun', labels: ['German'], keywords: ['germany', 'german', 'bavaria', 'munich', 'beer', 'oktoberfest'] },
  { id: 'german-unity-day', name: 'German Unity Day', rule: fixed(10, 3), countries: ['DE'], greeting: 'Happy German Unity Day', mood: 'German films, the Berlin Wall, history and reunification', labels: ['German'], keywords: ['germany', 'german', 'berlin', 'berlin wall', 'cold war'] },
  { id: 'st-josephs-day', name: "St. Joseph's Day (Father's Day)", rule: fixed(3, 19), countries: ['IT', 'ES'], greeting: "Happy Father's Day", mood: 'fathers, dads and family adventures', labels: ["Father's Day"], keywords: ['father', 'dad', 'padre', 'fatherhood'] },
  { id: 'festa-della-repubblica', name: 'Festa della Repubblica', rule: fixed(6, 2), countries: ['IT'], greeting: 'Buona Festa della Repubblica', mood: 'Italian films, Rome, family and la dolce vita', labels: ['Italian'], keywords: ['italy', 'italian', 'rome', 'sicily', 'venice'] },
  { id: 'ferragosto', name: 'Ferragosto', rule: fixed(8, 15), countries: ['IT'], greeting: 'Buon Ferragosto', mood: 'Italian summer, beaches, romance and comedy', labels: ['Italian'], keywords: ['italy', 'italian', 'summer', 'riviera', 'holiday'] },
  { id: 'hispanic-day', name: 'Fiesta Nacional de España', rule: fixed(10, 12), countries: ['ES'], greeting: 'Feliz Fiesta Nacional', mood: 'Spanish films, history, Madrid and Barcelona', labels: ['Spanish'], keywords: ['spain', 'spanish', 'madrid', 'barcelona', 'seville'] },

  // ---- India ----
  { id: 'republic-day-in', name: 'Republic Day (India)', rule: fixed(1, 26), countries: ['IN'], greeting: 'Happy Republic Day', mood: 'Indian cinema, patriotism and history', labels: ['Bollywood', 'Indian'], keywords: ['india', 'indian', 'bollywood', 'freedom'] },
  { id: 'independence-day-in', name: 'Independence Day (India)', rule: fixed(8, 15), countries: ['IN'], greeting: 'Happy Independence Day', mood: 'Indian cinema, the freedom struggle and patriotism', labels: ['Bollywood', 'Indian'], keywords: ['india', 'indian', 'gandhi', 'freedom', 'bollywood'] },
  { id: 'gandhi-jayanti', name: 'Gandhi Jayanti', rule: fixed(10, 2), countries: ['IN'], greeting: 'Remembering Mahatma Gandhi', mood: 'peace, nonviolence, history and Indian cinema', labels: ['Indian'], keywords: ['gandhi', 'india', 'nonviolence', 'freedom'] },

  // ---- East and Southeast Asia ----
  { id: 'lunar-new-year', name: 'Lunar New Year', rule: moon('new', '01-21'), countries: LUNAR, days: 3, greeting: 'Happy Lunar New Year', mood: 'Chinese and Hong Kong films, martial arts, family and good fortune', labels: ['Lunar New Year', 'Chinese New Year'], genres: ['Martial Arts'], keywords: ['china', 'chinese', 'hong kong', 'kung fu', 'dragon', 'lunar new year'] },
  { id: 'mid-autumn', name: 'Mid-Autumn Festival', rule: moon('new', '09-23', 'before'), shift: 14, countries: ['CN', 'KR', 'VN'], days: 1, greeting: 'Happy Mid-Autumn Festival', mood: 'family reunions, the moon, legends and Asian cinema', labels: ['Chinese', 'Korean'], keywords: ['moon', 'mooncake', 'lantern', 'china', 'chinese', 'korea', 'korean', 'family'] },
  { id: 'china-national-day', name: 'National Day (China)', rule: fixed(10, 1), countries: ['CN'], days: 7, greeting: 'Happy National Day', mood: 'Chinese cinema, epics, history and martial arts', labels: ['Chinese'], genres: ['Martial Arts'], keywords: ['china', 'chinese', 'beijing', 'dynasty', 'kung fu'] },
  { id: 'childrens-day-jp', name: "Children's Day", rule: fixed(5, 5), countries: ['JP', 'KR'], greeting: "Happy Children's Day", mood: 'animation, family films and adventures for kids', labels: ['Family', 'Anime'], genres: ['Animation', 'Family'], keywords: ['children', 'kids', 'family'] },
  { id: 'tanabata', name: 'Tanabata', rule: fixed(7, 7), countries: ['JP'], greeting: 'Happy Tanabata', mood: 'Japanese films, star-crossed lovers, wishes and summer nights', labels: ['Japanese', 'Anime'], keywords: ['japan', 'japanese', 'stars', 'lovers', 'wish'] },
  { id: 'parents-day-kr', name: "Parents' Day", rule: fixed(5, 8), countries: ['KR'], greeting: "Happy Parents' Day", mood: 'family dramas and heartfelt Korean films', labels: ['Korean'], keywords: ['mother', 'father', 'parents', 'family', 'korea', 'korean'] },
  { id: 'philippine-independence', name: 'Philippine Independence Day', rule: fixed(6, 12), countries: ['PH'], greeting: 'Happy Independence Day', mood: 'Filipino films, history and family', labels: ['Filipino'], keywords: ['philippines', 'filipino', 'manila'] },
  { id: 'songkran', name: 'Songkran', rule: fixed(4, 13), countries: ['TH'], faiths: [], days: 3, greeting: 'Happy Songkran', mood: 'Thai films, water, summer fun and new beginnings', labels: ['Songkran', 'Thai'], keywords: ['thailand', 'thai', 'bangkok', 'water festival'] },
  { id: 'visakha-bucha', name: 'Visakha Bucha', rule: moon('full', '05-01'), countries: ['TH'], greeting: 'Happy Visakha Bucha Day', mood: 'calm, reflective films, Buddhism and compassion', labels: ['Buddhist', 'Thai'], keywords: ['buddha', 'buddhist', 'monk', 'temple', 'thailand'] },
  { id: 'mothers-day-th', name: "Mother's Day (Thailand)", rule: fixed(8, 12), countries: ['TH'], greeting: "Happy Mother's Day", mood: 'mothers, family and heartfelt stories', labels: ["Mother's Day"], keywords: ['mother', 'mom', 'mum', 'motherhood'] },
  { id: 'loy-krathong', name: 'Loy Krathong', rule: moon('full', '10-31'), countries: ['TH'], greeting: 'Happy Loy Krathong', mood: 'Thai films, lanterns, rivers and romance', labels: ['Loy Krathong', 'Thai'], keywords: ['thailand', 'thai', 'lantern', 'river'] },
  { id: 'fathers-day-th', name: "Father's Day (Thailand)", rule: fixed(12, 5), countries: ['TH'], greeting: "Happy Father's Day", mood: 'fathers, dads and family adventures', labels: ["Father's Day"], keywords: ['father', 'dad', 'fatherhood'] },
];
