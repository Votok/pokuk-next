import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Catalog, Event, Original, publicationContext } from "./uploader-preview.mts";
import { digest } from "./uploader-storage.mts";

type PublicationContext = Awaited<ReturnType<typeof publicationContext>>;

type PublicationPlan = {
  target: string;
  revision: string;
  inputs: string;
  kind: "batch" | "addition" | "edit" | "restore";
  changes: Event[];
  originals: Original[];
  reviewHash: string;
  resultHash: string | null;
};

function hash(value: unknown) {
  return digest(Buffer.from(JSON.stringify(value)));
}

export function eventMetadata(entry: Event) {
  return { ...entry, photos: entry.photos.map(({ key, original }) => ({ key, original })) };
}

export function inputHash({
  snapshotHash,
  fresh,
  digests,
  options,
}: Pick<PublicationContext, "snapshotHash" | "fresh" | "digests" | "options">) {
  return hash([snapshotHash, fresh, [...digests].sort(), options.replaceMembership]);
}

export function makePlan(
  context: PublicationContext,
  kind: PublicationPlan["kind"],
  changes: Event[],
  originals: Original[],
  review: unknown,
): PublicationPlan {
  return {
    target: context.storage.target,
    revision: context.revision,
    inputs: inputHash(context),
    kind,
    changes: changes.map(eventMetadata),
    originals,
    reviewHash: hash(review),
    resultHash:
      kind === "restore"
        ? null
        : digest(serializeCatalogWithChanges(context.catalog, changes, context.paths)),
  };
}

export function planApproval(plan: PublicationPlan) {
  return hash(plan);
}

export function planPath(snapshotPath: string, approval: string) {
  return path.join(path.dirname(snapshotPath), ".uploader-" + approval + ".json");
}

export async function readPlan(
  file: string,
  approval: string,
): Promise<PublicationPlan | undefined> {
  const contents = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!contents) return;

  if (digest(contents) !== approval) throw new Error("Saved plan changed");
  return JSON.parse(contents.toString("utf8"));
}

export async function savePlan(file: string, plan: PublicationPlan) {
  const pending = file + "." + randomUUID();
  await writeFile(pending, JSON.stringify(plan), { flag: "wx", mode: 0o600 });
  try {
    await rename(pending, file);
  } finally {
    await rm(pending, { force: true });
  }
}

export function serializeCatalogWithChanges(
  baseline: Catalog,
  changes: Event[],
  paths: Map<string, string>,
) {
  const catalog = structuredClone(baseline);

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

  return Buffer.from(JSON.stringify(catalog));
}
