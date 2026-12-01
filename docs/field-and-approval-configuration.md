# Configure fields and approval routing

## Carry a field from intake into a CSV

As owner, use **Library → Custom metadata fields → Manage custom fields**. Pick the agreement types and roles that can write the field. **Draft** requires a value at request creation. Use **In review** or a later stage when the person creating the request may need time to get the value. Existing requests have blank values until they are filled, and a newly required field can block the next applicable transition. In the agreement details, edit the value under agreement metadata. A changed value withdraws earlier approvals. Field type, applicable types and pick-list options are constrained once there are recorded values, so settle the options on a disposable installation first.

The workspace search can find visible field values. For a typed filter or to show the field as a list column, open **Agreements → Saved repository views → New view**. Add a filter or choose **Result columns**, then **Apply view** or **Save view**. **Export view CSV** uses the applied view's rows and selected column order. Apply again after editing a view if you want to export the new definition. Sharing a view shares its definition. Each user's results depend on their agreement and field access.

For automation, use the ID returned by `field.save` as the key in `request.create.customValues`. Prefix it with `custom:` in repository definitions, including filters, sort and columns. Read current IDs and revisions from authenticated workspace state. [API reference](../API.md#custom-metadata--repo-005)

## Decide whether to publish a request form

Custom metadata appears on applicable requests without publishing a form. If you publish a form in **Library → Request form designer**, new requests of that type must launch through a published form available to the requester. Check the launch roles, groups and departments before publishing. The request keeps the form version and route it started with. The type's default attachments, the form's required documents, and documents added by its matching routing rule all apply before review. Preview both a matching and a nonmatching request and check the required documents in each preview. [Requests and versions](requests-and-versions.md)

## Publish a commercial approval rule

In **Library → Conditional approval rules**, an owner can add a stage for an active installation owner or a person with Locket's Approver role. If using a named employee, invite them and assign that role first. Pick the approver and any conditions. A minimum is in USD and includes the threshold itself. Every filled condition must match. Rules at the same stage run in parallel.

Save the draft, preview a matching and a nonmatching sample, then publish from the previewed revision. Check the result with a request **created after publication**. Submitting a draft that already existed at publication uses its earlier rules. A newer publication takes effect for future requests. To remove a policy for future requests, remove its rule from the draft, then save, preview and publish. Existing requests still use the rule version they captured.

Named steps together satisfy commercial approval when they match. A counsel requirement from an intake form or a legal exception uses its own approval. A rule or delegate assignment grants no access to a restricted agreement. The owner can act with recorded attribution. Before sharing responsibility for a restricted agreement, test access with the selected approver. [Approval commands and state](../API.md#conditional-approval-rules--approve-002)

For automation, use the native owner session. Find the approver's installation-specific ID in `state.operators`. Submit the entire intended rule list to `approval.rules.save` with version `0` for the first draft or `state.approvalRules.version` for an edit. Use the returned revision for both `approval.rules.preview` and `approval.rules.publish`.

[Saltmarsh Outdoor Co. example](../examples/saltmarsh-outdoor/README.md)
