import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  MAX_ATTACHMENT_BYTES,
  attachmentSizeError,
  formatUploadError,
} from "@/lib/attachment-limits"

describe("attachment upload limits and modal error recovery", () => {
  it("configures Next.js Server Actions and Caddy with matching 28 MB request-body ceiling above the 25 MB file limit", async () => {
    const nextConfig = await readFile(
      fileURLToPath(new URL("../next.config.ts", import.meta.url)),
      "utf8"
    )
    const caddyfile = await readFile(
      fileURLToPath(new URL("../../../deploy/client/Caddyfile", import.meta.url)),
      "utf8"
    )
    expect(nextConfig).toMatch(/serverActions\s*:\s*\{[\s\S]*?bodySizeLimit\s*:\s*["']28mb["']/)
    expect(caddyfile).toContain("max_size 28MB")
  })

  it("validates 25 MB boundary and formats thrown Server Action upload errors", () => {
    expect(attachmentSizeError({ size: MAX_ATTACHMENT_BYTES })).toBeNull()
    expect(attachmentSizeError({ size: MAX_ATTACHMENT_BYTES + 1 })).toBe("File exceeds 25 MB")

    expect(formatUploadError(new Error("Body exceeded 1 MB limit."))).toContain("maximum upload size (25 MB)")
    expect(formatUploadError(new Error("HTTP error! status: 413 Payload Too Large"))).toContain("maximum upload size (25 MB)")
    expect(formatUploadError(new Error("Custom error"))).toBe("Custom error")
    expect(
      formatUploadError(new Error("An error occurred in the Server Components render but no message was provided."))
    ).toContain("max 25 MB")
    expect(formatUploadError("opaque failure")).toContain("max 25 MB")
  })

  it("guards all FormData upload components with size checks and try/catch/finally cleanup so modals cannot hang", async () => {
    const dialogSrc = await readFile(
      fileURLToPath(new URL("../app/(app)/quotations/mark-won-dialog.tsx", import.meta.url)),
      "utf8"
    )
    const attachmentSrc = await readFile(
      fileURLToPath(new URL("../components/attachments/attachment-upload.tsx", import.meta.url)),
      "utf8"
    )
    const docsSrc = await readFile(
      fileURLToPath(new URL("../components/documents-section.tsx", import.meta.url)),
      "utf8"
    )
    const resubmitSrc = await readFile(
      fileURLToPath(new URL("../app/(app)/sales-orders/resubmit-dialog.tsx", import.meta.url)),
      "utf8"
    )
    const submitSrc = await readFile(
      fileURLToPath(new URL("../app/(app)/sales-orders/submit-form.tsx", import.meta.url)),
      "utf8"
    )

    for (const src of [dialogSrc, attachmentSrc, docsSrc, resubmitSrc, submitSrc]) {
      expect(src).toContain("attachmentSizeError")
      expect(src).toContain("formatUploadError")
      expect(src).toContain("catch (err)")
    }
    expect(dialogSrc).toContain("finally {\n      setBusy(false)\n    }")
    expect(docsSrc).toContain("finally {\n      setBusy(false)\n    }")
    expect(resubmitSrc).toContain("finally {\n      setSubmitting(false)\n    }")
    expect(submitSrc).toContain("finally {\n      setSubmitting(false)\n    }")
  })

  it("Mark as Won: a failed re-check disables submit and Create revision always resets busy", async () => {
    const src = await readFile(
      fileURLToPath(new URL("../app/(app)/quotations/mark-won-dialog.tsx", import.meta.url)),
      "utf8"
    )
    // Stale checks from an earlier successful preflight must not enable submit.
    expect(src).toMatch(/const canSubmit = [^\n]*!preflightError/)
    const start = src.indexOf("async function onCreateRevision")
    const revision = src.slice(start, src.indexOf("\n  }\n", start))
    expect(revision).toMatch(/try \{[\s\S]*\} finally \{\s*setBusy\(false\)\s*\}/)
  })
})
