export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
export const MAX_ATTACHMENT_LABEL = "25 MB"

/**
 * Validate a selected attachment against the shared 25 MB limit.
 * Returns a user-facing error message or `null` when within bounds.
 */
export function attachmentSizeError(file: Pick<File, "size">): string | null {
  return file.size > MAX_ATTACHMENT_BYTES ? `File exceeds ${MAX_ATTACHMENT_LABEL}` : null
}

/**
 * Turn an unexpected Server Action rejection (e.g., Next.js 413 body limit or
 * transient network failure) into a readable error message for the user.
 */
export function formatUploadError(err: unknown): string {
  if (err instanceof Error) {
    const msg = err.message.trim()
    if (/body exceeded|413|payload too large|request entity too large/i.test(msg)) {
      return `Upload failed — file exceeds the maximum upload size (${MAX_ATTACHMENT_LABEL}).`
    }
    if (msg && !/^an error occurred in the server components render/i.test(msg)) {
      return msg
    }
  }
  return `Upload failed. Check the file size (max ${MAX_ATTACHMENT_LABEL}) and try again.`
}
