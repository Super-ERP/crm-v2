"use client"

import * as React from "react"
import { Mail, Send } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { showActionError } from "@/lib/show-action-error"
import { sendTestEmailAction, type EmailSettingsData } from "./actions"

export function EmailSettingsClient({ data }: { data: EmailSettingsData }) {
  const { status } = data
  const [recipient, setRecipient] = React.useState(data.defaultTestRecipient)
  const [sending, startTransition] = React.useTransition()

  const providerLabel =
    status.provider === "resend"
      ? "Resend API"
      : status.provider === "smtp"
        ? "SMTP Relay"
        : "Not configured"

  function handleSendTest(event: React.FormEvent) {
    event.preventDefault()
    startTransition(async () => {
      const result = await sendTestEmailAction(recipient)
      if (!result.ok) {
        showActionError(result)
        return
      }
      toast.success(`Test email sent to ${result.data.sentTo}`)
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Mail className="size-4" />
                Outbound Email Delivery
              </CardTitle>
              <CardDescription>
                Read-only server environment status for Sales Admin check and manager approval emails.
              </CardDescription>
            </div>
            <Badge variant={status.configured ? "default" : "secondary"}>
              {status.configured
                ? "Active"
                : status.enabled
                  ? "Missing provider config"
                  : "Disabled"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="text-xs text-muted-foreground">EMAIL_ENABLED</p>
            <p className="mt-1 text-sm font-medium">{status.enabled ? "true" : "false"}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Active Provider</p>
            <p className="mt-1 text-sm font-medium">
              {providerLabel} (mode: {status.providerSetting})
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Sender (EMAIL_FROM)</p>
            <p className="mt-1 text-sm font-medium break-all">
              {status.from || "Not set"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Resend API Key</p>
            <p className="mt-1 text-sm font-medium">
              {status.resendConfigured ? "Configured (hidden)" : "Not set"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">SMTP Host & Port</p>
            <p className="mt-1 text-sm font-medium">
              {status.smtpHost
                ? `${status.smtpHost}:${status.smtpPort} (${status.smtpSecure ? "TLS" : "STARTTLS/Plain"})`
                : "Not set"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">SMTP Credentials</p>
            <p className="mt-1 text-sm font-medium">
              {status.smtpHasAuth ? "Username configured (password hidden)" : "Not set"}
            </p>
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">
            Configure email on the host environment: set <code>EMAIL_ENABLED=true</code>,{" "}
            <code>EMAIL_FROM</code>, and <code>RESEND_API_KEY</code> for Resend (or{" "}
            <code>SMTP_HOST</code>/<code>SMTP_PORT</code>/<code>SMTP_USER</code>/
            <code>SMTP_PASS</code> for SMTP). Restart the web service after editing env vars.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Send Test Email</CardTitle>
          <CardDescription>
            Verify live Resend or SMTP delivery before rolling out approval notifications.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSendTest} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="test-email-recipient">Recipient email</Label>
              <Input
                id="test-email-recipient"
                type="email"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="name@company.com"
                required
                disabled={sending}
              />
            </div>
            <Button
              type="submit"
              disabled={sending || !status.configured || !recipient.trim()}
            >
              <Send className="size-4" />
              {sending ? "Sending…" : "Send test email"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
