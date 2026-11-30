import { applyD1Migrations, env, type D1Migration } from "cloudflare:test"
import { inject } from "vitest"

import { AccessTokenInvalidError, type AccessVerifier } from "../src/auth/access"

export function getInjectedMigrations(): D1Migration[] {
  return inject("migrations") as D1Migration[]
}

export async function applyTestMigrations(
  database: D1Database = env.CONTROL_DB,
  migrations: D1Migration[] = getInjectedMigrations(),
): Promise<D1Migration[]> {
  await applyD1Migrations(database, migrations)
  return migrations
}

export type TestBindingOverrides = {
  [K in keyof CloudflareBindings]?: CloudflareBindings[K] extends string
    ? string
    : CloudflareBindings[K]
} & Record<string, unknown>

export function createTestBindings(overrides: TestBindingOverrides = {}): CloudflareBindings {
  return {
    ...env,
    CONTROL_DB: env.CONTROL_DB,
    ENVIRONMENT: "test",
    ...overrides,
  } as unknown as CloudflareBindings
}

export async function generateEd25519Keypair() {
  const keyPair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  const privateJwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey)
  const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey)
  return { keyPair, privateJwk, publicJwk }
}

export function createStaticAccessVerifier(
  tokens: Readonly<Record<string, { subject: string; email: string }>>,
): AccessVerifier {
  return async (token) => {
    const identity = tokens[token]
    if (!identity) throw new AccessTokenInvalidError()
    return identity
  }
}

export interface OperatorRequestOptions<TToken extends string = string> {
  token?: TToken
  method?: "GET" | "POST"
  form?: Record<string, string | readonly string[]>
  json?: Record<string, unknown>
  origin?: string | null
  fetchSite?: string | null
  jsonGuard?: boolean
  accept?: string
  host?: string
  database?: D1Database
}

export function createOperatorRequester<TToken extends string = "owner-token">(
  app: { fetch: (request: Request, env: CloudflareBindings) => Response | Promise<Response> },
  getBindings: (database?: D1Database) => CloudflareBindings,
  defaultToken: TToken = "owner-token" as TToken,
) {
  return (path: string, options: OperatorRequestOptions<TToken> = {}) => {
    const method = options.method ?? "GET"
    const headers = new Headers({
      "Cf-Access-Jwt-Assertion": options.token ?? defaultToken,
    })
    let body: BodyInit | undefined

    if (options.form) {
      const form = new URLSearchParams()
      for (const [key, value] of Object.entries(options.form)) {
        for (const item of Array.isArray(value) ? value : [value]) {
          form.append(key, item)
        }
      }
      headers.set("Content-Type", "application/x-www-form-urlencoded")
      body = form
    } else if (options.json) {
      headers.set("Content-Type", "application/json")
      body = JSON.stringify(options.json)
    }

    if (method === "POST" && options.origin !== null) {
      headers.set("Origin", options.origin ?? "https://control.invalid")
      if (options.fetchSite !== null) {
        headers.set("Sec-Fetch-Site", options.fetchSite ?? "same-origin")
      }
    }
    if (options.jsonGuard) {
      headers.set("X-Control-Request", "same-origin")
    }
    if (options.accept) {
      headers.set("Accept", options.accept)
    }

    return app.fetch(
      new Request(`${options.host ?? "https://control.invalid"}${path}`, { method, headers, body }),
      getBindings(options.database),
    )
  }
}
