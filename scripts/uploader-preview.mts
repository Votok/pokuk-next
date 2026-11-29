import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { eventMetadata, makePlan, planApproval } from "./uploader-plan.mts";
import { digest, uploaderStorage, type Observation } from "./uploader-storage.mts";

type Photo = { key: string; original: string };
type ScannedPhoto = Photo & { sha256: string };
export type Event<P extends Photo = Photo> = {
  year: number;
  name: string;
  title: string;
  cover: string | null;
  photos: P[];
};
export type Original = ScannedPhoto & {
  action: "create" | "reuse" | "keep" | "restore";
  inputKey?: string;
};
type Exception = {
  kind: "addition" | "edit" | "restore";
  before: Event | null;
  after: Event;
  possibleRenames: { year: number; name: string }[];
  originals: Original[];
};

function event<P extends Photo>(year: number, name: string, title: string, photos: P[]): Event<P> {
  return { year, name, title, cover: photos[0]?.key ?? null, photos };
}

function identity(entry: Pick<Event, "year" | "name">) {
  return JSON.stringify([entry.year, entry.name]);
}

async function scan(source: string, base: string, paths: Map<string, string>) {
  const events = [];
  for (const folder of await readdir(source, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const name = folder.name.slice(8);
    if (!/^\d{4}/.test(folder.name) || !name) throw new Error("Invalid event folder");
    const year = Number(folder.name.slice(0, 4));
    const dir = path.join(source, folder.name);
    const files = (await readdir(dir, { withFileTypes: true }))
      .filter((file) => file.isFile())
      .map((file) => file.name)
      .sort(new Intl.Collator("cs").compare);
    const titles = files.filter((file) => file.endsWith(".txt"));
    if (titles.length !== 1 || titles[0].length < 6) throw new Error("Invalid title marker");
    const photos = [];
    for (const filename of files.filter((file) => file.endsWith(".jpg"))) {
      const key = year + "_" + name + "_" + filename;
      paths.set(key, path.join(dir, filename));
      photos.push({
        key,
        original: base + encodeURIComponent(key),
        sha256: digest(await readFile(path.join(dir, filename))),
      });
    }
    events.push(event(year, name, titles[0].slice(2, -4), photos));
  }
  return events.sort((a, b) =>
    identity(a) < identity(b) ? -1 : identity(a) > identity(b) ? 1 : 0,
  );
}

function validOriginalKey(key: unknown): key is string {
  return (
    typeof key === "string" && key.length > 0 && !/[/\\]/.test(key) && key !== "." && key !== ".."
  );
}

export function publicationOptions(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      "original-digests": { type: "string" },
      "replace-membership": { type: "boolean", default: false },
    },
  });
  return {
    digestsPath: values["original-digests"],
    replaceMembership: values["replace-membership"],
  };
}

async function trustedDigests(filename: string | undefined) {
  const result = new Map<string, string>();
  if (!filename) return result;

  const value: unknown = JSON.parse(await readFile(filename, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid original digests");

  for (const [key, sha256] of Object.entries(value)) {
    if (!validOriginalKey(key) || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256))
      throw new Error("Invalid original digest");
    result.set(key, sha256);
  }

  return result;
}

type CatalogFile = { AzureLikeFileName: string; AzureFullUlr: string; FileName?: string };
type CatalogAlbum = { Name: string; FriendlyName: string; Files: CatalogFile[] };
export type Catalog = { Years: { Year: number; GalleryEvents: CatalogAlbum[] }[] };

function parseCatalog(bytes: Buffer): { catalog: Catalog; events: Event[] } {
  const result: Event[] = [];
  const catalog = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  if (!Array.isArray(catalog.Years)) throw new Error("Invalid catalog");
  for (const row of catalog.Years) {
    if (!Number.isSafeInteger(row.Year) || !Array.isArray(row.GalleryEvents))
      throw new Error("Invalid year");
    for (const album of row.GalleryEvents) {
      if (
        typeof album.Name !== "string" ||
        typeof album.FriendlyName !== "string" ||
        !Array.isArray(album.Files)
      )
        throw new Error("Invalid event");
      const photos = album.Files.map(
        (file: { AzureLikeFileName: string; AzureFullUlr: string }) => {
          const key = file.AzureLikeFileName;
          if (!validOriginalKey(key) || typeof file.AzureFullUlr !== "string")
            throw new Error("Invalid original");
          return { key, original: file.AzureFullUlr };
        },
      );
      result.push(event(row.Year, album.Name, album.FriendlyName, photos));
    }
  }
  return { catalog, events: result };
}

function comparableMetadata(entry: Event) {
  const value = eventMetadata(entry);
  for (const photo of value.photos) {
    try {
      const url = new URL(photo.original, "https://fixture.invalid");
      url.pathname = url.pathname
        .split("/")
        .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
        .join("/");
      photo.original = url.href;
    } catch {
      // Preserve malformed URLs verbatim so the operator can see the difference.
    }
  }
  return JSON.stringify(value);
}

function filenames(entry: Event) {
  const prefix = entry.year + "_" + entry.name + "_";
  return entry.photos.map((photo) =>
    photo.key.startsWith(prefix) ? photo.key.slice(prefix.length) : photo.key,
  );
}

function possibleRename(candidate: Event, prior: Event) {
  if (identity(candidate) === identity(prior)) return false;
  if (
    candidate.name.localeCompare(prior.name, "cs", { sensitivity: "base" }) === 0 ||
    candidate.title === prior.title
  )
    return true;
  const previous = new Set(filenames(prior));
  return filenames(candidate).some((name) => previous.has(name));
}

function linkedKey(original: string, base: string) {
  try {
    const container = new URL(base, "https://fixture.invalid");
    const url = new URL(original, container);
    if (url.origin !== container.origin || !url.pathname.startsWith(container.pathname))
      return null;
    const key = decodeURIComponent(url.pathname.slice(container.pathname.length));
    return validOriginalKey(key) ? key : null;
  } catch {
    return null;
  }
}

async function compare(
  fresh: Event<ScannedPhoto>[],
  snapshot: Event[],
  published: Event[],
  storage: ReturnType<typeof uploaderStorage>,
  digests: Map<string, string>,
  replaceMembership: boolean,
) {
  const additions: Event<ScannedPhoto>[] = [];
  const exceptions: Exception[] = [];
  const findings = [];
  const claimed = new Map<string, { year: number; name: string; original: string }>();
  const snapshotOwners = new Map<string, Set<string>>();
  const sharedKeys = new Set<string>();
  const scanKeyCounts = new Map<string, number>();
  const observations = new Map<string, Observation>();

  async function observe(key: string, verifyBytes = scanKeyCounts.has(key)) {
    const cached = observations.get(key);
    if (cached && !(verifyBytes && cached.state === "present")) return cached;

    const observed = await storage.original(key, verifyBytes);
    observations.set(key, observed);
    return observed;
  }

  for (const entry of fresh) {
    for (const { key } of entry.photos) scanKeyCounts.set(key, (scanKeyCounts.get(key) ?? 0) + 1);
  }

  for (const entry of snapshot) {
    for (const { key } of entry.photos) {
      const owners = snapshotOwners.get(key) ?? new Set<string>();
      owners.add(identity(entry));
      snapshotOwners.set(key, owners);
    }
  }

  for (const entry of published) {
    for (const photo of entry.photos) {
      const key = linkedKey(photo.original, storage.base);
      const owner = { year: entry.year, name: entry.name, original: photo.original };
      for (const destination of new Set(key ? [key, photo.key] : [photo.key])) {
        const previous = claimed.get(destination);
        if (previous) {
          sharedKeys.add(destination);
          findings.push({ kind: "key-collision", key: destination, owners: [previous, owner] });
        } else claimed.set(destination, owner);
      }
      const state = key ? (await observe(key)).state : "unknown";
      if (state === "missing" || state === "unknown")
        findings.push({
          kind: state === "missing" ? "broken-link" : "original-unknown",
          year: entry.year,
          name: entry.name,
          photo,
        });
    }
  }

  const scannedIds = new Set(fresh.map(identity));
  const absent = [...published, ...snapshot].filter((prior) => !scannedIds.has(identity(prior)));

  for (const entry of fresh) {
    const id = identity(entry);
    const owner = { year: entry.year, name: entry.name };
    const start = findings.length;
    const matches = published.filter((prior) => identity(prior) === id);
    const existing = matches[0];
    const ambiguousIdentity =
      matches.length > 1 || fresh.filter((other) => identity(other) === id).length > 1;
    let blocked = ambiguousIdentity;
    if (ambiguousIdentity) findings.push({ kind: "duplicate-identity", ...owner });

    const possibleRenames = existing
      ? []
      : [
          ...new Map(
            absent
              .filter((prior) => possibleRename(entry, prior))
              .map(({ year, name }) => [identity({ year, name }), { year, name }]),
          ).values(),
        ];
    if (possibleRenames.length)
      findings.push({ kind: "possible-rename", ...owner, previous: possibleRenames });

    const photos = entry.photos.map((photo) => {
      const previous = existing?.photos.find((prior) => prior.key === photo.key);
      return previous ? { ...photo, original: previous.original } : photo;
    });
    const missingLocally =
      existing?.photos.filter((prior) => !photos.some(({ key }) => key === prior.key)) ?? [];
    const preserveMembership = missingLocally.length > 0 && !replaceMembership;
    if (preserveMembership)
      findings.push({ kind: "published-photos-absent-locally", ...owner, photos: missingLocally });

    const ordered =
      existing && preserveMembership
        ? [
            ...existing.photos,
            ...photos.filter((photo) => !existing.photos.some(({ key }) => key === photo.key)),
          ]
        : photos;
    const after = event(
      entry.year,
      entry.name,
      entry.title,
      ordered.map(({ key, original }) => ({ key, original })),
    );
    const edited = existing && JSON.stringify(existing) !== JSON.stringify(after);
    if (edited) {
      findings.push({ kind: "published-event-changed", published: existing, scan: after });
    }

    if (edited && replaceMembership) {
      for (const prior of missingLocally) {
        const key = linkedKey(prior.original, storage.base);
        const state = key && (await observe(key)).state;
        if (state !== "present" && state !== "verified") {
          findings.push({ kind: "removed-original-unavailable", ...owner, photo: prior });
          blocked = true;
        }
      }
    }

    if (existing && !ambiguousIdentity && digests.size) {
      const restores: Original[] = [];
      for (const prior of existing.photos) {
        const key = linkedKey(prior.original, storage.base);
        const input = entry.photos.find((photo) => photo.key === prior.key);
        if (
          key === null ||
          !input ||
          sharedKeys.has(key) ||
          sharedKeys.has(prior.key) ||
          scanKeyCounts.get(input.key) !== 1 ||
          (key !== input.key && scanKeyCounts.has(key)) ||
          input.sha256 !== digests.get(key)
        )
          continue;

        if ((await observe(key)).state === "missing")
          restores.push({
            ...prior,
            key,
            sha256: input.sha256,
            inputKey: input.key,
            action: "restore",
          });
      }
      if (restores.length)
        exceptions.push({
          kind: "restore",
          before: existing,
          after: existing,
          possibleRenames: [],
          originals: restores,
        });
    }

    const originals: Original[] = [];
    for (const photo of photos) {
      const { key, sha256 } = photo;
      if (!validOriginalKey(key)) {
        findings.push({ kind: "invalid-original-key", ...owner, key });
        blocked = true;
        continue;
      }
      const samePhoto = existing?.photos.some((prior) => prior.key === key);
      const destination = samePhoto ? linkedKey(photo.original, storage.base) : key;
      if (
        scanKeyCounts.get(key) !== 1 ||
        sharedKeys.has(key) ||
        (claimed.has(key) && !samePhoto) ||
        (destination !== null &&
          destination !== key &&
          (scanKeyCounts.has(destination) || sharedKeys.has(destination)))
      ) {
        findings.push({ kind: "key-collision", ...owner, key });
        blocked = true;
        continue;
      }

      const stored: Observation =
        destination === null ? { state: "unknown" } : await observe(destination, true);
      if (stored.state === "missing") {
        if (samePhoto) blocked = true;
        else originals.push({ ...photo, action: "create" });
        continue;
      }

      const priorOwners = snapshotOwners.get(key);
      if (!samePhoto && priorOwners && (priorOwners.size !== 1 || !priorOwners.has(id))) {
        findings.push({ kind: "key-collision", ...owner, key });
        blocked = true;
        continue;
      }

      if (stored.state !== "verified") {
        findings.push({ kind: "original-unknown", ...owner, key });
        blocked = true;
      } else if (stored.sha256 !== sha256 || !samePhoto) {
        findings.push({
          kind: stored.sha256 !== sha256 ? "content-conflict" : "reuse-requires-approval",
          ...owner,
          key,
          localSha256: sha256,
          storedSha256: stored.sha256,
        });
        if (stored.sha256 === sha256) originals.push({ ...photo, action: "reuse" });
        else blocked = true;
      } else {
        originals.push(
          destination !== null && destination !== key
            ? { ...photo, key: destination, inputKey: key, action: "keep" }
            : { ...photo, action: "keep" },
        );
      }
    }

    if (!existing && findings.length === start) additions.push(entry);
    else if (!blocked && (!existing || edited))
      exceptions.push({
        kind: existing ? "edit" : "addition",
        before: existing ?? null,
        after,
        possibleRenames,
        originals,
      });
  }

  return { additions, findings, exceptions };
}

export async function publicationInputs(
  source: string,
  snapshotPath: string,
  originalBase: string,
  options: ReturnType<typeof publicationOptions>,
) {
  const snapshotBytes = await readFile(snapshotPath);
  const snapshotHash = digest(snapshotBytes);

  const paths = new Map<string, string>();
  const fresh = await scan(source, originalBase, paths);
  const digests = await trustedDigests(options.digestsPath);

  return { snapshotBytes, snapshotHash, paths, fresh, digests, options };
}

export async function publicationContext(
  source: string,
  snapshotPath: string,
  options: ReturnType<typeof publicationOptions>,
) {
  const storage = uploaderStorage();
  const baseline = await storage.catalog();
  const { catalog, events: published } = parseCatalog(baseline.bytes);

  const { snapshotBytes, ...inputs } = await publicationInputs(
    source,
    snapshotPath,
    storage.base,
    options,
  );
  const { events: snapshot } = parseCatalog(snapshotBytes);

  return {
    storage,
    revision: baseline.revision,
    catalogHash: digest(baseline.bytes),
    catalog,
    published,
    snapshot,
    ...inputs,
  };
}

export async function reviewPublication(context: Awaited<ReturnType<typeof publicationContext>>) {
  const { storage, revision, fresh, snapshot, published, digests, options } = context;
  const snapshotChanges = [];
  for (const entry of fresh) {
    const prior = snapshot.find((other) => identity(other) === identity(entry));
    if (!prior || comparableMetadata(prior) !== comparableMetadata(entry))
      snapshotChanges.push({ snapshot: prior ?? null, scan: eventMetadata(entry) });
  }
  for (const prior of snapshot) {
    if (!fresh.some((other) => identity(other) === identity(prior)))
      snapshotChanges.push({ snapshot: prior, scan: null });
  }

  const { exceptions, ...comparison } = await compare(
    fresh,
    snapshot,
    published,
    storage,
    digests,
    options.replaceMembership,
  );
  const report = {
    revision,
    snapshotChanges,
    ...comparison,
  };
  const batch = report.additions.length
    ? makePlan(
        context,
        "batch",
        report.additions,
        report.additions.flatMap((entry) =>
          entry.photos.map<Original>((photo) => ({ ...photo, action: "create" })),
        ),
        report,
      )
    : undefined;
  const exceptionPlans = exceptions.map((exception) =>
    makePlan(context, exception.kind, [exception.after], exception.originals, exception),
  );

  return {
    report: {
      ...report,
      approval: batch ? planApproval(batch) : null,
      exceptions: exceptions.map((exception, index) => ({
        ...exception,
        approval: planApproval(exceptionPlans[index]),
      })),
    },
    plans: batch ? [batch, ...exceptionPlans] : exceptionPlans,
  };
}

if (import.meta.main) {
  try {
    const [source, snapshot, ...extra] = process.argv.slice(2);
    if (!source || !snapshot) throw new Error("Invalid arguments");
    const context = await publicationContext(source, snapshot, publicationOptions(extra));
    const { report } = await reviewPublication(context);
    console.log(JSON.stringify(report, null, 2));
  } catch {
    console.error(
      "Preview unavailable. Check the source folder, scan snapshot and published catalog. No plan generated.",
    );
    process.exitCode = 1;
  }
}
