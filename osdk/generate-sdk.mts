import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateClientSdkVersionTwoPointZero } from "@osdk/generator";
import { OntologyIrToFullMetadataConverter } from "@osdk/generator-converters.ontologyir";

type OntologyIr = Parameters<typeof OntologyIrToFullMetadataConverter.getFullMetadataFromIr>[0];

const osdkDir = import.meta.dirname;
const writeMode = process.argv.includes("--write");
const makerBin = join(osdkDir, "node_modules", ".bin", "maker");

async function generateInto(directory: string) {
  const ontologyPath = join(directory, "ontology.json");
  execFileSync(
    makerBin,
    [
      "--input",
      join(osdkDir, "ontology.mts"),
      "--output",
      ontologyPath,
      "--lockfile",
      join(directory, "schema-lock.json"),
    ],
    { cwd: directory, stdio: "inherit" },
  );

  const rawOntologyJson = await readFile(ontologyPath, "utf8");
  const { ontology } = JSON.parse(rawOntologyJson) as { ontology: OntologyIr };
  const metadata = OntologyIrToFullMetadataConverter.getFullMetadataFromIr(structuredClone(ontology));
  const sdkDir = join(directory, "sdk");

  await generateClientSdkVersionTwoPointZero(
    metadata,
    "awai-fs/1",
    {
      async mkdir(path, options) {
        await mkdir(path, options);
      },
      readdir,
      writeFile,
    },
    sdkDir,
    "module",
  );

  const actions = Object.values(ontology.actionTypes)
    .map(({ actionType }) => {
      const { metadata: actionMeta, actionTypeLogic } = actionType;
      return [
        actionMeta.apiName,
        {
          displayName: actionMeta.displayMetadata.displayName,
          parameters: actionMeta.parameterOrdering.map((name) => ({
            name,
            displayName: actionMeta.parameters[name].displayMetadata.displayName,
            required:
              actionTypeLogic.validation.parameterValidations[name].defaultValidation.validation.required.type ===
              "required",
          })),
        },
      ] as const;
    })
    .sort(([a], [b]) => a.localeCompare(b));

  await writeFile(
    join(sdkDir, "semantic-actions.ts"),
    `// Generated from the Maker action metadata.\nexport const actions = ${JSON.stringify(Object.fromEntries(actions), null, 2)} as const;\n`,
  );

  return { ontologyPath, rawOntologyJson, sdkDir };
}

async function listFiles(directory: string) {
  const entries = (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const relDir = entry.parentPath.slice(directory.length).replace(/^\/+/, "");
      return relDir ? join(relDir, entry.name) : entry.name;
    })
    .filter((rel) => rel !== "dist" && !rel.startsWith("dist/"))
    .sort();
  return Promise.all(entries.map(async (rel) => ({ path: rel, bytes: await readFile(join(directory, rel)) })));
}

function digestEntries(entries: Awaited<ReturnType<typeof listFiles>>) {
  const hash = createHash("sha256");
  for (const { path, bytes } of entries) {
    hash.update(`${path}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest("hex");
}

const workRoot = await mkdtemp(join(tmpdir(), "awai-fs-osdk-"));
const firstDir = join(workRoot, "first");
const secondDir = join(workRoot, "second");
await mkdir(firstDir, { recursive: true });
await mkdir(secondDir, { recursive: true });

try {
  const first = await generateInto(firstDir);
  const second = await generateInto(secondDir);
  const firstFiles = await listFiles(first.sdkDir);
  const secondFiles = await listFiles(second.sdkDir);
  const firstDigest = digestEntries(firstFiles);
  const secondDigest = digestEntries(secondFiles);

  console.log(`SDK SHA-256 first  ${firstDigest}`);
  console.log(`SDK SHA-256 second ${secondDigest}`);

  if (
    firstFiles.length !== secondFiles.length ||
    firstFiles.some(({ path, bytes }, idx) => path !== secondFiles[idx].path || !bytes.equals(secondFiles[idx].bytes))
  ) {
    throw new Error("Isolated SDK outputs differ between runs");
  }

  const targetOntologyJson = join(osdkDir, "ontology.json");
  const targetSdkDir = join(osdkDir, "sdk");

  if (writeMode) {
    await writeFile(targetOntologyJson, first.rawOntologyJson, "utf8");
    await rm(targetSdkDir, { recursive: true, force: true });
    await cp(first.sdkDir, targetSdkDir, { recursive: true });
    console.log(`Wrote ontology.json and ${firstFiles.length} SDK files to ${targetSdkDir}`);
  } else {
    const committedOntology = await readFile(targetOntologyJson, "utf8").catch(() => undefined);
    if (committedOntology !== first.rawOntologyJson) {
      throw new Error("Checked-in osdk/ontology.json differs from Maker output; run pnpm run generate:sdk");
    }
    const committedFiles = await listFiles(targetSdkDir).catch(() => []);
    if (
      committedFiles.length !== firstFiles.length ||
      firstFiles.some(({ path, bytes }, idx) => path !== committedFiles[idx].path || !bytes.equals(committedFiles[idx].bytes))
    ) {
      throw new Error("Checked-in osdk/sdk differs from generated output; run pnpm run generate:sdk");
    }
    console.log(`Verified ${committedFiles.length} checked-in SDK files match byte-for-byte`);
  }
} finally {
  await rm(workRoot, { recursive: true, force: true });
}
