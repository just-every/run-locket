# Locket API

The screens and invited legacy agent operators use the native HTTP API. Company agents use the shared `/mcp` door described below. Authenticate with a Base native session (sign in through `/signin`; an agent is an invited operator the owner gave the `agent` role). Commands are same-origin JSON: send `Origin` equal to the installation's origin and `content-type: application/json`.

## Reads

- `GET /api/locket/state` — everything the signed-in person may see: `actor`, `operators`, `parties`, `customFields`, `customValues`, `agreements`, `routes` (required approvals per open agreement), `requirements`, `versions` (with `text` and `digest`), `artifacts` (metadata), `comments`, `templates`, `templateVersions`, `playbooks`, `deviations`, `approvals`, `approvalReminders` (settings, preferences (own; owner sees all), pending approvals with next reminder/escalation times, sent reminders without addresses), `deadlineReminders` (offsets, sent renewal/obligation reminders, escalations, alternates and digests without addresses, provider events), `packages`, `executions`, `terms`, `obligations`, `renewals`, `notices`, `proposals`, `imports` (owner), `access`, `audit`. Rows use database column names. Restricted agreements and their records are absent for people without access.
- `GET /api/locket/clause-library?q=TOPIC` — `{results:[{id,libraryVersionId,libraryVersionNumber,templateName,clauseKey,clauseTitle,variantId,variantLabel,text,notes,ruleKey,rule,playbookVersionId,playbookNumber,acceptanceCount}]}` for approved template/library clauses. Counts are per distinct accessible executed agreement whose current packaged version retains an explicit insertion; ordinary template choices and superseded wording never count.
- `GET /api/locket/search?q=TEXT` — permission-scoped metadata and all-version text search using the repository executor. Results retain `match` (first passage or null) and add `matches:[{versionId,version,start,end,quote,excerpt}]`, one literal case-insensitive hit per matching paragraph/version. Use `definition=JSON` or `viewId=ID` instead of `q` for the same typed filters as `/repository` (including current-version `has_deviations` yes/no and `deviations` clause keys). A passage opens `#agreement/ID/versions/NUMBER/START/END`, unfolding and highlighting the original offsets. No passage is fabricated for a metadata-only hit.
- `GET /api/locket/compare?from=VERSION_ID&to=VERSION_ID` — `{from,to,lines:[{op:"same"|"del"|"add",text}]}` for two versions of one agreement.
- `GET /api/locket/files/ARTIFACT_ID` — the exact stored bytes; header `x-locket-sha256`.
- `GET /api/locket/export` — owner only: `{format:"locket-archive/1",exportedAt,records:{table:[rows]},files:[{...metadata,base64}]}`.

- `GET /api/locket/audit?person=OPERATOR_ID&agreement=AGREEMENT_ID&action=ACTION&from=YYYY-MM-DD&to=YYYY-MM-DD&q=TEXT` — owner/counsel only: `{rows:[audit entries]}`. All supplied filters intersect; UTC start/end dates are inclusive. Add `format=csv` to download the same rows. CSV records an `audit.export` event after selecting its rows; filtering and reading do not add entries. Restricted workspace/search/comparison reads record `agreement.view`; successful artifact downloads record `file.download`.

- `GET /api/locket/portfolio` — permission-scoped portfolio tiles (agreement ids, count, recorded USD cents, missing-value count), lifecycle projections and current-term notice countdowns. The same `portfolio` is included in workspace state.

## Commands

`POST /api/locket/commands` with `{commandId, type, payload}`. `commandId` is a UUID; retrying the same id and payload returns the first result, a different payload is refused (`IDEMPOTENCY`). Success: `{ok:true,result}`. Failure: `{ok:false,error:{code,message,details}}` with 400, 401, 403, 404, 409, 413 or 415. `STALE` means the record changed since it was read; reload and review. Commands that change an agreement after review take its current `version` (the agreement row's `version`). Files are `{filename, mediaType?, base64}` (5 MB each). Dates are `YYYY-MM-DD`; money is a decimal string in USD (`"48000.50"`).

| Type | Who | Payload |
| --- | --- | --- |
| `party.save` | owner, counsel, approver, requester | `{id?, version?, name, entityType?, formation?, registeredAddress?, noticeAddress?, noticeMethod?:"email"|"post"|"courier"|"hand", contacts?:[{name,email,title?}], signatories?:[{name,email,title}], kind:"customer"|"supplier"|"partner"|"other", taxIdKind?:"ein"|"foreign", taxId?, email?}` (an EIN is written 12-3456789) |
| `party.merge` | owner, counsel | `{keepId, keepVersion, duplicateId, duplicateVersion, reason}` — REPO-010: moves the duplicate's agreements and clickwrap acceptances to the kept record in one guarded write, withdraws approvals of agreements still in negotiation, and keeps the duplicate as merged history (`MERGED` on any later edit or merge) |
| `request.create` | same | `{title, type:"customer"|"supplier"|"nda"|"amendment"|"order_form"|"other", partyId? or party:{name,kind,taxIdKind?,taxId?}, value?, currency?, usdRate?, ownerId?, neededBy?, startDate?, timezone?, restricted?, parentId?, relation?, requirements?:[label], templateVersionId?, fields?, clauseChoices?, file?, text?}` → `{id, reference, versionId}`; a recorded counterparty is chosen or matched by name only when the person may see it (otherwise `INVALID` or `PARTY_UNAVAILABLE`) |
| `request.update` | same | `{agreementId, version, title?, value?, currency?, usdRate?, ownerId?, neededBy?, restricted?}` — changing `restricted` needs owner or counsel; a value in another currency needs `usdRate` (US dollars per 1 unit, up to six places); `value_cents` stores the USD equivalent rounded half up, `original_cents` the amount as entered |
| `requirement.add` / `requirement.attach` | same | `{agreementId, label}` / `{agreementId, requirementId, file}` |
| `requirement.waive` | owner, counsel | `{agreementId, requirementId, reason}` |
| `agreement.submit` | owner, counsel, approver, requester | `{agreementId, version}` |
| `version.upload` | same | `{agreementId, version, kind:"upload"|"counterparty", label?, file, text?}` (DOCX text is read automatically) |
| `version.generate` | same | `{agreementId, version, templateVersionId, fields, clauseChoices}` |
| `clause.insert` | owner, counsel, approver, requester | `{agreementId,version,versionId,libraryVersionId,clauseKey,variantId,start,end,quote}` — replace the exact selected current-version passage (or append with equal offsets at text length and an empty quote), creating a new PDF version. Returns `{versionId,number,digest,clauseLibrary}`. The version’s `fields.clauseLibrary` pins the approved library version, exact wording, usage notes, matching playbook version and inserting person/time. Browser and future Word clients share this command and its stale/authority guards. |
| `version.rendition` | same | `{agreementId, version, versionId, file}` — the PDF a DOCX version will be signed as |
| `comment.add` | same | `{agreementId, versionId, body, quote?}` |
| `legacy.import` | same | `{title, type, partyId? or party, sourceSystem, sourceId, file, signed?, text?, ownerId?, value?, restricted?}` |
| `family.link` | owner, counsel | `{agreementId, version, parentId, relation:"amends"|"order_under"|"schedule_to"|"renews"}` |
| `access.set` | owner, counsel | `{agreementId, operatorId, grant:"grant"|"revoke", version?}` |
| `template.create` / `template.revise` | owner, counsel | `{name, type, body, fields:[{name,label,required}], clauses:[{key,title,notes?,ruleKey?,variants:[{id,label,text,notes?}]}]}` / `{templateId, body, fields, clauses}`. Body uses `{{field}}`, `{{counterparty}}`, `{{title}}` and `[[clause:key]]`. |
| `template.decide` | owner, counsel | `{versionId, decision:"approve"|"retire"}` |
| `playbook.draft` / `playbook.activate` | owner, counsel | `{rules:[{key,title,preferred,alternatives:[],prohibited?:[],authority:"counsel"\|"approver",guidance?}]}` / `{id}` |
| `review.run` | owner, counsel, approver, requester | `{agreementId,versionId,playbookVersionId,versionDigest?}` → `{versionId,playbookVersionId,findingCount}`. Run the applicable playbook on the current draft's retained text. A repeat for the same draft digest and playbook reuses the findings. A supplied digest must match the current draft. |
| `review.decide` | owner, counsel | `{agreementId,proposalId,decision:"accept"\|"reject",result?,citation?,explanation?,proposedWording?,reason?}`. Accept a pending finding with optional edits or reject it. A result of `met` or `breached` requires an exact `{start,end,quote}` citation. `undetermined` records counsel's review without creating a deviation. A `null` replacement clears the suggestion. |
| `deviation.add` | owner, counsel, approver, requester | `{agreementId, versionId, clauseKey, result:"met"|"breached"|"undetermined", start, end, quote, explanation, proposedWording?, questions:[]}`; `quote` must equal the version text from `start` to `end` |
| `approval.email` | owner, counsel, approver, requester | `{agreementId,version,versionId,recipientId}` — explicit generic authenticated review link to an active eligible commercial approver who may read the record. The immutable `result` acknowledges the queued request and is identical on concurrent/serial retries; the separate response `mailReceipt` is a current provider-outcome snapshot, including honest local suppression. Retries never send twice. Provider acceptance is not delivery. |
| `approval.remind` | owner, counsel, approver, requester | `{agreementId, version, approverId}` — APPROVE-004 manual reminder to an approver with a pending approval request on the current version; refused with `TOO_SOON` (429, `details.availableAt`) within 4 hours of the last manual reminder for that approver and agreement. Response `mailReceipt` reports the provider outcome as for `approval.email`. |
| `approval.reminders.configure` | owner | `{firstAfterDays:1-30, repeatEveryDays:1-30, escalateAfterDays:1-60, escalationContactId?}` — business-day intervals; the contact must be an active owner or approver. |
| `installation.settings` | owner | `{timezone:"America/New_York"\|"America/Chicago"\|"America/Denver"\|"America/Phoenix"\|"America/Los_Angeles"\|"America/Anchorage"\|"Pacific/Honolulu", rollNoticeDeadlines:boolean, version}` — US-001 installation zone new agreements inherit and the option to roll notice deadlines on a weekend or US federal holiday to the previous business day; switching it re-dates undecided renewal deadlines (`moved` in the result). |
| `preferences.set` | everyone but agents (self); owner (others’ routing only) | `{operatorId, timezone:"America/New_York"\|"America/Chicago"\|"America/Denver"\|"America/Phoenix"\|"America/Los_Angeles"\|"America/Anchorage"\|"Pacific/Honolulu", delegateId?, digest?:boolean, alternateId?}` — the person's US zone (APPROVE-004 business days, RENEW-002 9:00 am reminders), approval delegate (owners and approvers only; receives escalations), daily digest of eligible notifications/reminders, and the alternate member who receives a bounced deadline reminder. Zone/digest are self-only through both preferences doors. An owner may set another person's delegate/alternate only with unchanged zone/digest, atomically checked against concurrent personal changes; routing never creates personal preferences. |
| `deadline.reminders.configure` | owner | `{offsets:[days,...], overdueEscalationDays?:1-60}` — 1-12 different offsets (0-730 days) before each renewal notice deadline and obligation due date; default 90, 60, 30, 7. A RENEW-004 schedule matching the current deadline keeps its own owner and offsets. OBL-002: an overdue obligation's owner is emailed at 9:00 the day after its due date, and its responsible person and commercial approver (else the owner) `overdueEscalationDays` later (default 3). |
| `approval.decide` | by route: commercial owner/approver; exceptions by the rule's authority | `{agreementId, version, versionId, kind:"commercial"|"exception", deviationId?, decision:"approved"|"rejected", reason?}` |
| `package.prepare` | owner, approver, requester | `{agreementId, version, provider:"docusign"|"adobe-acrobat-sign"|"dropbox-sign"|"pandadoc"|"documenso"|"docuseal"|"paper"|"other", recipients:[{name,email,action:"sign"|"copy",signingFor?}]}` → `{packageId, pdfArtifactId, manifestArtifactId, documentSha256}` |
| `package.sent` / `package.void` | same | `{agreementId, version, packageId, envelopeId}` / `{agreementId, version, packageId, reason}` |
| `package.signer.correct` | current signature coordinator with agreement access | `{agreementId, version, packageId, envelopeId, order, name, email, reason, confirmed:true, evidence:file}` → `{packageId, envelopeId, evidenceArtifactId}` |
| `execution.record` | signature coordinators | `{agreementId, version, envelopeId, executedOn, signers:[{name,email,signedAt?}], documentConfirmed, signed:file, returnedDocuments?:[{documentId,file}], certificate?:file}` → `{executionId, status:"reconciled"\|"needs_review", checks}` |
| `execution.resolve` | owner, counsel | `{agreementId, version, executionId, reason}` |
| `term.propose` | owner, counsel, approver, requester | `{agreementId, key:"effective_date"|"end_date"|"auto_renew"|"renewal_term_months"|"notice_days"|"governing_law"|"payment_terms", value, citation:{quote, page?}, reason?}` |
| `term.suggest-renewal` | owner, counsel, approver, requester | `{agreementId, version}` → `{status:"proposed"\|"no_signed_pdf"\|"unreadable"\|"no_new_terms", count}`. Reads the stored signed PDF locally when every page has readable text. It proposes explicit effective and end dates, renewal type and length, and calendar notice days. Each proposal keeps the PDF digest, quoted words and 1-based page. Conflicting values and initial-term-only notice periods are skipped. Use `term.decide` to review each proposal. |
| `term.decide` | owner, counsel, approver | `{agreementId, termId, decision:"confirm"|"reject", reason?}` |
| `obligation.extract` | owner, counsel, approver, requester | `{agreementId, version}` → `{ids, alreadyProposed}`. Reads the agreement’s signed PDF locally and stores unassigned proposals with an explicit date and page citation. |
| `obligation.add` and `obligation.update` | add: owner, counsel, approver, requester; confirm and reject: owner, counsel, approver; done: its owner or those; waive: installation owner | `{agreementId, version?, description, ownerId, dueDate?, recurrence:"none"|"monthly"|"quarterly"|"annually", evidence?:"none"|"file"|"link"|"note", risk?:"low"|"medium"|"high", citation}` or `{agreementId, version?, obligationId, action:"confirm"|"reject"|"done"|"waive", ownerId?, file?, link?, note?, reason?}`. Confirmation of an extracted proposal requires `ownerId` for an active person with current agreement access. Completion requires its evidence kind; waiver requires a reason and records only a local tracking decision. |
| `renewal.decide` | owner, approver | `{renewalId, decision:"renew"|"renegotiate"|"terminate", reason?}` |
| `notice.prepare` / `notice.approve` / `notice.sent` | prepare: owner, counsel, approver, requester; approve: owner, approver (not the preparer unless owner); sent: owner, approver, requester | `{renewalId, recipient, body}` / `{noticeId}` / `{noticeId, method:"email"|"post"|"courier"|"hand"|"portal", sentAt, evidence?:file}` |
| `field.save` | owner | `{id?,version?,name,kind,agreementTypes,helpText,requiredStages,editRoles,options}` — defines or revises typed metadata |
| `field.values.set` | configured field editors | `{agreementId,expectedVersion,values:{fieldId:value,...}}` — guarded metadata edit |
| `proposal.prepare` | anyone with a role except viewer, including agent | `{kind:"intake"|"review"|"family"|"terms"|"renewal"|"custom_fields", payload, evidence:[text], assumptions?}` — payloads are the matching command's payload: intake = `request.create`; review = `{agreementId, versionId, findings:[deviation fields]}`; family = `{agreementId, parentId, relation}`; terms = `{agreementId, terms:[{key,value,citation}]}`; renewal for agents = `{sourceId}` selected by a person (`AGENT-003`); a human may also prepare an ordinary manual notice with `{renewalId, recipient, body}` |
| `proposal.decide` | intake: owner, counsel, approver, requester; review and family: owner, counsel; terms: owner, counsel, approver; renewal: owner, approver; custom fields: the configured field editors — never the preparer unless owner | `{proposalId, decision:"approve"|"reject", reason?, values?}` (custom-field corrections use `values`) |
| `role.set` | owner | `{operatorId, role:"counsel"|"approver"|"requester"|"viewer"|"agent", expectedRevision?}` |
| `import.preview` / `import.apply` / `import.undo` | owner | see [IMPORT.md](IMPORT.md) |

The Terms screen extracts dated deliverables, insurance certificates and recurring reports from readable signed PDF text. It recognizes explicit ISO or English month-first deadline dates and monthly, quarterly or annual cadence. Clauses with an unsupported interval or a custom recurrence date are left for manual review. Each proposal keeps the source quote, page, artifact identity and SHA-256. An insurance certificate proposal requires file evidence to complete. Extraction runs on the recorded signed return or an original marked signed on import. For Ironclad, the reviewed row must say signed or executed and contain a single original. A PDF without readable text returns `UNREADABLE_PDF`. The manual obligation form remains available. Rerunning extraction for the same source skips passages already proposed or decided. Confirmation requires an assignee who can read the agreement and its obligation details under the current field policy. Assignment, personal lists and reminders begin only after confirmation.

Invite people and agents with Base's `POST /auth/invite` `{email, displayName, role:"member"}` as the owner, then `role.set`.

An approved template version is the library version; each insertion pins that immutable version identity. Clause variant identities may be `preferred`, `fallback1`, `fallback2`, and `walk-away`. `ruleKey` defaults to the clause key. Template authoring supports `Notes:`, `Rule:`, and `Notes[variantId]:` lines. Recorded template-selection and negotiation-insertion provenance survives later uploaded/generated versions only while their text retains the exact inserted wording; it participates in the version digest. Acceptance requires a reconciled/accepted execution whose document check passed and whose package pins the current version and digest. Counts respect agreement visibility.

Local review checks literal, case-sensitive wording in the retained version text. An exact prohibited match takes precedence over preferred or alternative wording. State exposes one visible review proposal per applicable rule, identified by `local_playbook_id`. The payload pins the draft version and its digest. Its single finding has a `{start,end,quote}` citation or `null` if inconclusive. Citation offsets count UTF-16 code units. State marks pending findings `stale` when the draft version, its digest, or the applicable playbook changes. `review.decide` preserves the original suggestion. It records an accepted met or breached result on the resulting deviation, and an inconclusive result in the proposal's outcome. Only an accepted breach adds an exception approval. Applying local findings as redlines requires the same reviewed draft digest.

### Review an uploaded draft at intake

Owner, counsel, approvers and requesters with full document field access can send same-origin JSON `{file}` to `POST /api/locket/intake/draft-preview`. It reads DOCX main-body text or the PDF text layer inside the installation and saves nothing. It returns `{fingerprint,sourceSha256,suggestions,entityId?,incomplete}`. Each suggested `counterparty`, `entity`, `term` or `governingLaw` has a `value` and `quote` with a PDF `page` or DOCX text `line`, both one-based. Entity suggestions match the installation's recorded legal names. Ambiguous or missing values are omitted. The preview examines up to 200,000 text characters and 50 PDF pages. Unavailable document text or exceeded reading bounds set `incomplete`.

To confirm reviewed suggestions in the same signed-in session, include the same `file` and `draftReview:{fingerprint,confirmed:true,term?,governingLaw?}` in `request.create`. Send the final party and entity through the standard request fields. Empty term or law clears that draft detail. Locket re-reads the bytes and refuses a changed file or suggestion fingerprint. The initial version's `fields.intakeReview` records the original digest, cited suggestions, final values and confirmer. The original download retains the exact uploaded bytes and history records the confirmation. Term and law are saved as draft details for human review. Lifecycle terms and deadlines use their existing confirmation workflow.

## Start requests by email (INTAKE-003)

Configure a mailbox on your self-hosted mail relay and set
`LOCKET_EMAIL_INTAKE_ADDRESS` to that address. Set
`LOCKET_EMAIL_INTAKE_SECRET` to a unique high-entropy value of at least 32
characters on the Worker and relay. Use the private Worker bindings, or
`.dev.vars` for a local installation. Once configured, **New request** shows
the address. **Request queue → Held intake email** lets the owner review
held mail, download its original attachments and dismiss it. To turn held
mail into a request, use **New request** and the normal intake form.
Locket holds the email with its original files if a form, access policy or
contracting entity requires a manual decision, or if the first Word attachment
cannot be read.

The relay sends HTTPS `POST /api/locket/email-intake/inbound` with
`Authorization: Bearer <relay secret>` and `Content-Type: application/json`.
Send the actual envelope recipient as `recipient`, the outer sender's single
mailbox as `from`, and `senderVerified: true` only when the relay authenticated
that specific mailbox, for example through authenticated submission with a
sender bound to the relay account. A From header, text inside a forward, or
domain verification alone does not establish the operator's identity. Use
`false` when verification is unavailable.

Send the outer RFC `messageId` in angle brackets and the immediate
`inReplyTo` in the same format when present. Preserve those identities
across deliveries. Include optional `subject` and plain `text` and up to
10 `attachments` in message order. Each attachment is
`{filename,base64}` and may contain up to 5 MiB. The JSON body is limited to
9 MiB. The first PDF or DOCX becomes the original version. The installation
keeps the other files and subsequent reply attachments as supporting files.
Replies attach only when the verified original requester replies to a
stored message on their open draft. The relay should deliver parent messages
before replies.

A successful delivery or exact retry returns `{ok:true}` for both attached
and held mail. Retry transient failures with the same envelope. A 409
`STALE` is transient, while a 409 `IDEMPOTENCY` means the same sender and
message identity were reused with different content. The regular
`request.email.confirm {agreementId,version,title,partyId? or party}` command
records the confirmed title and counterparty. The owner may remove a held
message and its bytes with `email-intake.dismiss {id}`. No automatic reply is
sent.

## Published terms and clickwrap (`SIGN-004`)

Owner/counsel use `clickwrap.publish` with `{name,kind:"tos"|"dpa"|"partner",siteOrigin,body}` for version 1, then `{termsId,version,body,requireReacceptance:true|false}`. `version` is the terms record's current revision from state. Publishing trims outer whitespace and appends immutable UTF-8 text and its SHA-256; it never rewrites an earlier version. A required version prompts every account again; an optional revision preserves acceptance of the most recent required version.

The hosted review is `GET /api/locket/clickwrap/terms/TERMS_ID`. It refuses framing, displays the exact text, version, digest and identity, and requires an unchecked checkbox followed by **Accept**. A Base current-session user accepts as that account and email; agent-role accounts are refused. A missing Base session returns through sign-in; an invalid external assertion is never replaced with Base authentication. The same request through the API is `POST /api/locket/clickwrap/accept` with `{commandId,termsId,versionId,digest,accepted:true}`. Origin must be this installation and content type JSON. `POST /api/locket/clickwrap/show` `{termsId}` returns `{terms,identity,required}`. A changed current version is refused; reload and review before accepting.

For the customer's own website users, configure the optional server-only `CLICKWRAP_SIGNING_KEY` secret (32 or more characters) through private setup answers or the declared deployment secret. Share it only with the website's server; never ship it to its browser, log it or place it in a URL. No Locket account is needed for these users. The website server reads `GET /api/locket/clickwrap/published/TERMS_ID` and signs the following JSON as `base64url(UTF8(JSON)).base64url(HMAC-SHA256(key, firstSegment))`:

```json
{
  "installationOrigin": "https://contracts.example.com",
  "siteOrigin": "https://customer.example.com",
  "termsId": "published-terms-id",
  "versionId": "exact-published-version-id",
  "digest": "exact-published-sha256",
  "signerId": "website-account-id",
  "email": "person@example.com",
  "nonce": "fresh-random-value-at-least-16-characters",
  "issuedAt": 1792396800000,
  "expiresAt": 1792397100000
}
```

Times are Unix milliseconds, with a maximum ten-minute lifetime and no future issuance. `siteOrigin` must exactly match the terms' configured HTTPS origin (localhost may use HTTP). The site's server must derive signer ID and email from its authenticated user. Each nonce is consumed atomically once. Retrying the same command UUID and payload returns its first outcome without another acceptance; a new command cannot reuse that nonce. Site actor identities encode the site origin and signer ID as an unambiguous pair. Tokens pin installation origin, site, terms and version, so a new version requires a fresh assertion. These identities are recorded and shown as **site-asserted identity (not identity-proofed)**. The key never grants authoring, linking, search or export access.

Load `<script src="https://contracts.example.com/api/locket/clickwrap/embed.js"></script>` on the website, then call `LocketClickwrap.mount(element,{termsId,identity:signedAssertionFromYourServer})`. This adds a review link opening the hosted page in its own window. The assertion travels in a URL fragment, is removed from the address immediately, and is sent only in `Authorization: Bearer ASSERTION` on same-origin JSON show/accept calls. It is never a query parameter. The embed never accepts silently or in a frame. To use the HTTP API instead, send that Authorization header on show and accept with the same explicit consent fields and installation Origin. External requests use no Base cookies.

Every acceptance keeps account, email, identity kind, exact version/digest, server time, transport IP (empty when the transport supplies none), user agent, hosted page shown, and originating site. Caller-supplied evidence fields cannot override them. `GET /api/locket/clickwrap/acceptances?q=TEXT&terms=TERMS_ID&party=PARTY_ID` searches them; add `format=csv` to export matching evidence. Owner/counsel see all; other Base users see only their own Base-session acceptances. External assertions grant no acceptance-record reads. Owner/counsel link an acceptance to an existing visible counterparty through `clickwrap.link` `{acceptanceId,currentPartyId:null|PARTY_ID,partyId}`. Linking is audited separately from immutable acceptance evidence. Publishing, accepting, linking and exporting are audited. The complete owner archive includes all three clickwrap tables; `rer export`/`import` also includes the product tables through its existing portability policy.

For local configuration, keep the owner-only answers JSON inside the checkout (for example `.rer/local/clickwrap-answers.json`, mode 0600), with `CLICKWRAP_SIGNING_KEY` set to a server-only random key. Run `rer setup --answers .rer/local/clickwrap-answers.json --non-interactive`; this explicitly updates that optional setting while preserving existing owner and other private settings. Omit the field to preserve it; an explicit empty value disables the external door. Hosted operators provide the declared optional secret through the deployment environment or private environment file. The key is never included in product archives or rendered pages.

## Personal deadline calendar (`RENEW-003`)

Use the signed-in browser session to call `preferences.calendar.enable` or `preferences.calendar.revoke` with `{}`. Each person manages one subscription. Workspace state exposes `personalCalendarEnabled`. A signed-in `GET /api/locket/calendar/subscription` returns `{url}` for the current subscription.

Calendar clients fetch that private URL without a session. The `text/calendar` response uses current agreement access and field restrictions. It includes undecided notice deadlines, agreement ends and confirmed open obligation due dates, using the agreement's time zone. Dates may move under the same event UID. Revoking the subscription invalidates the URL, and creating another subscription issues a new URL. A revoked or invalid URL returns 404.

Personal subscriptions are available to human workspace roles. Fetches of restricted agreement deadlines record an attributed agreement view. Account deactivation revokes the link permanently. Workspace exports exclude personal calendar subscriptions, so a restored installation requires a fresh subscription.

## Bulk renewal schedules (`RENEW-004`)

Owner/approver starts a whole-selection operation with `renewal.bulk.start` and `{agreementIds, ownerId, offsets}`. Repeated sequential `renewal.bulk.next` `{operationId}` requests preview the next internal batch; the final status is `reviewed`. The UI performs that sequence as one action and shows progress. State exposes only the actor's currently visible `reminderOperations`, so a reload can resume the same operation. After review, sequential `renewal.bulk.next` `{operationId, apply:true}` requests apply batches until `done`; a refused batch leaves earlier completed batches recorded, with resumable progress. There is no user-facing selection count cap; each internal batch holds at most 100 agreements.

The internal batch door `renewal.bulk.preview` accepts `{agreementIds, ownerId, offsets:[90,60,30,7]}`. IDs must be imported agreements visible to the actor; the active reminder owner must also be able to read every selected agreement. The result is a durable 30-minute preview with `tracked` current-term deadlines and `skipped` reasons (including missing confirmed terms, expired and terminated agreements). Offset instants are 09:00 in each agreement's zone. Past offset times are retained and labeled; they are never represented as delivered reminders.

After reviewing it, `renewal.bulk.apply` `{previewId}` applies exactly that actor's preview. Changed agreements/deadlines, lost access, an inactive owner or an expired/applied preview refuse the operation. Each guarded batch stores the selected owners and offsets, bumps tracked agreement revisions and audits every tracked/skipped outcome. `/api/locket/state` returns the person's visible `reminderSchedules`; later agreement or lifecycle changes mark a stored schedule `needs_review`. Applying sends no email (`deliveryStatus: "not_delivered"`); RENEW-002 then reminds the schedule's owner at its offsets while the schedule matches the current deadline, and its `deadlineReminders` messages and events are the delivery record.

## Approved notice delivery — RENEW-006

`notice.prepare` freezes a PDF letter and its recipient before `notice.approve`; state exposes `noticeLetters` with the artifact identity and SHA-256. An existing draft without a letter uses `notice.letter` `{noticeId}` first. Download it through the ordinary authenticated `/api/locket/files/{artifactId}` door. An existing approval without a frozen letter cannot be emailed: prepare and approve a new notice.

`notice.email` `{noticeId}` queues a one-use send to the approved recipient with the approved PDF attached. The installation must use Resend with its existing `MAIL_API_KEY`/`MAIL_FROM` and optional `NOTICE_RESEND_WEBHOOK_SECRET` configured through setup/deploy. The immutable command result is queued; `noticeDispatches` carries accepted/suppressed/rejected/rate_limited/uncertain/sending outcomes separately. No automatic retry follows an interrupted or uncertain call. Local/demo mail is suppressed and the notice stays approved, not sent.

Subscribe the Resend endpoint `/api/locket/notice-events/resend` to `email.delivered`, `email.bounced`, `email.delivery_delayed`, `email.failed` and `email.complained`; it records events for notices and for RENEW-002 deadline reminders (a first bounce of a reminder is retried once to an alternate recipient). This public POST door requires the real `svix-id`, `svix-timestamp` and `svix-signature` headers and validates the unmodified request body. It takes no session or browser Origin; signature timestamps have a five-minute tolerance. Events must match the stored message ID and exact recipient. `noticeEvents` retains history; provider reports never determine legally effective service.

The manual `notice.sent` payload accepts `trackingNumber` for `post` or `courier`. `notice.tracking` `{noticeId,trackingNumber,status:"unconfirmed"|"delivered",deliveredAt?,detail}` records subsequent manual evidence; delivered requires an ISO instant after sending, no later than now, and a note. Existing delivered evidence is immutable. `noticeTracking` and the event history distinguish these human records from signed provider events. State, downloads and complete archives use existing access and audit rules.

## Saved repository views — REPO-007

`view.save` `{name,definition,sharedRoles}` creates a private or role-shared definition. Include `{id,version}` to update your own current revision. `view.delete` `{id,version}` deletes your own definition; `view.pin` `{viewId,pinned}` changes only your own pin. Every human role may manage these preferences; agents are read-only. State returns only readable `savedViews`, parsed definitions/audiences, current revisions and the caller's personal pin.

A definition is `{query,filters:[{field,operator,value}],sort:{field,direction},columns:[field,...]}`. Field identities and kinds are the shared catalogue in `src/locket/repository-fields.ts`. Operators are `eq`, `contains` (text only), `gte`, `lte`; all filters match, bounds are inclusive, text comparisons ignore case, and USD decimal inputs compare as exact cents. Date values are ISO calendar dates; creation and update dates are UTC. The `department` text field uses the current department name: explicit owner classification takes precedence over the pinned intake department answer. Unclassified agreements have null. Agreement visibility is applied before department query, filters, sorting, projection and CSV; a department label grants no access. Current term and notice fields use the existing confirmed-term projection, never a proposed value. Sort uses identity to break ties and puts missing values last in either direction.

`GET /api/locket/repository?viewId=ID` executes a readable definition against the caller's currently visible agreements. Alternatively supply `definition=` with its JSON encoded as a query parameter for an unsaved preview. Results contain the definition, selected ordered column metadata, rows with only those column values and `evaluatedAt`; money values are integer cents. Add `format=csv` for the same executor's rows and order, formatted USD, quoted cells and formula-safe text. Sharing a definition never grants agreement access; private preferences remain hidden except in the complete owner archive. REPO-005 and REPO-009 inherit custom fields, real group audiences and field restrictions before those capabilities ship.

## Custom and scheduled reports — REPORT-002

`report.create` `{name,viewId,groupField,frequency:"weekly"|"monthly",format:"csv"|"pdf",firstAt:"YYYY-MM-DDTHH:mm",recipients:[operatorId,...]}` snapshots a readable saved view. `firstAt` is a future local minute in the installation's time zone, captured on the schedule. Each human can create personal schedules and stop their current revision using `report.stop` `{id,version}`; agents cannot write.

`GET /api/locket/reports/ID` returns the creator's freshly scoped groups and rows; `?format=csv` or `?format=pdf` downloads the same report. Dates group by calendar month; totals are integer USD cents, with missing amounts counted separately. Workspace state returns only the caller's `reports` and `reportDeliveries`. The hourly scheduler generates each recipient's attachment with their current access, preserving the captured local time across DST and clamping month-end. A provider-accepted status does not confirm mailbox delivery. Local/demo sends are suppressed; interrupted attempts are visible and never automatically resent.

## Personal notifications — NOTIFY-001

Workspace state includes `notifications.preferences` (`inApp`, `email`, `digest`, `timezone`) and the signed-in person's currently accessible `items` with generic kind, authenticated agreement link, read time and honest email outcome. No other person's inbox, delivery address or preferences appears here. Agent reads return an empty inbox.

`notification.preferences` sets those four fields for the current human only, preserving existing reminder delegates/alternates. `notification.read` `{id}` marks an accessible own item read. `comment.add` accepts `mentionIds:[operatorId,...]`: active humans with current agreement access, checked again in the command batch. Text such as `@counsel` alone never selects a recipient.

Request/responsible-person and confirmed-obligation assignments, pending commercial/exception approvals, explicit mentions and manual signature handoff/void/execution create new events in their business batch. Existing explicit approval emails, approval reminders and deadline reminders consult the same channel/digest choices. The hourly scheduler claims one own-zone daily digest at the first tick at or after 09:00; items arriving after that claim wait for the next local day. All pending source state, current authority/access and preferences are checked again in the claim. Replays, concurrent schedulers and uncertain provider outcomes cannot automatically send the same item again. Provider acceptance remains distinct from mailbox delivery; local/demo sends are suppressed. Deadline digests retain their original signed provider-event and alternate-bounce evidence through a real digest parent.

### AGENT-003 prepared notices

`notice.source {agreementId, quote}` lets a human select an exact executed text passage against the confirmed decision/deadline and recorded counterparty email/notice address. `notice.agent.prepare {sourceId}` prepares the labelled frozen PDF; agents may prepare but never select or approve. `notice.schedule {noticeId, pdfDigest, recipient, method, sendLocal}` approves the exact draft and a future local `YYYY-MM-DDTHH:mm` in the agreement zone with more than one hour of lead. Ordinary approve/email commands refuse these drafts. The hourly scheduler claims email once, or makes the approved courier ready for ordinary `notice.sent`/`notice.tracking`. `notice.acknowledge {noticeId, detail}` records actual recipient acknowledgment separately. State exposes scoped `noticeSources` and `noticePlans`; the archive retains both. Signed failures and missing acknowledgment create a separate courier draft needing another approval, plus a persistent decision-maker alert and preference-controlled notification. No uncertain email is automatically resent; all evidence remains subject to counsel's assessment.

## Browser revisions and comment threads — NEG-004

`version.edit` `{agreementId,version,versionId,text}` saves the current document text as a new PDF/version, retaining attributed before/after changes in `fields.browserEdits` and invalidating earlier approvals. It uses the existing document-edit authority, agreement revision and current document identity. The original bytes remain unchanged.

`comment.add` accepts `start,end,quote` for a selected passage, or `parentId` to reply to an open root on the same document version. Explicit `mentionIds` retain NOTIFY-001 delivery controls. `comment.resolve` `{agreementId,commentId,revision}` resolves a root using the current thread revision. Workspace state and the complete owner archive retain replies, resolver and resolution time. These commands use existing comment authority and agreement access checks.

## Signed-PDF text comparison — AGENT-006 (partial)

For a single signable document, `execution.record` parses the packaged PDF and the returned PDF locally and includes a `text` check. Its `comparison` records status (`matched`, `changed`, `unreadable`), approved and returned page counts, and both readings of each differing page. Whitespace is collapsed per page. Other characters and page order remain significant. Missing or different pages and unreadable text require owner or counsel to accept with a reason via `execution.resolve`. The comparison and immutable files survive acceptance and archive export. PDF text matching checks readable text only.

For a multi-document return, send the main PDF as `signed` and map each additional signed PDF to its document ID from the sent manifest in `returnedDocuments`. The `packet_documents` check contains `documents` with each approved artifact ID, returned artifact ID (null when missing), and the text and structured field checks. Missing attachments, changed text, unreadable PDFs and failed field checks hold execution for review. Assignments to a reference or unknown document, repeated document IDs and reused signed PDF bytes are refused.


`execution.record` also retains `checks[check="signature_fields"].inspection` with `status` (`present`, `incomplete`, `unavailable`, `not_detected`) and `fields` (`name`, `kind`, first widget `page` or null, `state`). The exact-name/kind union of required signature fields and required text fields labelled/named “initials” from both PDFs is checked, so removing an approved field or its required flag still holds execution. Empty/missing/malformed fields, duplicate names, XFA and unreadable forms require the existing `execution.resolve` reasoned acceptance. Nonzero signature Contents plus structurally bounded ByteRange, or nonblank initials text, proves presence only; no cryptographic validity, identity or visual-mark verification is claimed. No detected required fields retains the existing text/manual reconciliation path with an explicit limitation. Files are never rewritten; field evidence is immutable through resolution and is retained by the existing state/access/archive doors. General visual detection and OCR remain gaps in AGENT-006.


## Family recorded-value analysis — AGENT-005 (partial)

`GET /api/locket/families/AGREEMENT_ID` adds `conflicts` to the existing family result. Each entry has `key` and `candidates`, each retaining the confirmed `term` (including its citation) and visible `source` agreement. Only executed/imported family members contribute. Keys with multiple distinct exact stored values are reported; proposed/superseded values and inaccessible members do not contribute. This compares recorded values, not unrecorded document text or legal precedence.

For a `notice_days` difference, each candidate has `noticeDeadline` with `date`, `at` (Unix milliseconds), `endDate`, `timezone` and `baselineAgreementId`, or null when the parent has no current notice deadline. All alternatives use that parent’s projected current-term end and zone plus the existing installation business-day option. The comparison alone leaves renewals, obligations and governing selections as recorded. The notice candidates continue to show what each original document says after counsel confirms the governing period.

## Workflow performance (REPORT-001 observed-workflow slice)

`GET /api/locket/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD&type=nda&entity=ID` returns current-access-scoped request throughput grouped by current type/entity, observed completed-stage visits (count, medianMs, nearest-rank p90Ms), current approval and signature waits, source request identities, and unknown current stage starts. `from`/`to` include the entire UTC day; malformed or reversed dates are refused. Opened uses creation time, completed the first observed execution, visits their exit, and waits their request/dispatch time. Imported history is excluded, repeat visits count separately and open visits do not enter duration statistics. Historical stage starts are never invented. Workspace state includes scoped `workflowHistory`; complete archives retain it. Team/SLA and cancellation reporting remain unfinished.

## Custom metadata — REPO-005

The owner creates or revises a field with `field.save` `{id?,version?,name,kind,agreementTypes,helpText,requiredStages,editRoles,options}`. Kinds are `text`, `number`, `money`, `date`, `pick_list`, `yes_no`, `person`, and `counterparty`. Agreement types are the existing request types. Pick-list options are distinct text entries; other kinds use an empty options list. Stage names are `draft`, `in_review`, `approved`, `out_for_signature`, and `executed`; a requirement continues at later stages. Imported history uses the executed-stage checks when native metadata is recorded. Editing uses exactly the owner-selected human roles, including the owner only when selected. Agents prepare proposals. Definition updates require their current revision; recorded fields retain their type, agreement types and options so existing values cannot silently change meaning.

`request.create` and `legacy.import` accept `customValues:{fieldId:value,...}`. `field.values.set` `{agreementId,expectedVersion,values}` edits an accessible agreement and records the editor and time. An explicit `null` clears an optional value; omission preserves it. Yes/no uses JSON booleans, numbers use finite JSON numbers, dates use real ISO calendar dates, references use existing active person/current accessible counterparty identities, and money enters as an exact decimal-dollar string with at most two decimal places. State exposes `customFields` definitions and permission-scoped `customValues` rows, whose `value` is JSON; stored money is integer cents. False and zero count as filled. All changes repeat definition, agreement, session and role checks in the guarded batch. Value changes withdraw earlier approvals and return an approved agreement to review; fields required for review, approval, signature handoff or execution cannot be bypassed by direct commands.

`proposal.prepare` supports `kind:"custom_fields"` with `payload:{agreementId,versionId,values,citation:{quote,start,end}}`, plus the ordinary evidence and assumptions. The citation matches the current document exactly; executed records also use the existing signed-text citation checks. Preparation changes no recorded value. A human permitted to edit every proposed field decides it through `proposal.decide`; approval may supply `values` correcting exactly the proposed fields. Current document, agreement and definition revisions are rechecked. Accepted values become cited confirmed `custom:FIELD_ID` key terms usable by the existing explicit family governing selection. A later metadata correction supersedes its prior cited term, making a selected old source visibly stale. The proposal retains its original preparer and human decision.

Repository and saved-view definitions use `custom:FIELD_ID` in the same query, filters, sort and ordered columns as standard fields. USD uses exact cents, date bounds are inclusive, and numeric comparisons preserve numeric order. Yes/no filters use `yes` or `no`; person and counterparty values search/filter by their currently scoped labels. Missing values stay missing and sort last; unknown field identities are refused. The same executor provides scoped CSV and report grouping/CSV/PDF. The Library configures definitions; intake, native legacy import, agreement details, proposal decisions, family terms, saved views and reports expose the typed controls. Built-in provider extraction remains REPO-004.


## Versioned request forms — INTAKE-002

Owner-only `audience.save {id?,version?,name,kind:"group"|"department",memberIds:[]}` records explicit active-member launch audiences. It grants no agreement access. Owner/counsel `form.save {id?,version?,definition}`, `form.preview {id,version,answers}` and `form.publish {id,version}` use guarded draft revisions. Publish returns an immutable `versionId` and version number; later publication leaves existing requests unchanged.

A definition has `name`, `type`, `fields`, `requirements`, `launch:{roles,audienceIds}`, `defaultRoute:{ownerId,reviewerId,approvalRole:"approver"|"counsel"}` and ordered `rules:[{name,when,route,requirements}]`. Questions have stable `key`, `label`, `kind` (text, number, money, date, pick_list, person, counterparty, file), `required`, `options`, and optional `when`. Conditions use `{field,op:"eq"|"gt"|"gte"|"lt"|"lte",value}`; numeric ordering applies to number/USD fields. Conditions within a question/rule all match; the first matching rule wins. Standard inputs are `type`, exact USD-equivalent `value`, selected `department` ID (current own membership at launch), and `region`. Hidden answers never affect routing.

`request.create` accepts `formVersionId` and `formAnswers`. It requires a current published version and current launch permission, derives responsible person/route server-side, validates visible typed answers and keeps uploaded question files byte-for-byte. Required documents continue through the existing attachment/review door. Types with a published form require one; generic request creation cannot bypass its rules. Routing inputs, value and responsible person cannot be edited on that request. Owner/counsel still manage drafts even without launch permission. Selected roles/groups/departments grant launch by OR. No reviewer or audience acquires restricted agreement access automatically.

State exposes permitted `intakeForms`, management/own `intakeAudiences`, published `intakeFormTypes`, and agreement-scoped `requestForms` snapshots. The complete owner archive retains audiences, memberships, drafts, published versions, answers, routes and exact file bytes. New connectors and renewal workflows inherit these checks before creating requests.


## Request queue — INTAKE-006

Owner-only `queue.configure {type,version,audienceId,leadId,businessDays}` configures a group rotation and a 1–60 US-business-day service level. `version:0` creates the rule. Existing requests retain their assignment/deadline snapshot. `request.create` atomically advances the guarded cursor; restricted records skip members lacking existing access. All native requests acquire `requestQueue.work` with assignee, team, lead, due/warning instants, working stage and SLA state. Existing responsible-person assignment stays distinct.

`request.reassign {agreementId,version,assigneeId,reason}` and `request.stage {agreementId,version,stage,reason}` use current request authority (requester, responsible person, owner/counsel) and agreement/session guards. Working stages are intake, drafting, negotiation and approval before signature. Reassignment requires a current active colleague who already reads the agreement. `request.cancel {agreementId,version,reason,note?}` closes an unexecuted request, withdraws decisions, closes local packages and stops pending reminders. Reasons are `deal_lost`, `no_longer_needed`, `duplicate`, `replaced`, `other`; other requires a note. Manual provider envelopes must be voided separately with their provider; no remote void is claimed. Owner/counsel `request.reopen {agreementId,version,reason}` restores draft/review, resets the SLA interval and retains history without restoring approvals/packages.

State exposes scoped work and `requestQueue.cancellations`. `/api/locket/analytics` includes inclusive-period cancellation events by reason/stage, including later reopenings. The owner archive retains all queue records. Unconfigured default deadlines flag only; saving a team rule enables lead escalation. The existing hourly scheduler records each configured SLA warning/breach once and uses NOTIFY-001 personal preferences, generic links, current access and one-use delivery claims.


## Repository access — REPO-009 (policy pending)

Owner-only `repository.access {version,enabled,grants,hiddenFields}` explicitly configures the policy. A grant has `{audienceId,types,departmentIds}`; an empty department list means any department. Current group/department membership and agreement type/department must match after enabling. This intersects restricted-record access; it grants no restricted access on its own. Owner/counsel keep full access. Owner-only `agreement.department {agreementId,version,departmentId}` classifies a current agreement. Otherwise its published-form department answer is used.

Hidden fields are `value`, `pricing_schedules` and `custom:FIELD_ID`, selected separately for approver/requester/viewer/agent roles. State exposes `fieldAccess` and removes hidden structured values. Search and CSV operate after redaction; hidden filters/sorts are refused. Conservative custody pending ct approval withholds unredacted files, comparisons, arbitrary text/evidence, reports and consequential business commands for affected roles. It never redacts or rewrites original bytes. Personal view/notification/preferences commands remain available.

`view.save` accepts `sharedGroups:[AUDIENCE_ID,...]` beside role sharing. The owner may select any current group; other creators select their current groups. Reads, execution and pins recheck current membership. State includes current `shared_groups`. Every write repeats policy revision, session/role and record guards; notification claims and scheduled report snapshots use the same current agreement predicate. Whole-installation owner archives retain policies, classification, group shares and all original data.


## Conditional approval rules — APPROVE-002

Owner-only `approval.rules.save {version,rules}` drafts rules without changing publication. Each rule has `{id?,name,approverId,escalationId?,order,when:{type?,minimumValue?,departmentId?,risk?,dataProcessing?,findingKey?}}`. Minimum USD value is inclusive and exact to cents. Risk is low/medium/high/unknown; data processing is a boolean; findingKey matches a person-recorded current breached/undetermined finding. All conditions match; equal order numbers run in parallel. `approval.rules.preview {version,sample:{type,value,departmentId?,risk,dataProcessing,findingKeys}}` records a preview of that revision. `approval.rules.publish {version}` requires it and publishes an immutable version. A native request captures the current publication, including explicit no-rules, when created. Upgrades backfill older native requests with no-rules snapshots so new publication cannot reroute them.

`approval.inputs {agreementId,version,risk,dataProcessing}` records human routing answers on native requests without a published form, invalidating prior approvals. A published form retains its original department/risk/data_processing answers and rejects this override. Other native departments use the owner's `agreement.department` classification. A later publication never changes an existing request's snapshot; recorded value/context changes re-evaluate that snapshot and withdraw old decisions.

`approval.availability {operatorId?,version,away,delegateId?}` records an active commercial approver's own availability; only the owner edits another person. Named away delegates must remain active commercial approvers with existing agreement access, and cannot self-approve their own request unless owner. `approval.decide` uses `kind:"commercial",deviationId:"rule:RULE_ID"` for a configured step; later orders require all earlier orders approved. Named steps together satisfy ordinary commercial approval; counsel routes and legal exceptions remain separate. The owner retains explicit override authority with attribution. State `ruleDecisions` retains principal, rule, actual actor/acted-as and availability revision beside the ordinary exact-version approval.

State exposes scoped `approvalInputs`, `rulePending`, `ruleReminders`, own/owner `approvalAbsences` and owner-only `approvalRules`. Named-rule waits also appear in the existing approval-reminder state and workflow analytics. `approval.rule.remind {agreementId,version,stepId}` uses the existing working roles and four-hour limit; its receipt distinguishes provider acceptance, suppression, digest waiting and uncertain outcomes. The hourly scheduler uses APPROVE-004 intervals, each current recipient's zone, delegate-first escalation to the rule contact or owner, and NOTIFY-001 generic personal notifications/claims. Every claim checks the current agreement version, document/context, availability, role, policy and access. Changing/deciding the work stops old pending sends; all records survive the owner archive.

## Verified erasure and draft retention

- `person.erase.preview` (owner): `{email,verified:true,method,receivedOn,reason}`. Methods: `established_channel`, `in_person`, `verified_letter`; reasons: `privacy_request`, `legal_request`, `other_verified_request`; received date: ISO day. Returns exact record/field IDs, a fingerprint, retained records with authorizer/reason, and every affected draft's file/version IDs. Saved previews mask old personal field values and never persist a free-text request reason.
- `person.erase` (owner): `{previewId,fingerprint,email,draftDispositions:[{agreementId,action,reason}]}`. Every listed draft needs explicit `delete` or `retain`; retention reasons are `legal_hold`, `business_retention`, `request_scope` or `legal_retention`. Held drafts must be retained for `legal_hold`. Recomputes the exact fingerprint, refuses changed state, minimizes whole-word contact/comment/notice/notification matches, revokes affected exchange links, disables operator email notifications and preserves sign-in identity. Receipt lists every held/retained-by-law record and draft disposition with a random request identity. The private erased-address block list uses an independent random installation AES key, excluded from workspace state and included only in the owner’s complete archive. Exact whole-address checks refuse re-entry at party.save, request.create, legacy.import, import.preview and import.apply (which rechecks the immutable reviewed originals); containing but different addresses are accepted. Every contact-writing transaction fences concurrent erasures, including import-kit apply batches and intake proposal approval. A proposal prepared before erasure is rechecked against the live block list when approved.
- `erasure.reseal` (owner): `{}` upgrades old sign-in-secret-bound block entries to the private random installation key and rewrites old 16-hex replacement addresses in mutable unheld contacts/comments/notices/notification addressing to random tokens. Run before rotating SESSION_SECRET on an upgraded installation. If rotation already happened, restore the old secret for this upgrade; legacy ciphertext fails closed. Held records, original files and audit stay unchanged. Original addresses no longer available from historical hash-only erasures cannot be reconstructed; those re-entry blocks remain a documented gap. Results expose counts only. Protect the complete owner archive, which carries the private key and block list together.
- `hold.set` (owner/counsel): `{agreementId,version,holdVersion,active,reason,reviewOn?}`. Setting requires an ISO review date; holds never expire automatically and overdue review is shown. Only counsel releases while active counsel exists; otherwise the owner may release. First hold uses `holdVersion:0`. Current agreement/field visibility applies; SQL also refuses held agreement/file removal.
- `draft.delete` (owner): `{agreementId,version,reason}`. Deletes only an unexecuted draft (including one explicitly imported as an unsigned draft) and its dependents/files; imported contracted originals remain retained after later negotiation versions; active holds and linked child agreements refuse deletion. Audit history remains.
- `retention.configure` (owner): `{version,days}`. First rule uses `version:0`. Elapsed-day expiry never automatically authorizes destruction. `legacy.import` accepts `draft:true` only when `signed` is false, recording the importer’s explicit unexecuted-draft declaration; an unknown or signed legacy copy remains retained as imported. The hourly scheduler reminds the owner of unreviewed expired native or explicitly declared imported drafts; duplicate runs do not send another event for the same rule/draft revision.
- `retention.preview` (owner): `{}` returns `{id,candidates:[{id,version,title}]}` for up to 100 eligible expired drafts, excluding executions, held/linked drafts and imported contracted custody. Reminder selection also excludes previewed and already-reminded revisions before its 100-row limit.
- `retention.apply` (owner): `{previewId,reason}` applies exactly that owner’s unchanged preview under the current rule. Changed/deleted/held drafts refuse the transaction.

Workspace state includes permission-scoped `legalHolds`, plus owner-only `retentionRule` and `erasures`. The complete archive retains these records, private encrypted re-entry checks and previews. ERASE-001 remains PARTIAL: the scoped privacy role belongs to ERASE-001 on REPO-009 access roles; historical hash-only re-entry protection and compressed-PDF-only discovery remain unproved.

## Workflow performance

`GET /api/locket/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD&type=TYPE&entity=ID&team=ID` applies intersecting filters and current agreement access. Hidden-field roles are refused. It returns `stages` (intake/drafting/negotiation/approval/signature elapsed medians and nearest-rank P90), `observedStatuses` (legacy status observations), `groups` (opened/completed ids by current type/entity/team), `approvalWaits`, ranked `approvers`, `signatureWaits`, `serviceLevels` (known generation intervals, breaches, on-time closes and open intervals), `canceled` and `cancellationGroups`. Unknown historical starts are explicit. Workspace/archive include `workflowStages` and `workflowServiceLevels`; opening/reopening snapshots the business-day SLA, and execution/cancellation closes that interval. Working-stage handoffs use `request.stage`; submission enters approval and approval completion enters signature, including awaiting dispatch. Period semantics are shown on the dashboard.

## Reviewed bulk repository operations

- `repository.bulk.select`: `{agreementIds:[ID]}` or `{definition}` or `{viewId}` freezes up to 5,000 visible record revisions, returning `operationId`. Human editors with full field access only.
- `repository.bulk.preview`: `{operationId,changes}` or `{operationId,csv}` starts an exact dry run. Change keys: `title,type,value,needed_by,start_date,timezone,entity,department,groups,owner,restricted,custom:FIELD_ID`. Value inputs use decimal USD/custom money; optional nulls clear fields. Existing field/access/entity authority applies.
- `repository.bulk.review`: `{operationId}` validates bounded batches until `remaining:0`. No business record changes.
- `repository.bulk.next`: `{operationId}` applies or reverts bounded reviewed batches until `remaining:0`, reporting skips without changing those records. Every changed agreement gets an attributed audit linked to the operation.
- `repository.bulk.revert`: `{operationId}` prepares prior values from a completed operation for guarded restoration using `next`. Unrelated later edits remain; conflicting changed fields skip.
- `repository.bulk.propose`: `{agreementIds|definition|viewId,changes,evidence:[TEXT],assumptions?}` records a proposal without changing business records. Agents cannot apply/revert. `repository.bulk.proposal.decide`: `{operationId,decision:"review"|"reject"}` lets a human adopt for a separate exact dry-run review/application or reject it.
- `GET /api/locket/repository/bulk` lists own operations and currently readable proposals. `?operationId=ID&offset=0` returns up to 50 currently visible diffs/outcomes and summary counts. `&format=csv` exports a fresh selection’s metadata; keep `agreement_id` and `version` for re-import. `&format=zip` streams selected original/signed/certificate files with a digest manifest. All reads recheck current access.

Agreement group assignment intersects current group membership with restricted/type/department grants. Native draft deletion removes its bulk snapshots along with other native dependents; legal-hold and retained audit rules remain in force.

## Counterparty exchange (ct-approved plain-rendition boundary)

Owner/counsel designate `version.audience` (`{agreementId,version,versionId,audience:"internal"|"external",confirmExternal:true}`) and `comment.audience` (same, with `commentId`) before disclosure. Making content internal revokes frozen renditions. `exchange.send` takes `{agreementId,version,versionId,recipientEmail,contactConsent,channel:"email"|"link",token,expiresAt,confirmCleanRendition:true}`. The caller creates a random 32-byte lowercase hex token and keeps it only in memory; the server stores its hash and returns no token. Open `/exchange#TOKEN` without an account. The plain external DOCX removes source formatting, metadata and embedded comments; original files stay unchanged. `exchange.revoke` takes `{agreementId,version,exchangeId,reason}`. `GET /api/locket/exchanges?agreementId=ID` returns scoped sender history and audience controls.

The public JSON POST doors `/api/locket/exchange/open`, `/download`, `/comment` and `/upload` require same-origin `Origin` and `Authorization: Bearer TOKEN`, with no session. Mutations take `{commandId,payload}`; comment payload is `{body,quote?}`, upload payload `{file}`. Every use rechecks the current scoped grant, including the sender’s live session, role and agreement access. Access ends if the sender signs out, their session expires or their authority ends; the send form and exchange history disclose this. Replies are attributed to the designated contact; possession of the capability and the sender address do not verify identity. Counterparty comments and uploads are external automatically. Returned PDF/DOCX originals are stored byte-for-byte as counterparty versions; earlier approvals stop counting.

Postmark sending uses optional private bindings `POSTMARK_SERVER_TOKEN` and `MAIL_FROM`. Email outcome is read from exchange history; provider acceptance does not establish mailbox delivery. Local development/demo suppresses sending. For attachment replies, configure `POSTMARK_REPLY_DOMAIN` and private `POSTMARK_INBOUND_SECRET`; Postmark ReplyTo becomes `locket+TOKEN@DOMAIN`. This reply address carries the full view/download/comment/upload capability of the secure link; anyone CC’d on or forwarded the reply can use it. The sender is told this before sharing and in exchange history. A reply-only token is not yet implemented. Configure the inbound webhook at `/api/locket/exchange/inbound` with HTTP Basic username `locket` and the secret as its password (a trusted gateway can use Bearer). It accepts the provider’s `OriginalRecipient`, `From`/`FromFull`, `MessageID`, `StrippedTextReply`/`TextBody` and `Attachments` envelope, records a provider-authenticated reply to the scoped address from the designated contact’s address; sender identity not verified. It validates the designated address and scoped token, and atomically records up to ten PDF/DOCX files totaling at most 6 MB as consecutive versions. MessageID/content idempotency prevents duplicate attachment versions. All three Postmark settings are optional private bindings in deploy.json; provide them by environment name when deploying. Secrets belong in the installation’s private Worker bindings, never source or URLs.

Workspace `versionAudiences` and `commentAudiences` provide permission-scoped disclosure designations without changing stored version/comment rows; omitted designations are internal. The private version/comment screens label that boundary and identify incoming comments by the designated contact, including the erased-person replacement after a verified erasure.


### Renewal briefs and the read-only QuickBooks foundation

The owner uses `accounting.link {agreementId, version, vendorId, consent:true}` to authorize reading a supplier vendor’s USD bills into the agreement brief. Configure optional server-only `QUICKBOOKS_ACCESS_TOKEN`, `QUICKBOOKS_REALM_ID` and `QUICKBOOKS_SANDBOX=true` for an Intuit sandbox (otherwise production). Tokens are never accepted in product payloads or returned in state/archive; refresh an expired token on the server. Reads use the fixed Intuit query endpoint, bounded 100-row pages, inclusive effective/start/record-date through the agreement-zone snapshot date. Each bill id/vendor/date/currency/amount is validated; unavailable/incomplete data never becomes a zero total. This release records incurred bill totals and outstanding balances separately, without inferring contract allocation or payments.

`renewal.cap.confirm {agreementId, version, value, citation:{quote,page?}}` uses the existing executed-document citation and human confirmation authority. `renewal.brief.configure {agreementId, version, leadDays, decisionMakerId}` is owner-only. The hourly trigger prepares at the configured lead time before the currently projected notice deadline; `renewal.brief.prepare {agreementId}` safely requests the same snapshot. `renewal.workflow.open {briefId, decision:renew|renegotiate, title, formVersionId?, formAnswers?, customValues?}` is the named decision-maker/owner’s explicit action; it uses the current request-creation handler, preserves source restrictions and group boundaries, repeats erasure re-entry checks on answers/brief text/PDF, links `renews`, freezes the form/rules and attaches the exact brief PDF. No provider write, supplier message or termination notice is automatic. A changed source/configuration requires a new brief. `renewalBriefs`, `renewalBriefSettings` and `accountingLinks` join permission-scoped state; immutable PDFs and records join the complete owner archive. Brief state/downloads require current access to every included source, including copied attachments on a renewal request.


### Renewal negotiation mandates (AGENT-004)

From the current renewal brief, the named decision-maker or installation owner
can set an annual USD target and walk-away price, an inclusive range of whole
months, and the permitted wording variants for each placed clause. The mandate
pins an approved amendment template for the agreement's contracting entity.
Use `annual_price` and `term_months` in the body or Word marks. Locket can
also fill `agreement_reference`, `counterparty`, `title` and the standard
entity fields. A Word template with a repeating pricing table needs a different
drafting workflow. The native intake form and custom field requirements apply
when creating the amendment.

- `renewal.mandate.set {briefId, revision, templateVersionId, targetPrice, maximumPrice, minimumMonths, maximumMonths, clauseLimits}` saves a new revision. Start at revision `0`. Limits map each placed clause key to its allowed variant IDs.
- `renewal.offer.propose {briefId, mandateId, termMonths, clauseChoices}` drafts a first offer using the target annual price. The selected term and each clause position must fit the current mandate. The draft enters the same review as a counteroffer response.
- `renewal.counter.record {briefId, mandateId, previousRoundId?, annualPrice, termMonths, clauseChoices, counterReference, additionalChanges?}` records the supplier's exact structured offer and a correspondence excerpt or reference. Each clause choice is a template variant ID or `null` for other wording. A price above the walk-away, a term outside the range, a disallowed choice, or `additionalChanges:true` escalates without a reply draft. If the owner records the escalation for another decision-maker, Locket alerts them through their notification preferences while they retain access to the brief. An in-range response keeps the offered term and wording. It keeps a price at or below target and otherwise proposes the midpoint, rounded down to a cent.
- `renewal.response.review {briefId, mandateId, roundId, decision:approve|reject, reason?}` records the human's decision on the exact pending response, including populated clause wording. Rejections require a reason. Resolve a pending response before recording another counteroffer or revising the mandate. If an older pending round has no saved message, reject it and record the counteroffer again to prepare a reviewable response.
- `renewal.response.sent {briefId, mandateId, roundId, sentReference}` records manual sending of the current approved draft. Keep a sent-item reference or excerpt. New rounds retain the exact draft text and who recorded sending and when.
- `renewal.offer.accept {briefId, mandateId, roundId, offer:counteroffer|response, acceptanceReference, formVersionId?, formAnswers?, customValues?}` records which in-range terms the parties accepted after response approval. Acceptance of Locket's proposal requires a sending record. The command creates one linked, restricted amendment draft for the current renewal term and fills it from the selected offer. A revised notice deadline for the same term does not allow a second amendment through this workflow. It follows the existing agreement approval and manual signature steps. The governing family value can be selected from the signed evidence through the usual cited confirmation.

Negotiation reads are limited to the owner and named approver with full field
access and access to the brief's source agreements. Linked amendments inherit
those source-access requirements on every read. The screen keeps earlier
mandates and rounds for review. A person sends approved messages outside
Locket and records sending, replies, and acceptance in Locket.

### Word-authored templates

`template.word.upload {name,type,file,entityId?}` (owner/counsel) retains a source DOCX byte-for-byte and drafts v1; `{templateId,file}` creates a new version of that template. `template.word.mark {versionId,revision,marks:[{name,label,kind:field|optional,start,end,quote,required}]}` records exact UTF-16 offsets in `wordTemplates.source_text`; fields remain inside one paragraph and may cross formatting runs, while optional clauses select a whole paragraph. Overlaps are refused except fields contained in an optional paragraph. Names are unique lower-case identifiers. Marking a draft increments its revision and clears its preview. `template.word.preview {versionId,revision,fields,clauseChoices}` uses explicit sample answers, returns populated text and an artifact id, and retains a downloadable DOCX. Optional choices are `include`/`omit`; absent choices default to Include. Required answers inside an omitted paragraph are not required by the command. `template.decide` requires a preview of the current Word marking revision before approval. Approved/retired sources and markings never change; text-only revision of a Word template is refused.

Existing `request.create`/`version.generate` populate approved Word templates through the same fields/clauses door. The generated original DOCX is kept, includes its template/provenance in the version identity and preserves every untouched OOXML part. Selected values inherit their first run’s formatting. ZIP size/bounds/CRC and supported-source validation fail explicitly rather than flatten the source. Active content, external relationships, tracked changes, Word fields and text boxes require cleanup in the source editor before upload. Source/preview files inherit the shared Library read policy. A generated Word version needs a person-reviewed editor-exported PDF through `version.rendition` before signing; adding it withdraws earlier approval, and `package.prepare` uses only its exact newly approved bytes. There is no implicit Word-to-text-PDF signing conversion. Word source/preview records and files join the complete owner archive.


`template.word.pricing {versionId,revision,tableIndex,prototypeRow,totalRow}` selects zero-based main-document table/row indexes while a Word template is draft. `wordTemplates.table_inventory` supplies the source row text and indexes for the UI. The prototype row and later total row each need at least two cells; fields/optional markings may not overlap those changing rows. This selection increments the marking revision and clears its preview. Source body rows from the prototype through the row before the total are replaced with one clone per supplied item; the first cell receives description/quantity/unit price, the last receives its USD line total, and the total row’s last cell receives the grand total. Other table and package formatting remains intact.

For a configured pricing table, `template.word.preview`, `request.create` and `version.generate` require `lineItems:[{description,quantity,unitPrice}]`. Quantities are positive integers up to 1,000,000, unit prices are exact nonnegative decimal USD, and there are 1–100 items within the existing file limit. Unsafe/overflowing amounts, missing items and invalid quantities are refused before saving. Normalized items and exact cents totals join the version identity. Requesters can add/remove items in both intake and later template generation. Word-generated versions expose the existing signing-PDF attachment control; adding that reviewed PDF invalidates older approval. INTAKE-004/LINK-003 must feed this same validated input when connected line-item sources ship, while SIGN-005 retains signature-field placement.

### Start a request from Orbit

The owner configures `ORBIT_ORIGIN` and `ORBIT_TOKEN` as private Worker bindings
or in the local installation's private `.dev.vars` file. Use an HTTPS origin for one self-hosted Orbit workspace
whose currency is USD. Local Locket development also accepts a loopback HTTP
origin. In that Orbit workspace, issue a [scoped API credential](https://run-orbit.com/docs/api-credentials)
with `deal.read`, the deal IDs the Locket intake team may see, and the fields
`title`, `value_cents`, `expected_close_at` and `products`.
Choose deals suitable for all Locket intake roles with full field access.

In New agreement request, choose **Load Orbit deals**, select a deal, and choose
**Review deal**. The deal title and USD amount prefill the request, and the UTC
calendar date of its expected close becomes **Needed by**. Choose the
counterparty in Locket. When using a priced Word template, the editor starts
with Orbit's product names and a quantity of one. Enter the quantities and
unit prices for the order form, then create the request. The agreement retains
its Orbit origin, deal ID and product names. The source record travels with the
installation archive. A restored installation requires its own connection
configuration before it can read Orbit again.

`GET /api/locket/orbit/deals` lists permitted deal IDs and titles for a signed-in
intake role with full field access. `GET /api/locket/orbit/deals?id=DEAL_ID`
returns `{deal,proof}` with the reviewed fields. Submit `orbitDeal: {id,proof}`
with the ordinary `request.create` payload, including `lineItems` for priced
Word templates. Locket re-reads the selected deal, verifies the review against
the same session, installation and scoped credential, and uses the reviewed title,
amount and needed-by date. A change to the reviewed data returns `ORBIT_STALE` (409)
before any request is saved. Choose **Review current deal** to continue.

Renewal brief history includes observed native request service-level intervals with start, due and closure instants and outcome, plus completed obligation evidence. These appear as readable history in the screen/PDF, use the snapshot’s recorded zone, and never invent a service interval for imported history.

Renewal brief snapshots include accessible retained invoice findings and service credit claims in `content.findings`. Each item carries its record and agreement IDs, signed clause citation, retained evidence summary, USD cents, review and email status, and claim deadline where applicable. The PDF links back to the same review records. The API checks all included agreement sources when serving the snapshot, either copy of its PDF, or replaying a completed brief command. Changed findings or claim status require a refreshed brief before opening the one renewal request for that deadline.

### Governing family analysis

`family.analysis.prepare {agreementId,mode:"recorded_notice"}` lets an owner or counsel prepare a local review of differing, confirmed notice periods with their current source citations. It creates a pending analysis with no recommended choice or provider request. Counsel submits the ordinary resolve command to apply one cited period to the parent. A changed source or family relation blocks derived actions again and requires re-preparation and a fresh choice. If a previously reviewed family is left with one cited notice period, counsel can confirm that period in a fresh review.

`family.analysis.prepare {agreementId}` records a readable executed-family snapshot and blocks derived actions. Owner or counsel reviews its documents; only the owner authorizes the configured model using `family.analysis.run {analysisId,sourceDigest,consent:true}` sends that exact snapshot once through Base's AI client. The owner must explicitly enable the model connection and attest the provider contract prohibits training on these texts by configuring `AI_TRAINING_PROHIBITED=true`; absent that attestation, the model remains off and every request is refused before contacting the provider. This configuration is a contractual attestation, never a technical promise about provider behaviour. A committed passing REVIEW-006 live evaluation matching the exact provider, model and shipped prompt is also mandatory; deployment flags cannot waive this gate. No such family record is shipped yet. Unavailable or invalid responses never become governing terms. Every returned passage must match its selected source and page. The analysis includes differing confirmed values and may propose unrecorded date, price, notice-right and precedence interpretations.

`family.analysis.resolve {analysisId,scopeAgreementId,choices:[{key,candidate}],reason,obligations:[{obligationId,key,offsetDays}]}` is counsel-only. Each conflict needs one explicit candidate. The parent alone is the operational scope; canonical date, notice and payment terms update its renewal, and exact chosen open parent obligations receive selected date offsets. Price and precedence choices remain cited governing interpretations, never automatic financial postings. Original documents, prior terms and model readings remain retained. Previously derived open obligations require review again. A changed source, family relation, membership or confirmed term blocks derived actions until a fresh resolution. State exposes `familyAnalyses` only when every source is currently visible, plus generic `familyBlocks` for guarded actions. Current notice claims, scheduler claims, reminder delivery and bulk scheduling inherit the same block.

### Invoice reconciliation

`reconciliation.configure {agreementId,version,counselId,financeId,ownerId,consent:true}` is owner-only and names the current people who confirm pricing, accounting and the exact supplier request. `reconciliation.interpret {agreementId,version,sourceAgreementId,capBps,interpretation,citation,confirmAnnualComparableBasis:true}` requires the designated counsel. It verifies the executed passage and records the numeric cap plus the exact annual comparison interpretation.

`reconciliation.scan {agreementId,since,through}` reads a complete dated QuickBooks vendor bill snapshot using the existing owner-authorized accounting link. `reconciliation.prepare {agreementId,scanId,baselineBillId,billId}` computes a potential annual-cap overcharge from two bills and the confirmed basis. It cites both transactions and the signed clause. Full allocation, comparable annual services, quantities, taxes, credits and adjustments remain explicit finance confirmations; totals alone are not proof. Purse PO evidence is visibly unavailable because that seed's integration tokens cannot read records. No PO response or accounting result is fabricated.

`reconciliation.finance.confirm {findingId,findingVersion,confirmComparable:true,confirmAdjustments:true,note}` requires the named active finance approver. The finding owner edits the exact recipient/subject/body using `reconciliation.message.edit`, explicitly approves its saved digest using `reconciliation.message.approve`, and separately authorizes `reconciliation.email` with that digest and consent. A durable one-use claim precedes Postmark. Accepted, rejected, uncertain, rate-limited, suppressed and cancelled remain distinct from delivery or recovered credit. No automatic resend or accounting posting exists. `reconciliation.reject` requires a reason; identical rejected transaction evidence stays suppressed even when its paid balance changes. Changed source authority, interpretation, family or link invalidates action. Cached outcomes and state recheck current source visibility; archives retain records while credentials stay private. Existing erasure and hold rules include these copied records and family analysis snapshots.

### Measured playbook recommendations

Owner or counsel records `negotiation.outcome.record {agreementId,version,versionId,deviationId,approvalId,outcome,evidence}` against the current exact passage and an unwithdrawn exception approval. A counterparty's accepted/rejected decision is distinct from internal approval and is never inferred from text resemblance. `playbook.issue.record` adds a dated dispute, credit, missed-obligation or explicitly reviewed no-issue observation; a missed obligation must cite a currently overdue confirmed obligation.

Counsel uses `playbook.recommend {sourcePlaybookId,clauseKey,scope:{agreementTypes,entityIds},wording?}` to compare the recorded cohort. It proposes the most frequent accepted exact wording outside the source's preferred/standard alternatives, with every accepted citation, other outcomes, unknown outcomes and later issues. It reconstructs observed workflow approval intervals. The predicted saving is the median incremental exception-approval wait after commercial approval, under the explicit scenario that standard wording removes that wait. Missing timestamps remain unknown; this is not a causal forecast. No model call or external data egress occurs.

`playbook.recommendation.decide {recommendationId,decision,scope,reason}` requires counsel and the exact analyzed scope/evidence. Approval creates an immutable new playbook version; future reviews, generated-clause provenance and clause insertion select it only within the approved type/entity scope. Other scopes use their prior applicable source version. Existing signed files, earlier findings and approvals remain unchanged. Historical findings show their original playbook version. Changed evidence requires a fresh recommendation. Detailed cohort state and cached recommendation outcomes remain counsel-only. The archive retains the four new evidence tables; existing erasure and hold handling includes their copied personal data.


### Monthly supplier service levels (AGENT-002)

Configure optional private `UPTIME_ORIGIN` (exact public HTTPS installation origin) and `UPTIME_METRICS_KEY` (Uptime’s expiring/revocable `metrics:read` key). Credentials are never accepted in product commands, state or archives. The installation owner authorizes `service-level.link {agreementId,version,origin,monitorId,consent:true}` for exactly that configured origin and one monitor. This uses Uptime’s [documented metrics door](https://github.com/just-every/run-uptime/blob/main/docs/metrics.md), never an owner cookie or invented general API token.

Only counsel calls `service-level.confirm {agreementId,version,sourceAgreementId,citation:{quote,page?},targetBps,tierFloorBps,creditBps,monthlyBasis,timeZone,claimDays,denominatorPolicy,interpretation,confirmExclusions:true,confirmFormula:true}`. Percentages are hundredths of one percent: 9990 means 99.9%, and 1000 means 10%. `monthlyBasis` is exact decimal USD. Counsel confirms one interval `tierFloorBps <= healthy/observed*10000 < targetBps`, the monthly charge, source/amendments and exclusions. The exact supported denominator policy is exported as `uptimeDenominatorPolicy` in `service-level-evidence.ts`: healthy time divided by observed scheduled healthy plus not-passing time, excluding unknown, paused and maintenance time. Claim deadline is the final local service date plus `claimDays` calendar days at 23:59:59 in the confirmed IANA zone. No business-day rolling or inferred tier applies.

`service-level.read {agreementId,month:"YYYY-MM"}` reads one completed calendar month through `GET /api/v1/metrics?format=json&monitor=ID&period=custom&from=ISO&to=ISO&timeZone=UTC` with the private bearer. The service zone determines the exact UTC bounds; the transport’s UTC selector does not change them. Reads enforce a 15-second bound, 2 MiB maximum, at most 90 days, exact schema/monitor/period/policy, five-minute generated-at freshness and reconciled integer durations. Comparisons use exact integer fractions, not the provider’s floored display. Zero observed time is unavailable. Original JSON bytes become a source-scoped downloadable artifact with SHA-256; no original is modified. Failure returns `{status:"unavailable",code}` and preserves a visible connection error without a zero, breach or claim. A met commitment returns `{id,status:"met"}`. A miss in the confirmed tier returns `{id,claimId,status:"breached",amountCents}`, records the supplier breach and linked follow-up obligation, and prepares a claim. Out-of-tier evidence is retained without inventing a credit amount. Credit rounding is half up to USD cents.

Only the agreement’s current owner calls `service-level.message {claimId,claimVersion,recipient,subject,message}`, then `service-level.approve {claimId,claimVersion,amountCents,messageDigest,consent:true}`. Approval pins the exact amount, recipient, subject and body. Editing withdraws approval. `service-level.email` takes the same exact approval payload and separately authorizes one installation mail attempt, strictly before the claim deadline. It uses the installation mail door configured by `MAIL_PROVIDER`, private `MAIL_API_KEY` and `MAIL_FROM` (including explicit `MAIL_PROVIDER=postmark`); no separate Postmark token or fallback sender is selected. Each agreement/monitor/service month can have only one durable send request, including across new interpretations or evidence snapshots. Replays never resend. State distinguishes queued, sending, accepted, rejected, uncertain, rate-limited, suppressed-local and cancelled outcomes; acceptance proves neither mailbox delivery, timely receipt nor recovery.

Workspace `serviceLevels` contains permission-scoped `links`, `terms`, `reads`, `claims`, `breaches` and `dispatches`. Every retained source is rechecked on state, evidence downloads and cached command outcomes; derived follow-up evidence is withheld when an amendment becomes inaccessible. Current family, source versions, counsel/owner authority, connection consent and field policy are rechecked before claims act. Mutable copies join hold-aware personal-data minimization; exact monitoring artifacts remain retained original evidence. All six tables and original artifacts join the complete owner archive. There is no scheduled read, automatic supplier contact, accounting posting, verified credit recovery or inferred ticket/delivery evidence. ct approved the named owner/approver assignments, immutable evidence custody, exact amount/message approval and one explicit send boundary on 22 October at 22:40Z. Only a named agreement owner holding owner or approver may approve or send; counsel and requesters do not acquire that authority.

### AGENT-002 supplier performance reports and scoped Linen evidence

`service-performance.confirm` is counsel-only. Payload: `{agreementId,version,sourceAgreementId,citation:{quote,page?},metric:"response"|"resolution"|"delivery",clock:"wall",aggregation:"worst_record_once",thresholdMinutes,tiers:[{minimumLateMinutes,creditBps}],eligibleFee,allocation,cap,timeZone,claimDays,interpretation,confirmFormula:true}`. The selected source must be executed/imported in the current agreement amendment family. `thresholdMinutes` is a positive integer for response/resolution and exactly zero for delivery. Business-calendar contracts are refused; no working hours, holidays, pauses or contractual clock equivalence are invented. Counsel confirms the exact stated definition and whole fee allocation, taxes/exclusions, tier boundaries, cap, zone and deadline, including this supported monthly aggregation rule.

The first lateness tier starts at zero; subsequent `minimumLateMinutes` strictly increase and credit percentages do not decrease. A tier applies when proven lateness is **strictly greater** than its lower boundary. The worst proven record selects one tier for that metric and service month. Credit is `min(cap, eligibleFee × creditBps / 10000)`, rounded half up to USD cents; records are never summed or stacked. Both fee and cap are positive exact decimal USD strings. `allocation` and `interpretation` are required retained explanations. Source changes or a newer confirmation of that metric invalidate earlier derived actions.

Only the agreement's assigned owner, currently owner or approver, calls `service-performance.report {agreementId,termId,month:"YYYY-MM",file:{filename,mediaType:"text/csv",base64},sourceName,sourceReference,windowNote,consent:true}`. Consent authorizes the exact bytes, source attribution and window; upload authenticates the uploader, not the supplier report. The selected service month must be complete and its claim deadline still open. `windowNote` records coverage and limitations. The exact UTF-8 report is retained unchanged with SHA-256, source labels and UTC window under existing installation retention, erasure and legal-hold custody.

CSV header, in this exact order:

```csv
record_id,created_at,first_public_response_at,resolved_at,due_at,delivered_at
synthetic-record-1,2026-09-10T00:00:00Z,2026-09-10T03:00:00Z,2026-09-10T04:00:00Z,2026-09-10T01:00:00Z,2026-09-10T03:00:00Z
synthetic-record-2,2026-09-11T00:00:00Z,,,2026-09-11T01:00:00Z,
```

Quoted CSV fields and CRLF/LF are accepted. The bound is 2 MiB and 5000 distinct record IDs, with exactly six fields per row. Timestamps are full UTC ISO instants (`YYYY-MM-DDTHH:mm:ssZ` or with three millisecond digits); offsets, local dates and malformed calendar instants are refused. Empty fields are unknown. Response and resolution compare the respective event to `created_at`; delivery compares `delivered_at` to `due_at`. Response/resolution anchors are creation instants and delivery anchors are due instants, inside the selected local service month's exact UTC bounds. Future observed events and completion before creation are refused. Missing start, due or completion never establishes a met commitment, zero duration or credit. A closure field is not accepted as delivery evidence. Supplier authenticity and completeness stay explicitly unverified.

Comparison returns `{id,status:"met"|"unavailable"|"breached",code?,claimId?,amountCents?}`. Exact report bytes and per-record classifications are retained even when timestamps leave performance unknown. Mixed evidence can support a claim from proven late records only; unknown records remain unresolved and never increase the credit. A proven miss records a cited supplier breach and linked follow-up obligation. Claims use the existing `service-level.message`, `service-level.approve` and `service-level.email` payloads and the same exact amount/digest approval, separate explicit send, current role/source/family guards, deadline check, immutable-byte digest verification and single-use installation mail attempt. Each metric/service month can be sent once across reports or formula changes; uncertain attempts are never resent. No accounting posting, verified fulfillment, mailbox delivery or recovery is inferred.

For Linen, configure public `LINEN_ORIGIN` and private `LINEN_MCP_TOKEN`, an owner-minted integration-only credential with `work.read`, the `work.get` tool and the selected queue group grants. Only the assigned owner calls `service-performance.tickets {agreementId,termId,month,queueIds:[ID],recordIds:[ID],windowNote,consent:true}`. The exact installation is server-bound; queues and record IDs are explicit (1–20 distinct IDs each). The reader uses only the [published Linen MCP `work.get` door](https://github.com/just-every/run-linen/tree/2000a899562f7501452309bcf881a40a3339e9e2/src/features/mcp): `POST /api/mcp`, JSON-RPC `tools/call`, arguments `{workId}` and the private bearer. No browser session, list pagination or write tool is used. Redirects, denied/missing/out-of-scope records, disagreement between text/structured projections, schema changes and oversized evidence refuse the whole selected cohort. The total read bound is 15 seconds, 1 MiB per response, 2 MiB raw cohort and 4 MiB lossless evidence envelope.

Each original UTF-8 MCP body and its digest are preserved inside the downloadable evidence envelope, with the installation path and primary contract revision. `response_at` supplies an observed public-response instant only for a published calendar-hour basis compatible with the counsel-confirmed wall clock. Business or unknown policies stay unknown. Linen resolution SLA `metAt` is derived from ticket closure: it is preserved as provenance but never treated as contractual resolution. Linen publishes no verified delivery/fulfillment event, so its delivery comparison is refused. Resolution and delivery can instead use separately attributed supplier reports with explicit observed timestamps. Before a Linen-derived claim acts, the exact configured installation and credential digest must still match the consented read.

Workspace `serviceLevels` additionally contains `performanceTerms`, `performanceReports`, `performanceClaims`, `performanceBreaches` and `performanceDispatches`. Reports expose source attribution, window notes, warnings and per-record unknown/met/breached classifications. Every source agreement fences state, downloaded originals, cached outcomes and derived obligations. The five new tables and exact evidence artifacts join the owner archive; mutable report/claim copies join hold-aware minimization while original evidence stays unchanged. No model, automatic read, automatic supplier contact, business-calendar implementation, Linen resolution/fulfillment proof, response-time ticket integration with HappyToHelp, live-provider proof or multi-tier Uptime extension is claimed by this report slice.

### Word review and format-preserving output

`GET /api/locket/word-review?versionId=ID` reads the actual Word package with its source digest, base version, attributed change types and UTF-16 positions, and embedded comments. DOCX uploads import those comments into the same version-pinned internal threads as browser comments; file author names are attributed, not verified identities.

`word.review {agreementId,version,versionId,decisions?:{WORD_ID:"accept"|"reject"},edit?:{start,end,replacement}}` creates a new Word version, preserves formatting, attributes new tracked edits to the signed-in person and withdraws approvals. Paired moves require consistent decisions. The existing document-edit roles apply; a stale or superseded source refuses. Replies use `comment.add` on the imported thread.

`word.output {agreementId,version,versionId,kind:"clean"|"redline",confirmCleanup:true}` is owner/counsel-only. It warns and strips internal comments, hidden runs and private metadata; explicitly external comments and their attributed replies remain. Clean accepts pending revisions; redline retains them with private revision author metadata redacted. Both preserve the OOXML layout package. The resulting artifact is separate from the unchanged original. `exchange.send` additionally accepts `rendition:"plain"|"word-clean"|"word-redline"`; every format applies its own warned cleanup before the scoped exchange is issued.

Main-body paragraph marks and table rows appear as `paragraphBreakInsertion`, `paragraphBreakDeletion`, `tableRowInsertion` and `tableRowDeletion`. Pending breaks and rows stay visible as authored for review and comment positioning. Accepting an insertion or rejecting a deletion retains the break or row. Rejecting an insertion or accepting a deletion joins adjacent paragraphs in the same block or removes the row, including rows inside content controls. Removing a row requires decisions on its nested revisions. Embedded comment anchors in a removed row or its now-empty table move to the start of the next surviving paragraph or the end of the last one.

Table-cell revisions, joins across block or section boundaries, text boxes, external or embedded active content and revisions outside the main body are refused explicitly. The saved structural version has LibreOffice opening evidence. Licensed Word opening remains unproved.

### Obligation remediation

`remediation.configure {obligationId,kind:"coi"|"document",requirement,citation}` confirms the signed requirement with the existing term-confirmation authority. COI requirements are `{coverageCents,insured,validFrom,validThrough}`; other documents have `{description}`. Replacing a requirement retains history and cancels pending old requests.

`remediation.prepare {requirementId,target:"supplier"|"internal",recipient?,draftFromRequirement?:true,occurrences:[{sendAt,subject?,message?}]}` prepares exact requests only. Explicit requirement-derived drafting writes the coverage, dates, insured and obligation into a reviewable message; one recorded supplier contact can be identified automatically, multiple contacts require a selection. Internal requests address the obligation owner. With custom drafting, every occurrence requires its subject and message. The obligation owner calls `remediation.approve {requestId,digest,consent:true}` for each exact message and finite schedule. Due approved occurrences are claimed once by cron, or by the owner’s explicit `remediation.send {requestId,occurrenceId,digest,consent:true}`. `remediation.cancel {requestId,reason}` withdraws pending chases without waiving the obligation. Every action rechecks current authority, original source, contact and family. Provider acceptance does not prove delivery; uncertain sends are never retried.

`remediation.evidence {requirementId,file}` retains the original PDF and a page-cited assessment. Coverage, named insured and validity dates must match the signed requirement. Known mismatches reject and cannot be overridden. Text matching does not verify a certificate’s issuer, authenticity or unstructured conditions. `remediation.confirm {evidenceId,values,reason}` lets the obligation owner or existing term confirmer confirm only unknown fields after reviewing the original. `values.original:true` records that original-certificate review; fully unreadable fields also require the exact coverage/insured/dates. Only this checked path completes a configured obligation and attaches its original evidence. No agent can waive a requirement or confirm evidence. The workspace’s `remediation` includes requirements, requests, occurrences and evidence; the archive retains their history and exact artifacts. Mutable copies follow hold-aware erasure. Policy remains PARTIAL pending ct approval of this adopted default.

Remediation recipient responses: `remediation.stop` takes `requestId`, `kind` (`recipient_reply` or `recipient_opt_out`) and a response `reference`. Only the current obligation owner records an off-channel response. It stops every pending occurrence without fulfilling or waiving the obligation. Supplier approvals require authenticated inbound configuration in production. Installation mail supplies `remediation+<request-id>@POSTMARK_REPLY_DOMAIN` as Reply-To. `POST /api/locket/remediation/inbound` uses the existing Postmark inbound secret (Bearer or Basic `locket:<secret>`), accepts provider `OriginalRecipient`, `From`, optional `FromFull.Email`, `MessageID` and optional `OptOut`; every designated-recipient reply stops its entire schedule. It accepts metadata only (64 KiB maximum), never attachments, evidence or confirmation. Provider authentication and sender address do not establish the sender's identity.

`review.redlines` (owner/counsel): `agreementId`, current agreement `version`, `versionId`, and `changes` containing `findingId`, optional edited `wording` and `reason`, and `external` (false by default). Each finding must belong to an accepted current review proposal and retain its exact non-overlapping source passage. The command creates one Word/browser version with tracked replacement pairs and internal reason comments, saves proposal/input/model declarations and reviewer identity in `fields.reviewRedlines`, preserves the source original and invalidates earlier approvals. It neither calls a model nor shares the new version. Built-in model availability remains gated by REVIEW-006.

Monthly outcomes: authenticated `GET /api/locket/outcome-report?month=YYYY-MM` returns twelve completed months, exact source evidence and honest unavailable/unconfirmed figures under current agreement and field access. `outcome-report.classify` records a person-checked obligation side (`ours`, `supplier`, `unclassified`) with its agreement version, citation confirmation and reason. Owner-only `outcome-report.configure` pins recipient IDs and exact accounting link versions/vendor IDs with explicit consent and optional monthly link delivery. `outcome-report.deliver` explicitly queues one generic link per recipient/month; replay, uncertainty and schedules cannot resend the claim. Mail carries no report counts, amounts or attachments; the linked report is generated under the signed-in recipient’s current access. Existing native records and QuickBooks are the only current sources; unknown recovery is never inferred from approval or sending.

### Approval channels

Owner commands `approval.channel.configure {version,automatic}` and `approval.channel.bind {operatorId,channel,destination,version}` control installation automation and exact Slack, Teams or Nook conversation identities. Automation is initially disabled. Each signed-in member chooses only their own `approval.channel.preferences {version,channels}` from email/slack/teams/nook/word/phone. Email, Word and phone are initial channels; chat requires explicit opt-in. Optional private bindings are APPROVAL_SLACK_TOKEN, APPROVAL_TEAMS_TOKEN (delegated Graph ChatMessage.Send), APPROVAL_NOOK_TOKEN and APPROVAL_NOOK_ORIGIN. Nook uses its published Slack-compatible chat.postMessage door.

`approval.channel.request {agreementId,version,versionId,kind,deviationId?,recipientId}` creates a once-only generic request, with immutable acknowledgment. `/api/locket/approval-channels/requests/:id` is authenticated and recipient-specific, rechecks access, and returns the current version with a stale warning. `approval.channel.decide {requestId,versionId,versionDigest,contextDigest,decision,reason?}` invokes the existing approval handler and frozen named route. No provider user identity is trusted. `/api/locket/approval-channels/word-manifest` supplies the Word task pane opening `/app#approval-word`; no active document grants access. Chat buttons open the same signed-in request. Provider acceptance is distinct from delivery; an interrupted/unknown send is never retried. Personal email/digest settings, named delegates and existing reminder/escalation policy remain enforced.

### Signing packet review and provider operations

`signature.rules.save/preview/publish` uses immutable owner-published type, exact USD lower-inclusive/upper-exclusive, department and entity rules with a required current fallback. Request creation freezes the published version, including no rules. `signature.availability {operatorId?,version,away}` retains current approval delegates; another person is owner-only. `signature.coordinators {type,audienceId?,version}` narrows existing coordinator roles to a current group. Agreement access is still required.

`template.signature.blocks {templateVersionId,revision,blocks:[{id,kind,partyRole,anchor,width?,height?}]}` records unique draft-template anchors. `package.document.add` retains an uploaded reviewed PDF or an approved populated text-template attachment. Word templates require an explicit reviewed PDF. `package.document.preview` gives actual PDF page dimensions. `package.configure {agreementId,version,revision,documents:[{artifactId,purpose}],recipients:[{name,email,action,partyRole}],fields:[{id,documentId,kind,partyRole,page,x,y,width,height}],reason}` saves the exact packet, actual rule-selected signer, ordered recipients/CC and top-left PDF-point manual fields, invalidates approvals and records the routing change. Fields may be signature/name/title/date/initials. A `signature` proposal uses the same payload and must be applied by a current coordinator through PROPOSE-001.

`package.document.generate {agreementId,version,templateVersionId,fields?,clauseChoices?,lineItems}` lets a current coordinator fill an approved Word order-form template with a repeating pricing table and compatible entity scope. It returns `{artifactId,sha256,totalCents}` for the populated DOCX, downloadable through the agreement's file route. After exporting and reviewing it in their document editor, the coordinator calls `package.document.add {agreementId,version,generatedDocumentId,file}` with the generated DOCX's artifact id and the reviewed PDF. Locket verifies the source belongs to the agreement and its current contracting entity, the template version is still approved, and the PDF has the template's signature anchors. It retains the PDF's exact bytes and the source DOCX's identity and digest. Include the PDF as a signable document in `package.configure` so its digest and template signature blocks enter the approval context.

Before using Acrobat or Dropbox, call `package.tags.prepare {agreementId,version,provider}` and review/download the separate native-tag PDFs. Originals remain unchanged. These exact source/derived digests and placements join the approval context; changing the source, packet or selected signer requires fresh preparation and renewed approval. Docusign uses the approved original with anchor tabs; Acrobat uses its native text tags with point dimensions; Dropbox uses its native text tags. Provider field detection/rendering is distinct from the retained native-tag request, and live sandbox obligations remain SIGN-002.

`signature.connection.configure {provider,version,baseUrl,accountId?}` is owner-only. Private bindings: SIGNATURE_DOCUSIGN_TOKEN, SIGNATURE_ACROBAT_TOKEN, SIGNATURE_DROPBOX_KEY, SIGNATURE_INKWELL_TOKEN and SIGNATURE_INKWELL_ORIGIN. OAuth acquisition/callback/correction/completion remain SIGN-002/SIGN-003. `package.send {agreementId,version,packageId,connectionVersion,manifestDigest,consent:true,mode?}` is explicit owner authorization for one pinned packet; current access, coordinator, signers, exact approval/context, connection revision and stored bytes are checked again at the atomic send claim. A transport interruption remains uncertain and cannot be resent or silently marked sent. Inkwell permits only `mode:'prepare'` against its published draft API, reports `provider_prepared`, and requires a human to send in Inkwell. No synthetic execution evidence is generated.

`package.signer.correct` records a change already made in the signing service on the current sent envelope. The coordinator selects the signer's original routing position, confirms the provider made the change before the signer signed, and supplies a reason and the PDF evidence. The command is available until an execution return is recorded. The provider-side change history is stored alongside the original manifest and keeps the actor, timestamp, prior and replacement identities, and exact evidence file. Execution checks the current signer emails and the names at corrected positions. A change cancels pending automatic retrieval and waiting follow-up actions for the package. The owner can authorize each again against the updated signer list.


### Scoped privacy authority and historical recovery

`privacy.scope` is owner-only: `{operatorId, partyId, enabled}` explicitly grants or revokes privacy authority for one counterparty. It grants no repository access. The existing `person.erase.preview` and `person.erase` commands accept active human delegates only when every affected agreement remains visible and within their assigned scopes, with full field access. Current scopes fence writes and cached result reads; agent roles are refused. Only the owner handles records without an agreement scope, historical recovery, retention configuration and ordinary draft deletion. Existing counsel hold authority is unchanged.

`erasure.recover` is owner-only: `{subjectToken, email, verified, method}` restores a missing historical encrypted address block after checking the original privacy request. Methods match the existing erasure verification enum. While any historical erasure lacks a block, current personal-data entry and import doors refuse with `ERASURE_STATE`. Plain addresses never enter public state, receipts or audit. Draft PDF inspection decodes compressed text; an unreadable draft returns `ERASURE_REVIEW`.

### Connection observations

`connection.check` is owner-only: `{id}` runs a read-only account probe for `hubspot`, `docusign`, `quickbooks`, `slack` or `teams`, using the installation’s existing secret bindings. It never retries a business operation. The state’s owner-only `connections` array names configured account, actual verified provider account, status, safe reason, last successful probe, affected agreement IDs and owner-alert outcome. The optional server-only `HUBSPOT_ACCESS_TOKEN` enables the fixed HubSpot account-details probe; it does not implement CRM intake or synchronization. A failed probe leaves the provider account unverified. Unsupported probes remain `unverified`. A transition into failure claims one generic owner email per incident; provider acceptance leaves delivery unconfirmed, and uncertain sends are not automatically repeated. Reconnect through server settings, then retry the probe. `last_sync_at` records an acknowledged signing operation, separately from `last_success_at` for probes. Actual packet-send and Inkwell draft-preparation outcomes update connection health automatically; failed or uncertain operations claim the same generic owner failure alert without retrying the business action. Reconfiguration clears the old health observation; late signing outcomes cannot update the replacement revision.

Owner-only `connection.expiry {id,version,expiresAt,consent:true}` records a provider-given expiry in Unix milliseconds, or null to clear it. It never changes a credential or verifies its expiry. `credentialExpiry` exposes the owner record and warning outcome. The hourly scheduler claims at most one generic owner warning per recorded revision when the expiry is within seven days or overdue. Interrupted or uncertain warnings are never automatically resent. Signing or calendar reconfiguration invalidates its old expiry record; the next record uses the retained expiry version. Unknown expiry stays unknown. The whole-installation archive retains these records. QuickBooks spend reads update health only after validating the entire selection; unavailable or invalid reads retain the last successful operation and create one failure incident. Calendar synchronization records its real outcomes, with `calendar:ID` entries in Connections. The configured calendar identifies the destination; verified provider identity remains unknown until proved. Calendar reconfiguration advances a revision; late observations cannot update the replacement revision.

Automatic observations and successful-sync tracking outside signing, accounting and calendars, provider-discovered expiry and remaining probes stay in INT-004’s Gap.
## Explicit integration tokens

The signed-in owner calls `token.create` with `label`, an `expiresAt` epoch
timestamp within thirty days, an explicit `commands` array and a `reads` array.
The response returns a server-generated `token`; only its hash is stored.
The same owner session may recover the response by replaying the original command
identity. Record the token privately. The owner calls `token.revoke` with its
`id` to revoke it. Tokens cannot create other tokens.

Integrations send `Authorization: Bearer TOKEN`. Commands still use the normal
JSON envelope and the installation origin header. Read scopes name exact doors
such as `/state`, `/repository`, `/files` and `/reports`; command scopes name
exact commands such as `request.create`. Empty scope lists deny those operations.
Expiry, revocation, the creator session and current native owner authority are
rechecked. Every native record, group and field restriction remains in effect.
Tokens stop working when their creating session ends. This conservative session
binding awaits ct approval; persistent integration identities are not claimed.

### Signed lifecycle webhooks

The signed-in owner can configure one endpoint in **Connections → Signed lifecycle webhooks** or run `connection.lifecycle-webhook {enabled,endpoint,revision,consent:true}` through the same-origin command door. Use the current `lifecycleWebhooks.revision` from owner state (zero before the first save). Use a public HTTPS URL without credentials, a custom port, a query or a fragment. Setting `enabled:false` disables delivery and needs no endpoint. Saving returns a new `signingKey` from the command response for the receiver. Only the current save can replay that response. The key is absent from state, audit and portable archives. If the installation's session secret changes, save the endpoint again and update the receiver key. Replacement and disabling cancel pending deliveries for the previous revision.

Locket sends `POST` with JSON `{id,type,agreementId,occurredAt}`. The types are `request.created`, `agreement.approved` (all required decisions satisfied) and `agreement.executed` (execution reconciled or accepted). `occurredAt` is Unix milliseconds. Only unrestricted agreements without a group are eligible. Repository access rules pause delivery, and a record that loses eligibility before dispatch has its pending delivery cancelled. Portable archives retain the delivery log and exclude the installation-local endpoint and consent. Pending deliveries from a restored archive appear cancelled. The owner can authorize an endpoint and receive a new signing key for future events.

Verify `X-Locket-Signature` by computing a hex HMAC-SHA256 using the signing key as UTF-8 text over `X-Locket-Timestamp + "." + rawBody`. The header holds `v1=<hex>`. Use a constant-time comparison and check that the timestamp, in Unix seconds, is recent. `X-Locket-Event-ID` repeats the signed body ID. Deduplicate on that ID because retries can arrive out of order or repeat an accepted request after an interrupted Worker run. Each retry uses the same body and ID with a fresh timestamp and signature.

The minute scheduler attempts eligible deliveries. A 2xx records acceptance by the endpoint. Non-2xx responses, redirects and network failures are retried up to five total attempts with waits of one, two, four and eight minutes. The owner can refresh the 50 most recent deliveries and see attempt outcomes, HTTP status codes and the last accepted delivery in Connections. Failures appear in the agreement’s history and trigger the existing generic owner alert when the connection starts failing. Receiver response bodies are discarded.

## Exchange capability separation

`exchange.send` omits `token`; supplying it is refused. Its response includes
server-generated `token`, separate `replyToken` and the honest `mailReceipt`.
The public link uses the link token in its fragment. Only the reply token goes
in the provider reply address. Reply tokens cannot open or download documents,
and link tokens cannot authenticate inbound replies. Provider authentication
and the recorded contact address remain required. Legacy reply addresses cease
working after migration; issue a fresh exchange. Neither capability is retained
raw in a command result, audit or archive. Token recovery requires the original active sending session.


## Chat intake and status notifications

`POST /api/locket/chat-intake/slack` accepts Slack form-encoded `/contract` commands and `message_action` shortcuts with callback identity `locket_contract`. Configure the optional installation secret `CHAT_SLACK_SIGNING_SECRET`. The endpoint checks the raw-body HMAC and a five-minute timestamp window. It returns an ephemeral native form link for a command; a shortcut makes one private reply to the signed callback's HTTPS Slack actions address. Replays do not repeat the reply. No message content is imported. A ten-minute launch is bound to the exact current owner-mapped operator and mapping revision, creates no session, and is consumed atomically by `request.create` with optional `chatLaunch`. Current role, published form audience, typed answers and frozen routing still apply. A forwarded, expired, remapped or previously consumed launch cannot create another request. Ephemeral launches are omitted from the ordinary domain archive.

`notification.chat.identity` is owner-only and takes `{channel, providerId, operatorId, version}`. It records an exact Slack or Teams member mapping, never a grant of agreement access. `notification.chat.preferences` is self-only and takes `{channels, version}`; channels are `slack`, `teams` and `nook`, and default to none. Destinations use the existing `approval.channel.bind` owner command. These choices are separate from approval-channel consent.

Status delivery covers assignment, mention, approval, signature and watched-request events. It reads current Slack conversation members or Teams chat members, requires a complete bounded result and a mapped active full-field reader for every human member, and requires the recipient to be present. Slack uses `conversations.members` and `auth.test` to identify only the connected bot service identity. Teams uses Microsoft Graph chat membership. Missing scopes, unknown members, pagination or access changes withhold the message. Restricted approval-channel actions use the same audience gate. Membership may change at the provider after it is checked; links always require current Locket authentication and access.

`notification.watch` and `notification.unwatch` take `{agreementId}` and return `{agreementId, watching}`. A signed-in human can change only their own watch on an agreement they can read. Workspace `watchedAgreementIds` contains only that person's currently accessible watches. Watching subscribes to future review submissions, approval decisions, signing handoffs, package voids and reconciled or accepted signing completions. Updates use personal inbox, email, digest and enabled chat preferences. The event key and recipient are unique, including when a watcher already receives the same event as an approver, owner or requester. Unwatch preserves existing inbox history and cancels queued watcher email and chat sends in the same transaction. Watching again starts a new subscription for future updates. Loss of access hides inbox history and prevents new updates and pending sends while access is absent.

The atomic send claim repeats current mapping revisions, agreement access, source state, personal consent and destination revision. Generic messages contain an authenticated record link and no title, figure or comment text. Provider acceptance does not confirm delivery. Uncertain or interrupted sends are never automatically resent. The personal `chatNotifications` state includes consent and scoped receipts; only the owner sees identity mappings. Domain archives retain mappings, consent and delivery outcomes, without provider credentials.

Teams intake, Nook intake and status delivery, complete lifecycle coverage and chat digest batching remain unfinished. Nook's compatibility API is currently missing. Daily-digest choices suppress chat sends with `chat_digest_not_available`; the existing email digest remains unchanged. Local and demo status messages are suppressed. The conservative identity and audience policy is pending ct approval.

## Workforce SAML and SCIM

Workforce provisioning starts disabled. The deployment supplies optional server-only `WORKFORCE_SCIM_TOKEN` (at least 32 characters), `WORKFORCE_SAML_ISSUER`, `WORKFORCE_SAML_SSO_URL` (HTTPS) and `WORKFORCE_SAML_CERT` (the pinned IdP signing certificate or public key). These bindings and the SCIM token are never returned in state or owner archives. No provider account is seeded or connected automatically.

A signed-in installation owner explicitly calls `workforce.configure` with `{version:0,enabled:true,consent:true,groups:[{id:"Counsel",name:"Counsel",role:"counsel",kind:"department"}]}`. Approved roles are counsel, approver, requester and viewer; each group creates its own managed group or department. Mappings are immutable after approval. Later enablement changes omit `groups` and supply the current revision. Disabling deactivates managed people, removes managed memberships and revokes their sessions. Re-enabling does not reactivate them. The owner separately enables identity-provider sign-in through the existing Settings identity door. Native Auth OIDC remains available.

The sign-in page offers **Continue with workforce SSO** when configured and approved. Register the installation's `/auth/saml/metadata` entity, `/auth/saml/callback` POST recipient and persistent NameID at the IdP. `/auth/saml/start` creates a five-minute, browser-bound, one-use request. Both response and assertion signatures are required, together with exact issuer, audience, destination and recipient. Unsolicited, replayed, expired, weakly signed, redirected and unprovisioned identities are refused. Only the provisioned external subject chooses the account; incoming email attributes never choose or replace an existing account. The SAML callback issues a normal native session after verification.

SCIM uses `/api/locket/scim/v2/Users` and `/api/locket/scim/v2/Groups` with the server-held bearer credential and SCIM JSON. It supports collection reads with equality filters and pagination, user creation, individual reads, full user replacement, and PATCH of `active` or `displayName`. User creation requires an immutable `externalId`, an email `userName`, display name and explicit active flag. Existing local accounts and owners cannot be adopted. Stable subject and email changes are refused. Use the returned resource revision with `If-Match` for guarded updates. DELETE is refused; use explicit deactivation.

Groups are created only by the owner's mapping approval, then discovered through SCIM. PUT replaces members; PATCH adds, removes or replaces `members`, including the standard member-value removal selector. Only active managed people may join. Membership changes immediately update native intake membership and Locket roles and revoke old sessions and outstanding email links. Different mapped roles on the same person fall back to viewer. Direct manual role or managed-audience edits are refused. Every provisioning change rechecks the consenting owner's current active identity and configuration revision in the same atomic batch and records an attributed audit. The identity policy was approved by ct on 23 October 2026 at 21:00Z. INT-003 retains the campaign plan’s required landed ct read before promotion.

## Human-redacted renditions

`rendition.upload` accepts `agreementId`, the current agreement `version`, `versionId`, `originalId`, `file` and the rendition's `text`. Owner or counsel uploads a separately redacted PDF or DOCX beside the unchanged original. The result records `originalSha256`, `renditionSha256`, `artifactId`, `id` and `revision`. Locket never automatically redacts files.

`rendition.approve` accepts `agreementId`, current agreement `version`, rendition `id`, `revision` and distinct `roles`. Only counsel approves, after reviewing the file, text and both digests. Roles must have hidden fields in the current policy. Approval binds to that policy revision. Hidden-field readers see only approved rendition files and text through state, search, comparison and download; original files remain withheld. A new version withholds all rendition reads until that version has approval. Current agreement visibility applies every time. Owner and counsel can inspect `redactedRenditions` in workspace state and archive records. A personal-data erasure that changes rendition text invalidates its approval.

Policy, department and restricted-classification changes record a JSON `before` and `after` in audit summaries. These records and their CSV are visible only to owner and counsel. Existing bulk changes already record the reviewed field differences.

## Repository access exceptions and review

Owner and counsel call `access.exception` with `{agreementId,version,operatorId,reason,expiresAt}`. The expiry is an absolute millisecond timestamp later than now. `{agreementId,version,operatorId,revoke:true}` removes it. Exceptions override current group and department grants only, never restricted agreement custody or field hiding. Read and action access use the same current expiry predicate.

`repository.access.hiddenFields` accepts role entries as before and group entries `{role:"",audienceId,fields}`. Hidden fields combine across every current group and the current role; owner and counsel retain full access. Existing field, document, export, report and action restrictions apply. Commands recheck group field restrictions in their guarded transaction.

A requester uses `agreement.hidden-value` with `{agreementId,version,value}` to submit a hidden USD value on their own editable request. The result contains only `{agreementId,submitted:true}`. Existing form-pinned routing values cannot change through this door, earlier approvals are withdrawn, and current reads redact the stored value. It cannot change currency, identity, classification or any other field.

`GET /api/locket/access-report?agreementId=ID` is owner and counsel only and returns current active readers, their restricted-custody and matching group grant reasons, live exception reason and expiry, and effective hidden fields. Access review is audited. `agreement.legal-note` with `{agreementId,version,body}` records an owner or counsel privileged note. Only owner and counsel receive `privilegedNotes` and `accessExceptions` in state. Note bodies stay out of audit summaries and notifications. Delegated erasure previews and their replay redact privileged content without changing the server-side minimization plan. Both record types follow existing archive, draft deletion, erasure and legal-hold custody.


## Confirmed accounting allocation and Pantry draft payments

Under Settings, owner-only `accounting.destination.configure {origin, revision, consent:true}` selects a public HTTPS Pantry origin at the next durable revision. The first configuration uses revision zero. `accounting.destination.invalidate {revision, consent:true}` disables it and advances its revision. A stale configuration revision is refused. Credentials remain in private `PANTRY_ORIGIN` and `PANTRY_TOKEN` settings; no credential is accepted in these commands, state or archives. A selected origin that differs from the private server origin cannot prepare or send a proposal. Configuring the former origin again creates another revision and never restores old consent. Configuration changes send nothing.

Owner-only `accounting.link {agreementId, version, provider, vendorId, consent:true}` explicitly links a supplier vendor; a customer agreement instead takes `customerId`. `provider` is `quickbooks` (the existing default), `pantry` or `netsuite`. Private QuickBooks and Pantry bindings remain supported; NetSuite adds `NETSUITE_ACCOUNT_ID` and `NETSUITE_ACCESS_TOKEN` with read-only SuiteQL authority. NetSuite account IDs use the production or sandbox account name; no arbitrary endpoint is accepted.

`accounting.read {agreementId, version, since, through}` retains exact USD bills or customer invoices and separate payments for the linked counterparty. Every selected provider page must succeed. Drafts, other counterparties and reversed payments never inflate totals; invalid identities, currency or incomplete pagination refuse the entire new snapshot. Pantry may require a broader read scope for its payment endpoint, but other counterparties are removed before retention. NetSuite header reads do not claim balances or payment applications. Invoice revenue is billed, not recognized revenue; payments remain counterparty-wide, not proven contract settlement.

`accounting.allocate {agreementId, version, readId, allocations:[{billId, amount}], confirmAllocation:true}` attributes exact retained bill or invoice amounts to the contract. Customer invoice IDs have an `invoice:` prefix. Atomic provider-account, counterparty and transaction guards prevent allocating the same cents to another contract twice. Prior allocations remain archived. Agreement or link changes require a fresh snapshot. Existing QuickBooks-only renewal, reconciliation and outcome-report doors explicitly refuse other link types.

`accounting.schedule.prepare {agreementId, version, obligationId, amount, billDate, vendorId, accountId, citation:{quote}, confirmAllocation:true, occurrences?}` retains exact proposed unposted Pantry bills. Customer agreements instead use `customerId` and an explicitly confirmed `taxCode:"exempt"` to prepare invoice reminders; other invoice tax mappings are refused. The confirmed obligation supplies its description and first due date. Nonrecurring obligations produce one occurrence; monthly, quarterly or annual obligations can produce a finite owner-selected count, anchored to the first date with month-end clamping. Every occurrence retains its own identity, payload, destination origin and revision, quote and outcome. Legacy proposals without a destination revision require fresh preparation and cannot be sent. Preparation sends nothing. Fresh owner preparation may replace stale unsent drafts for the same occurrence, retaining those drafts as cancelled. An attempted, pending or accepted occurrence cannot be replaced or resent.

`accounting.schedule.send {scheduleId, payload, consent:true}` requires the unchanged retained payload string and current source and destination revision. The same enabled destination revision is checked atomically at authorization, the one-use dispatch claim and provider outcome recording, including the provider identity, operation observation and completion audit. A destination replaced while the response is outstanding leaves the retained attempt uncertain without a stale provider identity or success record. After an atomic one-use claim it creates only an unposted bill or draft invoice, using the proposal identity as its idempotency key. A matching draft receipt remains pending. A timeout, redirect, malformed receipt or unknown outcome stays uncertain and is never resent. Every occurrence needs separate exact consent. `accounting.schedule.check {scheduleId}` checks the same current destination revision before reading and again atomically when recording acceptance, reads only the known record and requires matching identity, dates, lines and exact USD amounts; posted bills or issued invoices show accepted in Pantry, with payment unconfirmed. A completed check command replay revalidates current owner authority, agreement and field access, and the destination revision without another provider read or audit entry. Replacing or disabling that destination refuses the replay, even after the former origin is restored. This never proves the accepting person's identity.

`accounting.compare {agreementId, version, readId}` compares current explicitly allocated document cents with the retained proposed schedule dates and contract value. It returns planned, billed and difference amounts, unmatched allocated cents, source freshness and ambiguous dates. Due-date grouping never infers which obligation a document settles. Current agreement and field access applies to all actions and reads, and existing archives and erasure cover retained snapshots and payloads.

### Automatic retrieval and proposal handoffs

The owner can authorize an exact sent Docusign, Acrobat Sign or Dropbox Sign package with
`execution.retrieval.authorize` (`agreementId`, current `version`, `packageId`,
`consent: true`) or stop it with `execution.retrieval.cancel`. Configure
`SIGNATURE_DOCUSIGN_TOKEN` and `SIGNATURE_DOCUSIGN_CONNECT_SECRET` as private
installation bindings, and the existing Docusign account connection first.
For Acrobat Sign, configure `SIGNATURE_ACROBAT_TOKEN` and the current regional
Acrobat Sign connection. Minute checks read the agreement status, completed
signer sets and attributed signing events, then retrieve the combined signed
PDF without an attached audit report and the separate provider audit trail.
Ambiguous recipient groups, missing signing events and malformed dates are
refused before downloading. The exact returned bytes remain provider evidence;
no certificate is manufactured. Acrobat callback registration and live sandbox
interoperability remain unproved under SIGN-002. Dropbox Sign uses private `SIGNATURE_DROPBOX_KEY` with Basic authentication.
The owner explicitly supplies distinct `signedName` and `certificateName` PDF
entry names when authorizing the exact package. The documented ZIP download
must contain both named files and may contain additional unmerged PDF documents.
Every entry is validated; missing, duplicate, unsafe, encrypted, oversized or
corrupt entries are refused. Aggregate expanded bytes share the file-size bound.
The complete original ZIP is retained byte-for-byte beside the selected signed
PDF and audit trail, with a download link on the execution screen. Multiple
returned documents remain held for reasoned owner or counsel review; no merged
PDF is split and no other returned document is silently treated as reconciled. Provider
preparation failures retry with visible backoff. See the provider's
[separate audit trail guidance](https://help.dropbox.com/account-settings/dropbox-sign-separate-audit-trail)
and [download endpoint](https://developers.hellosign.com/api/signature-request/files).
Inkwell automatic retrieval remains unsupported pending its completion and
original-evidence API; the original obligation stays open.
The Connect callback is `POST /api/locket/events/docusign`; it checks the
Docusign HMAC header against the exact request bytes. The configured account
is read again for authoritative completion, recipients, signed PDF and
certificate. Minute checks retry read failures with backoff. Changed returns
remain unsigned for reasoned review. Authorization retains the exact sent package and evidence digests. Every network read
and result write checks current owner authority, agreement access and the same
package and connection. Authorization ends if the owner session, package or
connection revision changes. Cancelling or ending a decision retains its outcome
history. A new explicit authorization creates another decision; a later login
or reconnection never revives the old one. Earlier decisions without retained
exact-package bindings stop and need new consent. State exposes retrieval outcomes,
attempts and the next check, without the stored authorizing session.
Execution follow-up actions are separately authorized by the owner through
`execution.followup.authorize`. They never follow from retrieval consent. Pass
`agreementId`, current `version`, `packageId`, `kind` and `consent: true`.
The action is retained against the exact sent package, current owner session and
source version. It waits for clean reconciliation; mismatch acceptance does not
silently authorize it. `execution.followup.cancel` takes `agreementId`, current
`version` and the waiting action `id`. Restored authorizations are cancelled.

For storage, choose `google-drive`, `onedrive`, `sharepoint` or `chest`; pass the
configured `accountId` and `connectionRevision`, exact `folderId` and
`namingRule` containing both `{reference}` and `{role}`. The two roles are
`signed` and `certificate`; filenames end in `.pdf`. Each copy preserves the
original bytes and must match a destination download before completion is
recorded. An unknown or mismatched result remains visibly uncertain; no write
is automatically resent. Chest uses its scoped integration API, with a separate
idempotency key for each file. Configure private `CHEST_ORIGIN` and `CHEST_TOKEN`
for a grant with upload, read and download actions on the chosen folder.
Google Drive uses private `EXECUTION_GOOGLE_DRIVE_TOKEN` and verifies the
connected user's email; OneDrive and SharePoint use private
`EXECUTION_MICROSOFT_TOKEN` and the exact drive and folder identities.
Microsoft original downloads may follow one HTTPS redirect to a SharePoint or
OneDrive original host. Graph bearer credentials are never forwarded. Other
redirects are refused and remain uncertain.

Use `execution.destination.configure` with `kind`, `accountId` and current
`revision` to save a destination in Settings connections. Each save increments
its revision. The Google account is its email, Microsoft account is its drive
ID, Chest account is its exact private HTTPS origin, and HubSpot account is its
portal ID. A new revision stales waiting decisions. It never revives consent.
Tokens stay in private installation bindings and never enter commands or state.

For HubSpot, choose `kind: "hubspot"` and pass `accountId`, `connectionRevision`,
`dealId`, the explicitly confirmed status `property` and its executed `value`.
Private `HUBSPOT_ACCESS_TOKEN` supplies transport authority. Locket verifies the
portal before one PATCH and requires the exact deal and property on readback.
This grants no billing authority. The requester's existing access-controlled
execution notification remains independent of this CRM write decision.

For extraction, choose `kind: "extraction"`. The action pins the current model
settings revision and invokes the existing `model.run` extraction door, including
its explicit-consent and REVIEW-006 evaluation gate. Test installations may
explicitly select `simulated: true` only when simulation is enabled. Output stays
proposed; no terms are confirmed. An uncertain model request is never resent.

Every outbound request and outcome write rechecks current owner authority,
agreement and field access, exact package, source version and destination or
model settings revision. Retained decision and outcome history is included in
the archive with authorizing session credentials removed. Record screens expose
waiting, completed, cancelled and uncertain states; connection screens show
unknown outcomes and their affected agreements.

`proposal.import` takes `proposalId` and `consent: true`; only the owner can
call it. Private `PLATTER_ORIGIN` and `PLATTER_TOKEN` bindings select the
installation and its read credential. Locket reads the published agent context
and requires an accepted current revision. It imports the accepted selected
line items with matching totals, preserves the source and creates a native
customer request. It imports no approval or signature. Optional template
selection uses `templateVersionId`, `fields` and `clauseChoices`, and feeds the
same validated line items into the native Word pricing door. Only accepted
optional items are included. Fractional quantities and line or
package discounts become explicitly labelled net-price bundles with quantity
one, preserving the source quantity, unit price and allocated net amount.
Package discounts are allocated proportionally across selected net line amounts
using exact integer arithmetic; remaining cents go to the largest remainders,
with source order breaking ties. For non-USD sources, `usdRate` records USD per
unit of source currency under US-001; Locket fetches no rate. The original
currency, amount, rate and attribution are retained. The USD total is rounded
half up, then allocated by the same cent-preserving rule. Native Word pricing
and billing use these labelled USD bundles. Source acceptance and original
line details remain in the owner-visible proposal snapshot.
Text outside the plain PDF character set requires an approved Word template;
Locket refuses a lossy plain-PDF fallback.

After execution, `billing.proposal.prepare` takes `agreementId`, current
`version` and `consent: true`, confirming that quoted pricing matches the
executed agreement. Effective date, initial term and renewal type must already
be confirmed through the native cited-term door. Automatic renewal also needs
a confirmed renewal term. Preparation returns a frozen pending-only proposal.
`billing.proposal.send` takes the agreement, version, proposal `id` and separate
`consent: true`. Private `NECTAR_ORIGIN` and `NECTAR_TOKEN` bindings select its
target. The single-use send requires a pending receipt; uncertain sends never
retry automatically. Locket uses Nectar's published `amendment` kind with `payload.setup: true`,
then reads the created proposal back and requires its status to be pending.
The request uses the readable signed-PDF text with whitespace collapsed, never a changed approved draft.
Preparation additionally requires `nectarMapping`: `customerId`, an exact
`customerQuote`, `subscriptionQuote`, and one `lines` entry per price with
`quote`, `intervalUnit` (month or year), `intervalCount`, `billingTiming`
(advance or arrears) and an explicit `taxable` boolean. Automatic renewal needs
confirmed notice days, equal initial and renewal term lengths, plus explicit
`renewalUpliftPercent` and `renewalQuote`. No price interval, tax treatment or
uplift is inferred. The mapping creates only proposed catalogue entries and a
proposed subscription; billing people still decide in Nectar. The network-edge
fake mirrors this protocol; no live receipt or activation is claimed.
The owner-only import and separate exact pending-handoff consent were approved
by ct on 26 October 11:22Z. The clause remains partial for the unsupported provider mappings listed in CONTRACT.md and differing initial and renewal terms in Nectar. Nectar currently requires its initial term to match the renewal
term; Locket refuses differing terms before dispatch rather than inventing a
provider mapping.

For `proposal.import` with `provider:"pandadoc"`, configure private `PANDADOC_API_KEY` and supply `customerName` and exact `completedRecipientIds`. The fixed PandaDoc details endpoint must report the exact document completed and those recipients completed signers. The protected completed PDF must contain the explicitly mapped customer name and readable text. Details are checked again after download; changed sources are refused. The source snapshot retains the original details and points to the completed PDF in native chunked artifact custody, with its digest. Included pricing tables and selected optional rows must reconcile exactly; unsupported adjustments, quote-builder pricing and multiple-choice sections are refused. Fractional quantities and non-USD mapping share the native pricing door.

For `billing.proposal.prepare` with `provider:"stripe"`, configure private `STRIPE_SECRET_KEY`. Supply `billingMapping` using the same exact quotes and per-line mapping as Nectar, plus explicit `stripePriceId` per line. Each existing active USD price must match the confirmed amount, licensed quantity and interval, with no transforms. This slice requires explicitly confirmed advance billing, no tax and zero renewal uplift. Stripe receives only a draft quote; the start date is its proposed effective date and the initial term and renewal instructions remain visible in its description and metadata for a billing person to implement before activation. Draft quote and line-item readback must match the exact customer, prices, quantities, dates and evidence, with no subscription or schedule activated. Locket never finalizes or accepts the quote and never retries an unknown send. Unreadable signed PDFs and manually mismatch-accepted executions refuse automatic preparation. Differing Nectar term lengths remain refused before dispatch while its setup protocol rejects them.

## Model settings and proposal records

The owner's account menu opens Settings. The owner alone reads `models` in
`GET /api/locket/state`; other roles receive null. Credentials remain in the
installation secret store: `AI_API_KEY` is the chosen provider's owner key;
Workers AI also uses `AI_WORKERS_ACCOUNT_ID`. No key is accepted by these commands.

- `model.configure`: `{version, enabled, provider, model, disabledTypes,
  ocrProvider, noTrainingZeroRetention, inputUsdPerMillion, outputUsdPerMillion}`.
  Providers are `anthropic`, `openai` and `workers-ai`; OCR choices are `none`,
  `textract`, `document-ai` and `document-intelligence`. Rates are the owner's
  USD estimates per million tokens, with up to six decimal places. Configuration
  uses an optimistic version and an owner-attributed audit entry.
- `model.run`: `{agreementId, task, consent, simulated?}`. Review, extraction and summaries
  require the current readable version, active applicable playbook, explicit
  consent and enabled installation and agreement type. A real request requires
  a committed complete passing REVIEW-006 live record matching the provider,
  model, task and prompt digest. No live records are shipped. Anthropic and
  OpenAI additionally require the owner's no-training, zero-retention agreement.
- `model.accept`: `{outputId}` records the accepting owner on a current-version
  proposal. It never applies terms, findings or deadlines automatically.

Every output retains its provider, exact model, prompt digest, playbook version,
version and text digests, original-document digests, requested person, accepting
person, token counts and estimated USD cost. Missing usage is labelled unknown.
Monthly UTC usage comes from a separate retained ledger, including provider
usage for withheld outputs while completion authority remains valid. A stale completion
keeps its pre-dispatch unknown usage; it never writes a price under lost authority. Simulated estimates are shown separately from live
costs. Requests reserve and claim a durable output before provider dispatch;
replay never sends again, and interrupted or unsupported replies remain uncertain.
Source, authority, playbook and settings changes withhold returned proposals.

The test installation explicitly enables `LOCKET_MODEL_SIMULATION` and intercepts
the actual selected provider's fixed network destination. The same adapters
shape requests and normalize replies; the tests supply synthetic owner credentials
and provider-specific network-edge fakes. Simulation cannot
produce a live evaluation record or make a real task available. Production
settings offer no simulation-enabling command. REVIEW-006 retains the actual
labelled datasets, live evaluation command, passing scores and provider receipts.


## Version-pinned agreement summaries

`model.run` also accepts `task:"summaries"` through the existing owner consent,
provider and live-evaluation gates. The model must return one cited proposal for
each required section: parties, our entity, each side's duties, price, payment,
initial term, renewal term, notice period, notice deadline, termination, liability,
insurance and accepted playbook exceptions. Every quote must match the pinned
version text; an omitted section withholds the whole response. Confirmation is
derived from the exact recorded term and its citation, never the model's label.
All other lines stay proposed. A summary never applies a term or deadline.

Workspace `summaries` and `GET /api/locket/summaries/ID` use current agreement and
field access. The agreement's Review section links each quote to its pinned
version. A new version or changed recorded terms marks the retained summary stale
without rewriting its content. The original provider, prompt, document digests,
requesting owner and acceptance record stay in the model output and archive.
Real summary generation remains unavailable until a matching passing summaries
live record under REVIEW-006 exists. Test-only provider simulation supplies no
live evaluation evidence and cannot enable a real task.

### Native obligation lifecycle

Workspace `obligations` retain the proposal record status and add `lifecycle_status`: proposed, rejected, upcoming, due, missed, done or waived. Due and missed use the agreement calendar zone. `ownerObligations` contains only the caller's confirmed and closed occurrences from currently accessible agreements; hidden-field roles receive neither list. Each occurrence retains its citation, owner, due date, completion actor, time and evidence. The `resolution` field distinguishes completion from waiver.

Completing or waiving a dated recurring occurrence atomically retains it and creates one next confirmed occurrence, returned as `nextId`, with fresh evidence fields. `series_id`, `recurrence_anchor` and `occurrence_number` preserve the original monthly, quarterly or annual schedule with month-end clamping. `next_due_date` identifies the current open occurrence, without skipping missed dates. An undated manually confirmed recurrence stays unscheduled; no first due date is inferred. Replaying a command does not duplicate an occurrence or notification. A supplied `version` fences the displayed agreement revision; every write also repeats current server authority and source record guards. Proposed and rejected obligations never schedule reminders.

The owner-only reasoned waiver is an interim conservative default pending CT review. It changes local tracking for one occurrence and grants no authority to amend or legally release a contract obligation. Built-in extraction remains unavailable; these manually cited flows invoke no model and establish no live REVIEW-006 result.

## Company agent door

Company agents present short-lived, audience-bound Business credentials with a stable sponsor subject, consent and explicit scopes to `/mcp`. The declared Business settings owner/team IDs bind that subject to an existing native operator. The signed display name identifies the company in the agent door; other branding slots are not declared. Email is descriptive and never selects the sponsor. Signed policy arrives at `/api/rer/agent-policy`; people use `/agents` for policy state, Pause, approvals, reviews and audit. MCP supports 2026-07-28 and 2025-11-25.

The production MCP discovery method `server / discover` publishes capacity in
`_meta["com.runeditrun/limits"]`: currently `requestsPerMinute: 600` and
`maxBodyBytes: 1048576`. Authenticated requests share a fixed one-minute window
per agent identity, including requests from different credentials for that
identity. Another agent for the same admitted sponsor has its own capacity;
signed-in native person sessions remain usable. Discovery and initialization
precede authenticated admission and do not consume that capacity. These are
installation protections, separate from company policy and daily business caps.

An exhausted identity receives HTTP 429 with JSON-RPC error data
`{code:"rate_limited"}` and a positive integer `Retry-After` of at most 60 seconds.
The refused call returns no tool result and performs no native mutation. Wait
the advertised seconds before trying again; a mutation must retain its
idempotency key. Admission resumes in the next window, with ordinary policy and
human approval still enforced. Provider spend enforcement,
outside-recipient daily caps and complete per-agent usage remain owed.

Native people lists expose an opaque role `revision`. A caller can pass it as `expected_revision` to `locket.people.update`, or as `expectedRevision` in the person command `role.set`. A stale revision refuses without changing the role. Held role decisions also bind their displayed summary to the current native role revision; a subsequent assignment requires fresh approval. The native command checks the target person's version and role assignment atomically with the write.

`locket.people.list` declares standard and sensitive. Each call classifies exactly the currently permitted native member projection, including displayed names and owner-visible addresses. A tax-shaped identifier in a returned field adds sensitive with `kind: "tax_identifier"`; its measure counts distinct returned people containing identifiers, once per person. Ordinary listings remain standard. Hidden native fields neither return nor affect classification, and agent-supplied class or confirmation claims grant no exemption. The tool rechecks current native authority and binds the returned projection to the classification snapshot; a change during execution refuses with `resource_changed` without member content. Required human approval withholds members, and an earlier approval cannot authorize a changed sensitive record count. Wider sensitive kinds and undeclared tools remain outside this bounded classification.

The declared core registry is in `agent-surface.json`. Its native tool schemas and scopes are in `src/agent-door/catalogue.json`. It supports draft request creation, title edits with the native version, evidenced intake preparation, visible agreement reads, title/reference search, counts, native people lists, role assignment and agreement reader grants and agreement event replay. Title edits and agreement reader grants require the current native agreement version over MCP. The deployed door declares tools, policy, Pause, audit, idempotency, agreement and document-version resources, agreement event replay, and bounded specialist prompts. Each write uses the same native command runner as the interface, with a door admission in place of a browser session and the sponsor's current native role, visibility and field guards. Native audit labels name the agent and sponsoring person. `lk_agent_commands` retains the operation, consent and named Business approvers in the same transaction.

`locket.events.list` accepts `{after?, limit?}` and returns `{events, cursor}` in commit order. Start with no `after` and save the returned cursor for the next call. The limit defaults to 100 and accepts 1–200. Agreement events require both `events:read` and `locket:read` along with the sponsor's current agreement access. Reusing a cursor replays the same event IDs while access holds. A grant revoked since the cursor was saved hides those events from the next read.

The native command runner records `request.created`, `version.changed` and `approval.decided` with a stable ID, record URI, actor and time in the same transaction as the change. The secure exchange records version events in its guarded transaction when a counterparty returns files by link or email. Version events identify the affected version. Native approval events identify the agreement and version, carry the decision and its class, and follow the native field policy for approval history. The feed carries metadata such as IDs and decision states. Titles, document text, approval reasons and credentials are excluded. The owner JSON archive includes these rows in `records.agent_door_events`. Installation export and restore preserve the IDs and sequence used by cursors.

`prompts / list` offers `locket.contract_operations.prepare_request` and `locket.contract_operations.read_agreement`; retrieve each with `prompts / get` and `{name}`. They take no arguments. Their static messages derive the supported tool names, descriptions, scopes, possible classes and native schemas from `src/agent-door/catalogue.json`. Request preparation covers only draft creation, title edits and evidenced intake preparation; agreement reading covers only the currently accessible native agreement projection. Retrieval neither reads private agreement content nor invokes a native command. It never grants consent, bypasses policy or completes a human approval. Discover current tools before using the guidance.

Both prompt methods require a current agent credential and return private cache metadata. An unset policy or either Pause yields an empty listing, and retrieval refuses with `policy_unset` or `agents_paused`. Static metadata may remain listed under a blocked policy; retrieval returns `policy_blocked` without messages. The held policy's standard review allows static prompt retrieval, while subsequent tool calls retain their independent policy decisions. Unknown names and non-string argument values return JSON-RPC `-32602`; no native effect occurs. Full registry-generated documentation, per-class fixture documentation, all remaining dual-policy acceptance, provider jobs and the complete specialist journey remain owed.

This declaration does not expose all native commands. Signing, approval of legal/commercial evidence, execution, provider operations, notices, extraction, erasure and the remaining specialist jobs are not claimed as company-agent jobs by this core adoption. The broader unpublished ct surface remains owed. Standalone agent credentials, resource refresh, multiple sponsors and spend reservations are not implemented by this adoption. Device/Word, interactive signing, connector configuration, move-in and installation doors keep their own credentials and purposes.

Use `resources/templates/list` with `locket:read` to discover `locket://agreements/{id}`, `locket://versions/{id}` and `locket://approvals/{id}`. Request creation and title edits return the agreement URI as a `resource_link`. Pass that URI to `resources/read` as `{ "uri": "locket://agreements/…" }` to retrieve the current JSON agreement record. Use its `current_version_id`, when present, with the version template to read that document version. An approval event links to the decision resource, which requires the sponsor's current agreement access and full field access. The read applies current sponsor record access, field redaction and company policy. Inaccessible and missing records both return `resource_unavailable`. The `_meta["com.runeditrun/untrusted"]` marker on each content item identifies customer-sourced fields, including document text, as evidence. Resource subscriptions still return a typed capability refusal.

Resource decisions appear in the agent audit. Successful reads of restricted agreements or their versions also record a view for that agreement in the native activity trail. Retrying an approved read with its `requestState` uses the current record. If its classification or applicable policy rules changed, the agent must request the read again for a new decision.

Read tools retain native visibility. Read projections exclude provider and queue state and credentials. Spend is declared as `none`. The contract records the remaining specialist journey requirements.

## PDF text and on-device OCR

`legacy.import`, `request.create` and `version.upload` queue PDFs for embedded-text
reading. The minute trigger reads the stored bytes and saves page progress.
When that pass finishes, agreement editors can run English OCR in their browser
from the current document reading on pages without embedded text. A run saves
each page as it finishes. Stopping it leaves remaining pages available for the
next run. The browser fetches the original, checks its
SHA-256 and rasterizes and recognizes the page locally. The installation serves
the worker and language data and receives the recognized lines, bounding boxes
and confidence. Unsupported or unreadable pages report why they have no text.

The same-origin command door accepts these editor commands:

- `pdf.ocr.record` takes `{agreementId, renditionId, revision, sourceSha256,
  versionDigest, page, confidence, lines: [{text, x, y, width, height}]}`.
  Coordinates are PDF points from the page's top left and confidence is a whole
  percentage from 0 to 100. An empty line array records a completed page where
  the browser found no text.
- `pdf.ocr.correct` takes the same source and revision bindings and page, plus
  `{line, previous, text, reason}`. The line index starts at zero. The change
  keeps the machine line and its coordinates and records the new wording,
  reason, editor and time. Both commands return the next rendition revision.

Workspace `pdfRenditions` reports source identity, page progress, current text
and anchors, and machine readings with their correction history. The
installation's agreement access and hidden-field policy govern all readings.
Source changes withhold the rendition and erasure clears its readings.
The original download retains its SHA-256 and exact bytes. The original page
link uses `/api/locket/files/ARTIFACT_ID?inline=1#page=NUMBER` and the same
authorization. The version's approval-pinned text and digest stay fixed.

PDF search passages add `renditionId`, `artifactId`, `sourceSha256`,
`versionDigest`, `page` and `position` to the usual literal text offsets.
For renditions with OCR, `readingRevision` identifies the text those offsets
refer to. Search uses the latest corrected reading. Older links open their
retained reading at the original offsets and link to the current reading.

A manually proposed term can cite the current reading by exact `quote` and
`page`, or pin a search passage with its source bindings and `readingRevision`.
Wrong-page quotes and stale source bindings are refused. Human confirmation
rechecks the retained citation. Human page-only citations remain available as
page evidence while reading is unavailable. Signed execution evidence takes
precedence. The configured hosted OCR providers, automated extraction and
live REVIEW-006 evaluation remain outside this on-device path.

## PDF and Word ZIP move-in (REPO-003)

The owner uses `import.preview` with
`{kit:"repository-zip", label, archive:{filename,base64}, manifest?:{filename,base64}, entityId?, restricted?}`.
See [IMPORT.md](IMPORT.md#moving-in-pdf-and-word-zip) for archive limits and CSV
columns. The result includes `batchId`, `fingerprint` and `counts` with `files`,
`import`, `duplicate`, `unreadable` and `needsReview`. Owner state includes the
per-file report, proposed terms, unmatched CSV paths and unmapped CSV columns.
A dry run leaves the repository unchanged.

Use `import.apply` with `{batchId,version,fingerprint}` to commit the reviewed
batch. If the response is `applying`, repeat with its returned version and the
same fingerprint. A selected digest already added by another import requires a
new dry run (`IMPORT_STALE`). Use `term.decide` with an original-document
`citation` to confirm a CSV proposal. Use `import.undo` with
`{batchId,version,reason}` for an unused batch or to discard a dry run with
unused progress. If the response is `undoing`, repeat with the returned version.
The owner export retains the archive, CSV
and individual member bytes and digests in `importJournal`.

## Ironclad repository move-in

Owner-only commands use the existing `/api/locket/commands` door:

- `import.inspect`: `{label, manifest?: {filename,base64}, archive?: {filename,base64}, files?: [{path,base64}], metadataOnly?: boolean}`. Returns editable type/property mappings, initially unmapped properties, record/file counts and parent relations. No agreements are written. With `metadataOnly:true`, supply only a Dashboard CSV as the manifest. The result also lists `journalOnlyColumns`.
- `import.preview`: add `kit:"ironclad-records"`, `mapping:{types,properties}`, optional `relations:{recordId:relation}` and `entityId` once our entities exist. Native property destinations include title, counterparty, effective/end dates, renewal type/months/limit, notice days, governing law, payment terms and proposed USD `value`; use `custom:FIELD_ID` or `skip` for other properties. Every unmapped property must be decided.
- `import.apply`: `{batchId,version,fingerprint}`. The exact reviewed plan returns `status:"applying"` with the next batch version and durable journal progress until `status:"applied"`. Resume with the same fingerprint and the current version. Existing DocuSign incomplete/resume responses are unchanged.
- `import.undo`: `{batchId,version,reason}`. An unused Ironclad batch returns `status:"undoing"` and its next version until complete. The journal and exact source originals remain.
- `import.attachOriginal` takes `{agreementId,version,file:{filename,base64}}` after the metadata-only batch is applied. The original PDF or DOCX becomes version 1 of the same imported agreement. The command preserves exact bytes and records their SHA-256. Attached originals count as use for batch undo. Execution history stays empty.
- `import.ironclad.start`: `{label,consent:true}`. Reads the configured repository and requests its attachment job; returns a session-bound read ID.
- `import.ironclad.poll`: `{id,version}`. Returns visible pending/error information or a ready source `input` for the same inspection/preview path. A changed connection, ended session or expired read requires fresh authorization.

Owner state includes `ironcladReads` without credentials or authorizing session
IDs. Source API metadata and downloaded original documents use native chunked original custody.
Those raw export files remain owner-only in workspace and download reads;
imported agreement originals follow each agreement’s normal access.
The archive removes session and private-connection bindings. Imported record and
workflow identifiers are searchable and available as repository columns.

`term.decide` for an Ironclad proposal additionally requires
`citation:{quote,page}` on confirmation. Confirmed USD values update the native
agreement value and invalidate earlier approval contexts. Custom dates and money
also require the current field definition and its edit authority. Imported
execution history stays labelled imported and requires signature-evidence review.
The API adapter follows the published per-record attachment URL job and authenticated keyed attachment routes. Failed/missing job outcomes and mismatched identities or hashes withhold the input. The owner archive includes validated `importJournal` originals after undo. A live owner sandbox receipt remains required; network-edge tests establish no live interoperability.

## Ask the repository

`question.askLocal` takes `{question}` and returns an immutable
`{id,status:"proposed"}` acknowledgement. The **Ask locally** button uses this
command without a model account, consent to send documents, or model settings.
It supports next-quarter automatic renewals by notice period and explicit
liability caps by counterparty. "More than 60 days" is exclusive and "60+ days"
is inclusive. Renewals use cited recorded terms, preferring confirmed terms,
and the next UTC calendar quarter. A retained renewal answer becomes stale
when that quarter rolls forward. Liability amounts or fee formulas read from
clauses are labelled proposed. Use a full counterparty name when a short name
could refer to more than one readable counterparty (`QUESTION_AMBIGUOUS`).

Local answers use accessible, readable agreement versions, including native
PDF text when available. A PDF citation includes its rendition identity and
exact text offsets. A supported question can return zero matches. Other
questions return `QUESTION_UNSUPPORTED`. The same role, field access, context
limits, private history and current access checks apply. Retained local
records have `provider:"local"` and use no provider or model ledger entry.

`question.ask` takes `{question, consent:true, simulated?}`. A signed-in human
can use **Model provider options** in **Ask the repository**. The source set contains
only their currently accessible readable versions, counterparty names and cited
confirmed/proposed terms. Agreement types with AI switched off are excluded.
Under the existing field policy, people with hidden fields cannot disclose
unredacted documents through questions. The entire source set is bounded to
200 agreements and 1.5 MB; an oversized context is refused before dispatch,
without silently selecting a subset.

The command result is an immutable `{id,status:"queued"}` acknowledgement of
the retained request. Concurrent and later retries return that same result,
including after the answer is accepted or withheld, without a second provider
attempt. Read the answer endpoint for its current status and content. Reusing
the command identity for different content is refused with `IDEMPOTENCY`.

The chosen provider, no-training/zero-retention policy, installation switch and
exact questions prompt/model REVIEW-006 evaluation gate apply. Real generation
is unavailable until that live evaluation passes. Test-only provider simulation
uses the same Anthropic, OpenAI or Workers AI network adapters and cannot create
a live evaluation. This repository ships no live question qualification.

`GET /api/locket/questions/ID` returns only the asker's retained record and exact
version-pinned citations. Each quote must exist in the selected agreement;
recorded term identity, value and confirmation status come from Locket, never
from the model. Free-text answers remain proposed interpretations. A relied-on
unconfirmed term is labelled proposed. An empty answer reports that the available
sources yielded no supported match.
A source change marks the retained record stale. Losing access to any input
source withdraws the whole old record; ask again over the new accessible set.
Previous questions are private to the asker, including on command replay.

`question.accept` takes `{id}` and retains the accepting person and time on a
current answer. It does not confirm terms, change agreements or schedule a
deadline. Records include provider/model, prompt digest, exact input/document
digests, the question's UTC date, token counts and estimated USD cost. Questions
use no playbook; their records say so explicitly. Usage joins the owner's
existing monthly model ledger. The complete archive includes question records;
personal-data erasure and legal holds cover their questions, source snapshots
and answer text.

Acceptance returns an immutable `{id,status:"accepted"}` acknowledgement;
retrying that acceptance identity returns the original result.

One guarded durable claim precedes every provider request. Current session,
role, field access, complete source set and model settings are checked again
when retaining usage and answer text. Invalid, interrupted or stale replies
stay uncertain and are never automatically resent. The screen links every
citation to the original version and passage without changing original files.


## Playbooks from templates and signed history — PLAY-002

Counsel uses `playbook.generate` with `{mode:"local",templateVersionIds,agreementIds,scope:{agreementTypes,entityIds}}`. Select up to ten approved template versions and forty current executed agreements, within the explicit future type/entity scope and 500,000 retained source characters. An empty entity list means every entity. Both modes retain the approved template text and clause variants, exact version identities, signed PDF pages, execution/package evidence, recorded source observations, original digests and requesting counsel. Signed-page text comes from the retained signed original, including a reasoned accepted changed return. A signed source needs readable pages and exact execution evidence.

The Library defaults to local drafting. It matches approved clause titles or headed template sections to headings in readable signed pages of the same agreement type and applicable entity. Headings such as `Payment:` and `2. Payment.` can include wrapped wording on the same page. Entity-specific templates and clause variants are eligible when the future scope names only that entity. Among eligible variants of up to 4,000 characters, local drafting uses the preferred variant, standard variant or first variant in that order. It skips body passages containing clause placement directives. For each of up to thirty matched topics, the draft includes up to three distinct verbatim signed fallbacks and suggests counsel as exception authority. Wording that differs only in its heading or whitespace counts once. A selection with no matched, distinct signed wording returns `SOURCES`. Local drafts enter `proposed` directly and need no model configuration, outbound consent or model usage record. Existing decisions and approval continue to check the selected source snapshot, role and exact scope.

Use `mode:"provider"` or omit `mode` for the provider door. It also requires `consent:true` and accepts `simulated` for the configured test path. Counsel consents to sending the selected templates, signed pages and recorded observations to the displayed model. The record retains the provider, exact model, prompt SHA-256 and settings revision. The versioned prompt distinguishes the document sources from native-credit freshness markers.

The owner configures the existing model settings, rates and provider secrets. Installation/type switches and the provider no-training/zero-retention agreement apply. Live drafting requires a committed passing REVIEW-006 receipt for the exact provider/model/prompt. A server installation explicitly configured with `LOCKET_MODEL_SIMULATION=true` may exercise labelled network-edge simulations; these never qualify a live model or task. Nothing is seeded into an installation. This door uses the same fixed Anthropic, OpenAI and Workers AI adapters and monthly USD usage ledger as the other model tasks.

The guarded request reserves one output, claims one outbound attempt, and never automatically resends an uncertain attempt. Provider refusal and unsupported responses are visible as failed records; changed source, configuration or authority withholds the completion. A replay returns the original status without another provider request. No provider response creates a playbook or finding. Exact page, source ID, offsets and quote are checked for every citation. Each preferred position cites an approved template, every rule cites signed history, and each fallback preserves its cited signed wording exactly. Counterparty acceptance, later issues and cycle-time savings remain unknown unless separately recorded; execution alone never invents those observations. Selected-source negotiation outcomes and operational observations join the retained input snapshot. Native credit records contribute identities, statuses and exact digests without disclosing unselected family documents or claiming recovery. Additions or changes require fresh analysis before another decision or approval, and atomic guards withhold completions if observations change during the provider call. Observations on unselected agreements do not invalidate the draft.

`playbook.generation.decide` takes `{draftId,revision,ruleKey,decision:"accept"|"edit"|"reject",reason,rule?}`. Counsel's edited `rule` uses the ordinary PLAY-001 rule shape and keeps its clause key. Each decision keeps the original proposal and citations beside the effective wording, person, time and reason. Later decisions append to the retained rule history. All rules must be decided before `playbook.generation.approve` `{draftId,revision,scope,reason,consent:true}` publishes the accepted and edited rules as one new immutable PLAY-001 version. This is the only activation step for generated rules. The exact analyzed future scope is required. Other types and entities keep their preceding applicable version, and existing findings, approvals and signed originals retain their original identities. Model requests resolve that same type/entity application chain at reservation, dispatch and completion, including a superseded version that still governs an out-of-scope agreement. A changed applicable version withholds an in-flight result. An in-flight result survives an unrelated scoped activation.

The Library shows the drafting method, source selection, provider evaluation state when applicable, per-rule decisions, original proposals, signed-original links, source pages, offsets and digests, decision totals and explicit scoped publication consent. `state.playbookDrafting` and generated-command results are counsel-only. The complete owner archive retains drafts, sources, decisions and scope applications, with the authorizing session removed. To retry a recovered provider draft, authorize a fresh request. Erasure includes draft source, proposal and reason text and respects holds on any source agreement. Live model accuracy acceptance remains under REVIEW-006.

## Enterprise move-in (`MOVE-003`)

Owner-only `import.preview` additionally supports `kit:"icertis"|"agiloft"`
from XLSX/CSV and a documents folder or a privately configured read-only API.
With `kit:"icertis",source:"search-export"`, a Search Results CSV alone creates
restricted records with proposed metadata and no execution evidence.
`import.remap {batchId,version,mapping,typeMapping?,fileRoles?}` creates a new
review from retained originals. Unmapped columns block apply; dates, monetary
amounts and custom fields remain proposed. Cited `import.value.confirm` confirms
an imported custom value or USD amount through native role, field and agreement
guards. The existing term decisions, family source choices, current-term
projection and reviewed bulk reminder schedule apply to these imported kinds.
See [IMPORT.md](IMPORT.md) for complete payloads, bounded resumable apply/undo,
private API profiles, source compatibility limits and absent live evidence.

The owner archive additionally returns `importJournal` entries `{batchId,kit,jobId,originals}`. Retained originals include their source name, kind, SHA-256, size and `original:{status:"retained",base64}`. This covers metadata, orphan files and API responses before apply and after undo as well as applied batches.

## SpotDraft Repository report (`MOVE-004`)

The owner sends `import.preview {kit:"spotdraft-report",label,manifest,dateFormat,fallbackType?,entityId?}`
with the original report in `manifest`. Apply the batch with its reviewed
fingerprint and current version. If an apply request returns `applying`, use
the returned version to continue. `import.undo` can cancel a preview or an
unfinished import and retains its exact CSV in the journal.

`import.spotdraft.document {agreementId,version,file,executed:true}` lets the
owner identify and attach the executed PDF or DOCX while the report is the
current version. The agreement stays imported. Confirm dates with
`term.decide` and amounts with
`import.value.confirm`, passing `citation:{quote,page?}`. A PDF page without
readable text requires the page number. A foreign-currency confirmation also
takes `usdRate`, in USD per unit of the source currency.
