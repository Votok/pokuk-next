# Pokuk

Pokuk reads the .NET uploader’s published photo catalog and serves a Czech gallery with Next.js App Router.

## Run the invented gallery

Use Node.js 24. From the repository root run

```sh
npm ci
npm run fixture
GALLERY_FIXTURE_DIR=.fixture npm run dev
```

1. Open <http://localhost:3000> and select **Tři barvy** under **2031**. Copy the event URL and open it directly in a fresh tab. Both paths show the **Tři barvy** heading.
2. Open the first (yellow) tile, whose file is named `Zlutá 3.jpg`. Use **Další** to advance to the blue photo, then **Originál** to open `/originals/Azurov%C3%A1.jpg`. The catalog puts the yellow photo before the blue one even though their filenames sort the other way.
3. Return to the event. Use the wheel to zoom, zoom back out, and navigate with the arrow keys. Escape should return focus to the tile that opened the viewer. On a phone, swipe to the next photo and pinch to zoom. The Network panel should show a screen preview when opening a photo, and an original request only after selecting **Originál**.
4. Open the event with JavaScript disabled. Each tile opens its published original directly.

After the production build and browser setup below, run `node --test tests/visitor.test.mjs` to replay the proof. It also opens a non-first upright portrait at a simulated 3× phone resolution and checks that one failed preview can be retried in the open album while the catalog is unavailable.

## Format code

Run `npm run format` to format gallery code. In VS Code, open
`pokuk-next.code-workspace` and install its recommended Prettier extension
for format-on-save. CI runs `npm run format:check`.

## Verify a change

```sh
npm run lint
npm run typecheck
npm run build
npx playwright-core install chromium
npm test
```

On Linux, add `--with-deps` to the browser installation command if system libraries are missing. Set `CHROMIUM_PATH` to use an existing Chrome executable. Tests start production servers on ephemeral loopback ports. A local HTTP endpoint exercises the Azure SDK's ETag handling without Azure credentials, and a browser test clicks through recovery from cold and warm outages with JavaScript disabled. The tests also use generated photos to check preview reuse after restart.

## Read the published catalog

Leave `GALLERY_FIXTURE_DIR` unset for Blob Storage. Supply the following through the server environment.

| Variable | Purpose |
| --- | --- |
| GALLERY_STORAGE_ACCOUNT_URL | HTTPS Blob service URL for the account that holds the catalog, originals, and previews. When set, the server authenticates with its system-assigned managed identity. |
| AZURE_STORAGE_CONNECTION_STRING | Server-side storage connection for deployments where `GALLERY_STORAGE_ACCOUNT_URL` is unset. |
| GALLERY_CONTAINER | Existing container holding catalog and originals |
| GALLERY_CATALOG_BLOB | Existing JSON blob name |
| GALLERY_PREVIEW_CONTAINER | Separate, existing writable container for generated previews |
| GALLERY_PREVIEW_SIGNING_KEY | Random server secret shared by all gallery instances. Keep it stable across restarts and storage credential rotation so open albums retain working preview links. |

For managed identity, grant blob read access on `GALLERY_CONTAINER` and
blob read and write access on `GALLERY_PREVIEW_CONTAINER`. Scope the
grants to the individual containers. A gallery page uses these credentials
on the server to read the catalog, and the preview route uses them to read
the source blob and save resized images. The browser uses the original
URL already stored in the catalog when a visitor selects **Originál**.

The reader issues a conditional catalog download on each page open. A matching ETag allows reuse of parsed data. If the download exceeds 10 seconds, the page offers a retry. Original links retain their exact published spelling. Each preview URL carries a signed blob name so another instance can serve an open album during a catalog outage. On a preview miss the server reads the original by its published blob name, rotates and resizes it, strips metadata, then persists the JPEG. Only the preview container receives writes. Local fixture mode uses an isolated directory for the same operations.

## Trace an event request

Open an event directly, then advance the lightbox with the Network panel open. Which action needs the latest published catalog?

1. Opening the URL runs the event Server Component. It checks the catalog revision and resolves the exact year and name. React shares the check with the document-title lookup during this render.
2. The server renders the heading and photo anchors into HTML. The grid receives only the display title and ordered preview and original links. Its props travel to the browser, so private publisher fields must be removed before this step.
3. Once React attaches the click handler, pressing an arrow changes the selected photo in browser state. The browser can request its screen preview. The event page does not render again.

Disable JavaScript and predict the destination before clicking the second tile. The existing HTML anchor still works. [Next.js guide to Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)

Copy the **Tři barvy** URL and try changing just the year to `2030`, then try changing the uppercase `V` in the `name` parameter to lowercase. Next.js gives the Server Component the decoded name `Výlet & tři` for the original URL. The catalog uses both the year and the exact name to decide which event to show or whether to redirect to the index.

During an outage, **Zkusit znovu** is an HTML link that opens the same page again. Predict what happens if Blob Storage returns `304 Not Modified` on that retry. The new App Router request renders the Server Component again, and the matching ETag lets it use the parsed catalog already in memory.

In the Network panel, filter for `/previews/` and open an event. The tile markup reserves space before its image loads, and the browser requests `/previews/small/` as tiles approach the viewport. Open a tile to request `/previews/screen/`. Both URLs reach the same App Router handler, which reads the saved size or generates it on first use. Restart the app and open the same preview URL in a fresh browser session. The server can use the saved image even though the browser's cache is empty.

## TypeScript uploader

### Try a publication locally

Use Node.js 24 and run the following from the repository root. The demo uses
generated photos and local storage. Production write access stays with the .NET
uploader until the handoff.

1. Create a disposable published gallery and a folder for one new event.

   ```sh
   demo_dir=$(mktemp -d)
   export GALLERY_FIXTURE_DIR="$demo_dir/published"
   npm run fixture
   mkdir -p "$demo_dir/source/20310404River"
   touch "$demo_dir/source/20310404River/00River walk.txt"
   cp "$GALLERY_FIXTURE_DIR/originals/Azurová.jpg" "$demo_dir/source/20310404River/01-bank.jpg"
   printf '%s\n' '{"Years":[]}' > "$demo_dir/scan-snapshot.json"
   ```

2. Preview the scan. Check the event, cover, ordered photos, original URLs and
   findings. The top-level `approval` covers the whole `additions` list.

   ```sh
   npm run uploader:preview -- "$demo_dir/source" "$demo_dir/scan-snapshot.json"
   ```

3. Copy the approval value from the preview and use it in place of
   `PASTE_APPROVAL_HERE`. The CLI verifies the originals before updating the
   catalog. Run preview again to confirm that River is already published.

   ```sh
   npm run uploader:publish -- "$demo_dir/source" "$demo_dir/scan-snapshot.json" --approve PASTE_APPROVAL_HERE
   npm run uploader:preview -- "$demo_dir/source" "$demo_dir/scan-snapshot.json"
   ```

The same preview can compare a real folder and its .NET scan snapshot with a
published catalog using read-only access. Production writer handoff is tracked in #36.

### Preview uploader additions

With Node.js 24, run `npm run uploader:preview -- <event-folder-root> <scan-snapshot.json>`.
Supply the existing .NET scan snapshot. Each immediate event folder uses the legacy eight-character
prefix (first four characters are the year), an exact event name, one TXT title marker and ordered
lowercase `.jpg` files. The first photo supplies the cover.

For local storage set `GALLERY_FIXTURE_DIR` to a directory containing `catalog.json` and
`originals/`. For Azure set `GALLERY_STORAGE_ACCOUNT_URL`, `GALLERY_CONTAINER` and
`GALLERY_CATALOG_BLOB` and sign in with a blob reader identity. The connection string configuration
is also supported. The command reads originals to compare their SHA-256 digests where necessary.

The JSON report lists snapshot changes, routine additions, findings and the reviewed catalog
revision (Azure ETag or local catalog SHA-256). Each addition includes its ordered destination
keys, original links and content hashes. A missing event with a similar name, matching title or
overlapping filenames is flagged for rename review. The command exits unsuccessfully if it cannot
read the scan, snapshot or catalog baseline. Inspect the report locally because it contains event
names and original links.

### Publish a reviewed batch

Review the preview's entire `additions` list, including photo order, destinations and hashes.
To approve that batch, copy its `approval` value and run
`npm run uploader:publish -- <event-folder-root> <scan-snapshot.json> --approve <approval>`
with the same storage configuration. A null approval means there are no routine additions.
The CLI checks the approval against a fresh preview, creates the originals, reads them back,
then replaces the catalog only if its reviewed revision still matches.

The gallery's Server Components read that catalog when a visitor opens a page. Until the
catalog update succeeds, both the index and event routes see the previous publication.
After an interruption, rerun the same publish command with the original approval.
Keep the `.uploader-<approval>.json` file beside the scan snapshot for the retry.
The CLI reuses originals it can verify were created by that plan. If the catalog
already matches the full approved result, it confirms success without another
write. Run a fresh preview if the inputs or catalog changed.

Local fixture publishers coordinate catalog replacement through `catalog.json.lock`. Run fixture
resets and manual edits while publishers are stopped. If a process dies while holding the lock,
confirm all fixture publishers have stopped before removing the leftover lock directory.

### Approve a publication exception

The preview's `exceptions` list provides a separate approval for each reported operation. Review
the exact event before and after, including the ordered photos and cover, and check each original
action. Approving a possible rename confirms that the scanned event should be published under
its new identity while the previous event stays published. By default, an edit with photos
absent locally keeps the published order and adds any new photos at the end. To deliberately
remove photos from the listing, pass `--replace-membership` to preview and publish and review
the resulting sequence. The blobs and direct links stay in place. If an original slated for
removal is missing or unreadable, resolve its link before approving the edit. Reuse a stored
original only for the same logical photo, after the CLI verifies matching SHA-256 digests.

To repair a broken original, supply `--original-digests <trusted.json>` to the preview. The file
is a JSON object mapping the decoded published blob key to its lowercase SHA-256 digest. Use
digests recorded from known-good originals or independently authenticated copies. A digest
generated from the proposed replacement alone cannot establish the original's identity. The
preview offers a repair when a scanned photo matches the trusted digest and the published key is
missing. The repair restores that key without changing the catalog.

Apply the selected exception with
`npm run uploader:publish -- <event-folder-root> <scan-snapshot.json> --approve-exception <approval>`.
For a repair, also pass the same `--original-digests <trusted.json>` option. Preview again after
applying each exception to review any remaining operations against the current state.
