import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkPackage, readPublishedPackages, repositoryWebUrl, rootRepositoryUrlOf } from "../check-package.mjs";

type Manifest = Parameters<typeof checkPackage>[0]["manifest"];
// undefined removes the field, to test manifests that omit it.
type Overrides = { [K in keyof Manifest]?: Manifest[K] | undefined };

const PACKAGE_FILES = ["LICENSE", "README.md", "package.json", "src"];
const REPOSITORY_URL = "git+https://github.com/valencesama47/Egide.git";
const DIRECTORY = "packages/express";
const WEB_URL = "https://github.com/valencesama47/Egide";
const SUBPATH_MESSAGE = 'exports must use subpath keys (".", "./x"), not a string or top-level conditions';

function manifest(overrides: Overrides = {}): Manifest {
  const merged = {
    name: "@egide-js/express",
    version: "0.0.0",
    type: "module",
    files: ["dist"],
    exports: {
      ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
      "./package.json": "./package.json",
    },
    engines: { node: ">=24" },
    publishConfig: { access: "public", provenance: true },
    repository: { type: "git", url: REPOSITORY_URL, directory: DIRECTORY },
    homepage: `${WEB_URL}/tree/main/${DIRECTORY}#readme`,
    bugs: { url: `${WEB_URL}/issues` },
    peerDependencies: { "@egide-js/core": "workspace:^", express: "^5", zod: "^4.5" },
    ...overrides,
  };
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)) as Manifest;
}

function check(overrides: Overrides = {}, files: string[] = PACKAGE_FILES): string[] {
  return checkPackage({ manifest: manifest(overrides), files, directory: DIRECTORY }, REPOSITORY_URL);
}

function checkCore(overrides: Overrides): string[] {
  return check({ name: "@egide-js/core", peerDependencies: { zod: "^4.5" }, ...overrides });
}

describe("checkPackage", () => {
  it("accepts a valid package", () => {
    expect(check()).toEqual([]);
  });

  describe("install scripts", () => {
    it.each(["preinstall", "install", "postinstall", "prepare"])("rejects the %s script", (script) => {
      expect(check({ scripts: { build: "tsc", [script]: "node x.js" } })).toEqual([`install-time script "${script}" is not allowed`]);
    });

    it("allows other scripts", () => {
      expect(check({ scripts: { build: "tsc", prepack: "tsc" } })).toEqual([]);
    });
  });

  describe("peer ranges", () => {
    it.each(["^5 || ^6", "^10"])("accepts %s", (range) => {
      expect(check({ peerDependencies: { express: range } })).toEqual([]);
    });

    it.each(["5.3.0", "^5.3.0", ">=5", "~5", "*", "^5 || 6", "workspace:^"])("rejects %s", (range) => {
      expect(check({ peerDependencies: { express: range } })).toEqual([
        `peer dependency "express" must use a major range like ^N, got "${range}"`,
      ]);
    });

    it.each(["^4", "^4.0.0", "^4.6"])("requires ^4.5 for zod, rejects %s", (range) => {
      expect(check({ peerDependencies: { zod: range } })).toEqual([`peer dependency "zod" must use ^4.5, got "${range}"`]);
    });

    it.each(["^0", "workspace:*", "^0.0.0"])("requires workspace:^ for internal peers, rejects %s", (range) => {
      expect(check({ peerDependencies: { "@egide-js/core": range } })).toEqual([
        `peer dependency "@egide-js/core" must use a major range like ^N, got "${range}"`,
      ]);
    });
  });

  it.each([undefined, [], ["dist", "src"], ["dist/"], "dist"])("rejects files = %j", (files) => {
    expect(check({ files })).toEqual(['files must be exactly ["dist"]']);
  });

  describe("core runtime dependencies", () => {
    it.each([
      ["dependencies", { dependencies: { ms: "^2" } }],
      ["optionalDependencies", { optionalDependencies: { ms: "^2" } }],
      ["bundleDependencies", { bundleDependencies: ["ms"] }],
      ["bundledDependencies", { bundledDependencies: ["ms"] }],
      ["bundleDependencies", { bundleDependencies: true }],
    ] as const)("rejects %s", (field, overrides) => {
      expect(checkCore(overrides)).toEqual([`@egide-js/core must not have runtime dependencies (${field})`]);
    });

    it("accepts empty dependency fields", () => {
      expect(checkCore({ dependencies: {}, optionalDependencies: {}, bundleDependencies: [], bundledDependencies: false })).toEqual([]);
    });

    it("allows dependencies in other packages", () => {
      expect(check({ dependencies: { ms: "^2" }, optionalDependencies: { ms: "^2" } })).toEqual([]);
    });
  });

  describe("module format", () => {
    it.each([undefined, "commonjs"])("rejects type = %s", (type) => {
      expect(check({ type })).toEqual(['type must be "module"']);
    });

    it("rejects a main field pointing to a .cjs file", () => {
      expect(check({ main: "./dist/index.cjs" })).toEqual(['main must not point to a CommonJS file, got "./dist/index.cjs"']);
    });

    it("accepts a main field pointing to a .js file", () => {
      expect(check({ main: "./dist/index.js" })).toEqual([]);
    });
  });

  describe("exports", () => {
    it("rejects a missing exports field", () => {
      expect(check({ exports: undefined })).toEqual(["exports must declare at least one entry point"]);
    });

    it("rejects exports with only ./package.json", () => {
      expect(check({ exports: { "./package.json": "./package.json" } })).toEqual(["exports must declare at least one entry point"]);
    });

    it.each([
      ["a string", "./dist/index.js"],
      ["an array", ["./dist/index.js"]],
      ["top-level conditions", { types: "./dist/index.d.ts", default: "./dist/index.js" }],
      ["mixed subpaths and conditions", { ".": { types: "./a.d.ts", default: "./a.js" }, import: "./a.js" }],
    ])("rejects %s", (_label, exportsField) => {
      expect(check({ exports: exportsField })).toEqual([SUBPATH_MESSAGE]);
    });

    it("rejects an entry point without types", () => {
      expect(check({ exports: { ".": { default: "./dist/index.js" } } })).toEqual(['exports["."] must list the "types" condition first']);
    });

    it("rejects types listed after default", () => {
      expect(check({ exports: { ".": { default: "./dist/index.js", types: "./dist/index.d.ts" } } })).toEqual([
        'exports["."] must list the "types" condition first',
      ]);
    });

    it("rejects a string entry point", () => {
      expect(check({ exports: { ".": "./dist/index.js" } })).toEqual(['exports["."] must list the "types" condition first']);
    });

    it.each(["require", "module-sync"])("rejects the %s condition", (condition) => {
      expect(check({ exports: { ".": { types: "./dist/index.d.ts", [condition]: "./dist/index.js", default: "./dist/index.js" } } })).toEqual([
        `exports["."] must not use the "${condition}" condition`,
      ]);
    });

    it("rejects a forbidden condition nested under another one", () => {
      expect(check({ exports: { ".": { types: "./dist/index.d.ts", node: { require: "./dist/index.js" }, default: "./dist/index.js" } } })).toEqual([
        'exports["."] must not use the "require" condition',
      ]);
    });

    it("rejects a .cjs target, also nested", () => {
      expect(check({ exports: { ".": { types: "./dist/index.d.ts", node: { default: "./dist/index.cjs" }, default: "./dist/index.js" } } })).toEqual([
        'exports["."] must not point to a CommonJS file, got "./dist/index.cjs"',
      ]);
    });

    it("checks every subpath", () => {
      expect(check({ exports: { ".": { types: "./a.d.ts", default: "./a.js" }, "./b": { default: "./b.cjs" } } })).toEqual([
        'exports["./b"] must list the "types" condition first',
        'exports["./b"] must not point to a CommonJS file, got "./b.cjs"',
      ]);
    });
  });

  describe("publish metadata", () => {
    it.each([undefined, {}, { node: "" }, { node: 24 }])("rejects engines = %j", (engines) => {
      expect(check({ engines })).toEqual(["engines.node is required"]);
    });

    it.each([undefined, { access: "public" }, { provenance: "true" }, { provenance: false }])("rejects publishConfig = %j", (publishConfig) => {
      expect(check({ publishConfig })).toEqual(["publishConfig.provenance must be true"]);
    });
  });

  describe("package files", () => {
    it.each(["README.md", "LICENSE"])("rejects a package without %s", (name) => {
      expect(check({}, PACKAGE_FILES.filter((file) => file !== name))).toEqual([`${name} is missing from the package directory`]);
    });

    it("does not accept other spellings", () => {
      expect(check({}, ["readme.md", "LICENSE.txt"])).toEqual([
        "README.md is missing from the package directory",
        "LICENSE is missing from the package directory",
      ]);
    });
  });

  describe("repository", () => {
    it.each([undefined, "github:valencesama47/Egide", { url: REPOSITORY_URL, directory: DIRECTORY }, { type: "svn", url: REPOSITORY_URL, directory: DIRECTORY }])(
      "requires type git, rejects %j",
      (repository) => {
        expect(check({ repository })).toContain('repository.type must be "git"');
      },
    );

    it.each(["https://github.com/valencesama47/Egide", "git+https://github.com/valencesama47/egide.git", "git+https://github.com/someone/Egide.git"])(
      "requires the root repository url, rejects %s",
      (url) => {
        expect(check({ repository: { type: "git", url, directory: DIRECTORY } })).toEqual([
          `repository.url must be "${REPOSITORY_URL}" as in the root package.json, got "${url}"`,
        ]);
      },
    );

    it("rejects a missing url", () => {
      expect(check({ repository: { type: "git", directory: DIRECTORY } })).toEqual([
        `repository.url must be "${REPOSITORY_URL}" as in the root package.json, got undefined`,
      ]);
    });

    it.each([undefined, "packages/core", "./packages/express", "packages/express/"])("requires the package's own directory, rejects %s", (directory) => {
      expect(check({ repository: { type: "git", url: REPOSITORY_URL, directory } })).toEqual([
        `repository.directory must be "${DIRECTORY}", got ${JSON.stringify(directory)}`,
      ]);
    });

    it("compares against the url given for the root package", () => {
      const other = "git+https://github.com/other/Repo.git";
      expect(checkPackage({ manifest: manifest(), files: PACKAGE_FILES, directory: DIRECTORY }, other)).toEqual([
        `repository.url must be "${other}" as in the root package.json, got "${REPOSITORY_URL}"`,
        `homepage must start with "https://github.com/other/Repo", got "${WEB_URL}/tree/main/${DIRECTORY}#readme"`,
        `bugs.url must be "https://github.com/other/Repo/issues", got "${WEB_URL}/issues"`,
      ]);
    });
  });

  describe("homepage and bugs", () => {
    it.each([WEB_URL, `${WEB_URL}#readme`, `${WEB_URL}/tree/main/packages/core#readme`])("accepts the homepage %s", (homepage) => {
      expect(check({ homepage })).toEqual([]);
    });

    it.each([undefined, "", "https://github.com/valencesama47/Egide-fork", "https://example.com", "http://github.com/valencesama47/Egide", 42])(
      "rejects the homepage %j",
      (homepage) => {
        expect(check({ homepage })).toEqual([`homepage must start with "${WEB_URL}", got ${JSON.stringify(homepage)}`]);
      },
    );

    it.each([
      [undefined, undefined],
      [`${WEB_URL}/issues`, undefined],
      [{ url: `${WEB_URL}/issues/` }, `${WEB_URL}/issues/`],
      [{ url: "https://github.com/someone/Egide/issues" }, "https://github.com/someone/Egide/issues"],
      [{ email: "security@example.com" }, undefined],
    ])("rejects bugs = %j", (bugs, got) => {
      expect(check({ bugs })).toEqual([`bugs.url must be "${WEB_URL}/issues", got ${JSON.stringify(got)}`]);
    });
  });

  it("reports every problem at once", () => {
    expect(check({ type: "commonjs", files: [], scripts: { postinstall: "x" } }, [])).toHaveLength(5);
  });
});

describe("repositoryWebUrl", () => {
  it.each([
    ["git+https://github.com/valencesama47/Egide.git", WEB_URL],
    ["https://github.com/valencesama47/Egide.git", WEB_URL],
    ["https://github.com/valencesama47/Egide", WEB_URL],
  ])("maps %s to %s", (url, web) => {
    expect(repositoryWebUrl(url)).toBe(web);
  });
});

describe("rootRepositoryUrlOf", () => {
  it("returns repository.url", () => {
    expect(rootRepositoryUrlOf({ name: "root", repository: { type: "git", url: REPOSITORY_URL } })).toBe(REPOSITORY_URL);
  });

  it.each([undefined, "github:valencesama47/Egide", {}, { url: "" }, { url: 1 }])("returns undefined for repository = %j", (repository) => {
    expect(rootRepositoryUrlOf({ name: "root", repository })).toBeUndefined();
  });
});

describe("readPublishedPackages", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it("reads every directory under packages/ with its file list and skips private packages", () => {
    dir = mkdtempSync(join(tmpdir(), "check-package-"));
    const root = join(dir, "packages");
    mkdirSync(root);
    const write = (name: string, content: object): void => {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, "package.json"), JSON.stringify(content));
    };
    write("public", { name: "@egide-js/public" });
    writeFileSync(join(root, "public", "README.md"), "# public");
    write("internal", { name: "@egide-js/internal", private: true });
    writeFileSync(join(root, "README.md"), "not a package");

    expect(readPublishedPackages(dir)).toEqual([
      { dir: join(root, "public"), directory: "packages/public", manifest: { name: "@egide-js/public" }, files: ["README.md", "package.json"] },
    ]);
  });
});

describe("check-package CLI", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it("exits 1 when the root package.json has no repository.url", () => {
    dir = mkdtempSync(join(tmpdir(), "check-package-cli-"));
    mkdirSync(join(dir, "scripts"));
    mkdirSync(join(dir, "packages"));
    copyFileSync(new URL("../check-package.mjs", import.meta.url), join(dir, "scripts", "check-package.mjs"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "root", private: true }));

    const result = spawnSync(process.execPath, [join(dir, "scripts", "check-package.mjs")], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("package.json (root): repository.url is required");
  });

  it("runs when started through a symlinked directory", () => {
    dir = mkdtempSync(join(tmpdir(), "check-package-cli-"));
    const real = join(dir, "real");
    mkdirSync(join(real, "scripts"), { recursive: true });
    mkdirSync(join(real, "packages"));
    copyFileSync(new URL("../check-package.mjs", import.meta.url), join(real, "scripts", "check-package.mjs"));
    writeFileSync(join(real, "package.json"), JSON.stringify({ name: "root", private: true }));
    symlinkSync(real, join(dir, "link"), "dir");

    const result = spawnSync(process.execPath, [join(dir, "link", "scripts", "check-package.mjs")], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("package.json (root): repository.url is required");
  });
});
