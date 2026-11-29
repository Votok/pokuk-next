import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { serveLocally } from "./gallery-server.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function setup(t) {
  const base = await mkdtemp(path.join(tmpdir(), "pokuk-preview-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const source = path.join(base, "source");
  const remote = path.join(base, "remote");
  const snapshot = path.join(source, "snapshot.json");
  await mkdir(source);
  await mkdir(path.join(remote, "originals"), { recursive: true });
  const empty = '{"Years":[]}';
  await writeFile(snapshot, empty);
  await writeFile(path.join(remote, "catalog.json"), empty);

  async function event(name, files) {
    const dir = path.join(source, "20310101" + name);
    await mkdir(dir);
    await writeFile(path.join(dir, "00" + name + " title.txt"), "");
    for (const [filename, bytes] of files) await writeFile(path.join(dir, filename), bytes);
  }

  function run(command, ...args) {
    return spawnSync(
      process.execPath,
      ["scripts/uploader-" + command + ".mts", source, snapshot, ...args],
      {
        env: { ...process.env, GALLERY_FIXTURE_DIR: remote },
        encoding: "utf8",
      },
    );
  }

  return {
    event,
    preview: (...args) => run("preview", ...args),
    publish: (token) => run("publish", "--approve", token),
    approveException: (token, ...args) => run("publish", "--approve-exception", token, ...args),
    source,
    snapshot,
    remote,
    empty,
  };
}

test("preview shows the exact routine addition against the reviewed revision without saving a scan", async (t) => {
  const { event, preview, snapshot, remote, empty } = await setup(t);
  await event("River", [
    ["02.jpg", "second"],
    ["01.jpg", "first"],
  ]);
  const result = preview();
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.revision, digest(empty));
  const [addition] = report.additions;
  assert.deepEqual(
    [addition.year, addition.name, addition.title, addition.cover],
    [2031, "River", "River title", "2031_River_01.jpg"],
  );
  assert.deepEqual(
    addition.photos.map(({ key, sha256 }) => [key, sha256]),
    [
      ["2031_River_01.jpg", digest("first")],
      ["2031_River_02.jpg", digest("second")],
    ],
  );
  assert.equal(report.snapshotChanges[0].scan.name, "River");
  assert.equal(await readFile(snapshot, "utf8"), empty);
  assert.equal(await readFile(path.join(remote, "catalog.json"), "utf8"), empty);
});

test("preview withholds collisions, renames, edits, occupied and unreadable keys, and reports broken published links", async (t) => {
  const { event, preview, remote } = await setup(t);
  for (const [name, file] of [
    ["River_Walk", "01.jpg"],
    ["River", "Walk_01.jpg"],
    ["Moved", "saved.jpg"],
    ["Old", "updated.jpg"],
    ["Occupied", "orphan.jpg"],
    ["Unknown", "bad.jpg"],
    ["Clean", "unique.jpg"],
  ]) {
    await event(name, [[file, "local"]]);
  }
  const album = (name, file) => {
    const key = "2031_" + name + "_" + file;
    return {
      Name: name,
      FriendlyName: name,
      Files: [{ AzureLikeFileName: key, AzureFullUlr: "/originals/" + key }],
    };
  };
  await writeFile(
    path.join(remote, "catalog.json"),
    JSON.stringify({
      Years: [
        { Year: 2031, GalleryEvents: [album("Previous", "saved.jpg"), album("Old", "old.jpg")] },
      ],
    }),
  );
  await writeFile(path.join(remote, "originals", "2031_Occupied_orphan.jpg"), "local");
  await mkdir(path.join(remote, "originals", "2031_Unknown_bad.jpg"));

  const run = preview("--replace-membership");
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.deepEqual(
    report.additions.map((entry) => entry.name),
    ["Clean"],
  );
  assert.deepEqual(
    report.exceptions.map(({ after }) => after.name),
    ["Moved", "Occupied"],
  );
  for (const kind of [
    "key-collision",
    "possible-rename",
    "published-event-changed",
    "reuse-requires-approval",
    "original-unknown",
    "broken-link",
    "removed-original-unavailable",
  ]) {
    assert.ok(
      report.findings.some((item) => item.kind === kind),
      kind,
    );
  }
  await writeFile(path.join(remote, "catalog.json"), "{}");
  assert.equal(preview().status, 1);
});

test("published URLs reserve their destination even when the stored key differs", async (t) => {
  const { event, preview, remote } = await setup(t);
  await event("Walk", [["new.jpg", "new"]]);
  await writeFile(
    path.join(remote, "catalog.json"),
    JSON.stringify({
      Years: [
        {
          Year: 2031,
          GalleryEvents: [
            {
              Name: "Prior",
              FriendlyName: "Earlier",
              Files: [
                {
                  AzureLikeFileName: "old.jpg",
                  AzureFullUlr: "/originals/2031_Walk_new.jpg?download=1",
                },
              ],
            },
          ],
        },
      ],
    }),
  );
  const report = JSON.parse(preview().stdout);
  assert.equal(report.additions.length, 0);
  assert.ok(report.findings.some((item) => item.kind === "key-collision"));
});

test("equivalent legacy URLs preserve metadata and shared published keys surface collisions", async (t) => {
  const { event, preview, remote, snapshot } = await setup(t);
  await event("Park", [["výlet 01.jpg", "same"]]);
  const key = "2031_Park_výlet 01.jpg";
  await writeFile(path.join(remote, "originals", key), "same");
  const album = {
    Name: "Park",
    FriendlyName: "Park title",
    Files: [{ AzureLikeFileName: key, AzureFullUlr: "/originals/" + key }],
  };
  const catalog = (albums) => JSON.stringify({ Years: [{ Year: 2031, GalleryEvents: albums }] });
  await writeFile(snapshot, catalog([album]));
  await writeFile(path.join(remote, "catalog.json"), catalog([album, { ...album, Name: "Other" }]));
  const report = JSON.parse(preview().stdout);
  assert.deepEqual(report.snapshotChanges, []);
  assert.ok(!report.findings.some((item) => item.kind === "published-event-changed"));
  assert.ok(report.findings.some((item) => item.kind === "key-collision"));
});

test("one approval publishes two additions and preserves older links and catalog fields", async (t) => {
  const { event, preview, publish, remote } = await setup(t);
  const prior = {
    Name: "Prior",
    FriendlyName: "Earlier",
    Files: [{ AzureLikeFileName: "archive.jpg", AzureFullUlr: "/originals/archive.jpg" }],
    Legacy: true,
  };
  const catalogPath = path.join(remote, "catalog.json");
  await writeFile(
    catalogPath,
    JSON.stringify({ Years: [{ Year: 2031, GalleryEvents: [prior] }], Legacy: 42 }),
  );
  await writeFile(path.join(remote, "originals/archive.jpg"), "archive");
  await event("River", [
    ["02.jpg", "last"],
    ["01.jpg", "first"],
  ]);
  await event("Forest", [["tree.jpg", "tree"]]);
  const { approval } = JSON.parse(preview().stdout);
  assert.match(approval, /^[a-f0-9]{64}$/);
  const result = publish(approval);
  assert.equal(result.status, 0, result.stderr);
  const catalog = JSON.parse(await readFile(catalogPath));
  assert.equal(catalog.Legacy, 42);
  const [old, forest, river] = catalog.Years[0].GalleryEvents;
  assert.deepEqual(old, prior);
  assert.deepEqual([forest.Name, river.Name], ["Forest", "River"]);
  for (const [album, expected] of [
    [old, ["archive"]],
    [forest, ["tree"]],
    [river, ["first", "last"]],
  ]) {
    const contents = await Promise.all(
      album.Files.map((file) =>
        readFile(path.join(remote, decodeURIComponent(file.AzureFullUlr)), "utf8"),
      ),
    );
    assert.deepEqual(contents, expected);
  }
});

test("a changed source photo or catalog invalidates approval before originals are written", async (t) => {
  const { event, preview, publish, source, remote, empty } = await setup(t);
  await event("River", [["a.jpg", "first"]]);
  const { approval } = JSON.parse(preview().stdout);
  const photo = path.join(source, "20310101River/a.jpg");
  const catalog = path.join(remote, "catalog.json");
  await writeFile(photo, "other");
  assert.equal(publish(approval).status, 1);
  assert.equal(await readFile(catalog, "utf8"), empty);
  await writeFile(photo, "first");
  const competing = '{"Years":[{"Year":2032,"GalleryEvents":[]}]}';
  await writeFile(catalog, competing);
  assert.equal(publish(approval).status, 1);
  assert.equal(await readFile(catalog, "utf8"), competing);
  await assert.rejects(readFile(path.join(remote, "originals/2031_River_a.jpg")), {
    code: "ENOENT",
  });
});

test("a competing catalog revision wins after the batch originals are uploaded and verified", async (t) => {
  const { event, source, snapshot } = await setup(t);
  await event("Forest", [["tree.jpg", "tree"]]);
  await event("River", [["bank.jpg", "bank"]]);
  let catalog = '{"Years":[]}';
  let revision = '"reviewed"';
  const competing = '{"Years":[{"Year":2033,"GalleryEvents":[]}]}';
  const originals = new Map();
  const owners = new Map();
  const verified = [];
  const catalogConditions = [];
  const endpoint = await serveLocally(t, async (request, response) => {
    const key = new URL(request.url, "http://localhost").pathname.split("/").pop();
    const isCatalog = key === "catalog.json";
    if (request.method === "PUT") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      if (isCatalog) {
        catalogConditions.push(request.headers["if-match"]);
        if (request.headers["if-match"] !== revision) {
          response.writeHead(412, { "x-ms-error-code": "ConditionNotMet" }).end();
          return;
        }
        catalog = Buffer.concat(chunks).toString();
      } else {
        assert.equal(request.headers["if-none-match"], "*");
        originals.set(key, Buffer.concat(chunks));
        owners.set(key, request.headers["x-ms-meta-uploaderapproval"]);
        catalog = competing;
        revision = '"competing"';
      }
      response.writeHead(201).end();
      return;
    }
    const bytes = isCatalog ? Buffer.from(catalog) : originals.get(key);
    if (!bytes) {
      response.writeHead(404, { "x-ms-error-code": "BlobNotFound" }).end();
      return;
    }
    if (!isCatalog && request.method === "GET") verified.push(key);
    const headers = { etag: revision, "content-length": bytes.length };
    if (owners.has(key)) headers["x-ms-meta-uploaderapproval"] = owners.get(key);
    if (request.headers["x-ms-range"])
      response.writeHead(206, {
        ...headers,
        "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
      });
    else response.writeHead(200, headers);
    response.end(bytes);
  });

  const env = {
    ...process.env,
    GALLERY_FIXTURE_DIR: "",
    GALLERY_STORAGE_ACCOUNT_URL: "",
    GALLERY_CONTAINER: "gallery",
    GALLERY_CATALOG_BLOB: "catalog.json",
    AZURE_STORAGE_CONNECTION_STRING: `BlobEndpoint=${endpoint}/account;AccountName=account;SharedAccessSignature=sp=rcw&sig=invented`,
  };
  const run = (command, ...args) =>
    promisify(execFile)(
      process.execPath,
      ["scripts/uploader-" + command + ".mts", source, snapshot, ...args],
      { env },
    );
  const { approval } = JSON.parse((await run("preview")).stdout);
  assert.ok(approval);
  await assert.rejects(run("publish", "--approve", approval), { code: 1 });
  assert.deepEqual(verified, ["2031_Forest_tree.jpg", "2031_River_bank.jpg"]);
  assert.deepEqual(catalogConditions, ['"reviewed"']);
  assert.equal(catalog, competing);
});

test("a local photo with a key the catalog cannot read is withheld", async (t) => {
  const { event, preview } = await setup(t);
  await event("River", [["bad\\key.jpg", "photo"]]);
  const report = JSON.parse(preview().stdout);
  assert.equal(report.approval, null);
  assert.equal(report.findings[0].kind, "invalid-original-key");
});

function restrictedPublish({ source, snapshot, remote }, approval, ...writable) {
  return spawnSync(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=*",
      ...writable.map((file) => "--allow-fs-write=" + file),
      "scripts/uploader-publish.mts",
      source,
      snapshot,
      "--approve",
      approval,
    ],
    { env: { ...process.env, GALLERY_FIXTURE_DIR: remote }, encoding: "utf8" },
  );
}

async function interruptBatch(fixture) {
  const { event, preview, source, remote } = fixture;
  await event("Forest", [["tree.jpg", "tree"]]);
  await event("River", [["bank.jpg", "bank"]]);
  const { approval } = JSON.parse(preview().stdout);
  const first = path.join(remote, "originals/2031_Forest_tree.jpg");
  const proofs = path.join(remote, "publication-originals");
  await mkdir(proofs);
  const result = restrictedPublish(fixture, approval, first, source, proofs);
  assert.equal(result.status, 1);
  assert.equal(await readFile(first, "utf8"), "tree");
  return { approval, first };
}

test("the same approval resumes an interrupted batch and preserves the older original link", async (t) => {
  const fixture = await setup(t);
  const { publish, remote, source } = fixture;
  const catalogPath = path.join(remote, "catalog.json");
  const oldLink = "/originals/archive.jpg";
  await writeFile(path.join(remote, oldLink), "older photo");
  const originalBytes = await readFile(path.join(remote, oldLink));
  const prior = {
    Name: "Prior",
    FriendlyName: "Earlier",
    Files: [{ AzureLikeFileName: "archive.jpg", AzureFullUlr: oldLink }],
  };
  await writeFile(catalogPath, JSON.stringify({ Years: [{ Year: 2031, GalleryEvents: [prior] }] }));
  const { approval } = await interruptBatch(fixture);
  const interrupted = JSON.parse(await readFile(catalogPath));
  assert.deepEqual(interrupted.Years[0].GalleryEvents, [prior]);

  const bank = path.join(source, "20310101River/bank.jpg");
  await writeFile(bank, "changed");
  assert.equal(publish(approval).status, 1);
  assert.deepEqual(JSON.parse(await readFile(catalogPath)), interrupted);
  await writeFile(bank, "bank");

  const resumed = publish(approval);
  assert.equal(resumed.status, 0, resumed.stderr);
  const published = JSON.parse(await readFile(catalogPath));
  const [old, forest, river] = published.Years[0].GalleryEvents;
  assert.deepEqual([old.Name, forest.Name, river.Name], ["Prior", "Forest", "River"]);
  assert.equal(old.Files[0].AzureFullUlr, oldLink);
  assert.deepEqual(await readFile(path.join(remote, old.Files[0].AzureFullUlr)), originalBytes);

  const confirmed = restrictedPublish(fixture, approval);
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.deepEqual(JSON.parse(confirmed.stdout), JSON.parse(resumed.stdout));

  published.Years.push({ Year: 2032, GalleryEvents: [] });
  const competing = JSON.stringify(published);
  await writeFile(catalogPath, competing);
  assert.equal(publish(approval).status, 1);
  assert.equal(await readFile(catalogPath, "utf8"), competing);
});

test("the saved approval cannot reuse identical bytes without proof of creation", async (t) => {
  const fixture = await setup(t);
  const { approval, first } = await interruptBatch(fixture);
  const replacement = first + ".replacement";
  await writeFile(replacement, "tree");
  await rename(replacement, first);

  const { empty, preview, publish, remote } = fixture;
  assert.equal(publish(approval).status, 1);
  assert.equal(await readFile(path.join(remote, "catalog.json"), "utf8"), empty);
  const report = JSON.parse(preview().stdout);
  assert.equal(report.exceptions[0].originals[0].action, "reuse");
  assert.notEqual(report.exceptions[0].approval, approval);
});

test("a possible rename and identical unreferenced original require explicit approval", async (t) => {
  const { event, preview, publish, approveException, remote } = await setup(t);
  const file = (key) => ({ AzureLikeFileName: key, AzureFullUlr: "/originals/" + key });
  const old = { Name: "Previous", FriendlyName: "Old", Files: [file("2031_Previous_a.jpg")] };
  const catalog = path.join(remote, "catalog.json");
  await writeFile(catalog, JSON.stringify({ Years: [{ Year: 2031, GalleryEvents: [old] }] }));
  await writeFile(path.join(remote, "originals/2031_Previous_a.jpg"), "older");
  const orphan = path.join(remote, "originals/2031_Renamed_a.jpg");
  await writeFile(orphan, "newer");
  await event("Renamed", [["a.jpg", "newer"]]);
  await event("Forest", [["tree.jpg", "tree"]]);

  const report = JSON.parse(preview().stdout);
  assert.deepEqual(
    report.additions.map(({ name }) => name),
    ["Forest"],
  );
  const [plan] = report.exceptions;
  assert.deepEqual(plan.possibleRenames, [{ year: 2031, name: "Previous" }]);
  assert.equal(plan.originals[0].action, "reuse");
  assert.equal(publish(plan.approval).status, 1);
  await writeFile(orphan, "conflict");
  assert.equal(approveException(plan.approval).status, 1);
  await writeFile(orphan, "newer");
  const result = approveException(plan.approval);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(orphan, "utf8"), "newer");
  const albums = JSON.parse(await readFile(catalog)).Years[0].GalleryEvents;
  assert.deepEqual(albums[0], old);
  assert.equal(albums[1].Name, "Renamed");
  assert.equal(albums.length, 2);
});

test("matching bytes cannot reuse an occupied key attributed to another event in the snapshot", async (t) => {
  const { event, preview, remote, snapshot } = await setup(t);
  const key = "2031_River_Walk_01.jpg";
  await writeFile(path.join(remote, "originals", key), "same");
  await writeFile(
    snapshot,
    JSON.stringify({
      Years: [
        {
          Year: 2031,
          GalleryEvents: [
            {
              Name: "River_Walk",
              FriendlyName: "Walk",
              Files: [{ AzureLikeFileName: key, AzureFullUlr: "/originals/" + key }],
            },
          ],
        },
      ],
    }),
  );
  await event("River", [["Walk_01.jpg", "same"]]);

  const report = JSON.parse(preview().stdout);
  assert.equal(report.approval, null);
  assert.deepEqual(report.exceptions, []);
  assert.ok(report.findings.some((item) => item.kind === "key-collision" && item.key === key));
});

test("an explicit edit updates title, membership, order and cover while preserving original links", async (t) => {
  const { event, preview, publish, approveException, remote } = await setup(t);
  const originals = path.join(remote, "originals");
  const cover = {
    AzureLikeFileName: "2031_Park_cover.jpg",
    AzureFullUlr: "/originals/shared-cover.jpg?shared=1",
    Legacy: true,
  };
  const remove = {
    AzureLikeFileName: "2031_Park_remove.jpg",
    AzureFullUlr: "/originals/2031_Park_remove.jpg",
  };
  const old = { Name: "Park", FriendlyName: "Old title", Files: [cover, remove], Legacy: 42 };
  const catalog = path.join(remote, "catalog.json");
  const baseline = JSON.stringify({ Years: [{ Year: 2031, GalleryEvents: [old] }] });
  await writeFile(catalog, baseline);
  await writeFile(path.join(originals, "shared-cover.jpg"), "existing");
  await writeFile(path.join(originals, remove.AzureLikeFileName), "shared");
  await event("Park", [
    ["cover.jpg", "existing"],
    ["a.jpg", "new cover"],
  ]);

  const [partialPlan] = JSON.parse(preview().stdout).exceptions;
  assert.equal(partialPlan.after.title, "Park title");
  assert.equal(partialPlan.after.cover, cover.AzureLikeFileName);
  assert.deepEqual(
    partialPlan.after.photos.map(({ key }) => key),
    [cover.AzureLikeFileName, remove.AzureLikeFileName, "2031_Park_a.jpg"],
  );
  const options = ["--replace-membership"];
  const [plan] = JSON.parse(preview(...options).stdout).exceptions;
  assert.equal(plan.before.title, "Old title");
  assert.equal(plan.before.cover, cover.AzureLikeFileName);
  assert.equal(plan.after.title, "Park title");
  assert.equal(plan.after.cover, "2031_Park_a.jpg");
  assert.deepEqual(
    plan.after.photos.map(({ original }) => original),
    ["/originals/2031_Park_a.jpg", cover.AzureFullUlr],
  );
  assert.equal(publish(plan.approval).status, 1);
  assert.equal(approveException(plan.approval).status, 1);
  assert.equal(await readFile(catalog, "utf8"), baseline);

  const result = approveException(plan.approval, ...options);
  assert.equal(result.status, 0, result.stderr);
  const [published] = JSON.parse(await readFile(catalog)).Years[0].GalleryEvents;
  assert.equal(published.FriendlyName, "Park title");
  assert.equal(published.Legacy, 42);
  assert.equal(published.Files[0].AzureLikeFileName, "2031_Park_a.jpg");
  assert.deepEqual(published.Files[1], cover);
  assert.equal(await readFile(path.join(originals, remove.AzureLikeFileName), "utf8"), "shared");
});

test("repair requires a trusted digest, restores the exact published link and leaves catalog metadata intact", async (t) => {
  const { event, preview, approveException, remote, source } = await setup(t);
  const key = "2031_Park_cover.jpg";
  const publishedKey = "shared-original.jpg";
  const link = "/originals/" + publishedKey + "?shared=1";
  const old = {
    Name: "Park",
    FriendlyName: "Original title",
    Files: [
      { AzureLikeFileName: key, AzureFullUlr: link },
      { AzureLikeFileName: "absent.jpg", AzureFullUlr: "/originals/absent.jpg" },
    ],
  };
  const catalog = path.join(remote, "catalog.json");
  const baseline = JSON.stringify({ Years: [{ Year: 2031, GalleryEvents: [old] }] }, null, 2);
  await writeFile(catalog, baseline);
  await event("Park", [["cover.jpg", "archived bytes"]]);
  const destination = path.join(remote, "originals", publishedKey);
  assert.deepEqual(JSON.parse(preview("--replace-membership").stdout).exceptions, []);
  const evidence = path.join(source, "trusted.json");
  const options = ["--original-digests", evidence, "--replace-membership"];
  await writeFile(evidence, JSON.stringify({ [publishedKey]: digest("different photo") }));
  assert.deepEqual(JSON.parse(preview(...options).stdout).exceptions, []);
  await writeFile(evidence, JSON.stringify({ [publishedKey]: digest("archived bytes") }));

  const [plan] = JSON.parse(preview(...options).stdout).exceptions;
  assert.equal(plan.kind, "restore");
  assert.equal(plan.originals[0].action, "restore");
  assert.equal(plan.originals[0].original, link);
  assert.deepEqual(plan.before, plan.after);
  assert.equal(approveException(plan.approval).status, 1);
  await assert.rejects(readFile(destination), { code: "ENOENT" });

  const result = approveException(plan.approval, ...options);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(destination, "utf8"), "archived bytes");
  assert.equal(await readFile(catalog, "utf8"), baseline);
  await assert.rejects(readFile(path.join(remote, "originals/absent.jpg")), { code: "ENOENT" });
});
