import { readFile } from "node:fs/promises";
import path from "node:path";
import { preview, scan } from "./uploader-preview.mts";
import { digest } from "./uploader-storage.mts";

async function publish(source: string, snapshotPath: string, approval: string) {
  const { report, storage, paths, baseline, fresh, snapshotHash } = await preview(
    source,
    snapshotPath,
  );
  if (report.approval !== approval) throw new Error("Approval changed");

  const catalog = JSON.parse(baseline.bytes.toString("utf8").replace(/^\uFEFF/, ""));
  for (const entry of report.additions) {
    const files = [];
    for (const photo of entry.photos) {
      const file = paths.get(photo.key);
      if (!file) throw new Error("Missing input");
      const bytes = await readFile(file);
      if (digest(bytes) !== photo.sha256) throw new Error("Input changed");
      await storage.createOriginal(photo.key, bytes);
      files.push({
        FileName: path.basename(file),
        AzureLikeFileName: photo.key,
        AzureFullUlr: photo.original,
      });
    }

    let year = catalog.Years.find((row: { Year: number }) => row.Year === entry.year);
    if (!year) {
      year = { Year: entry.year, GalleryEvents: [] };
      catalog.Years.push(year);
    }
    year.GalleryEvents.push({ Name: entry.name, FriendlyName: entry.title, Files: files });
  }

  for (const entry of report.additions) {
    for (const photo of entry.photos) {
      const observed = await storage.original(photo.key, true);
      if (observed.state !== "verified" || observed.sha256 !== photo.sha256)
        throw new Error("Original verification failed");
    }
  }
  const current = await scan(source, storage.base, new Map());
  if (JSON.stringify(current) !== JSON.stringify(fresh)) throw new Error("Input changed");

  if (digest(await readFile(snapshotPath)) !== snapshotHash) throw new Error("Snapshot changed");

  await storage.replaceCatalog(report.revision, Buffer.from(JSON.stringify(catalog)));
  return { published: report.additions.map(({ year, name }) => ({ year, name })) };
}

try {
  const [source, snapshot, option, approval, ...extra] = process.argv.slice(2);
  if (!source || !snapshot || option !== "--approve" || !approval || extra.length)
    throw new Error("Invalid arguments");
  console.log(JSON.stringify(await publish(source, snapshot, approval), null, 2));
} catch {
  console.error(
    "Publication could not be confirmed. Review a fresh preview and the published catalog.",
  );
  process.exitCode = 1;
}
