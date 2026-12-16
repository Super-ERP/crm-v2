"use client"

import * as React from "react"
import { MailIcon, RotateCwIcon, SendIcon, ServerIcon } from "lucide-react"
import { toast } from "sonner"

import { EmptyState } from "@/components/empty-state"
import { StatusBadge, statusLabel } from "@/components/status-badge"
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { showActionError } from "@/lib/show-action-error"
import type { EmailStatusSummary } from "@/server/services/mailer"
import type {
  PlatformOutboxCounts,
  PlatformOutboxItem,
  PlatformSystemDiagnostics,
} from "@/server/services/platform-admin"
import {
  drainEmailOutboxNowAction,
  retryAllFailedEmailsAction,
  retryFailedEmailsAction,
  sendPlatformTestEmailAction,
} from "./actions"
import { formatBytes, formatDurationSeconds } from "./format-utils"

export function SystemEmailPanel({
  emailStatus,
  outboxCounts,
  outboxItems,
  system,
  onChanged,
}: {
  emailStatus: EmailStatusSummary
  outboxCounts: PlatformOutboxCounts
  outboxItems: PlatformOutboxItem[]
  system: PlatformSystemDiagnostics
  onChanged: () => void
}) {
  const [recipient, setRecipient] = React.useState("")
  const [sendingTest, setSendingTest] = React.useState(false)
  const [retryingKey, setRetryingKey] = React.useState<string | null>(null)

  const providerLabel =
    emailStatus.provider === "resend"
      ? "Resend API"
      : emailStatus.provider === "smtp"
        ? "SMTP Relay"
        : "Not configured"

  async function handleSendTest(event: React.FormEvent) {
    event.preventDefault()
    if (!recipient.trim()) return
    setSendingTest(true)
    const res = await sendPlatformTestEmailAction(recipient)
    setSendingTest(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`Test email sent to ${res.data.sentTo}`)
  }

  async function handleRetry(tenantId: string, outboxId?: string) {
    setRetryingKey(outboxId ?? tenantId)
    const res = await retryFailedEmailsAction(tenantId, outboxId)
    setRetryingKey(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      `Retried ${res.data.retriedCount} email(s): ${res.data.sent} sent, ${res.data.failed} failed`
    )
    onChanged()
  }

  async function handleDrainAll() {
    setRetryingKey("drain_all")
    const res = await drainEmailOutboxNowAction()
    setRetryingKey(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      `Outbox sweep complete: ${res.data.sent} sent, ${res.data.failed} failed`
    )
    onChanged()
  }

  async function handleRetryAllFailed() {
    setRetryingKey("retry_all_failed")
    const res = await retryAllFailedEmailsAction()
    setRetryingKey(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      `Retried ${res.data.retriedCount} failed email(s): ${res.data.sent} sent, ${res.data.failed} failed`
    )
    onChanged()
  }

  return (
    <div className="grid gap-6">
      {/* Outbound Email & Test */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <MailIcon className="size-4" />
                Outbound Email &amp; Outbox
              </CardTitle>
              <CardDescription>
                Server email transport configuration and cross-organization delivery
                queue.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={retryingKey !== null}
                onClick={() => void handleDrainAll()}
              >
                <RotateCwIcon
                  className={`size-3.5 ${retryingKey === "drain_all" ? "animate-spin" : ""}`}
                />
                Drain queue now
              </Button>
              {outboxCounts.failed > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={retryingKey !== null}
                  onClick={() => void handleRetryAllFailed()}
                >
                  <RotateCwIcon
                    className={`size-3.5 ${retryingKey === "retry_all_failed" ? "animate-spin" : ""}`}
                  />
                  Retry all failed ({outboxCounts.failed})
                </Button>
              ) : null}
              <Badge variant={emailStatus.configured ? "default" : "secondary"}>
                {emailStatus.configured
                  ? "Active"
                  : emailStatus.enabled
                    ? "Missing provider config"
                    : "Disabled"}
              </Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <p className="text-xs text-muted-foreground">EMAIL_ENABLED</p>
              <p className="mt-1 text-sm font-medium">
                {emailStatus.enabled ? "true" : "false"}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Provider</p>
              <p className="mt-1 text-sm font-medium">
                {providerLabel} ({emailStatus.providerSetting})
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Sender (EMAIL_FROM)</p>
              <p className="mt-1 text-sm font-medium break-all">
                {emailStatus.from || "Not set"}
              </p>
            </div>
          </div>

          <div className="grid gap-2 rounded-lg bg-muted/40 p-3 text-xs sm:grid-cols-5">
            <div>
              <span className="text-muted-foreground">Pending</span>
              <p className="mt-0.5 text-sm font-semibold">{outboxCounts.pending}</p>
            </div>
            <div>
              <span className="text-muted-foreground">Sending</span>
              <p className="mt-0.5 text-sm font-semibold">{outboxCounts.sending}</p>
            </div>
            <div>
              <span className="text-muted-foreground">Sent</span>
              <p className="mt-0.5 text-sm font-semibold">{outboxCounts.sent}</p>
            </div>
            <div>
              <span className="text-muted-foreground">Failed</span>
              <p className="mt-0.5 text-sm font-semibold text-destructive">
                {outboxCounts.failed}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Skipped</span>
              <p className="mt-0.5 text-sm font-semibold">{outboxCounts.skipped}</p>
            </div>
          </div>

          <form
            onSubmit={handleSendTest}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="admin-test-email">Send test email</Label>
              <Input
                id="admin-test-email"
                type="email"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="name@company.com"
                required
                disabled={sendingTest}
              />
            </div>
            <Button
              type="submit"
              disabled={sendingTest || !emailStatus.configured || !recipient.trim()}
            >
              <SendIcon className="size-4" />
              {sendingTest ? "Sending…" : "Send test email"}
            </Button>
          </form>

          {outboxItems.length === 0 ? (
            <EmptyState
              title="Queue is clear"
              description="No failed or pending outbox messages across organizations."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Recipient</TableHead>
                  <TableHead>Organization</TableHead>
                  <TableHead>Subject</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Error</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {outboxItems.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="text-xs font-medium">
                      {item.recipientEmail}
                    </TableCell>
                    <TableCell className="text-xs">{item.tenantName}</TableCell>
                    <TableCell className="text-xs">{item.subject}</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={item.status === "failed" ? "rejected" : "pending"}
                        label={`${statusLabel(item.status)} (${item.attempts}/${item.maxAttempts})`}
                      />
                    </TableCell>
                    <TableCell className="max-w-xs truncate text-xs text-muted-foreground">
                      {item.lastError ?? "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {item.status === "failed" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={retryingKey === item.id}
                          onClick={() => void handleRetry(item.tenantId, item.id)}
                        >
                          <RotateCwIcon className="size-3.5" />
                          Retry
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* System Diagnostics */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ServerIcon className="size-4" />
            System Diagnostics
          </CardTitle>
          <CardDescription>
            Read-only runtime, database, migration, and authentication status.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <p className="text-xs text-muted-foreground">Environment</p>
            <p className="mt-1 text-sm font-medium">
              {system.deploymentEnv} ({system.nodeEnv})
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Release Tag / Commit</p>
            <p className="mt-1 text-sm font-medium">
              {system.releaseTag || "Local build"}{" "}
              {system.sourceCommitSha
                ? `(${system.sourceCommitSha.slice(0, 8)})`
                : ""}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Applied Migration</p>
            <p className="mt-1 text-sm font-medium">
              {system.migrationVersion ?? "Unknown"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Database Health</p>
            <div className="mt-1 flex items-center gap-2">
              <StatusBadge
                status={system.dbHealthy ? "active" : "disabled"}
                label={system.dbHealthy ? "Connected" : "Unavailable"}
              />
              {system.dbLatencyMs !== null ? (
                <span className="text-xs text-muted-foreground">
                  {system.dbLatencyMs} ms
                </span>
              ) : null}
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">GeoNames Catalogue</p>
            <p className="mt-1 text-sm font-medium">
              {system.locationCatalogueSource
                ? `${system.locationCatalogueSource}`
                : "Not imported"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Storage &amp; Demo</p>
            <p className="mt-1 text-sm font-medium">
              {system.storageDriver} · Demo banner{" "}
              {system.demoMode ? "ON" : "OFF"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Microsoft Entra SSO</p>
            <p className="mt-1 text-sm font-medium">
              {system.microsoftConfigured ? "Configured" : "Not configured"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Allowed SSO Domains</p>
            <p className="mt-1 text-sm font-medium">
              {system.microsoftAllowedDomains.length > 0
                ? system.microsoftAllowedDomains.join(", ")
                : "Any tenant directory user"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Bootstrap Owner</p>
            <p className="mt-1 text-sm font-medium break-all">
              {system.configuredOwnerEmail || "Not configured"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Runtime Uptime &amp; Memory</p>
            <p className="mt-1 text-sm font-medium">
              {formatDurationSeconds(system.uptimeSeconds)} · RSS{" "}
              {formatBytes(system.memoryRssBytes)}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Gotenberg PDF Service</p>
            <p className="mt-1 text-sm font-medium">
              {system.gotenbergHealthy === true
                ? `Healthy (${system.gotenbergLatencyMs ?? 0} ms)`
                : system.gotenbergHealthy === false
                  ? "Unreachable"
                  : "Not checked"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Uploads Disk</p>
            <p className="mt-1 text-sm font-medium">
              {formatBytes(system.uploadsBytes)} ({system.uploadsFileCount ?? "—"} files)
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
