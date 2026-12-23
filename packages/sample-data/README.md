# @alcove/sample-data

The two synthetic record files behind the sample-data walkthrough.
The web app offers them for download and starts an exchange on them, and the console server copies them into the operator's folder.

`sampleData` holds the inviter's and the partner's CSV text, the filename each is saved under, and the pairs of rows that are the same person.

The package ships TypeScript source with no build step of its own and imports nothing.

## Tests

```sh
npm test -w packages/sample-data
```

What the default cleaning and matching rules make of the two files is held by `apps/web/test/unit/exchange/sampleData.test.ts`.
