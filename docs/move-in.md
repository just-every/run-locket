The DocuSign move-in brings completed envelopes into Locket as imported agreements, with each signed PDF and Certificate of Completion kept exactly as you exported it. Only the owner moves archives in, under **Imports**.

## Export from DocuSign

1. **Envelope Report.** In DocuSign choose Reports, then Envelope Report. Pick the completion date range and include at least **Envelope ID**, **Subject**, **Status** and **Completed On**; **Recipient Name**, **Recipient Email** and **Sender Email** help too. Download it as CSV.
2. **Signed documents.** For each completed envelope, download the documents as **Separate PDFs** into a folder named by its envelope ID: the signed document and `Summary.pdf`, the Certificate of Completion.

You may add these columns to the CSV before you start: `Counterparty` (otherwise the first recipient outside your own email domain names it), `Agreement Type` (customer, supplier, NDA, amendment or order form), `End Date` and `Notice Days`.

A Combined PDF carries the certificate only when your account attaches it; Locket then marks the execution for review because it cannot see a separate certificate.

## Run a dry run

Open **Imports** and fill in **New DocuSign archive dry run**:

- **Batch name**, for example the date range.
- **Dates in the report are**: Month/Day/Year for a US account, Day/Month/Year for an account outside the US, or Year-Month-Day.
- **Envelope report (CSV)** and the **Downloaded envelopes folder**.

**Run dry run** shows every envelope's outcome and writes nothing: **To import**, **Not completed**, **Missing evidence** (no PDF, no envelope ID or an unreadable date), **Duplicates** (repeated in the report, or already in Locket) and **Missing certificates**, plus any files the report does not name.

A batch holds at most 6 MB of files, and each file at most 5 MB. Split a larger archive by date range.

## Apply it

**Apply this dry run** imports exactly what you reviewed. Each envelope becomes an agreement marked imported, with its signed PDF and certificate stored byte for byte, an imported execution record, and any `End Date` and `Notice Days` as proposed terms. Proposed terms drive nothing until someone confirms them against the signed PDF, so no renewal appears until then.

## Undo a batch

**Undo batch** removes a batch nobody has used yet. Once an imported agreement is in use (edited, terms confirmed or rejected, obligations, a renewal or notices, comments, access grants or a family link), or another agreement names a counterparty the batch created, undo is refused and lists those agreements; correct them instead. Undo never deletes the original files: Locket's import journal keeps the report and every file you supplied.

Locket never re-signs an imported agreement or makes a certificate in DocuSign's name.

## Ironclad Dashboard CSV

In Ironclad, open **Dashboard → Repository**, select the view or records to move,
and export **All columns** as **CSV** with **Export amended values** off. In
Locket, open **Imports → Ironclad repository → Dashboard CSV only**. Select the
contracting entity if prompted, upload the CSV, and choose **Inspect Ironclad
source**. Review the field and type mappings, then run and apply the dry run.
Use up to 250 data rows and 6 MB per batch. [Ironclad Dashboard export guide](https://support.ironcladapp.com/en-us/articles/18170908-export-workflows-records-from-your-dashboard)

Agreements start restricted and retain their searchable source IDs. Dates and
values come in as proposals. The dry run lists repeats, conflicting IDs,
workflows still in progress and columns kept only in the owner’s original CSV.
The owner can attach the original PDF or DOCX from the agreement’s **Document**
tab and then confirm proposed terms against it.
For a move that includes the original documents and execution history, choose
**Metadata export and attachments ZIP** before applying a CSV-only batch.

## Icertis Search Results CSV

In Icertis Contract Intelligence, run an **Agreement** search. Use **Select
Columns** to include **Agreement Code**, the agreement name, contract type and
counterparty. Include **System ID**, **Status**, **Effective Date**, **Expiry
Date**, **Contract Value** and **Currency** where available. Choose **Export →
CSV**. Export up to 100 records per Locket batch. [Icertis export instructions](https://iciwikiapac.icertis.com/ICIHelp8.2/index.php?title=Export_Search_Results)

In Locket, open **Imports → Move from Icertis or Agiloft**, choose **Icertis
Contract Intelligence** and set **Read from** to **Search Results CSV only**.
Upload the CSV, select its date order and choose **Review source**. Review
contract types and tenant columns, map or skip any unmapped columns, then
apply the dry run. Each eligible row becomes a restricted imported agreement.
The source status stays in its history. Dates, amounts and mapped custom fields
stay proposed. The dry run lists columns you skipped and rows that need
correction. Their source values remain in the original CSV in the owner’s journal.

Choose the documents-folder option before applying if you need to confirm terms
against signed originals. That option also checks for duplicate Icertis records.
To switch an unused CSV batch to a complete import, undo it first, then review
the metadata and documents together. The Search Results CSV fixture uses
synthetic agreements and configurable example headers.

## Icertis and Agiloft

Under **Imports**, choose **Move from Icertis or Agiloft**, supply the metadata
XLSX/CSV and documents folder, and review each source column and contract type.
Map custom attributes to fields created in Library, or explicitly skip them.
Apply stays disabled until all columns are reviewed. Review lists missing and
unmatched files, original digests and family links. The source IDs remain
searchable; signed records are imported history, and all dates/amounts stay
proposed until confirmed against the original. The same unused-batch undo and
original-preserving journal apply. Read [the import reference](https://github.com/just-every/run-locket/blob/main/IMPORT.md) for private
read-only API configuration and the currently unproved vendor evidence.

## SpotDraft Repository report

In SpotDraft, open a saved Repository view and choose **Generate Report → One-time report → CSV → All columns**. In Locket, open **Imports → SpotDraft Repository report**, choose the CSV and its date order, then run the dry run. Review the type mappings and row issues before applying. Include **Contract Link**, **Contract Name** and **Counterparty Name**. Split larger views into reports of at most 100 contracts and 1 MB. [SpotDraft’s export instructions](https://help.spotdraft.com/articles/7022726722-generating-and-scheduling-reports-from-the-repository)

Locket creates restricted agreements and uses the Contract Link to spot repeats. It keeps the exact CSV in the owner’s journal. The dry run lists additional columns kept only in the CSV. The two signatory columns stay in the report history without populating the signer directory. A currency without an amount stays in the CSV.

The preview lists agreements arriving without documents. After applying, open an imported agreement’s **Terms** tab and choose **Attach original agreement** to put the original PDF or DOCX on file. Confirm proposed dates and amounts with a citation to that file. For a foreign-currency amount, record the rate in USD per unit. The owner can undo an unused batch or cancel an unfinished import.
