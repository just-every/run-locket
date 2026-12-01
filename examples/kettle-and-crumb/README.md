# Kettle & Crumb

Kettle & Crumb is a fictional independent Auckland bakery. It supplies bread
and pastries to 40 cafés on three early-morning delivery routes. Its
wholesale lead needs to find the contracts for a route when the schedule
changes. The bakery checks the current price list alongside every new café
agreement before review.

## Try the example

Use a fresh local checkout or make a temporary worktree of the branch
containing this example. From that checkout, apply the brand and launch.

```sh
cp examples/kettle-and-crumb/branding.json src/branding.json
rer dev
```

Open the private sign-in link printed in your terminal, finish first-run setup,
and open **Agreements**. Expect the Kettle & Crumb name, a dark green
**New request** button and wholesale guidance on the empty page.

1. In **Library → Custom metadata fields → Manage custom fields**, create
   **Delivery route** using [the field definition](delivery-route.json).
   Select only **Customer**, require it at **Draft**, and enter each route on
   its own line.
2. In **Library → Request form designer**, create **Wholesale café agreement**
   using [the form definition](wholesale-form.json). Select **Customer** and
   enter **Current wholesale price list** under **Required attachments**.
   On a one-person local install, select yourself as both responsible person
   and reviewer. Keep **Commercial approver** as the approval role and choose
   the four launch roles from the definition. Save, preview and publish.
3. In **Agreements → New request**, choose **Wholesale café agreement** and
   add an invented café such as Kauri Street Café. Set **Delivery route** to
   **North Shore**. Add a draft PDF and create the request. Attach the
   standard **Statement of work or order form** under **Required
   attachments** in the agreement's **Document** tab. Submitting for review
   is still blocked until you attach the **Current wholesale price list**.
4. In **Agreements**, search for **North Shore**. In **Saved repository
   views → New view**, add **Delivery route** to **Result columns** and add
   a **Delivery route** equals **North Shore** filter. Apply the view, name it
   **North Shore cafés**, and choose **Save view**. Choose **Export view CSV**.
   The result and CSV include Kauri Street Café's agreement and its route.

For API setup, send the field JSON to `field.save`. Substitute active
installation operator IDs into the form JSON and send it as `definition`
to `form.save`. Pass the returned `id` and `version` to `form.preview`
with `answers: {}`, then to `form.publish` without `answers`. Use the
published `versionId` as `formVersionId` on new customer requests.

For actual use in Auckland, add the bakery's contracting entity with
`Pacific/Auckland` and use `NZD` with a recorded USD rate when entering a
contract value. See the [adaptation guide](../../docs/adapt-a-business.md)
for the local setup and repository paths.
