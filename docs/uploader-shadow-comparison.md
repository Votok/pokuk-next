# Compare the TypeScript preview with a .NET publication

Run this check during a normal .NET publication selected by the maintainer.
Use the same photo folders for both uploaders and keep the files unchanged
between preview and publication. Keep .NET as the sole writer throughout the
check. Before capturing the baseline, finish active .NET runs and pause all
other runs until the comparison captures the scheduled publication. The
TypeScript preview uses a separate identity with Storage Blob Data Reader
access to the published catalog and originals.

## Capture the baseline and preview

In a local shell with Node.js 24, Azure CLI, and jq, sign in with the blob
reader identity. Use a shell and Azure CLI session dedicated to that reader.
Export `GALLERY_STORAGE_ACCOUNT_URL`, `GALLERY_CONTAINER`, and
`GALLERY_CATALOG_BLOB` for the preview. Set `account` to the corresponding
Azure storage account name and `photos` to the legacy uploader's configured
local gallery root. The commands assume the snapshot is named `_gallery.json`.

Store the captures in a private temporary directory outside the repository.
The catalogs, preview, diffs, and diagnostics can contain gallery data, private
paths, and original links. Keep them out of GitHub, including pull request jobs
and artifacts. Share only a sanitized summary.

```sh
catalog_etag() {
  az storage blob show --auth-mode login --account-name "$account" \
    --container-name "$GALLERY_CONTAINER" --name "$GALLERY_CATALOG_BLOB" \
    --query properties.etag --output tsv --only-show-errors
}

capture_catalog() {
  az storage blob download --auth-mode login --account-name "$account" \
    --container-name "$GALLERY_CONTAINER" --name "$GALLERY_CATALOG_BLOB" \
    --if-match "$1" --file "$2" --output none --only-show-errors
}

umask 077 &&
  capture=$(mktemp -d) &&
  before=$(catalog_etag) &&
  test -n "$before" &&
  capture_catalog "$before" "$capture/before.json" &&
  cp "$photos/_gallery.json" "$capture/snapshot.json" &&
  env -u GALLERY_FIXTURE_DIR AZURE_TOKEN_CREDENTIALS=AzureCliCredential \
    npm run --silent uploader:preview -- \
    "$photos" "$capture/snapshot.json" > "$capture/preview.json" &&
  jq -e --arg before "$before" '.revision == $before' "$capture/preview.json" &&
  test "$(catalog_etag)" = "$before"
```

If any command fails, stop and repeat the capture after resolving the issue.
Review the preview locally, including findings and exceptions. Its
`additions` are the proposal for routine publication. An event that .NET
publishes but the preview sends to exception review is a discrepancy to
investigate.

## Capture the .NET result

Check that `catalog_etag` still returns `"$before"` immediately before the
operator starts the scheduled .NET run on the same folders. After the
operator confirms successful publication, run this in the reader shell.

```sh
after=$(catalog_etag) &&
  test -n "$after" &&
  test "$after" != "$before" &&
  capture_catalog "$after" "$capture/after.json"
```

A failed capture or an unchanged revision leaves the comparison inconclusive.

## Compare the event identities, photo order and original links

Project the baseline plus the CLI's proposed additions into the same format
as the catalog .NET actually published. Sorting events by year and exact name
lets the diff compare their identities while preserving the order of each
event's photos. Compare the stored URL strings exactly.

```sh
jq -e --slurpfile preview "$capture/preview.json" \
  --slurpfile actual "$capture/after.json" '
  def catalog_events:
    [.Years[] | .Year as $year | .GalleryEvents[] |
      {year: $year, name: .Name, photos: [
        .Files[] | {key: .AzureLikeFileName, original: .AzureFullUlr}
      ]}];

  {
    expected: (catalog_events + [
      $preview[0].additions[] |
      {year, name, photos: [.photos[] | {key, original}]}
    ] | sort_by(.year, .name)),
    actual: ($actual[0] | catalog_events | sort_by(.year, .name))
  }
' "$capture/before.json" > "$capture/comparison.json" &&
  jq -e .expected "$capture/comparison.json" > "$capture/expected.json" &&
  jq -e .actual "$capture/comparison.json" > "$capture/actual.json" &&
  diff -u "$capture/expected.json" "$capture/actual.json" &&
  jq -e '.additions | length > 0' "$capture/preview.json"
```

An empty diff with no proposed additions is inconclusive. Record the date,
uploader versions, whether each of the three checks agreed, and any
discrepancy that needs resolution before handoff. For differing
original links, check locally whether they resolve to the same blob. A change
in URL encoding can affect the path a browser requests. Keep the private
captures only as long as needed for that investigation.

## Local rehearsal

On November 29, 2026, the installed .NET 8 scanner and TypeScript preview
processed the same invented event with an empty local published baseline.
Both identified `2031 / River`. In the Czech locale, both ordered the first
three filenames as `h.jpg`, `ch.jpg`, `i.jpg`. In the English (US) locale,
the .NET scanner put `ch.jpg` before `h.jpg`. The TypeScript preview uses
Czech collation. The .NET scanner also kept the literal space and `#` in an
original link, while the TypeScript preview encoded both. A literal `#` is
interpreted as the start of a URL fragment.

## Approved handoff evidence

The maintainer approved using a read-only Azure preview and the legacy
.NET scan as the comparison for [#35](https://github.com/Votok/pokuk-next/issues/35).
This reserves the only pending collection for the first live TypeScript
publication under [#36](https://github.com/Votok/pokuk-next/issues/36).

Both tools scanned the same staged copy of the pending collection. The
TypeScript preview checked the published Azure baseline with a short-lived
read-only credential. The catalog revision matched before and after the
preview. It proposed one routine addition and reported zero exceptions or
findings.

The legacy scan and the preview agreed on event identity, title, ordered
photo keys, and original blob destinations. Some URL strings differed in
encoding. Comparing the host, decoded path, query, and fragment confirmed
that each pair targeted the same blob. The legacy output used for this
comparison came from its local scanner. The first live write and checks
through both gallery readers are part of #36.
