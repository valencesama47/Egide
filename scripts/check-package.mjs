// Publish-time invariants for every non-private package under packages/.
// Run with `pnpm check:package`; exits 1 and lists every problem found.
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @typedef {object} Manifest
 * @property {string} name
 * @property {string} [version]
 * @property {boolean} [private]
 * @property {string} [type]
 * @property {string} [main]
 * @property {unknown} [files]
 * @property {unknown} [exports]
 * @property {unknown} [engines]
 * @property {unknown} [publishConfig]
 * @property {unknown} [repository]
 * @property {unknown} [homepage]
 * @property {unknown} [bugs]
 * @property {Record<string, string>} [scripts]
 * @property {Record<string, string>} [dependencies]
 * @property {Record<string, string>} [optionalDependencies]
 * @property {unknown} [bundleDependencies]
 * @property {unknown} [bundledDependencies]
 * @property {Record<string, string>} [peerDependencies]
 */

/**
 * @typedef {object} PackageInfo
 * @property {string} dir absolute path
 * @property {string} directory path relative to the repository root, with "/" separators
 * @property {Manifest} manifest
 * @property {string[]} files names of the entries in the package directory
 */

const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepare"];
const MAJOR_RANGE = /^\^\d+(?: \|\| \^\d+)*$/;
// Exceptions to the major range. Before 4.5, zod takes exponential time on nested unions, so a
// small request body can block the process.
const REQUIRED_RANGES = new Map([["zod", "^4.5"]]);
const INTERNAL_SCOPE = "@egide-js/";
// pnpm rewrites workspace:^ to ^<current version> when packing, and changesets bumps
// all @egide-js packages together, so internal peers stay in sync.
const INTERNAL_RANGE = "workspace:^";
const CORE = "@egide-js/core";
// ESM only: a CommonJS entry point would let two copies of a package load side by side.
const FORBIDDEN_CONDITIONS = ["require", "module-sync"];
const REQUIRED_FILES = ["README.md", "LICENSE"];

/**
 * @param {Pick<PackageInfo, "manifest" | "files" | "directory">} info
 * @param {string} rootRepositoryUrl repository.url of the root package.json, shared by every package
 * @returns {string[]}
 */
export function checkPackage({ manifest, files, directory }, rootRepositoryUrl) {
  return [
    ...checkInstallScripts(manifest),
    ...checkPeerRanges(manifest),
    ...checkFiles(manifest),
    ...checkCoreDependencies(manifest),
    ...checkModuleFormat(manifest),
    ...checkExports(manifest.exports),
    ...checkPublishMetadata(manifest),
    ...checkRequiredFiles(files),
    ...checkRepository(manifest.repository, directory, rootRepositoryUrl),
    ...checkLinks(manifest, repositoryWebUrl(rootRepositoryUrl)),
  ];
}

/**
 * "git+https://github.com/owner/repo.git" -> "https://github.com/owner/repo"
 * @param {string} repositoryUrl
 * @returns {string}
 */
export function repositoryWebUrl(repositoryUrl) {
  return repositoryUrl.replace(/^git\+/, "").replace(/\.git$/, "");
}

/**
 * @param {Manifest} manifest
 * @param {string} webUrl
 */
function checkLinks(manifest, webUrl) {
  /** @type {string[]} */
  const problems = [];
  const homepage = manifest.homepage;
  const homepageInRepository =
    typeof homepage === "string" && (homepage === webUrl || homepage.startsWith(`${webUrl}/`) || homepage.startsWith(`${webUrl}#`));
  if (!homepageInRepository) {
    problems.push(`homepage must start with "${webUrl}", got ${JSON.stringify(homepage)}`);
  }
  const bugsUrl = manifest.bugs !== null && typeof manifest.bugs === "object" ? /** @type {{ url?: unknown }} */ (manifest.bugs).url : undefined;
  const issuesUrl = `${webUrl}/issues`;
  if (bugsUrl !== issuesUrl) {
    problems.push(`bugs.url must be "${issuesUrl}", got ${JSON.stringify(bugsUrl)}`);
  }
  return problems;
}

/**
 * npm shows these fields on the package page and provenance links the
 * published tarball back to them, so they must point at this repository.
 * @param {unknown} repository
 * @param {string} directory
 * @param {string} rootRepositoryUrl
 */
function checkRepository(repository, directory, rootRepositoryUrl) {
  const fields = /** @type {{ type?: unknown, url?: unknown, directory?: unknown }} */ (
    repository !== null && typeof repository === "object" ? repository : {}
  );
  /** @type {string[]} */
  const problems = [];
  if (fields.type !== "git") {
    problems.push('repository.type must be "git"');
  }
  if (fields.url !== rootRepositoryUrl) {
    problems.push(`repository.url must be "${rootRepositoryUrl}" as in the root package.json, got ${JSON.stringify(fields.url)}`);
  }
  if (fields.directory !== directory) {
    problems.push(`repository.directory must be "${directory}", got ${JSON.stringify(fields.directory)}`);
  }
  return problems;
}

/**
 * @param {Manifest} rootManifest
 * @returns {string | undefined}
 */
export function rootRepositoryUrlOf(rootManifest) {
  const repository = /** @type {{ url?: unknown } | undefined} */ (rootManifest.repository);
  return typeof repository?.url === "string" && repository.url.length > 0 ? repository.url : undefined;
}

/** @param {Manifest} manifest */
function checkInstallScripts(manifest) {
  const scripts = manifest.scripts ?? {};
  return INSTALL_SCRIPTS.filter((name) => name in scripts).map((name) => `install-time script "${name}" is not allowed`);
}

/** @param {Manifest} manifest */
function checkPeerRanges(manifest) {
  return Object.entries(manifest.peerDependencies ?? {})
    .filter(([name, range]) => !isAllowedPeerRange(name, range))
    .map(([name, range]) => `peer dependency "${name}" must use ${REQUIRED_RANGES.get(name) ?? "a major range like ^N"}, got "${range}"`);
}

/**
 * @param {string} name
 * @param {string} range
 */
function isAllowedPeerRange(name, range) {
  if (name.startsWith(INTERNAL_SCOPE)) {
    return range === INTERNAL_RANGE;
  }
  const required = REQUIRED_RANGES.get(name);
  return required === undefined ? MAJOR_RANGE.test(range) : range === required;
}

/** @param {Manifest} manifest */
function checkFiles(manifest) {
  const files = manifest.files;
  const isDistOnly = Array.isArray(files) && files.length === 1 && files[0] === "dist";
  return isDistOnly ? [] : ['files must be exactly ["dist"]'];
}

/** @param {Manifest} manifest */
function checkCoreDependencies(manifest) {
  if (manifest.name !== CORE) {
    return [];
  }
  /** @type {[string, unknown][]} */
  const fields = [
    ["dependencies", manifest.dependencies],
    ["optionalDependencies", manifest.optionalDependencies],
    ["bundleDependencies", manifest.bundleDependencies],
    ["bundledDependencies", manifest.bundledDependencies],
  ];
  return fields.filter(([, value]) => declaresDependencies(value)).map(([field]) => `${CORE} must not have runtime dependencies (${field})`);
}

/**
 * bundleDependencies may be an array of names or `true` (bundle everything).
 * @param {unknown} value
 */
function declaresDependencies(value) {
  if (value === true) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return value !== null && typeof value === "object" && Object.keys(value).length > 0;
}

/** @param {Manifest} manifest */
function checkModuleFormat(manifest) {
  /** @type {string[]} */
  const problems = [];
  if (manifest.type !== "module") {
    problems.push('type must be "module"');
  }
  if (typeof manifest.main === "string" && manifest.main.endsWith(".cjs")) {
    problems.push(`main must not point to a CommonJS file, got "${manifest.main}"`);
  }
  return problems;
}

/** @param {unknown} exportsField */
function checkExports(exportsField) {
  if (exportsField === undefined || exportsField === null) {
    return ["exports must declare at least one entry point"];
  }
  const subpathMessage = 'exports must use subpath keys (".", "./x"), not a string or top-level conditions';
  if (typeof exportsField !== "object" || Array.isArray(exportsField)) {
    return [subpathMessage];
  }
  if (Object.keys(exportsField).some((key) => !key.startsWith("."))) {
    return [subpathMessage];
  }
  const entries = Object.entries(exportsField).filter(([subpath]) => subpath !== "./package.json");
  if (entries.length === 0) {
    return ["exports must declare at least one entry point"];
  }
  return entries.flatMap(([subpath, target]) => checkEntryPoint(subpath, target));
}

/**
 * @param {string} subpath
 * @param {unknown} target
 */
function checkEntryPoint(subpath, target) {
  /** @type {string[]} */
  const problems = [];
  const firstCondition = target !== null && typeof target === "object" ? Object.keys(target)[0] : undefined;
  if (firstCondition !== "types") {
    problems.push(`exports["${subpath}"] must list the "types" condition first`);
  }
  for (const condition of FORBIDDEN_CONDITIONS) {
    if (usesCondition(target, condition)) {
      problems.push(`exports["${subpath}"] must not use the "${condition}" condition`);
    }
  }
  for (const file of targetFiles(target).filter((path) => path.endsWith(".cjs"))) {
    problems.push(`exports["${subpath}"] must not point to a CommonJS file, got "${file}"`);
  }
  return problems;
}

/**
 * @param {unknown} target
 * @param {string} condition
 * @returns {boolean}
 */
function usesCondition(target, condition) {
  if (target === null || typeof target !== "object") {
    return false;
  }
  return Object.entries(target).some(([key, value]) => key === condition || usesCondition(value, condition));
}

/**
 * @param {unknown} target
 * @returns {string[]}
 */
function targetFiles(target) {
  if (typeof target === "string") {
    return [target];
  }
  if (target === null || typeof target !== "object") {
    return [];
  }
  return Object.values(target).flatMap((value) => targetFiles(value));
}

/** @param {Manifest} manifest */
function checkPublishMetadata(manifest) {
  /** @type {string[]} */
  const problems = [];
  const engines = /** @type {{ node?: unknown } | undefined} */ (manifest.engines);
  if (typeof engines?.node !== "string" || engines.node.length === 0) {
    problems.push("engines.node is required");
  }
  const publishConfig = /** @type {{ provenance?: unknown } | undefined} */ (manifest.publishConfig);
  if (publishConfig?.provenance !== true) {
    problems.push("publishConfig.provenance must be true");
  }
  return problems;
}

/** @param {string[]} files */
function checkRequiredFiles(files) {
  return REQUIRED_FILES.filter((name) => !files.includes(name)).map((name) => `${name} is missing from the package directory`);
}

/**
 * @param {string} repoRoot
 * @returns {PackageInfo[]}
 */
export function readPublishedPackages(repoRoot) {
  const packagesDir = join(repoRoot, "packages");
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const dir = join(packagesDir, entry.name);
      return {
        dir,
        directory: `packages/${entry.name}`,
        manifest: readManifest(join(dir, "package.json")),
        files: readdirSync(dir).sort(),
      };
    })
    .filter(({ manifest }) => manifest.private !== true);
}

/**
 * @param {string} path
 * @returns {Manifest}
 */
function readManifest(path) {
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  return /** @type {Manifest} */ (parsed);
}

function main() {
  const repoRoot = resolve(fileURLToPath(import.meta.url), "../..");
  const rootRepositoryUrl = rootRepositoryUrlOf(readManifest(join(repoRoot, "package.json")));
  if (rootRepositoryUrl === undefined) {
    console.error("package.json (root): repository.url is required");
    process.exitCode = 1;
    return;
  }
  let failed = false;
  for (const info of readPublishedPackages(repoRoot)) {
    const problems = checkPackage(info, rootRepositoryUrl);
    for (const problem of problems) {
      console.error(`${info.manifest.name}: ${problem}`);
    }
    failed ||= problems.length > 0;
  }
  if (failed) {
    process.exitCode = 1;
  } else {
    console.log("check-package: ok");
  }
}

// import.meta.url is the real path of the module, while argv[1] keeps any symlink in the path given
// to node, such as /var/folders on macOS, which links to /private/var/folders.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
