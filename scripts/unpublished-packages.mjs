// Prints the directory of every non-private package whose current version is
// not on the npm registry yet, one per line. Used by the release workflow both
// to decide whether the release jobs run and to pick what the build job packs.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readPublishedPackages } from "./check-package.mjs";

/**
 * @callback NpmView
 * @param {string} spec
 * @returns {string}
 */

/** @type {NpmView} */
function npmView(spec) {
  return execFileSync("npm", ["view", spec, "version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * Only a 404 means "not published": any other failure (network, auth) throws,
 * so an outage never looks like a missing version.
 * @param {string} name
 * @param {string} version
 * @param {NpmView} [view]
 * @returns {boolean}
 */
export function isPublished(name, version, view = npmView) {
  try {
    return view(`${name}@${version}`).trim() === version;
  } catch (error) {
    const stderr = /** @type {{ stderr?: unknown }} */ (error).stderr;
    if (typeof stderr === "string" && stderr.includes("E404")) {
      return false;
    }
    throw error;
  }
}

/**
 * @param {string} repoRoot
 * @param {NpmView} [view]
 * @returns {string[]} directories of the packages to publish
 */
export function listUnpublished(repoRoot, view = npmView) {
  return readPublishedPackages(repoRoot)
    .filter(({ dir, manifest }) => {
      if (typeof manifest.version !== "string" || manifest.version.length === 0) {
        throw new Error(`${manifest.name}: version is missing in ${dir}/package.json`);
      }
      return !isPublished(manifest.name, manifest.version, view);
    })
    .map(({ dir }) => dir);
}

function main() {
  const repoRoot = resolve(fileURLToPath(import.meta.url), "../..");
  for (const dir of listUnpublished(repoRoot)) {
    console.log(dir);
  }
}

// import.meta.url is the real path of the module, while argv[1] keeps any symlink in the path given
// to node, such as /var/folders on macOS, which links to /private/var/folders.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
