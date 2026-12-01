# Adapt Locket for a business

Start with the installed app in a checkout you own. Use a separate checkout
and fresh local data when trying an adaptation. The [Kettle & Crumb example](../examples/kettle-and-crumb/README.md)
walks through the same steps with concrete settings.

## Brand the installed app

Set `name` and `primaryColor` (a six-digit hex colour) in
[`src/branding.json`](../src/branding.json) before launching. Setup also
accepts these as `APP_NAME` and `PRIMARY_COLOR`. The name appears in the Lobby,
sign-in, first-run setup and the signed-in workspace. A custom colour styles
the workspace's primary buttons. The stock colour in the checkout keeps the
default Locket button style. Add the optional `emptyAgreementsMessage`
to tell users what to do on the empty Agreements page. Setup preserves this
copy when it writes the name and colour. Keep the file public and free of
credentials. Restart the local server after changing it. The public run site
uses the seed identity in [`src/identity.ts`](../src/identity.ts). The shared
logo is in [`public/brand`](../public/brand).

Keep the customized source with your business's checkout. A `rer` data
archive carries the stored fields, forms and saved views. To restore into
another checkout with the same appearance, use your branded source there too.
Before committing an adaptation, [regenerate and check the source lock](../RUN-LOCALLY.md#regenerate-the-edition-source-lock).

## Store, find and export a business field

1. Sign in as owner. Open **Library → Custom metadata fields → Manage custom
   fields**. Choose a name, type, applicable agreement types, required stages
   and roles. Use **Pick list** for a fixed set of labels and enter one per
   line. Choose **Draft** if the value should be required when a request is
   created. The value is then required at later stages too.
2. Open **Agreements → New request** and choose an applicable type or published
   form. The field appears in Request details. Existing agreements can be
   updated under **Details and access → Custom metadata** by roles allowed to edit.
3. On **Agreements**, the bottom search box matches visible custom values.
   To list a field as a column, choose **Saved repository views → New view**,
   add the field to **Result columns**, and choose **Apply view**. The same
   field can be used as a filter. Enter a **View name** and use **Save view**
   to keep the definition. Use
   **Export view CSV** to download the displayed columns and rows. View
   sharing respects current agreement and field access.

For API use, create the definition with `field.save`, send the returned ID as
a key in `request.create`'s `customValues`, and use `custom:FIELD_ID` in
repository columns or filters. The ID belongs to the installation.
[Custom metadata API](../API.md#custom-metadata--repo-005) ·
[Saved views API](../API.md#saved-repository-views--repo-007)

## Change the intake workflow

Open **Library → Request form designer** as owner or counsel. Set a form name,
agreement type, required documents, default responsible person and reviewer,
and which roles or groups can launch it. **Save draft → Preview sample →
Publish form**. A published form becomes mandatory for new requests of that
type. If there are multiple published forms for the same type, users can
choose any they are allowed to launch. Existing requests keep their pinned
forms and requirements. Form requirements add to the standard attachments
for that type and must be attached or explicitly waived before review.
[Request forms API](../API.md#versioned-request-forms--intake-002)

Use a custom metadata field for a value you plan to list, search and export.
Use a form question when the answer is part of intake or selects a route.
For round-robin assignment and service levels, use **Agreements → Request
queue → Assignment and service levels** instead.

The installation defaults and business-day rules are US-first. If your
business uses another IANA time zone, record it under **Library → Our
entities** and select that entity in intake. The request inherits
its time zone. For a non-USD agreement value, enter the currency and your own
USD conversion rate. The entity does not change the installation's holiday
calendar or USD reporting.
