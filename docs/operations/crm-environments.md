# CRM staging and production

There is one staging site and one production site, both on Internal-Ops-DB (10.1.10.26). Staging runs the same Docker images, bundle and `deploy.sh` as production, with its own Compose project, database, volumes, secrets and local `deployment_settings`. It is where each release is rehearsed and where users test before it goes live.

| Item | Staging | Production |
| --- | --- | --- |
| URL | https://staging-app.quandatics.com (office network or VPN only) | https://app.quandatics.com |
| Host folder | `/home/internalops/crm-staging-app` | `/home/internalops/quandatics-client` |
| Compose project | `crm-staging-app` | `crm-v2` |
| Gateway port | `10.1.10.26:18093` | `10.1.10.26:8081` |
| Database port (loopback) | `127.0.0.1:15440` | `127.0.0.1:55433` |
| Data | A copy of production, refreshed before each release | Live |
| Platform controls | Own `deployment_settings` row in Postgres (`/admin`) | Production `deployment_settings` (`/admin`) |
| Unreleased modules | Allowed when `ALLOW_UNRELEASED_MODULES=true` | Locked off (`DEPLOYMENT_ENV=production`) |
| Microsoft sign-in | Production's app registration, with the staging redirect URL added | Same registration |
| Email, GitHub issues, offsite backup | Off (no settings) | On as configured |
| Deploy | `SKIP_BACKUP_PREFLIGHT=true ./deploy.sh .env` | `./deploy.sh .env` with signed backup evidence |

## Data rule

Decided 5 Dec 2026: staging holds a **copy of production** so the data steps can be rehearsed and users can test with their own records. This replaced the earlier "synthetic data only" rule. Treat staging like production:
- Office network or VPN only. Share the URL only with the people testing.
- Staff accounts come with the data, so staff sign in with their normal credentials. Every sign-in is cleared on each refresh.
- No email, GitHub issues token or offsite backup target is configured, so staging can't message customers or staff.

Review this rule after Cycle 1. Synthetic data would be lighter if users no longer need to test on their own records.

## Release process (each cycle)

1. **Build** on a feature branch. `pnpm run check` and `pnpm run test:db` pass. Nothing is pushed or deployed until the release is approved.
2. **Refresh staging** a few days before the release window: run `refresh-from-production.sh` (below).
3. **Deploy the release to staging.** Copy the new signed bundle and `release-manifest.json` into the staging folder. Run `./apply-release-manifest.sh .env release-manifest.json <tag>`, then `SKIP_BACKUP_PREFLIGHT=true ./deploy.sh .env`.
4. **Rehearse** that cycle's one-time data steps on staging: dry run, `--apply`, then the verification queries. Note the timings and counts. Fix anything that breaks and repeat from step 2.
5. **User testing** on staging by the sales admin team, with sign-off.
6. **Refresh again** the day before go-live (step 2, then step 3), so the rehearsal counts match production.
7. **Release to production** in the window: freeze edits, back up, deploy with `deploy.sh`, run the same data steps, run the verification queries, back up again.
8. **Record**: keep the data-step reports with the backups and comment on the Linear tickets.

Each cycle's own data steps and decisions go in that cycle's plan, for example `2026-12-04-cycle1-data-migration-plan.md`. That plan points here for staging; it doesn't repeat this.

## Refresh staging

`deploy/staging/refresh-from-production.sh` (a copy sits in the staging folder). Run as `internalops`:

```sh
~/crm-staging-app/refresh-from-production.sh
```

It refuses to run unless the target is `DEPLOYMENT_ENV=staging` in a different Compose project from production. Then it:
1. Dumps production (read only) to `seed/`.
2. Saves staging's own `deployment_settings` row (if present).
3. Stops the staging app and replaces the staging database with the dump.
4. Clears production's settings row (`deployment_settings` / legacy `deployment_control_state`) and every sign-in, and puts staging's `deployment_settings` back.
5. Copies uploaded files (attachments and logos) from production's volume, mounted read only.
6. Keeps the two newest dumps and settings snapshots.
7. Redeploys with `deploy.sh`, which runs migrations and checks HTTP health.

Production health is printed before and after.

## One-time setup (status 9 Dec 2026)

- Done: staging folder, own secrets generated on the server, images and production copy loaded, `deploy.sh` configuration checked.
- Done (9 Dec 2026): Din provisioned internal DNS and HTTPS routing for `staging-app.quandatics.com` -> `http://10.1.10.26:18093` (office/VPN only, using `*.quandatics.com`) and added `https://staging-app.quandatics.com/api/auth/oauth2/callback/microsoft-entra-id` to production's Microsoft Entra app registration.
- Done (9 Dec 2026): `.github/workflows/deploy-staging.yml` deploys verified signed bundles automatically to `https://staging-app.quandatics.com` (`~/crm-staging-app`), while `deploy-production` (`.github/workflows/deploy.yml`) remains strictly manual (`workflow_dispatch` on `main`).
- Local controls: no external control-plane registration or install token is needed. A brand-new environment still needs a locally generated `DEPLOYMENT_ID` UUID (`uuidgen`) in `.env`, while `BACKUP_EVIDENCE_*` keys are skipped when `SKIP_BACKUP_PREFLIGHT=true`. Set `ALLOW_UNRELEASED_MODULES=true` in the staging `.env` if staging needs to test unreleased modules in `/admin`.

## Retired setups

Two earlier staging attempts were removed on 7 Dec 2026: `crm-staging` (`~/crm-v2-staging`, stopped since September) and `crm-review-staging` (`~/quandatics-staging`, database only, synthetic data). Their volumes and configuration are archived in `~/retired-staging-20261207/` on the host. Delete that folder once nobody needs it.
