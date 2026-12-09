export type NotificationEmailDetail = {
  label: string
  value: string
}

export type NotificationEmailInput = {
  recipientName?: string | null
  subject: string
  heading: string
  body: string
  ctaLabel: string
  href: string
  details?: NotificationEmailDetail[]
  appUrl?: string
}

export type RenderedEmail = {
  subject: string
  htmlBody: string
  textBody: string
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

export function buildAppUrl(href: string, appUrl?: string): string {
  if (/^https?:\/\//i.test(href)) return href
  const rawBase =
    appUrl ?? process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000"
  const base = rawBase.trim().replace(/\/+$/, "") || "http://localhost:3000"
  const path = href.startsWith("/") ? href : `/${href}`
  return `${base}${path}`
}

export function renderNotificationEmail(input: NotificationEmailInput): RenderedEmail {
  const url = buildAppUrl(input.href, input.appUrl)
  const greetingName = input.recipientName?.trim()
  const greeting = greetingName ? `Hi ${greetingName},` : "Hello,"
  const details = (input.details ?? []).filter((d) => d.value.trim() !== "")

  const detailsHtml = details.length
    ? `<table role="presentation" style="width:100%;border-collapse:collapse;margin:16px 0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
        <tbody>
          ${details
            .map(
              (d) => `<tr>
                <td style="padding:8px 12px;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;width:36%;">${escapeHtml(d.label)}</td>
                <td style="padding:8px 12px;font-size:13px;color:#0f172a;font-weight:500;border-bottom:1px solid #e2e8f0;">${escapeHtml(d.value)}</td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>`
    : ""

  const htmlBody = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;padding:24px;">
    <h1 style="margin:0 0 12px;font-size:18px;line-height:1.4;color:#0f172a;">${escapeHtml(input.heading)}</h1>
    <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(input.body)}</p>
    ${detailsHtml}
    <p style="margin:20px 0;">
      <a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 16px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600;">${escapeHtml(input.ctaLabel)}</a>
    </p>
    <p style="margin:16px 0 0;font-size:12px;line-height:1.5;color:#64748b;">Or open this link in your browser: <a href="${escapeHtml(url)}" style="color:#0f172a;">${escapeHtml(url)}</a></p>
  </div>
</body>
</html>`

  const detailLines = details.map((d) => `- ${d.label}: ${d.value}`)
  const textBody = [
    input.heading,
    "",
    greeting,
    "",
    input.body,
    ...(detailLines.length ? ["", ...detailLines] : []),
    "",
    `${input.ctaLabel}: ${url}`,
  ].join("\n")

  return {
    subject: input.subject,
    htmlBody,
    textBody,
  }
}
