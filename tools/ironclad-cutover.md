# Ironclad cutover mapping

The agent reads the owner's files offline. The source credential stays with
the owner. The destination operator authorizes a native preview and apply.
Use the runner in [IMPORT.md](../IMPORT.md). Rehearse on a disposable copy,
then take an installation restore point with `rer export` before applying
to a destination with data. Keep the review and receipt private.

| Source | Locket |
| --- | --- |
| Dashboard Record Id and Workflow Id | Searchable provenance, current imported version and artifacts |
| Record Name, Record Type, Counterparty | Title, reviewed native agreement type and counterparty |
| Parent Id | Reviewed agreement family relation |
| Stage and Stage Index | Only repository history imported. Cancelled and unfinished rows appear in the receipt |
| Attachment Filenames and corresponding ZIP entries | Original PDF or DOCX bytes, main file followed by supporting files. Imported execution stays in evidence review |
| Agreement Date and Expiration Date | Proposed effective/end terms, keeping the source calendar date across numeric UTC offsets |
| Selected entity | Owning entity and local IANA time zone |
| Migration Notes | Reviewable custom text. Specify the destination field ID |
| Workflow Link, Repository Link, Related Record Ids, human-readable Ironclad Id | Original export journal with row-level field names in the receipt |
| SCIM id and userName | Stable source linkage and lowercase native email |
| SCIM given and family names (or displayName), and active | Native name and active/inactive membership. Existing accounts remain as they were |
| SCIM groups, timezone and additional profile fields | Unmapped field names in the people receipt. Owner reviews role and access separately |

The destination starts with restricted repository records and viewer roles
unless the owner has reviewed wider repository access. Honour the installation
sign-in policy. No invitation is created by the move. Source group access,
records outside the chosen files, and histories of in-flight workflows or
clickwrap remain separate.

Verify receipt equations for input rows and physical files. Missing attachment
references are a separate count. Compare a sample of titles, agreement types,
counterparties, source IDs, family links, dates, custom text and downloaded
digests using the owner and a viewer with approved access. Replay the same
review and verify unchanged native counts and operator IDs.
