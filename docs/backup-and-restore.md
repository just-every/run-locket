Locket keeps every record and every file's exact bytes in your own installation. There are two ways to take a copy.

## Export the archive from the app

As the owner, open **Activity** and choose **Export complete archive (JSON with files)**. You get one JSON file holding every record and every file, each with its SHA-256 digest, so you can check later that nothing changed. Keep it somewhere safe; it contains restricted agreements too.

## Back up the whole installation

`rer export` writes the whole installation, people and roles included, to one file you can restore:

```sh
rer dev --stop
rer export --output exports/installation.rer
```

Record the source commit (`git rev-parse HEAD`), the store, the agreement and
file counts, and sampled IDs and file digests. Keep the archive private. Save
your setup answers and private settings separately under their existing controls.

## Restore into an empty installation

Check the source installation's Activity for verified personal-data erasures
after the backup. Stop if one occurred or if you cannot establish the erasure
history. Use a backup taken after the latest erasure. Locket's native erasures
are recorded in Activity, outside the RER erasure journal.

Start from the original source checkout. Set `backup_commit` to the commit you
recorded, `archive` to the backup's absolute path, `restore_checkout` to the
absolute path of a new scratch checkout, and `restore_port` to an unused local
port. Keep outbound delivery disabled for the rehearsal.

```sh
git worktree add --detach "$restore_checkout" "$backup_commit" &&
cd "$restore_checkout" &&
rer install &&
(
  mkdir -m 700 -p exports &&
  stage=$(mktemp -d exports/recovery.XXXXXXXX) || exit 1
  trap 'rm -f "$stage/good.rer"; rmdir "$stage"' EXIT
  install -m 600 "$archive" "$stage/good.rer" &&
  rer import --input "$stage/good.rer" --yes
)
```

After a successful import, put the original owner email and branding in a
mode-0600 setup answers file at `exports/restore-answers.json` in the scratch
checkout. Use local-only settings there, with `MAIL_PROVIDER` set to
`development` and fresh managed secrets. Start the restored installation.

```sh
rer setup --answers exports/restore-answers.json --non-interactive --port "$restore_port" &&
rm exports/restore-answers.json &&
rer dev
```

Resolve any import or setup refusal before starting the restored installation.
Finish first-run setup if prompted. Have current staff sign in and check that
their access matches the intended roles. Compare agreement and file counts
against the backup, then check original links and sampled file digests.
Investigate differences before using the restore. Open a customer page signed
out. Counterparty exchange links depend on the sending session, which the
archive omits. Issue a new link from the restored installation for any customer
who still needs access.

## Recover accidentally deleted drafts

1. Hold writes and outbound jobs. Export the current installation to a separate
   archive for undo. Use Activity to identify the exact accidental
   `draft.delete` events. Record later additions and edits, deliberate
   deletions, and access changes. Apply the erasure check above before staging
   either archive.
2. In an empty donor checkout, use a fresh private directory under `exports/`
   to stage `good.rer` and `later.rer`, each with mode 0600. Pass those
   checkout-relative paths to `rer import --input PATH --journal PATH --yes`.
   Use the latest archive of the same installation as the journal input.
   Remove the staged files after the attempt. Resolve any import refusal
   before continuing.
   Restore the current archive into a separate empty checkout to rehearse the
   repair.
3. Recover only the selected drafts onto the current data. Locket's archive
   importer restores a whole installation into empty state, and creating a
   request through Move in or the API assigns a new ID. If original IDs must
   survive, have a maintainer review a scoped repair against the restored
   backup. For a stopped local D1 copy at the same schema, verify the selected
   drafts and their dependents, including document versions, artifact chunks,
   comments and workflow records. Use the current access policy and audit
   history to determine who may see each recovered draft, including changes
   between the backup and the deletion. Exclude grants that were later
   revoked. Stop if you cannot establish who should have access. Check holds
   and pending external actions before applying the repair. Insert the
   missing rows in one transaction with foreign keys
   enforced, and compare the before and after counts for every affected table
   with the planned inserts. Treat conflicts as a reason to stop and inspect
   the current state before retrying.
4. Prove the repair in scratch. Open the drafts at their original links and
   compare the exact file digests. Check that later work and deliberate
   deletions remain accounted for. Verify access for entitled and revoked
   readers on each recovered restricted draft. Walk the signed-out customer path.
   Apply the tested repair with writers still held, repeat those checks at the
   original address, then reopen writes. Hold the restore if you cannot prove
   those checks or preserve the later work.

## Start again

`rer reset --yes` removes the local installation's data. It lists exactly what it removes before you confirm; export first if you may want any of it back.
