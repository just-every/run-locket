Choose the export that matches what you need to recover or share.

| Output | Use it for |
| --- | --- |
| **Agreements → Saved repository views → Export view CSV** | A spreadsheet of the selected columns and matching agreements the signed-in person can access. The CSV carries displayed field values. |
| **Agreements → Bulk repository actions** | A reviewed round trip for updates to existing agreements, with Locket's row identities and revisions. Use **Export metadata CSV** to create the file for **Re-import corrected metadata CSV**. [Bulk API](https://github.com/just-every/run-locket/blob/main/API.md#reviewed-bulk-repository-operations) |
| **Activity → Export complete archive (JSON with files)** | The owner's inspection export, with Locket records and original file bytes. The API path is `/api/locket/export`. |
| `rer export --output exports/installation.rer` | The archive consumed by `rer import`. It carries the custom field definitions and values, saved views, published approval policy and request snapshots, agreement records and files, and the retained operator identities those records refer to. |

Keep the `.rer` archive and its receipt, the exact source revision including your edition edits, and a private copy of the setup answers and runtime configuration. Source edits such as `src/branding.json` and private settings such as `.dev.vars` travel separately. The archive preserves the owner and operator IDs used by policies and history. The receipt lists excluded tables and columns, including sessions, local developer state and the calendar connection token. Reconnect the calendar after restore and restore the installation's private configuration for any other integrations you use. Keep the archive and configuration in private storage with access restricted to the people authorized to restore them.

## Rehearse recovery in a fresh checkout

From the source installation, pause writes and stop the local application before exporting. Use a new output filename on each run.

```sh
rer dev --stop
(umask 077
 mkdir -p exports
 rer export --output exports/before-upgrade.rer --json > exports/before-upgrade.receipt.json)
git rev-parse HEAD
```

In a separate, empty checkout at the recorded revision, reapply any source changes that were outside Git and copy the archive into the checkout's gitignored `exports/` directory. Install dependencies first, then import **before** claiming an owner or starting `rer dev`. Use the original owner email and your branding answers when you run setup, and let setup select a free local port. Save the answers in a private mode-0600 file inside the destination checkout with a gitignored name such as `.env.setup-answers.json`.

When the source is still at the recorded revision, `git worktree add --detach ../locket-rehearsal HEAD` creates the fresh checkout. Run the restore commands below from that checkout.

```sh
rer install
rer import --input exports/before-upgrade.rer --yes
```

For a same-revision archive comparison, run `rer export` with a new filename immediately after import, before setup updates local sign-in settings. Compare the archived records and original file digests. Export time and the provider sign-in generation can differ. Each export disables provider sign-in in the archive and advances its authority generation. Relink any sign-in provider before enabling it in the destination.

```sh
rer setup --answers .env.setup-answers.json --non-interactive
rer dev
```

Sign in with the destination's own session. Check the saved view and its CSV, open an original file, and confirm that the published rule still names the restored approver.

## Upgrade the restored copy first

Bring the candidate upstream revision into a branch that contains your adaptation. Check the diff under `migrations/core/` from the recorded revision to the candidate. Preserve the history and bytes of previously applied migrations. Reconcile any source-level branding or wording changes and review new setup inputs and release notes. In the rehearsal checkout, stop the app and switch to that branch with its restored data still present. Run `rer install` with the candidate's pinned dependencies and start it with `rer dev`, which applies pending local migrations. If the candidate calls for new setup answers, rerun setup with the original owner and saved local origin. Repeat the application checks. For a published approval policy, check a request created before publication as well as a new request that should match the rule.

A direct import into a newer revision can be refused when an intervening migration backfilled data or the migration ledger differs. Restore at the recorded source revision and then run the forward upgrade against that restored installation. If the upgrade fails verification, keep the source backup and rehearse recovery again in an empty checkout of the recorded revision. Treat the pre-upgrade archive and source as the recovery pair. Reverting Git cannot reverse an applied database migration.

For owner-account updates and hosted archive limits, see [Operations](https://github.com/just-every/run-locket/blob/main/OPERATIONS.md#preview-and-apply-an-owner-account-update).
