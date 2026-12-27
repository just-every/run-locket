# Changelog

## 0.1.9 — 2026-12-27

Renewals explains why a deadline moved: the corrected date, its previous value and the recorded reason stay with the right agreement. Upcoming deadlines are listed by month in each agreement’s own time zone, with overdue ones first. Changing a saved view clears its old results, so an export always matches what is on screen.

Keep rer 0.2.241 and your settings. No migrations.

To go back, serve v0.1.8 again on the same data and settings. Agreements, corrections, reasons, renewal history and saved views stay. The correction notes and the monthly list go away until you return. On v0.1.8, open a changed saved view again before you export it.

## 0.1.8 — 2026-12-12

Business can verify the active owner after setup and revoke a single agent token. Locket retains the owner's first-run review. Installer grant issuance stays closed.

This release adds Orbit and repository imports, playbook drafting, renewal briefs and negotiation, request watches, paper execution scans and reconciliation of returned signing packets.

Upgrade with rer 0.2.241. Back up first and apply all 14 new migrations in order before switching Workers. A synthetic restore retained the counterparty through the three Base migrations. A second round trip retained an active token denial and excluded installer grants. An older archive was refused on a target with a newer denial.

Keep the forward schema, migration ledger, bindings and data during recovery. Keep revocation enforcement active until all denied tokens expire before returning to an older Worker.

<!-- hosted-d1-upgrade -->

## 0.1.7 — 2026-12-02

Signed-in shell shows your company's name: the workspace wordmark, rail, browser titles and staff mail and chat read the name rer setup saves, not Locket.

No database migrations are added in this release.

## 0.1.6 — 2026-12-01

rer 0.2.163: setup finishes inside an agent sandbox that refuses ps.

The agent door moves to Base 729ab12a: no Business token is admitted before a signed policy envelope binds the Business. No database migrations are added in this release.

## 0.1.5 — 2026-11-30

Release carries the site bundle.

No database migrations are added in this release.

## 0.1.4

Locket 0.1.4 is the first release since 0.1.3 to come from main: it carries everything built since, on rer 0.2.134.

- **Connections report their health.** Accounting and calendar connections are monitored through native operations, provider credential expiry is discovered and warned about before it lapses, and signing connection outcomes are observed.
- **Redacted renditions and access exceptions.** Counsel-approved redacted renditions, reasoned repository access exceptions, field custody and access audit diffs.
- **Accounting and execution.** Accounting schedules, confirmed allocation, retained bills compared with the recorded contract value, and execution retrieval from Acrobat and Dropbox under exact owner consent, with separately authorized follow-ups.
- **Agents and models.** Model settings with provenance and monthly usage, cited version-pinned agreement summaries, the signed Business agent door, and per-agent MCP request capacity.
- **Imports.** Enterprise imports and reviewed Ironclad move-in. Imports run on D1 again: the import SQL no longer builds a function call with more than 32 arguments, which D1 refuses.
- **Mail-off Business deployments** are supported, with helpers declared for TypeScript callers.
- **The hosted demo redeploys on each published release.**

### Upgrading from 0.1.3

Back up your data and source changes and exercise a restored copy before adopting. Update to `v0.1.4` and use the same environment and input file for an existing deployment. This release adds 28 forward migrations, 0071 to 0099 (0089 has two files); apply only the ones not yet applied and verify owner sign-in before routing traffic.
