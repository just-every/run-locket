# Locket: agent instructions

Locket is a Run Edit Run seed at just-every/run-locket with the run site run-locket.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Work on Locket

Use `OWNER_EMAIL` and the optional `company` object in setup answers. Include
the approved name, time zone, description, public agreement contact details
and offerings where available. `src/first-run.json` declares what Locket takes.
Use `/app/import` for move-in and the [business adaptation guide](docs/adapt-a-business.md)
for branding, customer fields and intake routes.

Read [CONTRACT.md](CONTRACT.md), [ACCEPTANCE.md](ACCEPTANCE.md), [API.md](API.md)
and [IMPORT.md](IMPORT.md) before changing product behavior. Update touched
clause evidence with `node scripts/contract-docs.mjs write CLAUSE...` and
its `check` mode after the named tests pass. Regenerate the agent registry with
`node scripts/agent-docs.mjs` when `agent-surface.json` changes.

Keep commands in `src/locket/commands.ts` behind the atomic D1 session,
role and record-version recheck. Scope reads through `src/locket/views.ts`.
Preserve exact originals and imported provenance. Require authorized people
to approve agent proposals, confirm terms and authorize provider actions.
Record signature and delivery evidence from the provider. Keep installations
free of sample agreements and templates.

Run affected Worker and D1 tests with `pnpm run test:api`, the archive proof
with `node tests/portable.mjs`, and the declared wall with `rer verify`.
Regenerate `sources.lock.json` last with `node scripts/edition-authoring/cli.mjs lock`.

Lander-Regenerate: node scripts/contract-docs.mjs write EXEC-002 SIGN-002 SIGN-003 INT-001 INTAKE-004 BASE-AGENT-001 BASE-AGENT-002 BASE-AGENT-003 BASE-AGENT-004 BASE-AGENT-005 BASE-AGENT-006 BASE-AGENT-007 BASE-AGENT-008 BASE-AGENT-009 BASE-AGENT-010 BASE-AGENT-011 BASE-AGENT-012 BASE-AGENT-013
