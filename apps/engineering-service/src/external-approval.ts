import {
  lstatSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  REPO_ROOT,
} from "../../runtime/path-policy.ts";

import {
  externalDigest,
  externalSha256,

  ExternalModelError,

  type ExternalBatchPreview,
} from "../../runtime/external.ts";

import {
  assertDisjoint,
  assertWritableLocation,

  checkedDirectory,
  checkedRegular,

  writePrivate,
} from "../../project-workspace/src/tree.ts";

const MAX_ORDINAL = 128;
const VALID_MINUTES = 10;

export interface ProductExternalPreview
  extends ExternalBatchPreview {
  requestSetSha256: string;

  scopeSha256: string;

  approvalExpiresAtIso: string;

  approvalOrdinal: number;

  approvalMinute: number;
}

function fail(code: string): never {
  throw new ExternalModelError(code);
}

function minuteNow(): number {
  return Math.floor(Date.now() / 60_000);
}

function ticket(
  scope: string,

  minute: number,

  ordinal: number
): string {
  return externalSha256(
    [
      "veriboard-external-consent-v1",
      scope,
      String(minute),
      String(ordinal),
    ].join(":")
  );
}

function approvalRoot(
  sourceDirectory?: string
): string {
  const root = assertWritableLocation(
    join(
      REPO_ROOT,
      ".cache",
      "p0-3",
      "spent-approvals-v1"
    )
  );

  if (sourceDirectory) {
    assertDisjoint(
      checkedDirectory(sourceDirectory),
      root
    );
  }

  return root;
}

function marker(
  root: string,
  digest: string
): string {
  if (!/^[a-f0-9]{64}$/.test(digest)) {
    fail("EXTERNAL_APPROVAL_INVALID");
  }

  return assertWritableLocation(
    join(root, digest + ".used")
  );
}

function consumed(
  root: string,
  digest: string
): boolean {
  const file = marker(root, digest);

  const stat = lstatSync(file, {
    throwIfNoEntry: false,
  });

  if (!stat) return false;

  checkedRegular(file);

  return true;
}

export function approvalScope(
  preview: ExternalBatchPreview,

  context: Record<string, unknown>
): string {
  return externalDigest({
    schema: "engineering-external-scope-v1",

    requestSetSha256: preview.approvalSha256,

    bindingSha256: preview.bindingSha256,

    context,
  });
}

export function previewApproval(
  preview: ExternalBatchPreview,

  scopeSha256: string,

  sourceDirectory?: string
): ProductExternalPreview {
  const root = approvalRoot(sourceDirectory);

  const minute = minuteNow();

  for (let i = 0; i < MAX_ORDINAL; i++) {
    const approvalSha256 = ticket(
      scopeSha256,
      minute,
      i
    );

    if (consumed(root, approvalSha256)) {
      continue;
    }

    return Object.freeze({
      ...preview,

      requestSetSha256: preview.approvalSha256,

      scopeSha256,

      approvalSha256,

      approvalMinute: minute,

      approvalOrdinal: i,

      approvalExpiresAtIso: new Date(
        (minute + VALID_MINUTES) * 60_000
      ).toISOString(),
    });
  }

  return fail("EXTERNAL_APPROVAL_RATE_LIMIT");
}

export function verifyApproval(
  approval: string,

  scopeSha256: string,

  sourceDirectory?: string
): void {
  if (
    typeof approval !== "string" ||
    !/^[a-f0-9]{64}$/.test(approval)
  ) {
    fail("EXTERNAL_APPROVAL_INVALID");
  }

  const root = approvalRoot(sourceDirectory);

  if (consumed(root, approval)) {
    fail("EXTERNAL_APPROVAL_ALREADY_USED");
  }

  const now = minuteNow();

  for (let age = 0; age < VALID_MINUTES; age++) {
    for (let i = 0; i < MAX_ORDINAL; i++) {
      if (
        ticket(
          scopeSha256,
          now - age,
          i
        ) === approval
      ) {
        return;
      }
    }
  }

  fail("EXTERNAL_APPROVAL_MISMATCH_OR_EXPIRED");
}

export function consumeApproval(
  approval: string,

  scopeSha256: string,

  sourceDirectory?: string
): void {
  verifyApproval(
    approval,
    scopeSha256,
    sourceDirectory
  );

  const root = checkedDirectory(
    approvalRoot(sourceDirectory),
    true
  );

  if (sourceDirectory) {
    assertDisjoint(
      checkedDirectory(sourceDirectory),
      root
    );
  }

  try {
    writePrivate(
      marker(root, approval),

      JSON.stringify({
        schemaVersion: "spent-approval-v1",

        approvalSha256: approval,

        consumedAtIso: new Date().toISOString(),
      }) + "\n"
    );
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "EEXIST"
    ) {
      fail("EXTERNAL_APPROVAL_ALREADY_USED");
    }

    fail("EXTERNAL_APPROVAL_LEDGER_FAILED");
  }
}
