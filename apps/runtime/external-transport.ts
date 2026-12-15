import {
  lookup,
} from "node:dns/promises";

import {
  BlockList,
  isIP,
} from "node:net";

import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
} from "node:http";

import {
  request as httpsRequest,
} from "node:https";

import {
  checkServerIdentity,
} from "node:tls";

export const EXTERNAL_REQUEST_LIMIT = 1_048_576;
export const EXTERNAL_RESPONSE_LIMIT = 1_048_576;

export class ExternalModelError extends Error {
  readonly code: string;

  constructor(code: string) {
    const safe = /^[A-Z][A-Z0-9_]{2,95}$/.test(code)
      ? code
      : "EXTERNAL_MODEL_FAILURE";

    super(safe);

    this.name = "ExternalModelError";
    this.code = safe;
  }
}

export function externalCheck(
  condition: unknown,
  code: string
): asserts condition {
  if (!condition) {
    throw new ExternalModelError(code);
  }
}

export function externalErrorCode(
  error: unknown
): string {
  return error instanceof ExternalModelError
    ? error.code
    : "EXTERNAL_MODEL_FAILURE";
}

const blockedV4 = new BlockList();

for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blockedV4.addSubnet(
    address,
    prefix,
    "ipv4"
  );
}

blockedV4.addAddress(
  "168.63.129.16",
  "ipv4"
);

const globalV6 = new BlockList();

globalV6.addSubnet("2000::", 3, "ipv6");

const blockedV6 = new BlockList();

for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  blockedV6.addSubnet(
    address,
    prefix,
    "ipv6"
  );
}

export function isPermittedPublicAddress(
  address: string
): boolean {
  if (
    typeof address !== "string" ||
    address.includes("%")
  ) {
    return false;
  }

  const family = isIP(address);

  if (family === 4) {
    return !blockedV4.check(
      address,
      "ipv4"
    );
  }

  if (family === 6) {
    return (
      globalV6.check(address, "ipv6") &&
      !blockedV6.check(address, "ipv6")
    );
  }

  return false;
}

function hostnameOf(url: URL): string {
  return url.hostname
    .replace(/^\[/, "")
    .replace(/\]$/, "");
}

export interface ExternalEndpoint {
  readonly url: string;

  readonly origin: string;

  readonly hostname: string;

  readonly loopback: boolean;
}

export function validateExternalEndpoint(
  raw: string,
  allowLoopback = false
): ExternalEndpoint {
  externalCheck(
    typeof raw === "string" &&
      raw.length >= 8 &&
      raw.length <= 512 &&
      raw === raw.trim() &&
      typeof allowLoopback === "boolean",

    "ENDPOINT_INVALID"
  );

  // 不允许凭据、查询串、片段、反斜杠、转义路径、
  // Unicode 同形主机名或非标准 IPv4 拼写。
  const match =
    /^(https?):\/\/([A-Za-z0-9.-]+|\[[A-Fa-f0-9:]+\])(?::([1-9]\d{0,4}))?(\/[A-Za-z0-9._~/-]*)?$/
      .exec(raw);

  externalCheck(match, "ENDPOINT_INVALID");

  let parsed: URL;

  try {
    parsed = new URL(raw);
  } catch {
    throw new ExternalModelError("ENDPOINT_INVALID");
  }

  externalCheck(
    !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash,

    "ENDPOINT_INVALID"
  );

  const originalHost = match[2]!.toLowerCase();

  externalCheck(
    originalHost === parsed.hostname.toLowerCase(),

    "ENDPOINT_HOST_ALIAS_REJECTED"
  );

  if (match[3]) {
    externalCheck(
      Number(match[3]) <= 65535,

      "ENDPOINT_PORT_INVALID"
    );
  }

  const rawPath = match[4] ?? "/";

  externalCheck(
    !rawPath.includes("//") &&
      !rawPath.split("/").some(
        (p) => p === "." || p === ".."
      ),

    "ENDPOINT_PATH_INVALID"
  );

  const host = hostnameOf(parsed);

  const loopback =
    host === "127.0.0.1" ||
    host === "localhost";

  if (loopback) {
    externalCheck(
      allowLoopback === true,

      "LOOPBACK_NOT_AUTHORIZED"
    );
  } else {
    externalCheck(
      parsed.protocol === "https:",

      "EXTERNAL_HTTPS_REQUIRED"
    );

    if (isIP(host)) {
      externalCheck(
        isPermittedPublicAddress(host),

        "ENDPOINT_ADDRESS_REJECTED"
      );
    } else {
      const labels = host.split(".");

      externalCheck(
        host.length <= 253 &&
          labels.length >= 2 &&
          labels.every(
            (label) =>
              /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
                .test(label)
          ) &&
          !/^(?:localhost|metadata)$/i.test(host) &&
          !/\.(?:localhost|local|internal|home|lan|invalid|test)$/i
            .test(host) &&
          !/^(?:metadata|metadata\.google\.internal)(?:\.|$)/i
            .test(host),

        "ENDPOINT_HOST_REJECTED"
      );
    }
  }

  const path = parsed.pathname.replace(/\/+$/, "");

  parsed.pathname = path.endsWith("/chat/completions")
    ? path
    : path + "/chat/completions";

  return Object.freeze({
    url: parsed.href,
    origin: parsed.origin,
    hostname: host,
    loopback,
  });
}

export interface ResolvedAddress {
  address: string;
  family: number;
}

export function selectExternalAddress(
  addresses: readonly ResolvedAddress[]
): ResolvedAddress {
  externalCheck(
    Array.isArray(addresses) &&
      addresses.length > 0 &&
      addresses.length <= 64,

    "ENDPOINT_DNS_INVALID"
  );

  for (const item of addresses) {
    externalCheck(
      item &&
        (item.family === 4 || item.family === 6) &&
        isIP(item.address) === item.family &&
        isPermittedPublicAddress(item.address),

      "ENDPOINT_DNS_ADDRESS_REJECTED"
    );
  }

  const selected =
    addresses.find((a) => a.family === 4) ??
    addresses[0]!;

  return Object.freeze({
    address: selected.address,
    family: selected.family,
  });
}

async function resolveDestination(
  target: ExternalEndpoint
): Promise<ResolvedAddress> {
  if (target.loopback) {
    return {
      address: "127.0.0.1",
      family: 4,
    };
  }

  const literal = isIP(target.hostname);

  if (literal) {
    return selectExternalAddress([{
      address: target.hostname,
      family: literal,
    }]);
  }

  let addresses: ResolvedAddress[];

  try {
    addresses = await lookup(
      target.hostname,

      {
        all: true,
        verbatim: true,
      }
    );
  } catch {
    throw new ExternalModelError(
      "ENDPOINT_DNS_FAILED"
    );
  }

  return selectExternalAddress(addresses);
}

function waitWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      reject(
        new ExternalModelError(
          "EXTERNAL_REQUEST_ABORTED"
        )
      );
    };

    if (signal.aborted) {
      abort();
      return;
    }

    signal.addEventListener(
      "abort",
      abort,
      { once: true }
    );

    promise.then(
      (result) => {
        signal.removeEventListener("abort", abort);
        resolve(result);
      },

      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      }
    );
  });
}

function validateResponseHeaders(
  response: IncomingMessage
): void {
  const status = response.statusCode ?? 0;

  if (status >= 300 && status < 400) {
    throw new ExternalModelError(
      "EXTERNAL_REDIRECT_REJECTED"
    );
  }

  if (status === 401 || status === 403) {
    throw new ExternalModelError(
      "EXTERNAL_AUTH_REJECTED"
    );
  }

  if (status === 429) {
    throw new ExternalModelError(
      "EXTERNAL_RATE_LIMITED"
    );
  }

  externalCheck(
    status === 200,

    "EXTERNAL_HTTP_ERROR"
  );

  const contentType =
    response.headers["content-type"] ?? "";

  externalCheck(
    /^application\/(?:json|[a-z0-9.+-]+\+json)(?:\s*;\s*charset\s*=\s*"?utf-8"?)?\s*$/i
      .test(contentType),

    "EXTERNAL_CONTENT_TYPE_INVALID"
  );

  const encoding =
    response.headers["content-encoding"];

  externalCheck(
    encoding === undefined ||
      encoding.toLowerCase() === "identity",

    "EXTERNAL_ENCODING_REJECTED"
  );

  const length = response.headers["content-length"];

  if (length !== undefined) {
    externalCheck(
      /^\d{1,12}$/.test(length) &&
        Number(length) <= EXTERNAL_RESPONSE_LIMIT,

      "EXTERNAL_RESPONSE_TOO_LARGE"
    );
  }
}

async function collectResponse(
  response: IncomingMessage,
  signal: AbortSignal
): Promise<Buffer> {
  try {
    validateResponseHeaders(response);

    let bytes = 0;

    const chunks: Buffer[] = [];

    for await (const chunk of response) {
      externalCheck(
        !signal.aborted,

        "EXTERNAL_REQUEST_ABORTED"
      );

      const value = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk);

      bytes += value.length;

      externalCheck(
        bytes <= EXTERNAL_RESPONSE_LIMIT,

        "EXTERNAL_RESPONSE_TOO_LARGE"
      );

      chunks.push(value);
    }

    externalCheck(
      response.complete &&
        bytes > 0,

      "EXTERNAL_RESPONSE_INCOMPLETE"
    );

    return Buffer.concat(chunks, bytes);
  } finally {
    response.destroy();
  }
}

function pinnedRequest(
  target: ExternalEndpoint,

  destination: ResolvedAddress,

  body: Buffer,

  key: string | undefined,

  signal: AbortSignal,

  onSend: () => void
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const url = new URL(target.url);

    const secure = url.protocol === "https:";

    const common = {
      hostname: destination.address,

      family: destination.family,

      port: url.port
        ? Number(url.port)
        : secure ? 443 : 80,

      path: url.pathname,

      method: "POST",

      agent: false as const,

      signal,

      maxHeaderSize: 16 * 1024,

      headers: {
        Host: url.host,

        Accept: "application/json",

        "Content-Type": "application/json; charset=utf-8",

        "Accept-Encoding": "identity",

        "Content-Length": String(body.length),

        Connection: "close",

        ...(key
          ? {
              Authorization: "Bearer " + key,
            }
          : {}),
      },
    };

    const receive = (response: IncomingMessage) => {
      collectResponse(response, signal)
        .then(resolve, reject);
    };

    let request: ClientRequest;

    try {
      externalCheck(
        !signal.aborted,

        "EXTERNAL_REQUEST_ABORTED"
      );

      if (secure) {
        request = httpsRequest(
          {
            ...common,

            servername: isIP(target.hostname)
              ? ""
              : target.hostname,

            minVersion: "TLSv1.2",

            rejectUnauthorized: true,

            checkServerIdentity: (_server, cert) =>
              checkServerIdentity(
                target.hostname,
                cert
              ),
          },

          receive
        );
      } else {
        externalCheck(
          target.loopback &&
            destination.address === "127.0.0.1",

          "EXTERNAL_HTTPS_REQUIRED"
        );

        request = httpRequest(common, receive);
      }
    } catch {
      reject(
        new ExternalModelError(
          "EXTERNAL_CONNECTION_FAILED"
        )
      );

      return;
    }

    request.once("error", () => {
      reject(
        new ExternalModelError(
          signal.aborted
            ? "EXTERNAL_REQUEST_ABORTED"
            : "EXTERNAL_CONNECTION_FAILED"
        )
      );
    });

    request.once("upgrade", (_response, socket) => {
      socket.destroy();

      reject(
        new ExternalModelError(
          "EXTERNAL_PROTOCOL_UPGRADE_REJECTED"
        )
      );
    });

    request.once("connect", (_response, socket) => {
      socket.destroy();

      reject(
        new ExternalModelError(
          "EXTERNAL_PROTOCOL_UPGRADE_REJECTED"
        )
      );
    });

    try {
      onSend();
      request.end(body);
    } catch {
      request.destroy();

      reject(
        new ExternalModelError(
          "EXTERNAL_REQUEST_FAILED"
        )
      );
    }
  });
}

/**
 * Node 原生 fetch 使用的 Dispatcher 接口子集。
 * 仅服务于一次已绑定的 POST 请求。
 */
interface DispatchInput {
  origin?: string | URL;
  path?: string;
  method?: string;

  body?:
    | AsyncIterable<Uint8Array>
    | Uint8Array
    | string
    | null;
}

interface DispatchHandler {
  onConnect(
    abort: (error?: Error) => void
  ): void;

  onHeaders(
    status: number,
    headers: Buffer[],
    resume: () => void,
    statusText: string
  ): boolean | void;

  onData(data: Buffer): boolean | void;

  onComplete(trailers: Buffer[]): void;

  onError(error: Error): void;
}

async function verifyDispatchBody(
  input: DispatchInput["body"],
  expected: Buffer
): Promise<void> {
  externalCheck(
    input !== undefined && input !== null,

    "FETCH_BODY_MISSING"
  );

  if (
    typeof input === "string" ||
    input instanceof Uint8Array
  ) {
    externalCheck(
      Buffer.from(input).equals(expected),

      "FETCH_BODY_CHANGED"
    );

    return;
  }

  let offset = 0;

  for await (const chunk of input) {
    const bytes = Buffer.from(chunk);

    externalCheck(
      offset + bytes.length <= expected.length &&
        expected.subarray(
          offset,
          offset + bytes.length
        ).equals(bytes),

      "FETCH_BODY_CHANGED"
    );

    offset += bytes.length;
  }

  externalCheck(
    offset === expected.length,

    "FETCH_BODY_CHANGED"
  );
}

export async function fetchExternalJsonBytes(
  endpoint: string,

  options: {
    allowLoopback: boolean;

    body: string;

    apiKey?: string;

    timeoutMs?: number;

    signal?: AbortSignal;

    onSend?: () => void;
  }
): Promise<Buffer> {
  const target = validateExternalEndpoint(
    endpoint,
    options.allowLoopback
  );

  const body = Buffer.from(options.body, "utf8");

  externalCheck(
    body.length > 0 &&
      body.length <= EXTERNAL_REQUEST_LIMIT &&
      body.toString("utf8") === options.body,

    "EXTERNAL_REQUEST_SIZE_OR_UTF8_INVALID"
  );

  externalCheck(
    options.apiKey === undefined ||
      (
        typeof options.apiKey === "string" &&
        /^[\x21-\x7e]{1,4096}$/.test(options.apiKey)
      ),

    "EXTERNAL_KEY_INVALID"
  );

  // Node HTTP 调试日志可能包含请求头。
  externalCheck(
    !/(?:^|[,\s])(?:http|https|tls|net|\*)(?:$|[,\s])/i
      .test(process.env.NODE_DEBUG ?? ""),

    "EXTERNAL_UNSAFE_DEBUG_ENVIRONMENT"
  );

  const timeoutMs = options.timeoutMs ?? 120_000;

  externalCheck(
    Number.isSafeInteger(timeoutMs) &&
      timeoutMs >= 100 &&
      timeoutMs <= 300_000,

    "EXTERNAL_TIMEOUT_INVALID"
  );

  const controller = new AbortController();

  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const signal = options.signal
    ? AbortSignal.any([
        options.signal,
        controller.signal,
      ])
    : controller.signal;

  let failure: ExternalModelError | undefined;
  let dispatched = false;

  try {
    externalCheck(
      !signal.aborted,

      "EXTERNAL_REQUEST_ABORTED"
    );

    const destination = await waitWithSignal(
      resolveDestination(target),
      signal
    );

    const url = new URL(target.url);

    const dispatcher = {
      dispatch(
        input: DispatchInput,
        handler: DispatchHandler
      ): boolean {
        externalCheck(
          !dispatched &&
            String(input.origin) === url.origin &&
            input.path === url.pathname &&
            input.method === "POST",

          "FETCH_DISPATCH_MISMATCH"
        );

        externalCheck(
          typeof handler.onConnect === "function" &&
            typeof handler.onHeaders === "function" &&
            typeof handler.onData === "function" &&
            typeof handler.onComplete === "function" &&
            typeof handler.onError === "function",

          "FETCH_DISPATCH_UNSUPPORTED"
        );

        dispatched = true;

        handler.onConnect(() => {
          controller.abort();
        });

        void (async () => {
          await verifyDispatchBody(
            input.body,
            body
          );

          externalCheck(
            !signal.aborted,

            "EXTERNAL_REQUEST_ABORTED"
          );

          const received = await pinnedRequest(
            target,

            destination,

            body,

            options.apiKey,

            signal,

            options.onSend ?? (() => {})
          );

          externalCheck(
            !signal.aborted,

            "EXTERNAL_REQUEST_ABORTED"
          );

          handler.onHeaders(
            200,

            [
              Buffer.from("content-type"),
              Buffer.from("application/json"),

              Buffer.from("content-length"),
              Buffer.from(String(received.length)),
            ],

            () => {},

            "OK"
          );

          handler.onData(received);
          handler.onComplete([]);
        })().catch((error: unknown) => {
          failure = error instanceof ExternalModelError
            ? error
            : new ExternalModelError(
                "EXTERNAL_TRANSPORT_FAILED"
              );

          try {
            handler.onError(failure);
          } catch {
            controller.abort();
          }
        });

        return true;
      },
    };

    const init: RequestInit & {
      dispatcher: typeof dispatcher;
    } = {
      method: "POST",

      redirect: "error",

      credentials: "omit",

      cache: "no-store",

      referrerPolicy: "no-referrer",

      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },

      signal,

      body: options.body,

      dispatcher,
    };

    const response = await fetch(
      target.url,
      init
    );

    externalCheck(
      dispatched &&
        response.status === 200 &&
        !response.redirected,

      "EXTERNAL_FETCH_RESPONSE_INVALID"
    );

    const result = Buffer.from(
      await response.arrayBuffer()
    );

    externalCheck(
      result.length > 0 &&
        result.length <= EXTERNAL_RESPONSE_LIMIT,

      "EXTERNAL_RESPONSE_TOO_LARGE"
    );

    return result;
  } catch (error) {
    if (timedOut) {
      throw new ExternalModelError(
        "EXTERNAL_TIMEOUT"
      );
    }

    if (options.signal?.aborted) {
      throw new ExternalModelError(
        "EXTERNAL_REQUEST_ABORTED"
      );
    }

    if (failure) throw failure;

    if (error instanceof ExternalModelError) {
      throw error;
    }

    throw new ExternalModelError(
      "EXTERNAL_TRANSPORT_FAILED"
    );
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
