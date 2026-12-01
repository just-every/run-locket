# Brightpath Physio

Brightpath is a fictional Leeds physiotherapy group with 30 practitioners across
City Centre, Headingley, Horsforth and Roundhay. This example handles commercial
agreements for clinic supplies and services. Use invented supplier records and
keep patient information out of the rehearsal.

## First setup

From a clean company checkout, run
`git apply --check examples/brightpath-physio/brand.patch`, then
`git apply examples/brightpath-physio/brand.patch` before first setup. The
patch sets the setup name, the Lobby and workspace's teal accent, the
workspace header and the empty Agreements page's wording. The workspace
header, button styling and empty-state wording are source edits in this
example. Review and stage the source edits, then follow the
[edition lock steps](../../docs/adapted-installations.md#merge-the-next-seed-release)
before committing on your company branch.

Follow the [local install steps](../../README.md#run-it-locally) with a
fictional owner such as `operations@brightpath.example`. Check the Lobby
and the empty Agreements page, then invite Maya Shah
(`maya@brightpath.example`) as **Requester** from
**Activity → People and access**. In local dev, switch to Maya through the
local sign-in page and accept the invitation. Return as the owner in a separate
browser profile before making the settings below.

## Clinic metadata and purchasing

1. In **Library → Custom metadata fields**, create **Clinic site** as a
   pick list for **Supplier** agreements. Enter City Centre, Headingley,
   Horsforth and Roundhay, one per line. Allow Owner and Requester to edit,
   and require it at the Draft stage.
2. In **Agreements → Request queue → Intake groups and departments**, create a group
   called **Clinic purchasing** with the active owner and Maya. Under
   **Assignment and service levels**, choose Supplier, set Clinic purchasing
   as the team and the owner as lead, and set three business days. This gives
   the purchasing team a shorter response window for equipment and facilities
   work. It uses Locket's current US business-day calendar.
3. As Maya, start a Supplier request for **Treatment couch servicing**, with
   **Dales Clinical Equipment** as the supplier and **Horsforth** as Clinic
   site. Attach an invented draft PDF. On Agreements, search for Horsforth,
   add Clinic site to the list columns, apply the view and download its CSV.
   Check that the row shows Horsforth and that Request queue gives the request
   a three-business-day service level.
4. As the owner, create a restricted Supplier request without granting Maya
   access. Check as Maya that search, list and CSV exclude it and that the
   complete JSON archive is unavailable. Requester is an operational role,
   with request and version writes, so use Viewer for staff who only need
   read access.

## Rehearse the handover

Use the [adapted installation guide](../../docs/adapted-installations.md) with
the Brightpath settings above. Check that Maya can resume requesting supplier
work after restore, that a restricted agreement is still absent for her, and
that a new request gets the three-day service level. Keep a copy of the
supplier draft and compare it with the restored download.

The rehearsal restored a populated v0.1.4 copy and merged v0.1.5 with the
Brightpath source changes intact. The tags have the same migrations. The
metadata changes in the release and the regenerated source lock merged
cleanly. In a separate Git rehearsal, setting a company version in
`package.json` conflicted with both the release version and
`sources.lock.json`. Taking the upstream version and regenerating the lock
resolved both conflicts. After the upgrade, Maya opened the original PDF and
created another Horsforth request under the same three-day rule. A separate
test-only migration added a title index to the restored database. The migration
ledger recorded it and the same role, workflow and document checks passed.
