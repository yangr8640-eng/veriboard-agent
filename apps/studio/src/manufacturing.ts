import {
  randomUUID,
} from "node:crypto";

import {
  lstatSync,
} from "node:fs";

import {
  isAbsolute,
} from "node:path";

import {
  assertDisjoint,

  checkedDirectory,

  samePath,

  sha256,
} from "../../project-workspace/src/tree.ts";

import {
  readManufacturingDirectory,

  type SmtEngineeringResult,
} from "../../engineering-service/src/index.ts";

import {
  check,

  text,

  uuid,

  StudioError,
} from "./guard.ts";

interface ManufacturingPin {
  manufacturingId: string;

  directory: string;

  dev: bigint;

  ino: bigint;

  bomSha256: string;

  cplSha256: string;

  gerberSha256: string | null;
}

function capture(
  directory: string
) {
  const checked = checkedDirectory(
    directory
  );

  const before = lstatSync(
    checked,

    { bigint: true }
  );

  const data =
    readManufacturingDirectory(checked);

  const after = lstatSync(
    checkedDirectory(checked),

    { bigint: true }
  );

  check(
    before.isDirectory() &&
      !before.isSymbolicLink() &&
      before.ino !== 0n &&

      after.isDirectory() &&
      after.dev === before.dev &&
      after.ino === before.ino,

    "STUDIO_MANUFACTURING_IDENTITY_CHANGED",

    409
  );

  return {
    directory: checked,

    dev: before.dev,

    ino: before.ino,

    bomSha256: sha256(data.bom),

    cplSha256: sha256(data.cpl),

    gerberSha256:
      data.gerber
        ? sha256(data.gerber)
        : null,
  };
}

function publicPin(
  pin: ManufacturingPin
) {
  return {
    manufacturingId:
      pin.manufacturingId,

    bomSha256:
      pin.bomSha256,

    cplSha256:
      pin.cplSha256,

    gerberSha256:
      pin.gerberSha256,
  };
}

export class ManufacturingRegistry {
  readonly #entries =
    new Map<string, ManufacturingPin>();

  readonly #workDir: string;

  constructor(workDir: string) {
    this.#workDir =
      checkedDirectory(workDir);
  }

  register(raw: unknown) {
    const value = text(
      raw,

      4096
    );

    check(
      isAbsolute(value) &&
        !/^[\\/]{2}/.test(value) &&
        !value.split(/[\\/]+/).includes(".."),

      "STUDIO_MANUFACTURING_ABSOLUTE_PATH_REQUIRED"
    );

    try {
      const current = capture(value);

      assertDisjoint(
        current.directory,

        this.#workDir
      );

      for (const entry of this.#entries.values()) {
        if (
          samePath(
            entry.directory,

            current.directory
          )
        ) {
          this.#entries.delete(
            entry.manufacturingId
          );
        }
      }

      check(
        this.#entries.size < 64,

        "STUDIO_MANUFACTURING_LIMIT",

        409
      );

      const pin = Object.freeze({
        ...current,

        manufacturingId: randomUUID(),
      });

      this.#entries.set(
        pin.manufacturingId,

        pin
      );

      return publicPin(pin);
    } catch (error) {
      if (error instanceof StudioError) {
        throw error;
      }

      throw new StudioError(
        400,

        "STUDIO_MANUFACTURING_REGISTRATION_REJECTED"
      );
    }
  }

  current(id: unknown) {
    const key = uuid(id);

    const expected = this.#entries.get(key);

    check(
      expected,

      "STUDIO_MANUFACTURING_NOT_REGISTERED",

      404
    );

    try {
      const actual = capture(
        expected.directory
      );

      check(
        samePath(
          expected.directory,

          actual.directory
        ) &&

        actual.dev === expected.dev &&
        actual.ino === expected.ino &&

        actual.bomSha256 === expected.bomSha256 &&
        actual.cplSha256 === expected.cplSha256 &&
        actual.gerberSha256 === expected.gerberSha256,

        "STUDIO_MANUFACTURING_CHANGED",

        409
      );

      return expected;
    } catch {
      this.#entries.delete(key);

      throw new StudioError(
        409,

        "STUDIO_MANUFACTURING_CHANGED"
      );
    }
  }

  verifyResult(
    id: string,

    result: SmtEngineeringResult
  ): void {
    const pin = this.current(id);

    if (!result.report) return;

    const hashes = result.report.hashes;

    check(
      hashes.bomSha256 === pin.bomSha256 &&
        hashes.cplSha256 === pin.cplSha256 &&
        hashes.gerberSha256 === pin.gerberSha256,

      "STUDIO_MANUFACTURING_RESULT_CONFLICT",

      409
    );
  }

  clear(): void {
    this.#entries.clear();
  }
}
