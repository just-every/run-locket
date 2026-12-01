# Saltmarsh Outdoor Co.

Saltmarsh sells camping and paddling gear online and ships from a single warehouse outside Portland, Maine. The warehouse uses three receiving lanes, and the owner reviews supplier commitments of $25,000 or more. Use the existing Eastern time setting. This example uses the installation owner as the approver for a small team.

## Set the brand and supplier wording

Use [branding.json](branding.json) as the starting point for a mode-0600 setup answers file inside the checkout at the gitignored path `.env.setup-answers.json`. Add your `OWNER_EMAIL` privately. Apply [theme.patch](theme.patch) once to set the theme accent, link and focus tokens. The explicit theme accent controls the Lobby and the primary workspace buttons. Keep the theme edit with your source revision.

```sh
git apply examples/saltmarsh-outdoor/theme.patch
rer setup --answers .env.setup-answers.json --non-interactive
rer dev
```

Check the name and green accent at the installed Lobby (`/`) and in the signed-in workspace. Follow the owner's local sign-in link and complete first-run setup. In **Library → Agreement templates → New template**, select **Supplier** and enter the name and body from the `template` section of [settings.json](settings.json). Leave **Fields** and **Clauses** empty, choose **Save draft v1**, then **Approve v1 for use**. Check that the named counterparty is substituted in the draft before sharing it.

## Configure and exercise the field and approval rule

1. As owner, open **Library → Custom metadata fields → Manage custom fields**. Create the `field` in [settings.json](settings.json). Choose only **Supplier**, set **Required at stages** to **Draft**, and enter each pick-list option on a separate line. Leave the owner, counsel, approver and requester edit roles selected.
2. In **Library → Conditional approval rules**, add the `approvalRule` from the same file. Select the installation owner as approver, **Supplier** as agreement type, stage **1**, and minimum value **25000**. Leave the other conditions unrestricted. Save the draft. Preview a Supplier at **24999.99** and confirm it gets no named step, then preview at **25000** and confirm the owner step. Publish.
3. In **Agreements → New request**, choose **Supplier** and the approved Saltmarsh template. Use an invented counterparty and **25000** as the value. Try creating the request with the lane blank, then select **Oversize freight** and create it. The agreement details should show the lane and the draft should contain the warehouse instructions. Before submitting it for review, attach the **Certificate of insurance** and **Form W-9** or record a reason for a legitimate waiver. The agreement's approval section should show the named owner step.
4. From **Agreements**, search for **Oversize freight** in the workspace search. The board should show the matching request. Clear the search and open **Saved repository views → New view**. Enter **Dock appointments** as the name, add a **Receiving lane / Equals / Oversize freight** filter, and select just **Agreement** and **Receiving lane** under **Result columns**. Select **Save view**, then **Export view CSV**, and confirm that both headers and the matching agreement appear.

The requests in this example are disposable verification data. The template, field, saved view and approval rule use the existing application settings and native commands. [Field and routing details](../../docs/field-and-approval-configuration.md)

Rehearse recovery in an empty checkout before merging an upstream release into the adapted installation. Retain the setup answers, theme change and source revision with the archive. Check the field, view and approval rule again after restoring. [Backup and upgrade procedure](../../docs/backup-and-restore.md)
