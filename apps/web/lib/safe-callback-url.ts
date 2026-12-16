const DEFAULT_TARGET = "/dashboard"

/** Return a same-origin relative path to open after sign-in, or the dashboard.
 * Rejects absolute and protocol-relative URLs, backslashes and control characters. */
export function safeCallbackUrl(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return DEFAULT_TARGET
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return DEFAULT_TARGET
  try {
    const base = "http://same-origin.invalid"
    const url = new URL(value, base)
    // Dot segments can normalise to a path that begins with "//".
    if (url.origin !== base || url.pathname.startsWith("//")) return DEFAULT_TARGET
    if (url.pathname === "/" || url.pathname === "/sign-in" || url.pathname === "/maintenance") return DEFAULT_TARGET
    return value
  } catch {
    return DEFAULT_TARGET
  }
}

/** Sign-in path that returns to `target`. The default landing page needs no parameter. */
export function signInPath(target: string | null | undefined): string {
  const safe = safeCallbackUrl(target)
  return safe === DEFAULT_TARGET ? "/sign-in" : `/sign-in?callbackURL=${encodeURIComponent(safe)}`
}

/** better-auth accepts only a narrow character set in relative callback URLs and
 * refuses the whole sign-in otherwise, so encode the query and drop the hash. */
export function oauthCallbackUrl(value: string | null | undefined): string {
  const [path, ...query] = safeCallbackUrl(value).split("#")[0].split("?")
  const search = query.join("?").replace(/[^\w\-.+/=&%@]/gu, char =>
    Array.from(new TextEncoder().encode(char), byte => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("")
  )
  const target = search ? `${path}?${search}` : path
  return /^\/(?!\/|\\|%2f|%5c)[\w\-.+/@]*(?:\?[\w\-.+/=&%@]*)?$/.test(target) ? target : DEFAULT_TARGET
}

/** Request header the proxy sets so server layouts know the requested page. */
export const REQUEST_PATH_HEADER = "x-crm-request-path"
