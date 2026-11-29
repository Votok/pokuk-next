import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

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

  function preview() {
    return spawnSync(process.execPath, ["scripts/uploader-preview.mts", source, snapshot], {
      env: { ...process.env, GALLERY_FIXTURE_DIR: remote },
      encoding: "utf8",
    });
  }

  return { event, preview, snapshot, remote, empty };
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

  const run = preview();
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.deepEqual(
    report.additions.map((entry) => entry.name),
    ["Clean"],
  );
  for (const kind of [
    "key-collision",
    "possible-rename",
    "published-event-changed",
    "reuse-requires-approval",
    "original-unknown",
    "broken-link",
  ]) {
    assert.ok(
      report.findings.some((item) => item.kind === kind),
      kind,
    );
  }
  await writeFile(path.join(remote, "catalog.json"), "{}");
  assert.equal(preview().status, 1);
});
