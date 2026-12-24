const KARACHI_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The calendar day (YYYY-MM-DD) in Asia/Karachi, the business time zone (no daylight saving), of `now`. */
export const karachiToday = (now: Date = new Date()): string => KARACHI_DAY.format(now);
