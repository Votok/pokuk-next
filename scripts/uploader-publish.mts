import { readFile } from "node:fs/promises";
import {
  catalogWithChanges,
  containsChanges,
  inputHash,
  planApproval,
  planPath,
  readPlan,
  savePlan,
} from "./uploader-plan.mts";
import {
  publicationContext,
  publicationOptions,
  reviewPublication,
  scan,
  trustedDigests,
  type Original,
} from "./uploader-preview.mts";
import { digest, type Observation } from "./uploader-storage.mts";

function createsOriginal(photo: Original) {
  return photo.action === "create" || photo.action === "restore";
}

function matchesOriginal(observed: Observation, photo: Original) {
  return (
    observed.state === "verified" &&
    observed.sha256 === photo.sha256 &&
    (!createsOriginal(photo) || observed.owned)
  );
}

async function publish(
  source: string,
  snapshotPath: string,
  exceptionApproval: boolean,
  approval: string,
  options: ReturnType<typeof publicationOptions>,
) {
  const context = await publicationContext(source, snapshotPath, options);
  const { storage, revision, published, paths, catalog } = context;
  const file = planPath(snapshotPath, approval);
  let plan = await readPlan(file, approval);
  if (!plan) {
    const { plans } = await reviewPublication(context);
    plan = plans.find((candidate) => planApproval(candidate) === approval);
    if (!plan || exceptionApproval !== (plan.kind !== "batch")) throw new Error("Approval changed");

    await savePlan(file, plan);
  }

  const { changes, originals, kind, inputs } = plan;
  if (
    exceptionApproval !== (kind !== "batch") ||
    plan.target !== storage.target ||
    inputs !== inputHash(context)
  )
    throw new Error("Approval changed");

  const result = { published: changes.map(({ year, name }) => ({ year, name })) };

  async function verifyOriginals() {
    for (const photo of originals) {
      if (!matchesOriginal(await storage.original(photo.key, true, approval), photo))
        throw new Error("Original verification failed");
    }
  }

  async function verifyInputs() {
    const fresh = await scan(source, storage.base, new Map());
    const snapshotHash = digest(await readFile(snapshotPath));
    const digests = await trustedDigests(options.digestsPath);
    if (inputHash({ fresh, snapshotHash, digests, options }) !== inputs)
      throw new Error("Input changed");
  }

  if (revision !== plan.revision) {
    if (kind === "restore" || !containsChanges(published, changes))
      throw new Error("Catalog changed");
    await verifyOriginals();
    await verifyInputs();
    if ((await storage.catalog()).revision !== revision) throw new Error("Catalog changed");
    return result;
  }

  const nextCatalog = kind === "restore" ? null : catalogWithChanges(catalog, changes, paths);
  for (const photo of originals) {
    if (!createsOriginal(photo)) continue;

    const observed = await storage.original(photo.key, true, approval);
    if (matchesOriginal(observed, photo)) continue;
    if (observed.state !== "missing") throw new Error("Original requires separate review");

    const sourceFile = paths.get(photo.inputKey ?? photo.key);
    if (!sourceFile) throw new Error("Missing input");

    const bytes = await readFile(sourceFile);
    if (digest(bytes) !== photo.sha256) throw new Error("Input changed");
    await storage.createOriginal(photo.key, bytes, approval);
  }

  await verifyOriginals();
  await verifyInputs();

  if (!nextCatalog) {
    if ((await storage.catalog()).revision !== revision) throw new Error("Catalog changed");
    return { restored: originals.map(({ key, original }) => ({ key, original })) };
  }

  try {
    await storage.replaceCatalog(revision, nextCatalog);
  } catch (error) {
    const current = await storage.catalog();
    if (current.revision === revision || !current.bytes.equals(nextCatalog)) throw error;
  }
  return result;
}

try {
  const [source, snapshot, option, approval, ...extra] = process.argv.slice(2);
  if (
    !source ||
    !snapshot ||
    !["--approve", "--approve-exception"].includes(option) ||
    !/^[a-f0-9]{64}$/.test(approval ?? "")
  )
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
    "Publication could not be confirmed. Retry the same command after an interruption. Review a fresh preview if inputs or the published catalog changed.",
  );
  process.exitCode = 1;
}
