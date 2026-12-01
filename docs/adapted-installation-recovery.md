# Back up and upgrade an adapted Locket installation

| Output | Use it for |
| --- | --- |
| **Agreements → Saved repository views → Export view CSV** | A spreadsheet of the selected columns and matching agreements the signed-in person can access. The CSV carries displayed field values. |
| **Agreements → Bulk repository actions** | A reviewed round trip for updates to existing agreements, with Locket's row identities and revisions. See [the bulk API](../API.md#reviewed-bulk-repository-operations). |
| `GET /api/locket/export` | The owner's JSON inspection export, with Locket records and original file bytes. |
| `rer export --output exports/installation.rer` | The archive consumed by `rer import`. It carries the custom field definitions and values, saved views, published approval policy and request snapshots, agreement records and files, and the retained operator identities those records refer to. |

Keep three things for a recovery: the `.rer` archive and its receipt, the exact source revision including your edition edits, and a private record of the setup answers and provider configuration. Source edits such as `src/branding.json` and private settings such as `.dev.vars` travel separately from the archive. The archive preserves the owner and operator IDs used by policies and history. Live sessions and local developer credentials are excluded. Keep the archive in private storage with access restricted to the people authorized to restore it.

## Rehearse recovery in a fresh checkout

From the source installation, pause writes and stop the local application before exporting. Use a new output filename on each run.

```sh
rer dev --stop
rer export --output exports/before-upgrade.rer
git rev-parse HEAD
```

In a separate, empty checkout at the recorded revision, reapply any source changes that were outside Git and copy the archive into the checkout's gitignored `exports/` directory. Install dependencies first, then import **before** claiming an owner or starting `rer dev`. Use the original owner email and your branding answers when you run setup, and let setup select a free local port.

```sh
rer install
rer import --input exports/before-upgrade.rer --yes
rer setup --answers /absolute/path/to/private-answers.json --non-interactive
rer dev
```

Sign in with the destination's own session. Check the saved view and its CSV, open an original file, and confirm that the published rule still names the restored approver. For a same-revision rehearsal, compare the restored data before creating test records. You can stop the app and export under a new filename for a second receipt. Archive metadata such as export time can differ. Compare the relevant records and original file digests.

## Upgrade the restored copy first

Bring the candidate upstream revision into a branch that contains your adaptation. Preserve the history and bytes of previously applied migrations. Reconcile any source-level branding or wording changes and review new setup inputs and release notes. In the rehearsal checkout, switch to that branch with its restored data still present, run `rer install` with the candidate's pinned dependencies, then rerun `rer setup` with the saved owner, local origin and private settings so the candidate can apply its migrations. Start the candidate and repeat the application checks. For a published approval policy, check a request created before publication as well as a new request that should match the rule.

A direct import into a newer revision can be refused when an intervening migration backfilled data or the migration ledger differs. Restore at the recorded source revision and then run the forward upgrade against that restored installation. If the upgrade fails verification, keep the source backup and rehearse recovery again in an empty checkout of the recorded revision. Treat the pre-upgrade archive and source as the recovery pair. Reverting Git cannot reverse an applied database migration.

For owner-account updates and hosted archive limits, see [Operations](../OPERATIONS.md#preview-and-apply-an-owner-account-update).
