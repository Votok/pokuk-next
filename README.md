# Pokuk

Pokuk reads the .NET uploader’s published photo catalog and serves a Czech gallery with Next.js App Router.

## Run the invented gallery

Use Node.js 24. From the repository root run

```sh
npm ci
npm run fixture
GALLERY_FIXTURE_DIR=.fixture npm run dev
```

1. Open <http://localhost:3000> and select **Tři barvy** under **2031**. Copy the event URL and open it directly in a fresh tab. Both paths show the **Tři barvy** heading and the year **2031**. **Zpět** restores your spot if you arrived from the homepage. From a fresh tab it opens the homepage. The **Pokuk** wordmark always links to the homepage.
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

Try **Zpět** after opening an event from a scrolled homepage, then repeat from a fresh tab. Which click can reuse a browser history entry? A small Client Component handles that click so the browser can restore the old entry’s scroll position. Its HTML link supplies `/` for a direct visit or when JavaScript is disabled. The event page and catalog year still render on the server. [HTML specification on scroll restoration](https://html.spec.whatwg.org/multipage/nav-history-apis.html#dom-history-scroll-restoration)

Copy the **Tři barvy** URL and try changing just the year to `2030`, then try changing the uppercase `V` in the `name` parameter to lowercase. Next.js gives the Server Component the decoded name `Výlet & tři` for the original URL. The catalog uses both the year and the exact name to decide which event to show or whether to redirect to the index.

During an outage, **Zkusit znovu** is an HTML link that opens the same page again. Predict what happens if Blob Storage returns `304 Not Modified` on that retry. The new App Router request renders the Server Component again, and the matching ETag lets it use the parsed catalog already in memory.

In the Network panel, filter for `/previews/` and open an event. The tile markup reserves space before its image loads, and the browser requests `/previews/small/` as tiles approach the viewport. Open a tile to request `/previews/screen/`. Both URLs reach the same App Router handler, which reads the saved size or generates it on first use. Restart the app and open the same preview URL in a fresh browser session. The server can use the saved image even though the browser's cache is empty.

## TypeScript uploader

**Why use it?** The .NET uploader scans the photo folders, saves `_gallery.json`,
and uploads new events in one run. The TypeScript uploader uses the same folders
and existing `_gallery.json`, but lets you review the batch before anything is
written. It verifies the photos before making the whole batch visible in the gallery.

The TypeScript uploader now publishes to Azure after
[the writer handoff](https://github.com/Votok/pokuk-next/issues/36). To try both
steps locally, set `GALLERY_FIXTURE_DIR` to a disposable directory, run `npm run fixture`,
and point the commands at a photo folder outside that directory.

1. **Preview.** With Node.js 24, set `photos` to the folder containing your event
   folders. The command compares the current files with the saved .NET scan and
   the published gallery. Check `additions` and `findings`. An `approval` of `null`
   means there is no routine batch to publish.

   ```sh
   photos="/path/to/your/gallery"
   npm run uploader:preview -- "$photos" "$photos/_gallery.json"
   ```

2. **Publish.** Copy the top-level `approval` from the preview in place of
   `PASTE_APPROVAL_HERE`. It approves the whole `additions` list.

   ```sh
   npm run uploader:publish -- "$photos" "$photos/_gallery.json" --approve PASTE_APPROVAL_HERE
   ```

After an interruption, rerun the same publish command with the original approval.
Keep the `.uploader-<approval>.json` file beside the scan snapshot for the retry.
The CLI reuses originals it can verify were created by that plan. If the catalog
already matches the full approved result, it confirms success without another
write. Run a fresh preview if the inputs or catalog changed.

If a local fixture process dies during the catalog update, confirm every
fixture publisher has stopped before removing the leftover `catalog.json.lock`
directory, then retry the original command.

For Azure, set `GALLERY_STORAGE_ACCOUNT_URL`, `GALLERY_CONTAINER` and
`GALLERY_CATALOG_BLOB`. Use a blob reader identity for preview and the approved
writer identity for publication.

For an edit, possible rename, reuse, or repair, review the relevant entry in
`exceptions` and publish with `--approve-exception` and that entry's token. Photos
missing from your local folders stay published by default. To deliberately take
photos out of the listing, use `--replace-membership` in both commands. To repair
a broken original, use `--original-digests /path/to/trusted.json` in both commands.
That file maps published blob keys to SHA-256 digests from known-good originals.
