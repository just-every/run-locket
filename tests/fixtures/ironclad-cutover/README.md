# Harbor Alder cutover

Synthetic data in Ironclad's documented [Dashboard CSV](https://support.ironcladapp.com/en-us/articles/18170908-export-workflows-records-from-your-dashboard),
[bulk attachment ZIP](https://support.ironcladapp.com/en-us/articles/18171050-use-bulk-actions-on-the-dashboard)
and [SCIM Users response](https://developer.ironcladapp.com/reference/retrieve-all-users)
formats. The ZIP uses record folders to disambiguate identically named files.
The roster uses the published `name.givenName` and `name.familyName` fields
and a requested page capacity of 1,000. Ironclad removes deactivated users
from subsequent SCIM reads. The six explicit inactive rows exercise saved-file
handling and do not establish that Ironclad can export former employees.
[Ironclad Users schema](https://developer.ironcladapp.com/reference/retrieve-all-users.md)

The synthetic tenant adds three contract properties, including a long text field.

| File | Input | Carry | Reported |
| --- | ---: | ---: | ---: |
| repository.csv | 77 | 72 | 5 |
| attachments.zip | 77 | 74 | 3 |
| users.json | 87 | 84 | 3 |

The repository has a parent/amendment pair, repeated supporting bytes,
non-ASCII names and filenames, multiline quoted text, offset timestamps,
a repeated row, a missing PDF, an unsupported image, an attachment without
a metadata row, an unfinished archive step and a cancelled workflow. The
roster has 78 active and six inactive profiles, a repeated row and two
distinct source identities claiming one address. Two otherwise importable
people have unmapped profile attributes. Every name, file and address is
invented.
