export function formatMoney(
  value: string | number | null | undefined,
  currency = "MYR"
): string {
  const n = typeof value === "string" ? Number(value) : (value ?? 0)
  if (value != null && value !== "" && !Number.isFinite(n)) return "—"
  return new Intl.NumberFormat("en-MY", {
    style: "currency",
    currency: currency || "MYR",
  }).format(Number.isFinite(n) ? (n as number) : 0)
}

/** Whole cents from a decimal amount, so sums never drift. */
export function toCents(value: string | number | null | undefined): number {
  const cents = Math.round(Number(value || 0) * 100)
  return Number.isFinite(cents) ? cents : 0
}

/** Accounting figure for a column whose header carries the currency: 1,234.00, negatives as (220.29). */
export function formatAccounting(cents: number): string {
  const text = new Intl.NumberFormat("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(cents) / 100)
  return cents < 0 ? `(${text})` : text
}

/** Compact currency for chart axes / tight labels, e.g. "RM 1.2M". */
export function formatMoneyCompact(
  value: string | number | null | undefined,
  currency = "MYR"
): string {
  const n = typeof value === "string" ? Number(value) : (value ?? 0)
  return new Intl.NumberFormat("en-MY", {
    style: "currency",
    currency: currency || "MYR",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(Number.isFinite(n) ? (n as number) : 0)
}

export function formatDate(d: string | Date | null | undefined): string {
  if (!d) return "—"
  const date = typeof d === "string" ? new Date(d) : d
  if (Number.isNaN(date.getTime())) return "—"
  return new Intl.DateTimeFormat("en-MY", { dateStyle: "medium" }).format(date)
}

/** Display a Malaysian number in the usual international quotation format. */
export function formatMalaysianPhone(value: string | null | undefined): string {
  const raw = value?.trim() ?? ""
  if (!raw) return ""
  const digits = raw.replace(/\D/g, "")
  if (!digits) return raw

  const international = digits.startsWith("60")
    ? digits
    : `60${digits.replace(/^0/, "")}`
  const national = international.slice(2)

  if (national.startsWith("1")) {
    const mobileCode = national.slice(0, 2)
    const subscriber = national.slice(2)
    if (subscriber.length === 8) {
      return `+60${mobileCode}-${subscriber.slice(0, 4)} ${subscriber.slice(4)}`
    }
    if (subscriber.length === 7) {
      return `+60${mobileCode}-${subscriber.slice(0, 3)} ${subscriber.slice(3)}`
    }
  }

  if (national.startsWith("3") && national.length === 9) {
    return `+603-${national.slice(1, 5)} ${national.slice(5)}`
  }

  return `+${international}`
}

/** Short month label, e.g. "Jul 2026". */
export function formatMonth(d: string | Date | null | undefined): string {
  if (!d) return "—"
  const date = typeof d === "string" ? new Date(d) : d
  if (Number.isNaN(date.getTime())) return "—"
  return new Intl.DateTimeFormat("en-MY", {
    month: "short",
    year: "numeric",
  }).format(date)
}

export function formatPercent(p: string | number | null | undefined): string {
  const n = typeof p === "string" ? Number(p) : (p ?? 0)
  return `${Number.isFinite(n) ? n : 0}%`
}

const MINUTES_PER_DAY = 1440
const MINUTES_PER_MONTH = 43_200
const MINUTES_PER_YEAR = 525_600

/** Strict distance between dates (e.g. "2 hours ago", "in 3 days"). */
export function formatRelativeDistance(date: Date, baseDate: Date): string {
  const diff = date.getTime() - baseDate.getTime()
  const [earlier, later] = diff > 0 ? [baseDate, date] : [date, baseDate]
  const ms = later.getTime() - earlier.getTime()
  const minutes = ms / 60_000
  const tzOffsetMs = (earlier.getTimezoneOffset() - later.getTimezoneOffset()) * 60_000
  const dstMinutes = (ms + tzOffsetMs) / 60_000

  let count: number
  let unit: string
  if (minutes < 1) {
    count = Math.round(ms / 1000)
    unit = "second"
  } else if (minutes < 60) {
    count = Math.round(minutes)
    unit = "minute"
  } else if (minutes < MINUTES_PER_DAY) {
    count = Math.round(minutes / 60)
    unit = "hour"
  } else if (dstMinutes < MINUTES_PER_MONTH) {
    count = Math.round(dstMinutes / MINUTES_PER_DAY)
    unit = "day"
  } else if (dstMinutes < MINUTES_PER_YEAR) {
    const months = Math.round(dstMinutes / MINUTES_PER_MONTH)
    if (months === 12) {
      count = 1
      unit = "year"
    } else {
      count = months
      unit = "month"
    }
  } else {
    count = Math.round(dstMinutes / MINUTES_PER_YEAR)
    unit = "year"
  }

  const label = `${count} ${unit}${count === 1 ? "" : "s"}`
  return diff > 0 ? `in ${label}` : `${label} ago`
}
