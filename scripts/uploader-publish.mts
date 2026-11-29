import { readFile } from "node:fs/promises";
import path from "node:path";
import { originalDigestsOption, preview, scan } from "./uploader-preview.mts";
import { digest } from "./uploader-storage.mts";

async function publish(
  source: string,
  snapshotPath: string,
  option: string,
  approval: string,
  digestsPath?: string,
) {
  const { report, storage, paths, catalog, fresh, snapshotHash } = await preview(
    source,
    snapshotPath,
    digestsPath,
  );
  const exception =
    option === "--approve-exception"
      ? report.exceptions.find((plan) => plan.approval === approval)
      : undefined;
  if (option === "--approve-exception" ? !exception : report.approval !== approval)
    throw new Error("Approval changed");

  const changes = exception
    ? [{ ...exception.after, photos: exception.originals }]
    : report.additions.map((entry) => ({
        ...entry,
        photos: entry.photos.map((photo) => ({ ...photo, action: "create", inputKey: undefined })),
      }));
  for (const entry of changes) {
    const album =
      exception?.kind === "edit"
        ? catalog.Years.find(
            (row) =>
              row.Year === entry.year &&
              row.GalleryEvents.some((event) => event.Name === entry.name),
          )?.GalleryEvents.find((event) => event.Name === entry.name)
        : undefined;
    const files = [];
    for (const photo of entry.photos) {
      const file = paths.get(photo.inputKey ?? photo.key);
      if (!file) throw new Error("Missing input");
      const bytes = await readFile(file);
      if (digest(bytes) !== photo.sha256) throw new Error("Input changed");
      if (photo.action === "create" || photo.action === "restore")
        await storage.createOriginal(photo.key, bytes);
      const prior = album?.Files.find(
        (file) => file.AzureLikeFileName === (photo.inputKey ?? photo.key),
      );
      files.push(
        prior ?? {
          FileName: path.basename(file),
          AzureLikeFileName: photo.key,
          AzureFullUlr: photo.original,
        },
      );
    }

    if (exception?.kind === "restore") continue;

    if (exception?.kind === "edit") {
      if (!album) throw new Error("Missing published event");
      album.FriendlyName = entry.title;
      album.Files = files;
      continue;
    }
    let year = catalog.Years.find((row) => row.Year === entry.year);
    if (!year) {
      year = { Year: entry.year, GalleryEvents: [] };
      catalog.Years.push(year);
    }
    year.GalleryEvents.push({ Name: entry.name, FriendlyName: entry.title, Files: files });
  }

  for (const entry of changes) {
    for (const photo of entry.photos) {
      const observed = await storage.original(photo.key, true);
      if (observed.state !== "verified" || observed.sha256 !== photo.sha256)
        throw new Error("Original verification failed");
    }
  }

  const current = await scan(source, storage.base, new Map());
  if (JSON.stringify(current) !== JSON.stringify(fresh)) throw new Error("Input changed");

  if (digest(await readFile(snapshotPath)) !== snapshotHash) throw new Error("Snapshot changed");

  if (exception?.kind === "restore") {
    if ((await storage.catalog()).revision !== report.revision) throw new Error("Catalog changed");
    return { restored: exception.originals.map(({ key, original }) => ({ key, original })) };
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
      await publish(source, snapshot, option, approval, originalDigestsOption(extra)),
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
