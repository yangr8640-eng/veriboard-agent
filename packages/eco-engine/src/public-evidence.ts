import { homedir, userInfo } from "node:os";
import { basename, win32 } from "node:path";

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function localIdentities(): string[] {
  const names = new Set<string>();

  try {
    names.add(userInfo().username);
  } catch {
    // Some restricted environments have no account database.
  }

  for (const candidate of [
    process.env.USERNAME,
    process.env.USER,
    basename(homedir()),
  ]) {
    if (candidate) names.add(candidate);
  }

  return [...names]
    .map((s) => s.trim())
    .filter((s) => s.length >= 3)
    .sort((a, b) => b.length - a.length);
}

const identities = localIdentities().map(
  (name) => new RegExp(
    `(?<![\\p{L}\\p{N}_])${escapeRegex(name)}(?![\\p{L}\\p{N}_])`,
    "giu"
  )
);

const WINDOWS_ABSOLUTE = /(?:^|[^a-zA-Z0-9])[a-zA-Z]:[\\/]/;
const UNC_ABSOLUTE = /\\\\[^\\/\s]+[\\/]/;
const FILE_URI = /file:[\\/]+/i;

const POSIX_ABSOLUTE =
  /(?:^|[\s"'=(])\/(?:Users|home|root|tmp|var|private|opt|mnt|Volumes|usr|etc|srv|data|workspace|projects|run|media)(?:\/|$)/i;

/**
 * These exact fields carry canonical project-relative identities.
 *
 * Their complete directory hierarchy participates in rollback
 * verification and must survive every serialization pass unchanged.
 *
 * Do not replace this explicit allowlist with a suffix match.
 */
const CANONICAL_RELATIVE_PATH_FIELDS: ReadonlySet<string> =
  new Set<string>([
    "relativePath",
    "corruptedRelativePath",
  ]);

/**
 * Redacts local identities and absolute paths in ordinary text.
 *
 * Kept independent from field-specific path handling so that
 * assertPublicRelativePath cannot recursively invoke itself.
 */
function redactPrivateText(text: string): string {
  let value = text;

  if (
    WINDOWS_ABSOLUTE.test(value) ||
    UNC_ABSOLUTE.test(value) ||
    FILE_URI.test(value) ||
    POSIX_ABSOLUTE.test(value)
  ) {
    return "[LOCAL_PATH_REDACTED]";
  }

  for (const pattern of identities) {
    value = value.replace(pattern, "[LOCAL_USER]");
  }

  return value;
}

/**
 * A canonical evidence path must be a safe, non-empty,
 * forward-slash-separated project-relative file path.
 *
 * Reject unsafe paths instead of silently rewriting a hash-bearing
 * identity or collapsing two files with identical basenames.
 */
export function assertPublicRelativePath(value: string): void {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes(":") ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    value.split("/").some(
      (part) =>
        part === "" ||
        part === "." ||
        part === ".."
    ) ||
    redactPrivateText(value) !== value
  ) {
    throw new Error("UNSAFE_PUBLIC_RELATIVE_PATH");
  }
}

export function redactEvidenceText(
  text: string,
  key = ""
): string {
  if (CANONICAL_RELATIVE_PATH_FIELDS.has(key)) {
    assertPublicRelativePath(text);

    // The exact sequence of characters is part of the evidence.
    return text;
  }

  const isPathField =
    /(?:Path|Dir|Directory|FileName|Filename)$/i.test(key);

  const value = isPathField
    ? win32.basename(text.replaceAll("/", "\\"))
    : text;

  return redactPrivateText(value);
}

/**
 * JSON-compatible public copy.
 * The input object is never mutated.
 */
export function publicEvidence<T>(input: T): T {
  const encoded = JSON.stringify(input);

  if (encoded === undefined) {
    throw new Error("EVIDENCE_NOT_JSON_SERIALIZABLE");
  }

  return JSON.parse(
    encoded,
    (key: string, value: unknown): unknown => {
      if (typeof value === "string") {
        return redactEvidenceText(value, key);
      }

      if (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value)
      ) {
        const entries = Object.entries(value);

        const result: Record<string, unknown> =
          Object.create(null);

        for (const [name, entry] of entries) {
          const safeName = redactEvidenceText(name);

          if (Object.hasOwn(result, safeName)) {
            throw new Error(
              "EVIDENCE_REDACTION_KEY_COLLISION"
            );
          }

          result[safeName] = entry;
        }

        return result;
      }

      return value;
    }
  ) as T;
}

/**
 * Same invocation shape as JSON.stringify(value, null, 2)
 * for existing on-disk evidence writers.
 */
export function stringifyEvidence(
  input: unknown,
  _replacer: null = null,
  space: number = 2
): string {
  return JSON.stringify(publicEvidence(input), null, space);
}

/**
 * Safe inside <script type="application/json">.
 */
export function encodeInlineEvidence(input: unknown): string {
  return JSON.stringify(publicEvidence(input))
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}
