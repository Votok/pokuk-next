# Hand off the Azure gallery writer

The staged collection is reserved for the first TypeScript publication.
[Handoff ticket #36](https://github.com/Votok/pokuk-next/issues/36) · [Approved comparison](uploader-shadow-comparison.md#approved-handoff-evidence)

The local release test confirms that an interrupted batch stays unpublished,
the same approval can resume it, and the previous original still serves the
same bytes. The handoff also requires live Azure access checks.
[Interruption test](../tests/uploader-preview.test.mjs)

## Transfer write access

1. Confirm that active .NET runs have finished and pause new runs. With read-only
   access, save the current catalog and ETag privately. Open an existing event
   through both gallery readers and record an original link and the SHA-256 of
   the bytes it serves. Use the staged collection and its saved scan for a fresh
   CLI preview. Check the ETag, additions, ordered photo destinations, findings,
   and exceptions before the operator approves the batch.
2. Identify the credential used by the .NET uploader and its other
   consumers. The legacy reference configurations share an account key between
   the uploader and the reader. If the live settings share it too, move the
   reader to read-only access. Use a fresh legacy app process to verify that
   it reads the catalog and opens the existing event before revoking the old
   credential. Account key rotation also revokes SAS tokens signed with that
   key. [Azure storage account keys](https://learn.microsoft.com/en-us/azure/storage/common/storage-account-keys-manage)
3. Revoke the .NET writer's access. Verify denial using its old credential and
   an unused probe key. An upload that succeeds or fails for a reason other than
   authorization leaves the handoff incomplete. Use a non-gallery probe key
   and a create-only request to avoid touching published originals or the catalog.
4. Enable the dedicated CLI writer on the catalog and originals container. Pin
   the CLI to the intended Azure identity and verify it can create a disposable
   blob in that container. Check that both readers can still load the existing
   event. Keep probe blobs out of the catalog and remove them after the check.

## Verify the first publication

Publish the freshly reviewed batch with `npm run uploader:publish` and the
operator's approval. Check that the approved additions appear together, in the
reviewed photo order, and that the rest of the catalog matches the baseline.
Start a fresh legacy app process because it caches the catalog until restart.
Open the new and existing events from both the legacy .NET and Next.js indexes.
Follow original links from each reader. Check a new original against the
reviewed file's SHA-256 and the existing original against the baseline URL and
SHA-256. Retire the .NET uploader after these checks pass.

If the CLI needs repair, pause new publication and leave the last valid catalog
in place for both readers. For an interrupted run, keep its approval and saved
plan. Resume it with the same approval when its inputs and baseline still
match. If either changed, review a fresh preview before publishing.

Record the writer denial and grant, publication result, and both reader checks
on the ticket. Keep credentials, private paths, catalog captures, and original
link diagnostics in the operator's private workspace.
