# Maintaining an adapted Locket installation

Keep business source edits in small commits on the company's branch. Settings
made in the app, such as custom fields, request queue rules, memberships and
roles, live in the database. Git carries source changes such as theme and
wording. A new checkout requires both the company revision and the data archive
to reproduce the installation.

## Hand off to a second person

Open **Activity → People and access** as the owner. Invite the person as
**Requester** if they need to create requests and upload versions, or **Viewer**
if they only read. Confirm the displayed role before the person joins. A
Requester can see accessible non-restricted agreements across the workspace.
For narrower agreement visibility, configure **Agreements → Repository access
rules**, and test the policy with the member's own session. Restricted records
still require separate access.

For a local rehearsal, keep the owner's session in one browser profile. As
the owner, open the checkout's private `RER_OPEN` link in a second profile.
In that profile, open the account menu and choose **Sign out**. On the local
sign-in page, select **Sign in as [name]** to accept the invitation and work as
the member. This works if `rer dev --as person@example.test` stalls while
checking the running app. Hosted users accept their own invitation through the
configured mail provider.

Use the member's session to complete a normal piece of work, such as creating
and finding a request. Verify that a restricted record and its files stay
unavailable, that list exports show only permitted rows, and that whole
workspace export and role changes are refused.

## Restore with the team in place

Use a **fresh checkout at the source revision**, with its own state and free
loopback port. In the source checkout, stop dev, record the commit, and
export to a new file under a private directory outside both checkouts.

```sh
rer dev --stop
git rev-parse HEAD
(umask 077
 rer export --output /absolute/private/path/locket-recovery.rer --json \
   > /absolute/private/path/locket-recovery.receipt.json)
git worktree add --detach ../locket-rehearsal HEAD
```

From the new worktree, install dependencies, import the same file, then
run setup and start dev.

```sh
cd ../locket-rehearsal
rer install
rer import --input /absolute/private/path/locket-recovery.rer --yes
rer setup
rer dev
```

Use your own absolute archive path in both commands. When prompted, supply
the original owner email so setup reconnects the restored owner record.
On first sign-in to the restored copy, finish the local owner confirmation.
The restore summary's file count refers to separate storage objects. Locket's
originals live in D1. Check the export receipt's `lk_artifacts` and
`lk_artifact_chunks` counts and verify downloads in the restored app.

Check the original owner and active member using **new sessions** in the
destination. Compare their roles, group memberships and agreement visibility
with the source.
A pending local invitation may need to be issued again because development
invitation credentials are excluded. Confirm the person's existing row and
intended role before reissuing it. Check one original attachment byte-for-byte
and open a request made before backup, then create a new request as the member
to prove the restored workflow still works.

## Merge the next seed release

Use a rehearsal checkout with the restored data. Stop its Worker and start
from the company's committed revision. Use the new upstream release tag or its
exact commit as the merge target.

```sh
git fetch origin --tags
git log --oneline HEAD..v0.1.5
git diff --name-status v0.1.4 v0.1.5
git diff v0.1.4 v0.1.5 -- migrations/core rer-setup.json pnpm-lock.yaml
git merge --no-commit --no-ff v0.1.5
```

Substitute your upstream remote for `origin` if the company's fork is the
default remote, and use the tags for your actual base and candidate. Review
`CHANGELOG.md` and `RELEASE.json` for the candidate. Keep code and theme edits
from both sides when they touch the same lines. Compare the overlapping hunks
with `git diff --cc`, then check the resulting business name, theme and wording
in the app. Keep the candidate's release metadata if your company has no
separate release scheme. If the company changed dependencies, reconcile
`package.json` first and refresh the pnpm lockfile with the candidate's pnpm.

Keep applied migration names and contents. If the company has a migration with
an overlapping name or number, check the migration ledger in the rehearsal
before choosing a free name for an unapplied migration or writing a forward
repair. Review candidate setup changes before answering any new prompts.

Resolve and stage source files before regenerating `sources.lock.json` with
`node scripts/edition-authoring/cli.mjs lock`. If the source lock itself
conflicts, use the candidate's copy as a starting point, regenerate it from
the staged tree, then stage the regenerated lock. Run
`node scripts/edition-authoring/cli.mjs check` before committing.

Run `rer install` and start `rer dev` against the restored data at its saved
origin so pending migrations can run. Repeat the owner and member checks
above. Stop dev and run `rer check --profile first-party` and
`rer run typecheck` with the seed's pinned tools. Commit the reviewed merge
once the rehearsal passes. If it fails,
keep the original installation and restore its pre-upgrade archive at the
recorded company revision in another empty checkout. A Git revert alone
cannot undo a database migration.
