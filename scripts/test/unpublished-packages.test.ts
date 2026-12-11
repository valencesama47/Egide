import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isPublished, listUnpublished } from "../unpublished-packages.mjs";

function makeRepo(packages: Record<string, object>): string {
  const root = mkdtempSync(join(tmpdir(), "unpublished-"));
  for (const [name, manifest] of Object.entries(packages)) {
    mkdirSync(join(root, "packages", name), { recursive: true });
    writeFileSync(join(root, "packages", name, "package.json"), JSON.stringify(manifest));
  }
  return root;
}

function failure(stderr: string): Error {
  return Object.assign(new Error("Command failed: npm view"), { stderr });
}

describe("isPublished", () => {
  it("returns true when npm reports the exact version", () => {
    expect(isPublished("@egide-js/core", "0.1.0", () => "0.1.0\n")).toBe(true);
  });

  it("queries name@version", () => {
    const specs: string[] = [];
    isPublished("@egide-js/core", "0.1.0", (spec) => {
      specs.push(spec);
      return "0.1.0\n";
    });
    expect(specs).toEqual(["@egide-js/core@0.1.0"]);
  });

  it("returns false on an empty answer", () => {
    expect(isPublished("@egide-js/core", "0.1.0", () => "")).toBe(false);
  });

  it("returns false on a 404 for the package or the version", () => {
    expect(
      isPublished("@egide-js/core", "0.1.0", () => {
        throw failure("npm error code E404\nnpm error 404 No match found for version 0.1.0\n");
      }),
    ).toBe(false);
  });

  it("rethrows any other failure so an outage does not look like a missing version", () => {
    const error = failure("npm error code ETIMEDOUT\n");
    expect(() =>
      isPublished("@egide-js/core", "0.1.0", () => {
        throw error;
      }),
    ).toThrow(error);
  });

  it("rethrows errors without stderr", () => {
    expect(() =>
      isPublished("@egide-js/core", "0.1.0", () => {
        throw new Error("spawn npm ENOENT");
      }),
    ).toThrow("spawn npm ENOENT");
  });
});

describe("listUnpublished", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it("lists the packages whose version is not on npm and skips private ones", () => {
    dir = makeRepo({
      core: { name: "@egide-js/core", version: "0.1.0" },
      express: { name: "@egide-js/express", version: "0.1.0" },
      internal: { name: "@egide-js/internal", version: "0.1.0", private: true },
    });
    const published = new Set(["@egide-js/core@0.1.0"]);
    const queried: string[] = [];
    const view = (spec: string): string => {
      queried.push(spec);
      if (published.has(spec)) return "0.1.0\n";
      throw Object.assign(new Error("Command failed"), { stderr: "npm error code E404\n" });
    };

    expect(listUnpublished(dir, view)).toEqual([join(dir, "packages", "express")]);
    expect(queried).toEqual(["@egide-js/core@0.1.0", "@egide-js/express@0.1.0"]);
  });

  it.each([undefined, ""])("throws when version is %j", (version) => {
    dir = makeRepo({ core: { name: "@egide-js/core", version } });
    expect(() => listUnpublished(dir ?? "", () => "")).toThrow(`@egide-js/core: version is missing in ${join(dir, "packages", "core")}/package.json`);
  });

  it("exits 1 from the command line when a version is missing", () => {
    dir = makeRepo({ core: { name: "@egide-js/core" } });
    mkdirSync(join(dir, "scripts"));
    for (const file of ["unpublished-packages.mjs", "check-package.mjs"]) {
      copyFileSync(new URL(`../${file}`, import.meta.url), join(dir, "scripts", file));
    }

    const result = spawnSync(process.execPath, [join(dir, "scripts", "unpublished-packages.mjs")], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("@egide-js/core: version is missing");
  });
});
