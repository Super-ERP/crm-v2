# Delivering changes

Merge a PR after its checks pass. The main commit is checked once as an integration gate. The release builder reuses that exact commit's successful verification rather than running the tests a third time.

- ERP changes create the next release tag, build signed images, smoke-test the signed production bundle on the staging runner, then automatically promote the same release tag to deploy-production. PR labels `release:minor` and `release:major` choose the version bump (patch by default); `release:none` skips the release.
- Documentation-only (`docs/`, README) and test-only changes run checks without releasing.

GitHub Actions → deploy-production → Run workflow offers **Deploy latest** and **Roll back**. Deploy latest accepts an optional specific release tag. Roll back requires a prior release tag and is blocked if its database migration version is older than the installed version. Database recovery across migrations uses the existing backup/restore procedure.

The local smoke deployment uses a disposable database and the signed production Compose bundle. It checks migration/startup, HTTP health, and the master password policy. It binds only to localhost and removes its own containers and volumes when finished. Database enforcement tests remain separate gates in `quality.yml`.

Existing persistent staging data is retained, but new releases no longer start a public quick tunnel or change authentication origins.

Three signed image artifacts remain in each ERP release (`crm-web`, `crm-migrator`, `crm-backup`), using existing build caches.

If GitHub misses a post-merge trigger, run the **quality** workflow manually on `main`. A successful exact-commit check resumes the normal release routing.
