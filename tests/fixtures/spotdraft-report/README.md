# SpotDraft Repository report fixture

`repository-report.csv` is an invented one-time Repository report. SpotDraft documents CSV download, the automatic Contract Link column and the split signatory columns. SpotDraft’s developer examples show the contract link path. [Repository report instructions](https://help.spotdraft.com/articles/7022726722-generating-and-scheduling-reports-from-the-repository) [Contract link example](https://developer.spotdraft.com/docs/api-playbooks/upload-a-third-party-contract-and-send-it-for-signature/)

The report uses US slash dates and includes ISO dates, both supported by the importer. Department represents an additional workspace column. The fixture has 12 importable contracts, a repeated link, and four rows with missing or invalid metadata.
