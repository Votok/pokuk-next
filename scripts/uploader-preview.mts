import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { DefaultAzureCredential } from "@azure/identity";
import { BlobServiceClient, RestError } from "@azure/storage-blob";

type Observation =
  { state: "verified"; sha256: string } | { state: "present" | "missing" | "unknown" };

type Photo = { key: string; original: string; sha256?: string };
type Event = { year: number; name: string; title: string; cover: string | null; photos: Photo[] };

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing storage configuration");
  return value;
}

function previewStorage() {
  const dir = process.env.GALLERY_FIXTURE_DIR;
  if (dir)
    return {
      base: "/originals/",
      async catalog() {
        const bytes = await readFile(path.join(dir, "catalog.json"));
        return { bytes, revision: digest(bytes) };
      },

      async original(key: string, compare: boolean): Promise<Observation> {
        const file = path.join(dir, "originals", key);
        try {
          if (compare) return { state: "verified", sha256: digest(await readFile(file)) };
          return { state: (await stat(file)).isFile() ? "present" : "unknown" };
        } catch (error) {
          return {
            state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unknown",
          };
        }
      },
    };

  const account = process.env.GALLERY_STORAGE_ACCOUNT_URL;
  const service = account
    ? new BlobServiceClient(account, new DefaultAzureCredential())
    : BlobServiceClient.fromConnectionString(required("AZURE_STORAGE_CONNECTION_STRING"));
  const container = service.getContainerClient(required("GALLERY_CONTAINER"));
  const base = new URL(container.url);
  base.search = "";
  return {
    base: base.href + "/",
    async catalog() {
      const response = await container.getBlobClient(required("GALLERY_CATALOG_BLOB")).download();
      if (!response.etag || !response.readableStreamBody) throw new Error("Missing baseline");
      const chunks = [];
      for await (const chunk of response.readableStreamBody) chunks.push(Buffer.from(chunk));
      return { bytes: Buffer.concat(chunks), revision: response.etag };
    },

    async original(key: string, compare: boolean): Promise<Observation> {
      const blob = container.getBlobClient(key);
      try {
        if (compare) return { state: "verified", sha256: digest(await blob.downloadToBuffer()) };
        await blob.getProperties();
        return { state: "present" };
      } catch (error) {
        return {
          state:
            error instanceof RestError &&
            (error.response?.headers.get("x-ms-error-code") ?? error.code) === "BlobNotFound"
              ? "missing"
              : "unknown",
        };
      }
    },
  };
}

function event(year: number, name: string, title: string, photos: Photo[]): Event {
  return { year, name, title, cover: photos[0]?.key ?? null, photos };
}

function identity(entry: Event) {
  return JSON.stringify([entry.year, entry.name]);
}

async function scan(source: string, base: string) {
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
      photos.push({
        key,
        original: base + encodeURIComponent(key),
        sha256: digest(await readFile(path.join(dir, filename))),
      });
    }
    events.push(event(year, name, titles[0].slice(2, -4), photos));
  }
  return events;
}

function parseCatalog(bytes: Buffer) {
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
          if (
            typeof key !== "string" ||
            !key ||
            /[/\\]/.test(key) ||
            [".", ".."].includes(key) ||
            typeof file.AzureFullUlr !== "string"
          )
            throw new Error("Invalid original");
          return { key, original: file.AzureFullUlr };
        },
      );
      result.push(event(row.Year, album.Name, album.FriendlyName, photos));
    }
  }
  return result;
}

function metadata(entry: Event) {
  return { ...entry, photos: entry.photos.map(({ key, original }) => ({ key, original })) };
}

function comparableMetadata(entry: Event) {
  const value = metadata(entry);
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
    return key && !/[/\\]/.test(key) && key !== "." && key !== ".." ? key : null;
  } catch {
    return null;
  }
}

async function compare(
  fresh: Event[],
  snapshot: Event[],
  published: Event[],
  storage: ReturnType<typeof previewStorage>,
) {
  const additions: Event[] = [];
  const findings = [];
  const claimed = new Map<string, { year: number; name: string; original: string }>();
  const counts = new Map<string, number>();
  const reads = new Map<string, Observation>();

  async function observe(key: string) {
    const cached = reads.get(key);
    if (cached) return cached;
    const observed = await storage.original(key, counts.has(key));
    reads.set(key, observed);
    return observed;
  }

  for (const entry of fresh) {
    for (const { key } of entry.photos) counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  for (const entry of published) {
    for (const photo of entry.photos) {
      const key = linkedKey(photo.original, storage.base);
      const owner = { year: entry.year, name: entry.name, original: photo.original };
      for (const destination of new Set(key ? [key, photo.key] : [photo.key])) {
        const previous = claimed.get(destination);
        if (previous)
          findings.push({ kind: "key-collision", key: destination, owners: [previous, owner] });
        else claimed.set(destination, owner);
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

  const absent = [...published, ...snapshot].filter(
    (prior) => !fresh.some((entry) => identity(prior) === identity(entry)),
  );
  for (const entry of fresh) {
    const id = identity(entry);
    const owner = { year: entry.year, name: entry.name };
    const start = findings.length;
    const existing = published.find((prior) => identity(prior) === id);
    if (fresh.filter((other) => identity(other) === id).length > 1)
      findings.push({ kind: "duplicate-identity", ...owner });
    if (existing && comparableMetadata(entry) !== comparableMetadata(existing)) {
      findings.push({ kind: "published-event-changed", published: existing, scan: entry });
    }
    if (!existing) {
      const possible = absent.filter((prior) => possibleRename(entry, prior));
      if (possible.length)
        findings.push({
          kind: "possible-rename",
          ...owner,
          previous: possible.map(({ year, name }) => ({ year, name })),
        });
    }
    for (const photo of entry.photos) {
      const { key, sha256 } = photo;
      const samePhoto = existing?.photos.some(
        (prior) => prior.key === key && linkedKey(prior.original, storage.base) === key,
      );
      if (counts.get(key) !== 1 || (claimed.has(key) && !samePhoto)) {
        findings.push({ kind: "key-collision", ...owner, key });
        continue;
      }

      const stored = await observe(key);
      if (stored.state === "missing") continue;
      if (stored.state !== "verified") {
        findings.push({ kind: "original-unknown", ...owner, key });
      } else if (stored.sha256 !== sha256 || !samePhoto) {
        findings.push({
          kind: stored.sha256 !== sha256 ? "content-conflict" : "reuse-requires-approval",
          ...owner,
          key,
          localSha256: sha256,
          storedSha256: stored.sha256,
        });
      }
    }
    if (!existing && findings.length === start) additions.push(entry);
  }

  return { additions, findings };
}

async function preview(source: string, snapshotPath: string) {
  const storage = previewStorage();
  const baseline = await storage.catalog();
  const published = parseCatalog(baseline.bytes);
  const snapshot = parseCatalog(await readFile(snapshotPath));
  const fresh = await scan(source, storage.base);
  const snapshotChanges = [];
  for (const entry of fresh) {
    const prior = snapshot.find((other) => identity(other) === identity(entry));
    if (!prior || comparableMetadata(prior) !== comparableMetadata(entry))
      snapshotChanges.push({ snapshot: prior ?? null, scan: metadata(entry) });
  }
  for (const prior of snapshot) {
    if (!fresh.some((other) => identity(other) === identity(prior)))
      snapshotChanges.push({ snapshot: prior, scan: null });
  }
  return {
    revision: baseline.revision,
    snapshotChanges,
    ...(await compare(fresh, snapshot, published, storage)),
  };
}

try {
  const [source, snapshot] = process.argv.slice(2);
  if (!source || !snapshot || process.argv.length !== 4) throw new Error("Invalid arguments");
  console.log(JSON.stringify(await preview(source, snapshot), null, 2));
} catch {
  console.error(
    "Preview unavailable. Check the source folder, scan snapshot and published catalog. No plan generated.",
  );
  process.exitCode = 1;
}
