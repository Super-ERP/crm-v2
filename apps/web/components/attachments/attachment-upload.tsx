"use client"

import * as React from "react"
import { Camera, Paperclip, Download, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { FileDropzone } from "@/components/file-dropzone"
import { showActionError } from "@/lib/show-action-error"
import { attachmentSizeError, formatUploadError } from "@/lib/attachment-limits"
import {
  uploadEntityAttachment,
  type AttachmentRow,
} from "@/app/(app)/_shared/attachment-actions"
import { type AttachableType } from "@/app/(app)/_shared/attachment-perms"

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function AttachmentUpload({
  attachableType,
  attachableId,
  onUploaded,
  allowCamera = false,
}: {
  attachableType: AttachableType
  attachableId: string
  allowCamera?: boolean
  onUploaded?: () => void
}) {
  const [file, setFile] = React.useState<File | null>(null)
  const [pending, startTransition] = React.useTransition()

  const [cameraAvailable, setCameraAvailable] = React.useState(false)
  const cameraRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    const media = navigator.mediaDevices
    if (!allowCamera || !media?.enumerateDevices || !("capture" in document.createElement("input"))) return
    let active = true
    async function checkCamera() {
      try {
        const devices = await media.enumerateDevices()
        if (active) setCameraAvailable(devices.some(device => device.kind === "videoinput"))
      } catch {
        if (active) setCameraAvailable(false)
      }
    }
    void checkCamera()
    media.addEventListener("devicechange", checkCamera)
    return () => {
      active = false
      media.removeEventListener("devicechange", checkCamera)
    }
  }, [allowCamera])

  function handleUpload() {
    if (!file) {
      toast.error("Choose a file first")
      return
    }
    const sizeErr = attachmentSizeError(file)
    if (sizeErr) {
      toast.error(sizeErr)
      return
    }
    const fd = new FormData()
    fd.set("file", file)
    fd.set("attachableType", attachableType)
    fd.set("attachableId", attachableId)
    startTransition(async () => {
      try {
        const res = await uploadEntityAttachment(fd)
        if (res.ok) {
          toast.success("File uploaded")
          setFile(null)
          onUploaded?.()
        } else {
          showActionError(res)
        }
      } catch (err) {
        toast.error(formatUploadError(err))
      }
    })
  }

  return (
    <div className="grid gap-2">
      <FileDropzone
        files={file ? [file] : []}
        onFiles={(fs) => setFile(fs[0] ?? null)}
        multiple={false}
        compact
        busy={pending}
      />
      <div className="flex flex-wrap items-center gap-2">
      {allowCamera && cameraAvailable ? <>
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" disabled={pending}
          onChange={e => { setFile(e.target.files?.[0] ?? null); e.target.value = "" }} />
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => cameraRef.current?.click()}>
          <Camera className="size-4" />
          Take photo
        </Button>
      </> : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={handleUpload}
        disabled={pending || !file}
      >
        {pending ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Paperclip className="size-4" />
        )}
        Upload
      </Button>
      </div>
    </div>
  )
}

export function AttachmentList({ items }: { items: AttachmentRow[] }) {
  if (items.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">No attachments.</p>
    )
  }
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((a) => (
        <li
          key={a.id}
          className="flex items-center justify-between gap-3 rounded-md border bg-muted/30 px-2.5 py-1.5 text-sm"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{a.fileName}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {formatBytes(a.byteSize)}
            </span>
          </span>
          <a
            href={`/api/files/${a.id}`}
            className="inline-flex shrink-0 items-center gap-1 text-xs font-medium link"
            download
          >
            <Download className="size-3.5" />
            Download
          </a>
        </li>
      ))}
    </ul>
  )
}
