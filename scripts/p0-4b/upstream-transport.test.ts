import assert from "node:assert/strict";
import test from "node:test";

import {
  fileURLToPath,
} from "node:url";

import {
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

import {
  gitTransport,
} from "./upstream.ts";

const regularFile =
  fileURLToPath(import.meta.url);

const directory =
  fileURLToPath(
    new URL(".", import.meta.url)
  );

test(
  "U01 online requests Git protocol v2",
  () => {
    const { transport } =
      gitTransport(true, {});

    assert(
      transport.includes(
        "protocol.version=2"
      )
    );

    assert.equal(
      transport.filter(
        (v) => v.startsWith("protocol.version=")
      ).length,

      1
    );
  }
);

test(
  "U02 online TLS verification remains mandatory",
  () => {
    const { transport } =
      gitTransport(true, {});

    assert(
      transport.includes(
        "http.sslVerify=true"
      )
    );

    assert(
      transport.includes(
        "http.followRedirects=false"
      )
    );

    assert(
      transport.includes(
        "credential.helper="
      )
    );

    assert.equal(
      transport.some(
        (v) => /^http\.sslverify=false$/i.test(v)
      ),

      false
    );
  }
);

test(
  "U03 online accepts checked regular CA path",
  () => {
    const { env } = gitTransport(
      true,

      {
        GIT_SSL_CAINFO: regularFile,
      }
    );

    assert.equal(
      env.GIT_SSL_CAINFO,

      checkedRegular(regularFile)
    );
  }
);

test(
  "U04 offline strips CA and all Git overrides",
  () => {
    const { env, transport } =
      gitTransport(false, {
        GIT_SSL_CAINFO: directory,
        GIT_SSL_NO_VERIFY: "1",
        GIT_CONFIG_COUNT: "1",
        GIT_DIR: directory,
      });

    assert.deepEqual(transport, []);

    assert.equal(
      Object.keys(env).some(
        (key) => /^GIT_/i.test(key)
      ),

      false
    );
  }
);

test(
  "U05 online strips unrelated Git overrides",
  () => {
    const { env } = gitTransport(
      true,

      {
        GIT_SSL_CAINFO: regularFile,

        GIT_SSL_NO_VERIFY: "1",
        GIT_SSL_CAPATH: directory,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.sslVerify",
        GIT_CONFIG_VALUE_0: "false",
        GIT_ASKPASS: "unexpected",
        GIT_PROTOCOL: "version=0",
        GIT_ALLOW_PROTOCOL: "file",

        HTTPS_PROXY:
          "http://127.0.0.1:18080",
      }
    );

    assert.deepEqual(
      Object.keys(env)
        .filter((key) => /^GIT_/i.test(key))
        .sort(),

      ["GIT_SSL_CAINFO"]
    );

    assert.equal(
      env.HTTPS_PROXY,

      "http://127.0.0.1:18080"
    );
  }
);

test(
  "U06 online rejects directory as CA file",
  () => {
    assert.throws(() =>
      gitTransport(true, {
        GIT_SSL_CAINFO: directory,
      })
    );
  }
);

test(
  "U07 online rejects relative and empty CA paths",
  () => {
    for (const value of [
      "",
      "ca.pem",
      "../trusted.pem",
      "certs/server.pem",
    ]) {
      assert.throws(
        () =>
          gitTransport(true, {
            GIT_SSL_CAINFO: value,
          }),

        /INVALID_GIT_SSL_CAINFO_PATH/
      );
    }
  }
);

test(
  "U08 online rejects conflicting CA environment keys",
  () => {
    assert.throws(
      () =>
        gitTransport(true, {
          GIT_SSL_CAINFO: regularFile,
          git_ssl_cainfo: regularFile,
        }),

      /AMBIGUOUS_GIT_SSL_CAINFO/
    );
  }
);

test(
  "U09 online normalizes CA key without mutating input",
  () => {
    const input = Object.freeze({
      git_ssl_cainfo: regularFile,
      Git_Ssl_No_Verify: "1",
    });

    const { env } =
      gitTransport(true, input);

    assert.equal(
      env.GIT_SSL_CAINFO,
      checkedRegular(regularFile)
    );

    assert.equal(
      env.git_ssl_cainfo,
      undefined
    );

    assert.equal(
      env.Git_Ssl_No_Verify,
      undefined
    );

    assert.equal(
      input.Git_Ssl_No_Verify,
      "1"
    );
  }
);

test(
  "U10 online without explicit CA uses default trust",
  () => {
    const { env, transport } =
      gitTransport(true, {});

    assert.equal(
      env.GIT_SSL_CAINFO,
      undefined
    );

    assert(
      transport.includes(
        "http.sslVerify=true"
      )
    );

    if (process.platform === "win32") {
      assert(
        transport.includes(
          "http.sslBackend=openssl"
        )
      );
    }
  }
);
