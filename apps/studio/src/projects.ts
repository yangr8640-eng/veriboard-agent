import {
  randomUUID,
} from "node:crypto";

import {
  lstatSync,

  readdirSync,
} from "node:fs";

import {
  basename,
  dirname,

  isAbsolute,
  join,
} from "node:path";

import {
  REPO_ROOT,
} from "../../runtime/path-policy.ts";

import {
  assertDisjoint,
  assertWritableLocation,

  checkedDirectory,
  checkedRegular,

  copyTree,

  resolveProject,

  samePath,
  scanTree,

  within,
} from "../../project-workspace/src/tree.ts";

import {
  check,
  StudioError,

  text,
  uuid,
} from "./guard.ts";

export interface RegisteredProject {
  projectId: string;

  name: string;

  manifestPath: string;
  directory: string;

  treeSha256: string;

  fileCount: number;
  totalBytes: number;

  sample: boolean;

  registeredAtIso: string;
}

export type ProjectSnapshotState =
  | "CONFIRMED"
  | "CHANGED"
  | "IDENTITY_CHANGED"
  | "UNAVAILABLE";

export interface ProjectSnapshotProbe {
  snapshotState: ProjectSnapshotState;

  currentTreeSha256: string | null;
}

interface InternalProject extends RegisteredProject {
  directoryDev: bigint;

  directoryIno: bigint;

  manifestDev: bigint;

  manifestIno: bigint;
}

const SAMPLE_DIRECTORIES = Object.freeze({
  B02: "vb-3c-mother-b02-1797101412533-v0",

  B03: "vb-3c-mother-b03-1797101692686-v0",
});

function publicProject(
  entry: InternalProject
): RegisteredProject {
  const {
    directoryDev: _directoryDev,

    directoryIno: _directoryIno,

    manifestDev: _manifestDev,

    manifestIno: _manifestIno,

    ...result
  } = entry;

  return structuredClone(result);
}

function rejectProjectAncestor(
  location: string
): void {
  let current = location;

  for (;;) {
    const stat = lstatSync(current, {
      throwIfNoEntry: false,
    });

    if (stat) {
      check(
        stat.isDirectory() &&
          !stat.isSymbolicLink(),

        "STUDIO_WORK_DIRECTORY_INVALID"
      );

      const parent = dirname(current);

      if (samePath(current, parent)) {
        break;
      }

      const names = readdirSync(current);

      check(
        !names.some(
          (name) => /\.eprj3$/i.test(name)
        ),

        "STUDIO_WORK_DIRECTORY_INSIDE_PROJECT"
      );
    }

    const parent = dirname(current);

    if (samePath(current, parent)) break;

    current = parent;
  }
}

export class ProjectRegistry {
  readonly workDir: string;

  readonly workspaces: string;

  readonly samples: string;

  #entries = new Map<string, InternalProject>();

  constructor(
    requested = join(
      REPO_ROOT,
      ".cache",
      "studio"
    )
  ) {
    const root = assertWritableLocation(
      requested
    );

    rejectProjectAncestor(root);

    this.workDir = checkedDirectory(
      root,
      true
    );

    this.workspaces = checkedDirectory(
      join(this.workDir, "workspaces"),

      true
    );

    this.samples = checkedDirectory(
      join(this.workDir, "samples"),

      true
    );

    assertDisjoint(
      this.workspaces,
      this.samples
    );
  }

  hasRegistrationSlot(): boolean {
    return this.#entries.size < 128;
  }

  list(): RegisteredProject[] {
    return [...this.#entries.values()]
      .map(publicProject);
  }

  register(
    raw: unknown,

    sample = false
  ): RegisteredProject {
    const input = text(raw, 4096);

    check(
      isAbsolute(input) &&
        !input.split(/[\\/]+/).includes("..") &&
        !/^[\\/]{2}/.test(input),

      "STUDIO_ABSOLUTE_PROJECT_PATH_REQUIRED"
    );

    try {
      const project = resolveProject(input);

      const directory = project.directory;

      if (within(this.workDir, directory)) {
        check(
          (
            within(this.samples, directory) &&
            !samePath(this.samples, directory)
          ) ||
          (
            within(this.workspaces, directory) &&
            !samePath(this.workspaces, directory) &&
            basename(directory).toLowerCase() === "project" &&
            basename(
              dirname(directory)
            ).toLowerCase() === "result"
          ),

          "STUDIO_INTERNAL_DIRECTORY_NOT_REGISTERABLE"
        );
      }

      check(
        !within(directory, this.workDir) &&
          !within(directory, this.workspaces) &&
          !within(directory, this.samples),

        "STUDIO_PROJECT_OUTPUT_OVERLAP"
      );

      // 授权账本不能落入用户工程。
      assertDisjoint(
        directory,

        join(
          REPO_ROOT,
          ".cache",
          "p0-3",
          "spent-approvals-v1"
        )
      );

      const existing = [
        ...this.#entries.values(),
      ].find(
        (entry) =>
          samePath(
            entry.manifestPath,
            project.manifestPath
          )
      );

      if (existing) {
        return this.current(existing.projectId);
      }

      check(
        this.hasRegistrationSlot(),

        "STUDIO_PROJECT_LIMIT",

        409
      );

      const tree = scanTree(directory);

      const manifests = tree.entries.filter(
        (entry) =>
          entry.kind === "file" &&
          /\.eprj3$/i.test(entry.path)
      );

      const manifest = manifests[0];

      check(
        manifests.length === 1 &&
          manifest?.kind === "file" &&
          manifest.path === project.manifestName &&
          manifest.bytes > 0,

        "STUDIO_PROJECT_MANIFEST_INVALID"
      );

      const stat = lstatSync(directory, {
        bigint: true,
      });

      check(
        stat.isDirectory() &&
          !stat.isSymbolicLink(),

        "STUDIO_PROJECT_IDENTITY_INVALID"
      );

      const manifestPath = checkedRegular(
        project.manifestPath
      );

      const manifestStat = lstatSync(
        manifestPath,
        {
          bigint: true,
        }
      );

      check(
        manifestStat.isFile() &&
          !manifestStat.isSymbolicLink(),

        "STUDIO_PROJECT_MANIFEST_INVALID"
      );

      const entry: InternalProject = {
        projectId: randomUUID(),

        name: basename(
          project.manifestName
        ).replace(/\.eprj3$/i, ""),

        manifestPath: project.manifestPath,

        directory,

        treeSha256: tree.treeSha256,

        fileCount: tree.fileCount,

        totalBytes: tree.totalBytes,

        sample,

        registeredAtIso:
          new Date().toISOString(),

        directoryDev: stat.dev,

        directoryIno: stat.ino,

        manifestDev: manifestStat.dev,

        manifestIno: manifestStat.ino,
      };

      this.#entries.set(
        entry.projectId,

        entry
      );

      return publicProject(entry);
    } catch (error) {
      if (error instanceof StudioError) {
        throw error;
      }

      throw new StudioError(
        400,

        "STUDIO_PROJECT_REGISTRATION_REJECTED"
      );
    }
  }

  current(
    projectId: string,

    expectedTree?: string
  ): RegisteredProject {
    const id = uuid(projectId);

    const entry = this.#entries.get(id);

    check(
      entry,

      "STUDIO_PROJECT_NOT_REGISTERED",

      404
    );

    try {
      const project = resolveProject(
        entry.manifestPath
      );

      const directory = checkedDirectory(
        project.directory
      );

      const stat = lstatSync(directory, {
        bigint: true,
      });

      const manifestPath = checkedRegular(
        project.manifestPath
      );

      const manifestStat = lstatSync(
        manifestPath,
        {
          bigint: true,
        }
      );

      check(
        samePath(directory, entry.directory) &&
          samePath(
            manifestPath,
            entry.manifestPath
          ) &&
          stat.dev === entry.directoryDev &&
          stat.ino === entry.directoryIno &&
          manifestStat.dev === entry.manifestDev &&
          manifestStat.ino === entry.manifestIno,

        "STUDIO_PROJECT_IDENTITY_CHANGED",

        409
      );

      const tree = scanTree(directory);

      if (expectedTree !== undefined) {
        check(
          tree.treeSha256 === expectedTree,

          "STUDIO_PROJECT_CHANGED",

          409
        );
      }

      entry.treeSha256 = tree.treeSha256;

      entry.fileCount = tree.fileCount;

      entry.totalBytes = tree.totalBytes;

      return publicProject(entry);
    } catch (error) {
      if (error instanceof StudioError) {
        throw error;
      }

      throw new StudioError(
        409,

        "STUDIO_PROJECT_UNAVAILABLE"
      );
    }
  }

  probe(
    projectId: string,

    expectedTree: string
  ): ProjectSnapshotProbe {
    let id: string;

    try {
      id = uuid(projectId);
    } catch {
      return {
        snapshotState: "UNAVAILABLE",

        currentTreeSha256: null,
      };
    }

    const entry = this.#entries.get(id);

    if (!entry) {
      return {
        snapshotState: "UNAVAILABLE",

        currentTreeSha256: null,
      };
    }

    try {
      const project = resolveProject(
        entry.manifestPath
      );

      const directory = checkedDirectory(
        project.directory
      );

      const manifestPath = checkedRegular(
        project.manifestPath
      );

      const directoryStat = lstatSync(
        directory,
        {
          bigint: true,
        }
      );

      const manifestStat = lstatSync(
        manifestPath,
        {
          bigint: true,
        }
      );

      check(
        directoryStat.isDirectory() &&
          !directoryStat.isSymbolicLink() &&
          manifestStat.isFile() &&
          !manifestStat.isSymbolicLink(),

        "STUDIO_PROJECT_IDENTITY_INVALID"
      );

      if (
        !samePath(directory, entry.directory) ||
        !samePath(
          manifestPath,
          entry.manifestPath
        ) ||
        directoryStat.dev !== entry.directoryDev ||
        directoryStat.ino !== entry.directoryIno ||
        manifestStat.dev !== entry.manifestDev ||
        manifestStat.ino !== entry.manifestIno
      ) {
        return {
          snapshotState: "IDENTITY_CHANGED",

          currentTreeSha256: null,
        };
      }

      const tree = scanTree(directory);

      if (tree.treeSha256 !== expectedTree) {
        return {
          snapshotState: "CHANGED",

          currentTreeSha256:
            tree.treeSha256,
        };
      }

      return {
        snapshotState: "CONFIRMED",

        currentTreeSha256:
          tree.treeSha256,
      };
    } catch {
      return {
        snapshotState: "UNAVAILABLE",

        currentTreeSha256: null,
      };
    }
  }

  unregister(projectId: string): void {
    check(
      this.#entries.delete(
        uuid(projectId)
      ),

      "STUDIO_PROJECT_NOT_REGISTERED",

      404
    );

    // 只移除内存登记。
    // 禁止删除源工程、示例工程或结果副本。
  }

  allocateOutput(
    source?: RegisteredProject
  ): string {
    const root = checkedDirectory(
      this.workspaces
    );

    const output = assertWritableLocation(
      join(root, "job-" + randomUUID())
    );

    if (source) {
      assertDisjoint(
        source.directory,
        output
      );
    }

    check(
      within(root, output) &&
        !samePath(root, output) &&
        !lstatSync(output, {
          throwIfNoEntry: false,
        }),

      "STUDIO_OUTPUT_ALLOCATION_FAILED"
    );

    // 仅分配路径，不创建目录。
    // 外部 create 预览保持零工作区写入。
    return output;
  }

  cloneSample(
    sample: unknown
  ): RegisteredProject {
    check(
      sample === "B02" ||
        sample === "B03",

      "STUDIO_SAMPLE_UNKNOWN"
    );

    check(
      this.hasRegistrationSlot(),

      "STUDIO_PROJECT_LIMIT",

      409
    );

    const source = resolveProject(
      join(
        REPO_ROOT,

        "fixtures",
        "mothers-3c",
        "v1",

        SAMPLE_DIRECTORIES[sample]
      )
    );

    const before = scanTree(source.directory);

    const output = assertWritableLocation(
      join(
        checkedDirectory(this.samples),

        sample.toLowerCase() + "-" + randomUUID()
      )
    );

    assertDisjoint(source.directory, output);

    const copied = copyTree(
      source.directory,

      output
    );

    check(
      copied.treeSha256 === before.treeSha256 &&
        scanTree(output).treeSha256 ===
          before.treeSha256 &&
        scanTree(source.directory).treeSha256 ===
          before.treeSha256,

      "STUDIO_SAMPLE_COPY_MISMATCH",

      500
    );

    return this.register(
      join(output, source.manifestName),

      true
    );
  }
}
