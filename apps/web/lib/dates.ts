/**
 * Returns a date as a LOCAL `YYYY-MM-DD` string.
 *
 * Use this everywhere instead of `new Date().toISOString().slice(0, 10)`:
 * `toISOString()` formats in UTC, so for users east/west of UTC it can yield
 * the wrong calendar day (off-by-one) around midnight. This builds the string
 * from the local-time components instead, avoiding that bug.
 */
export function toDateString(d: Date = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export const BUSINESS_TIME_ZONE = "Asia/Kuala_Lumpur";

/**
 * Returns a calendar date (`YYYY-MM-DD`) in the business timezone
 * (`process.env.TZ` or `Asia/Kuala_Lumpur`), avoiding UTC day-boundary drift
 * when the Node server or CI container runs in UTC.
 */
export function businessToday(
  d: Date = new Date(),
  timeZone: string = process.env.TZ || BUSINESS_TIME_ZONE
): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: BUSINESS_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  }
}
