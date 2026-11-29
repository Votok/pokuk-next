import { readFile } from "node:fs/promises";
import path from "node:path";
import { preview, publicationOptions, scan, type Original } from "./uploader-preview.mts";
import { digest } from "./uploader-storage.mts";

async function publish(
  source: string,
  snapshotPath: string,
  exceptionApproval: boolean,
  approval: string,
  options: ReturnType<typeof publicationOptions>,
) {
  const { report, storage, paths, catalog, fresh, snapshotHash } = await preview(
    source,
    snapshotPath,
    options,
  );

  const exception = exceptionApproval
    ? report.exceptions.find((plan) => plan.approval === approval)
    : undefined;
  if (exceptionApproval ? !exception : report.approval !== approval)
    throw new Error("Approval changed");

  const originals =
    exception?.originals ??
    report.additions.flatMap((entry) =>
      entry.photos.map<Original>((photo) => ({ ...photo, action: "create" })),
    );

  for (const photo of originals) {
    const file = paths.get(photo.inputKey ?? photo.key);
    if (!file) throw new Error("Missing input");

    const bytes = await readFile(file);
    if (digest(bytes) !== photo.sha256) throw new Error("Input changed");
    if (photo.action === "create" || photo.action === "restore")
      await storage.createOriginal(photo.key, bytes);
  }

  for (const photo of originals) {
    const observed = await storage.original(photo.key, true);
    if (observed.state !== "verified" || observed.sha256 !== photo.sha256)
      throw new Error("Original verification failed");
  }

  const current = await scan(source, storage.base, new Map());
  if (JSON.stringify(current) !== JSON.stringify(fresh)) throw new Error("Input changed");

  if (digest(await readFile(snapshotPath)) !== snapshotHash) throw new Error("Snapshot changed");

  if (exception?.kind === "restore") {
    if ((await storage.catalog()).revision !== report.revision) throw new Error("Catalog changed");
    return { restored: exception.originals.map(({ key, original }) => ({ key, original })) };
  }

  const changes = exception ? [exception.after] : report.additions;
  for (const entry of changes) {
    const years = catalog.Years.filter((row) => row.Year === entry.year);
    const album = years
      .flatMap((row) => row.GalleryEvents)
      .find((event) => event.Name === entry.name);

    const files = entry.photos.map((photo) => {
      const prior = album?.Files.find((file) => file.AzureLikeFileName === photo.key);
      if (prior) return prior;

      const file = paths.get(photo.key);
      if (!file) throw new Error("Missing input");
      return {
        FileName: path.basename(file),
        AzureLikeFileName: photo.key,
        AzureFullUlr: photo.original,
      };
    });

    if (album) {
      album.FriendlyName = entry.title;
      album.Files = files;
    } else {
      const newAlbum = { Name: entry.name, FriendlyName: entry.title, Files: files };
      if (years.length) years[0].GalleryEvents.push(newAlbum);
      else catalog.Years.push({ Year: entry.year, GalleryEvents: [newAlbum] });
    }
  }

  await storage.replaceCatalog(report.revision, Buffer.from(JSON.stringify(catalog)));
  return { published: changes.map(({ year, name }) => ({ year, name })) };
}

try {
  const [source, snapshot, option, approval, ...extra] = process.argv.slice(2);
  if (!source || !snapshot || !["--approve", "--approve-exception"].includes(option) || !approval)
    throw new Error("Invalid arguments");
  console.log(
    JSON.stringify(
      await publish(
        source,
        snapshot,
        option === "--approve-exception",
        approval,
        publicationOptions(extra),
      ),
      null,
      2,
    ),
  );
} catch {
  console.error(
    "Publication could not be confirmed. Review a fresh preview and the published catalog.",
  );
  process.exitCode = 1;
}
