import assert from "node:assert/strict";

import { test } from "node:test";

import {
  randomBytes,
  X509Certificate,
} from "node:crypto";

import {
  getCACertificates,
  setDefaultCACertificates,
} from "node:tls";

import {
  externalSha256,

  isPermittedPublicAddress,

  selectExternalAddress,

  validateExternalEndpoint,

  parseStrictExternalJson,
} from "../../apps/runtime/external.ts";

import {
  mockServer,
  mockCompletion,

  gatewayFor,
  connection,

  sendJson,

  localCertificate,
} from "./helpers.ts";

test("A10 公网 HTTPS、内网、元数据和混合 DNS", () => {
  const blocked = [
    "127.0.0.1",
    "127.0.0.2",
    "0.0.0.0",
    "10.0.0.1",
    "100.100.100.200",
    "169.254.169.254",
    "168.63.129.16",
    "172.16.1.1",
    "192.168.1.1",
    "198.18.0.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",

    "::",
    "::1",
    "fe80::1",
    "fd00::1",
    "fc00::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "64:ff9b::a00:1",
    "2001:db8::1",
    "2002:7f00:1::1",
  ];

  for (const address of blocked) {
    assert.equal(
      isPermittedPublicAddress(address),

      false,

      address
    );
  }

  assert.equal(
    isPermittedPublicAddress("1.1.1.1"),

    true
  );

  assert.equal(
    isPermittedPublicAddress(
      "2606:4700:4700::1111"
    ),

    true
  );

  assert.throws(
    () => selectExternalAddress([
      { address: "1.1.1.1", family: 4 },

      { address: "10.0.0.1", family: 4 },
    ]),

    /DNS_ADDRESS_REJECTED/
  );

  assert.throws(
    () => selectExternalAddress([
      {
        address: "2606:4700:4700::1111",

        family: 6,
      },

      {
        address: "fd00::1",

        family: 6,
      },
    ]),

    /DNS_ADDRESS_REJECTED/
  );

  for (const endpoint of [
    "http://example.com/v1",

    "https://10.0.0.1/v1",

    "https://169.254.169.254/v1",

    "https://metadata.google.internal/v1",

    "https://[fd00::1]/v1",

    "file:///tmp/model",

    "https://user:password@example.com/v1",

    "https://example.com/v1?key=hidden",

    "https://example.com/v1#hidden",

    "https://example.com/../v1",

    "https://example.com/%2e%2e/v1",
  ]) {
    assert.throws(
      () => validateExternalEndpoint(endpoint)
    );
  }
});

test("A11 显式回环及非规范拼写拒绝", () => {
  for (const endpoint of [
    "http://127.0.0.1:11434/v1",

    "http://localhost:8000/v1",
  ]) {
    assert.throws(
      () => validateExternalEndpoint(endpoint),

      /LOOPBACK_NOT_AUTHORIZED/
    );

    const valid = validateExternalEndpoint(
      endpoint,
      true
    );

    assert.equal(valid.loopback, true);

    assert(
      valid.url.endsWith("/v1/chat/completions")
    );
  }

  for (const endpoint of [
    "http://127.1/v1",
    "http://2130706433/v1",
    "http://0177.0.0.1/v1",
    "http://0x7f000001/v1",
    "http://127.0.0.2/v1",
    "http://[::1]/v1",
    "http://localhost.example.com/v1",
    "http://localhost./v1",
  ]) {
    assert.throws(
      () => validateExternalEndpoint(
        endpoint,
        true
      )
    );
  }
});

test("A12 真实 TLS 自签拒绝、可信连接、SAN 错配拒绝", async () => {
  const certificate = localCertificate();

  const x509 = new X509Certificate(
    certificate.cert
  );

  assert.equal(
    x509.checkHost("localhost"),

    "localhost"
  );

  assert.equal(
    x509.checkIP("127.0.0.1"),

    undefined
  );

  assert(
    x509.verify(x509.publicKey)
  );

  const mock = await mockServer(
    (_req, res) => {
      sendJson(
        res,

        mockCompletion({ ok: true })
      );
    },

    certificate
  );

  const original = getCACertificates("default");

  try {
    const untrusted = gatewayFor(
      mock.localhost
    );

    await assert.rejects(
      connection(untrusted).call(),

      /EXTERNAL_CONNECTION_FAILED|EXTERNAL_TRANSPORT_FAILED/
    );

    assert.equal(mock.requests.length, 0);

    untrusted.clear();

    // 仅修改当前隔离测试进程的受信根。
    setDefaultCACertificates([
      ...original,

      certificate.cert,
    ]);

    const trusted = gatewayFor(
      mock.localhost
    );

    const success = await connection(
      trusted
    ).call();

    assert.equal(
      success.identity.reportedModel,

      "mock-A"
    );

    assert.equal(mock.requests.length, 1);

    trusted.clear();

    const mismatch = gatewayFor(
      mock.endpoint
    );

    await assert.rejects(
      connection(mismatch).call(),

      /EXTERNAL_CONNECTION_FAILED|EXTERNAL_TRANSPORT_FAILED/
    );

    assert.equal(mock.requests.length, 1);

    mismatch.clear();
  } finally {
    setDefaultCACertificates(original);

    await mock.dispose();
  }
});

test("A13 301 302 307 308 禁止跟随", async () => {
  const destination = await mockServer(
    (_req, res) => {
      sendJson(
        res,

        mockCompletion({ ok: true })
      );
    }
  );

  let status = 301;

  const redirect = await mockServer(
    (_req, res) => {
      res.writeHead(
        status,

        {
          Location:
            destination.endpoint +
            "/chat/completions",
        }
      );

      res.end();
    }
  );

  const key = randomBytes(24).toString("hex");

  const gateway = gatewayFor(
    redirect.endpoint,

    key
  );

  try {
    for (const code of [
      301,
      302,
      307,
      308,
    ]) {
      status = code;

      await assert.rejects(
        connection(gateway).call(),

        /EXTERNAL_REDIRECT_REJECTED/
      );
    }

    assert.equal(redirect.requests.length, 4);

    assert.equal(destination.requests.length, 0);

    assert(
      redirect.requests.every(
        (r) => r.authorizationPresent
      )
    );
  } finally {
    gateway.clear();

    await redirect.dispose();

    await destination.dispose();
  }
});

test("A14 响应限制、UTF-8、重复键、工具调用与流式响应拒绝", async () => {
  let scenario = "";

  const mock = await mockServer(
    (_req, res) => {
      if (scenario === "timeout") {
        return;
      }

      if (scenario === "stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
        });

        res.end("data: {}\n\n");
        return;
      }

      if (scenario === "compressed") {
        res.writeHead(200, {
          "Content-Type": "application/json",

          "Content-Encoding": "gzip",
        });

        res.end("x");
        return;
      }

      res.writeHead(200, {
        "Content-Type":
          "application/json; charset=utf-8",
      });

      if (scenario === "large") {
        res.write(Buffer.alloc(700_000));

        res.end(Buffer.alloc(400_000));

        return;
      }

      if (scenario === "utf8") {
        res.end(Buffer.from([
          0xc3,
          0x28,
        ]));

        return;
      }

      if (scenario === "duplicate") {
        res.end(
          '{"model":"a","model":"b","choices":[]}'
        );

        return;
      }

      if (scenario === "prototype") {
        res.end(
          '{"__proto__":{},"choices":[]}'
        );

        return;
      }

      const reply: any = mockCompletion(
        { ok: true }
      );

      if (scenario === "tools") {
        reply.choices[0].message.tool_calls = [{
          type: "function",
        }];
      }

      if (scenario === "delta") {
        reply.choices[0].delta = {
          content: "x",
        };
      }

      if (scenario === "truncated") {
        reply.choices[0].finish_reason = "length";
      }

      res.end(JSON.stringify(reply));
    }
  );

  const gateway = gatewayFor(mock.endpoint);

  try {
    for (const [name, expected] of [
      ["large", /RESPONSE_TOO_LARGE/],

      ["utf8", /UTF8_INVALID/],

      ["duplicate", /JSON_KEY_REJECTED/],

      ["prototype", /JSON_KEY_REJECTED/],

      ["stream", /CONTENT_TYPE_INVALID/],

      ["compressed", /ENCODING_REJECTED/],

      ["tools", /MESSAGE_INVALID/],

      ["delta", /COMPLETION_INCOMPLETE/],

      ["truncated", /COMPLETION_INCOMPLETE/],
    ] as const) {
      scenario = name;

      await assert.rejects(
        connection(gateway).call(),

        expected
      );
    }

    scenario = "timeout";

    const short = gatewayFor(
      mock.endpoint,

      undefined,

      200
    );

    await assert.rejects(
      connection(short).call(),

      /EXTERNAL_TIMEOUT/
    );

    short.clear();

    assert.throws(
      () => parseStrictExternalJson(
        '{"a":1,"\\u0061":2}'
      ),

      /JSON_KEY_REJECTED/
    );

    assert.throws(
      () => parseStrictExternalJson(
        '{"n":1e400}'
      ),

      /NUMBER_INVALID/
    );

    assert.throws(
      () => parseStrictExternalJson(
        "[".repeat(41) +
        "0" +
        "]".repeat(41)
      ),

      /TOO_DEEP/
    );
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("A15 预览零网络及隐私路径拦截", async () => {
  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion({ ok: true })
    )
  );

  const gateway = gatewayFor(mock.endpoint);

  try {
    const task = gateway.prepareConnectionTest(
      "A"
    );

    assert.equal(mock.requests.length, 0);

    assert.equal(
      task.preview.maxRequests,

      1
    );

    const privatePath =
      "C:" + "/" + "Users" + "/" +
      "private-test" + "/board.eprj3";

    assert.throws(
      () => gateway.prepare(
        "a".repeat(64),

        [{
          slot: "A",

          purpose: "board-plan",

          attempt: 1,

          prompt: privatePath,
        }]
      ),

      /PRIVACY_REJECTED/
    );

    assert.equal(mock.requests.length, 0);
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("A16 外发字节、正文哈希及真实模型身份", async () => {
  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion(
        { ok: true },

        "reported-A"
      )
    )
  );

  const gateway = gatewayFor(mock.endpoint);

  try {
    const task = connection(gateway);

    const preview = task.preview.requests[0]!;

    const reply = await task.call();

    const sent = mock.requests[0]!;

    assert.equal(
      sent.url,

      "/v1/chat/completions"
    );

    assert.equal(
      sent.body.length,

      preview.bodyBytes
    );

    assert.equal(
      externalSha256(sent.body),

      preview.bodySha256
    );

    assert.equal(
      sent.body.toString("utf8"),

      preview.bodyUtf8
    );

    assert.equal(
      reply.identity.requestedModel,

      "requested-A"
    );

    assert.equal(
      reply.identity.reportedModel,

      "reported-A"
    );

    assert.equal(
      reply.identity.identitySource,

      "provider_response"
    );

    assert.equal(
      task.execution.receipts[0]!.status,

      "RECEIVED"
    );
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("A17 摘要错误、重复批准、重复调用与配置撤销", async () => {
  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion({ ok: true })
    )
  );

  const gateway = gatewayFor(mock.endpoint);

  try {
    const task = gateway.prepareConnectionTest("A");

    assert.throws(
      () => task.authorize("0".repeat(64)),

      /APPROVAL_MISMATCH/
    );

    assert.equal(mock.requests.length, 0);

    const run = task.authorize(
      task.preview.approvalSha256
    );

    assert.throws(
      () => task.authorize(
        task.preview.approvalSha256
      ),

      /ALREADY_USED/
    );

    await run.call(0);

    await assert.rejects(
      run.call(0),

      /NOT_AUTHORIZED/
    );

    const stale = gateway.prepareConnectionTest(
      "A"
    );

    gateway.configure("A", {
      providerKind: "custom",

      endpoint: mock.endpoint,

      model: "other",

      allowLoopback: true,
    });

    assert.throws(
      () => stale.authorize(
        stale.preview.approvalSha256
      ),

      /CONFIGURATION_CHANGED/
    );

    assert.equal(mock.requests.length, 1);

    const cancelled = gateway.prepareConnectionTest(
      "A"
    );

    gateway.clear();

    assert.throws(
      () => cancelled.authorize(
        cancelled.preview.approvalSha256
      ),

      /CONFIGURATION_CHANGED/
    );
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("A18 密钥回显、异常、回执和序列化零泄露", async () => {
  const secret = randomBytes(32).toString("hex");

  let mode = 0;

  const mock = await mockServer(
    (_req, res) => {
      if (mode === 0) {
        sendJson(
          res,

          mockCompletion({
            notes: [secret],
          })
        );

        return;
      }

      if (mode === 1) {
        sendJson(
          res,

          mockCompletion(
            { ok: true },

            secret
          )
        );

        return;
      }

      res.writeHead(401, {
        "Content-Type": "application/json",
      });

      res.end(
        JSON.stringify({
          error: {
            message: secret,
          },
        })
      );
    }
  );

  const gateway = gatewayFor(
    mock.endpoint,

    secret
  );

  try {
    for (mode = 0; mode < 3; mode++) {
      const task = connection(gateway);

      await assert.rejects(
        task.call(),

        (error: unknown) => {
          assert(error instanceof Error);

          assert(
            !String(error.stack).includes(secret)
          );

          assert(
            !JSON.stringify(error).includes(secret)
          );

          return true;
        }
      );

      for (const value of [
        gateway,

        gateway.describe("A"),

        task.preview,

        task.execution.receipts,
      ]) {
        assert(
          !JSON.stringify(value).includes(secret)
        );
      }
    }

    assert(
      mock.requests.every(
        (r) =>
          r.authorizationPresent &&
          !r.body.includes(secret)
      )
    );

    gateway.clear();

    assert.equal(gateway.describe("A"), null);
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});
