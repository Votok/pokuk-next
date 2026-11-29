import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { DefaultAzureCredential } from "@azure/identity";
import { BlobServiceClient, RestError } from "@azure/storage-blob";

export type Observation =
  { state: "verified"; sha256: string } | { state: "present" | "missing" | "unknown" };

export function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing storage configuration");
  return value;
}

export function uploaderStorage() {
  const dir = process.env.GALLERY_FIXTURE_DIR;
  if (dir)
    return {
      target: path.resolve(dir),
      base: "/originals/",

      async createOriginal(key: string, bytes: Buffer) {
        await writeFile(path.join(dir, "originals", key), bytes, { flag: "wx" });
      },

      async replaceCatalog(revision: string, bytes: Buffer) {
        const file = path.join(dir, "catalog.json");
        const lock = file + ".lock";
        await mkdir(lock);
        try {
          if (digest(await readFile(file)) !== revision) throw new Error("Catalog changed");
          const staged = path.join(lock, "catalog.json");
          await writeFile(staged, bytes);
          await rename(staged, file);
        } finally {
          await rm(lock, { recursive: true });
        }
      },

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
    target: new URL(container.getBlobClient(required("GALLERY_CATALOG_BLOB")).url.split("?")[0])
      .href,
    base: base.href + "/",

    async createOriginal(key: string, bytes: Buffer) {
      await container.getBlockBlobClient(key).uploadData(bytes, {
        conditions: { ifNoneMatch: "*" },
        blobHTTPHeaders: { blobContentType: "image/jpeg" },
      });
    },

    async replaceCatalog(revision: string, bytes: Buffer) {
      await container.getBlockBlobClient(required("GALLERY_CATALOG_BLOB")).uploadData(bytes, {
        conditions: { ifMatch: revision },
        blobHTTPHeaders: { blobContentType: "application/json" },
      });
    },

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
