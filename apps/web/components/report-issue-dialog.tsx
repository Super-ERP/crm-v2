"use client"

import * as React from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { showActionError } from "@/lib/show-action-error"
import { reportIssue } from "@/app/(app)/_shared/issue-report-actions"

export function ReportIssueDialog() {
  const formId = React.useId()
  const [open, setOpen] = React.useState(false)
  const [title, setTitle] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [pending, startTransition] = React.useTransition()

  function reset() {
    setTitle("")
    setDescription("")
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    startTransition(async () => {
      const result = await reportIssue({ title, description })
      if (!result.ok) return showActionError(result)
      toast.success(`Issue submitted (#${result.data.number})`)
      reset()
      setOpen(false)
    })
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="text-muted-foreground"
        onClick={() => setOpen(true)}
        aria-label="Report an issue"
      >
        <span className="hidden sm:inline">Report an issue</span>
        <span className="sm:hidden">Report</span>
      </Button>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (pending) return
          if (!nextOpen) reset()
          setOpen(nextOpen)
        }}
      >
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>Report an issue</DialogTitle>
            <DialogDescription>
              Send a bug or suggestion to the CRM support team.
            </DialogDescription>
          </DialogHeader>
          <form id={formId} onSubmit={submit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor={`${formId}-title`} required>
                Title
              </Label>
              <Input
                id={`${formId}-title`}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="What went wrong?"
                maxLength={160}
                required
                disabled={pending}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`${formId}-description`} required>
                Description
              </Label>
              <Textarea
                id={`${formId}-description`}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Tell us what you expected and what happened."
                maxLength={10_000}
                rows={6}
                required
                disabled={pending}
              />
            </div>
          </form>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form={formId} disabled={pending}>
              {pending ? "Submitting…" : "Submit issue"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
