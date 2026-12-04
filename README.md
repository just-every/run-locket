# Locket

<img src="public/brand/mark.svg" alt="Locket" width="72">

Locket keeps a small business's commercial agreements from request to renewal: approved templates and a clause playbook, negotiated versions, cited review findings, approvals pinned to the exact version, a signature-ready package for the signing service you already use, executed files reconciled on return, obligations and renewal notice deadlines. Agents you invite prepare work; people approve it. MIT licensed.

- Source code: [just-every/run-locket](https://github.com/just-every/run-locket).
- Site: [run-locket.com](https://run-locket.com).
- Run: [Run Locket](https://run-locket.com/run).
- Listing ID: `locket` (the `id` in `seed.json`).
- Stores files: `true`. Agreement originals, attachments, signed copies and certificates persist as D1 artifact BLOB chunks; this seed has no R2 binding.

# Run it locally

Two lines, the same as [run-locket.com/run](https://run-locket.com/run). Install `rer`, the Run Edit Run command (it brings its own Node if you have no Node 22 or later):

```sh
curl -fsSL https://runeditrun.com/install.sh | sh
```

Then start Locket. `rer` gets Locket, installs everything, makes you the owner and prints a link that opens Locket signed in:

```sh
export PATH="$HOME/.local/bin:$PATH"
rer dev just-every/run-locket
```

Already have Node 22 or later? Install the launcher with
`npx -y @runeditrun/rer cli install` and activate it with the PATH line above.
This repository is a runnable edition. If you already cloned it or are working
on a fork, change into that checkout and use `rer dev` without a repository
argument. It installs pinned dependencies, sets up a local evaluation owner
on a free port, starts the app and prints `RER_READY` and a private sign-in
link. See [runtime download and browser recovery](RUN-LOCALLY.md#recover-a-first-launch)
if it stops before readiness.

Run these commands from your checkout to install for a real owner.

```sh
rer install
rer setup --owner-email you@example.com
rer dev
```

Commands that run project work select the exact Node version declared by the
project. They use an exact matching installed runtime or a checksum-verified
copy cached at `~/.rer/node/node-vVERSION-PLATFORM-ARCH/`; when needed on
supported platforms, the runner retrieves the official Node release and checks
its SHA-256 against `SHASUMS256.txt`. It does not change global Node installations.
Set `RER_NODE_AUTO=0` to disable automatic selection. If selection is disabled
or acquisition fails, the command reports a repair invocation in this form:
`npm exec --yes --package=node@VERSION -- node SCRIPT VERB --cwd PROJECT`.
Help, check, describe, doctor and stop do not select or acquire Node.

After `RER_READY`, `dev` prints `RER_SIGNED_IN EMAIL` and `RER_OPEN URL`.
Open that URL on this computer: the app opens signed in as the owner and
finishes first-run setup at `/setup`. Treat the line as a credential.
`dev --as PERSONA` starts as a persona or signed out; legacy `dev --login`
uses the same automatic sign-in. Until first-run
completion is stored durably, app routes send the signed-in owner to `/setup`;
signed-out visitors sign in and return there. Once complete, `/setup` opens the
app or settings. Mail is silently suppressed in local dev and demo.

The saved local port is used; a first setup saves the first free port from 8787. Explicit ports are decimal
integers from 1 through 65535 and must be free; a busy requested port fails
instead of silently moving. Only `127.0.0.1`, `localhost` and `::1` are allowed.
Dev applies the selected host and port to both the listener and runtime bindings;
readiness is bounded and failure stops the owned processes.

Missing non-interactive setup answers exit 3 and name the manifest fields.
Read `rer-setup.json` and pass a private, mode-0600 JSON object keyed by those
names using `rer setup --answers .env.setup-answers.json --non-interactive`.
The answers path is relative to the checkout. An example payload is
`{"OWNER_EMAIL":"owner@example.com"}`. Secret values stay in
private inputs and never go in command arguments. A setup rerun with the saved
owner and origin preserves existing owner/data and exact private settings.
Conflicting saved identity or origin reports an actionable recovery path.
Review reset's exact removal inventory before confirmation; export domain data
first if it should be restored, and import only into an empty destination.

Queue waits report immediately with a reason and numeric one-based position,
then refresh about every 15 seconds while waiting. Package mode has no queue status command; a waiting command reports its live position.

Use the setup prompt instead of `--owner-email` when entering the real owner
mailbox. Open the `RER_OPEN` URL printed by `dev` on this computer; the app opens
signed in as the owner; no email is sent. `dev` serves
live editing with HMR and stays in the foreground on its first invocation; a
compatible repeated invocation reuses the server and exits. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build or verification.

```sh
rer verify
rer reset --yes
rer export --output exports/installation.rer
rer import --input exports/installation.rer --yes
rer deploy
rer describe
```

`rer verify` runs the full build, runtime, API and portability checks, then
checks the production output, including Chromium hydration of public pages.
For quick feedback during an edit, run `pnpm typecheck` and the tests that
exercise your change. The [verification plan](verification.json) lists the suite.

Reset is destructive local cleanup. Import requires an empty destination and
explicit confirmation. Use `rer describe` to inspect the
checkout's actual commands and flags. The maintained pins are Node 22.20.0 and
pnpm 10.12.4. Read `RUN-LOCALLY.md` for data custody, deploy requirements and
remote-transfer support.

## What Locket does

Locket keeps a small business's commercial agreements: requests with their
required attachments, approved templates and a clause playbook, negotiated
versions with comparison, cited review findings, approvals pinned to the exact
version, a signature-ready package for the signing service you already use,
signed files and certificates reconciled on return, confirmed terms and
obligations, and the renewal queue with notice deadlines in your time zone.
Agents you invite prepare work; people approve it. Moving in starts with a
DocuSign archive. See [CONTRACT.md](CONTRACT.md) for the first release and its
boundaries, [ACCEPTANCE.md](ACCEPTANCE.md) for what is proven,
[API.md](API.md) for the API and [IMPORT.md](IMPORT.md) for moving in.

Locket organizes and prepares agreements; it does not give legal advice or
decide whether an agreement is valid.

## Adapt Locket

Run `rer setup --answers PATH --non-interactive` with a private answers file
containing `OWNER_EMAIL` and a `company` object. Use the company's name and
time zone, and optionally add `about`, public contact details and `offers`
(objects with a `name`). The installed home at `/` displays the company's
description and contact links for agreement requests. After the native owner
claim, staff can open the workspace at `/app`. A supported US time zone sets
the initial agreement defaults, and offers can populate an optional
**Service or product** field on new customer requests. Saved owner settings
and customer fields take precedence.

Configure the installed app's brand, make your own agreement fields searchable
and exportable, and publish an intake workflow for your business. Start with
the [adaptation guide](docs/adapt-a-business.md) and the
[Kettle & Crumb example](examples/kettle-and-crumb/README.md).

To adapt an installation, follow [field and approval configuration](docs/field-and-approval-configuration.md)
or run the [Saltmarsh Outdoor Co. example](examples/saltmarsh-outdoor/README.md).
Use [the backup and upgrade guide](docs/backup-and-restore.md) to
rehearse recovering the adapted data and source together.

Use the [agent door registry](docs/agents.md) to discover the company's
declared MCP tools and their scopes.

## Edition notes

Private HTTP routes and Start functions must authorize native sessions inside
every server function, including direct transport calls. Route guards alone are
insufficient. Keep server-only modules and secrets out of client bundles.
Unknown documents and missing assets return real 404s. Keep Queue/Cron handlers
and named Worker exports in `src/server.ts`; the dispatcher only selects HTTP
ownership.

An installed instance's `/` serves the company agreement contact page when
company setup supplies content. Installations without company content use the
Lobby and manual first-run confirmation. `GET /setup/state` reports the native
owner claim. `src/identity.ts` holds the edition identity
(the name from `src/branding.json`, its purpose, tagline, sign-in route and the
run-locket.com origin from `deploy-site.json`). The public run site and
homepage arrive with their own round; see `HOMEPAGE-VARIANTS.md`.

The edition owns `rer-setup.json`, application branding and its installer
adapter. Keep one setup manifest and declare actual answers, defaults, managed
secrets, migrations, build targets, health checks and owner behavior there and
in the adapter. Setup must preserve existing local owner/data and exact private
settings on reruns. Never create a second owner or rotate secrets implicitly.

Local durable data lives in `.wrangler/state`; private settings default to
`.dev.vars` with mode 0600. Local export/import covers data and retained operator
identities. It excludes sessions, private settings and transient runtime state.
The portability test verifies restoration of records and file bytes. Preserve applied migration history
and require forward migrations for schema changes. Remote transfer is supported
only when the adapter covers all required resources.

`deploy --dry-run` builds and validates locally without provider requests. Real
deployment uses the owner-account procedure and requires its private account
credentials, declared migrations and a real verified mail configuration. Local
verification does not establish hosted acceptance, remote health or mail
delivery. See `OPERATIONS.md`, `ONBOARDING.md`, `SEED-COMMAND-CONTRACT.md` and
`RUN-LOCALLY.md` for the implemented requirements.
