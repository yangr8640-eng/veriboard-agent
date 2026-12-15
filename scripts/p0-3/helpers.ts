import assert from "node:assert/strict";

import {
  generateKeyPairSync,

  randomBytes,

  sign,
} from "node:crypto";

import {
  createServer as createHttpServer,

  type IncomingMessage,

  type ServerResponse,
} from "node:http";

import {
  createServer as createHttpsServer,
} from "node:https";

import {
  spawn,
} from "node:child_process";

import {
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";

import {
  tmpdir,
} from "node:os";

import {
  dirname,
  join,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  checkedDirectory,
  samePath,
} from "../../apps/project-workspace/src/tree.ts";

import {
  ExternalModelGateway,
} from "../../apps/runtime/external.ts";

import type {
  BoardPlan,
} from "../../apps/runtime/planner.ts";

export const SPEC =
  "设计一块48×36mm双层板，USB-C 5V输入，3.3V供电，STM32G030F6P6TR主控，SHT40温湿度传感器，CH340N串口，USB数据线ESD保护，SWD调试接口和1颗状态LED。";

export function devPlan(): BoardPlan {
  const board = "LOCK-01-BOARD";
  const vin = "LOCK-02-VIN";

  const mcu = "LOCK-03-MPN";
  const uart = "LOCK-04-MPN";
  const sensor = "LOCK-05-MPN";

  return {
    schemaVersion: "1.0.0",

    family: "usb_sensor",

    board: {
      widthMm: 48,
      heightMm: 36,

      layers: 2,
      copperOz: 1,

      ambientC: 25,
    },

    input: {
      minV: 4.5,

      nominalV: 5,

      maxV: 5.5,

      availableMa: 500,
    },

    blocks: [
      {
        id: "usbInput",

        kind: "usb_c_sink",

        params: {
          dataEnabled: true,
          maxCurrentMa: 500,
        },

        ports: {
          vbus: "VBUS",
          gnd: "GND",

          cc1: "USB_CC1",
          cc2: "USB_CC2",

          dp: "USB_DP",
          dn: "USB_DM",
        },

        preferredMpns: ["TYPE-C-31-M-12"],

        reqIds: [board, vin],
      },

      {
        id: "usbProtection",

        kind: "usb_esd",

        params: { channels: 2 },

        ports: {
          dp: "USB_DP",
          dm: "USB_DM",

          gnd: "GND",
          vbus: "VBUS",
        },

        preferredMpns: ["USBLC6-2SC6"],

        reqIds: [vin, uart],
      },

      {
        id: "regulator3V3",

        kind: "ldo",

        params: {
          continuousCurrentMa: 80,

          peakCurrentMa: 120,

          voutV: 3.3,
        },

        ports: {
          vin: "VBUS",

          vout: "3V3",

          gnd: "GND",
        },

        preferredMpns: ["XC6206P332MR-G"],

        reqIds: [vin, mcu, uart, sensor],
      },

      {
        id: "mainMcu",

        kind: "mcu_min",

        params: {
          requiresBoot0Pull: true,

          requiresSwdHeader: true,
        },

        ports: {
          vdd: "3V3",

          gnd: "GND",

          nrst: "NRST",

          boot0: "SWD_CLK_BOOT0",

          swdio: "SWD_DIO",

          swclk: "SWD_CLK_BOOT0",

          i2c_scl: "I2C_SCL",

          i2c_sda: "I2C_SDA",

          uart_tx: "UART_MCU_TX_BRIDGE_RX",

          uart_rx: "UART_BRIDGE_TX_MCU_RX",

          gpio_led: "LED_DRV",
        },

        preferredMpns: ["STM32G030F6P6TR"],

        reqIds: [mcu],
      },

      {
        id: "uartBridge",

        kind: "usb_uart",

        params: {
          baudRate: 115200,

          ioVoltageV: 3.3,
        },

        ports: {
          vcc: "3V3",

          v3: "3V3",

          gnd: "GND",

          usb_dp: "USB_DP",

          usb_dm: "USB_DM",

          txd: "UART_BRIDGE_TX_MCU_RX",

          rxd: "UART_MCU_TX_BRIDGE_RX",
        },

        preferredMpns: ["CH340N"],

        reqIds: [mcu, uart],
      },

      {
        id: "environmentSensor",

        kind: "i2c_sensor",

        params: {
          i2cSpeedHz: 400000,

          requiresHumidity: true,
        },

        ports: {
          vdd: "3V3",

          gnd: "GND",

          scl: "I2C_SCL",

          sda: "I2C_SDA",
        },

        preferredMpns: ["SHT40-AD1B-R2"],

        reqIds: [sensor],
      },

      {
        id: "i2cPullups",

        kind: "i2c_pullup",

        params: {
          estimatedBusCapPf: 120,

          speedHz: 400000,
        },

        ports: {
          scl: "I2C_SCL",

          sda: "I2C_SDA",

          vpu: "3V3",
        },

        preferredMpns: ["0603WAF1501T5E"],

        reqIds: [mcu, sensor],
      },

      {
        id: "swdDebug",

        kind: "swd",

        params: {
          pitchMm: 2.54,
        },

        ports: {
          vref: "3V3",

          swdio: "SWD_DIO",

          swclk: "SWD_CLK_BOOT0",

          gnd: "GND",
        },

        preferredMpns: ["PZ254V-11-04P"],

        reqIds: [mcu],
      },

      {
        id: "statusLed",

        kind: "led",

        params: {
          color: "green",

          driveMode: "gpio",

          resistorOhms: 1000,
        },

        ports: {
          drive: "LED_DRV",

          anode: "LED_ANODE",

          gnd: "GND",
        },

        preferredMpns: [
          "19-217/GHC-YR1S2/3T",
        ],

        reqIds: [mcu],
      },
    ],

    objectives: [
      "cost",
      "area",
      "thermal",
      "noise",
    ],

    assumptions: [
      "P0-2/P0-3 dev reference plan",
    ],
  };
}

export function temporaryDirectory() {
  const parent = checkedDirectory(
    tmpdir()
  );

  const root = checkedDirectory(
    mkdtempSync(
      join(parent, "vb-p03-")
    )
  );

  return {
    root,

    dispose() {
      const actual = realpathSync.native(root);

      assert(
        samePath(actual, root) &&
          samePath(dirname(actual), parent),

        "TEST_TEMPORARY_ROOT_CHANGED"
      );

      rmSync(actual, {
        recursive: true,

        force: true,

        maxRetries: 5,

        retryDelay: 100,
      });
    },
  };
}

export function mockCompletion(
  content: unknown,

  model: string | null = "mock-A"
) {
  return {
    ...(model === null ? {} : { model }),

    object: "chat.completion",

    choices: [{
      index: 0,

      finish_reason: "stop",

      message: {
        role: "assistant",

        content: typeof content === "string"
          ? content
          : JSON.stringify(content),
      },
    }],
  };
}

export interface RequestRecord {
  body: Buffer;

  url: string;

  authorizationPresent: boolean;
}

export type MockResponder = (
  req: IncomingMessage,

  res: ServerResponse,

  body: Buffer,

  index: number
) => void | Promise<void>;

export function sendJson(
  res: ServerResponse,

  value: unknown
): void {
  res.writeHead(200, {
    "Content-Type": "application/json",
  });

  res.end(JSON.stringify(value));
}

export async function mockServer(
  respond: MockResponder,

  tls?: {
    cert: string;
    key: string;
  }
) {
  const requests: RequestRecord[] = [];

  const handler = (
    req: IncomingMessage,

    res: ServerResponse
  ) => {
    void (async () => {
      const chunks: Buffer[] = [];

      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk));
      }

      const body = Buffer.concat(chunks);

      const index = requests.length;

      requests.push({
        body,

        url: req.url ?? "",

        authorizationPresent:
          typeof req.headers.authorization === "string",
      });

      await respond(req, res, body, index);
    })().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500);
      }

      res.end();
    });
  };

  const server = tls
    ? createHttpsServer(tls, handler)
    : createHttpServer(handler);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);

    server.listen(
      0,

      "127.0.0.1",

      () => {
        server.off("error", reject);
        resolve();
      }
    );
  });

  const address = server.address();

  assert(
    address &&
      typeof address !== "string"
  );

  const protocol = tls ? "https" : "http";

  return {
    requests,

    endpoint:
      `${protocol}://127.0.0.1:${address.port}/v1`,

    localhost:
      `${protocol}://localhost:${address.port}/v1`,

    async dispose() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });

        server.closeAllConnections();
      });
    },
  };
}

export function gatewayFor(
  endpoint: string,

  key?: string,

  timeoutMs = 5_000
): ExternalModelGateway {
  const gateway = new ExternalModelGateway();

  gateway.configure(
    "A",

    {
      providerKind: "custom",

      endpoint,

      model: "requested-A",

      allowLoopback: true,

      timeoutMs,
    },

    key
  );

  return gateway;
}

export function connection(
  gateway: ExternalModelGateway
) {
  const task = gateway.prepareConnectionTest("A");

  const execution = task.authorize(
    task.preview.approvalSha256
  );

  return {
    preview: task.preview,

    execution,

    call: () => execution.call(0),
  };
}

export async function runCli(
  args: string[],

  extraEnv: Record<string, string> = {}
) {
  const env = {
    ...process.env,
    ...extraEnv,
  };

  delete env.NODE_TEST_CONTEXT;

  return new Promise<{
    status: number;

    json: Record<string, any>;

    stdout: string;

    stderr: string;
  }>((resolve, reject) => {
    const child = spawn(
      process.execPath,

      [
        "apps/cli/src/index.ts",

        ...args,

        "--json",
      ],

      {
        cwd: ROOT,

        env,

        shell: false,

        windowsHide: true,

        stdio: [
          "ignore",
          "pipe",
          "pipe",
        ],
      }
    );

    const out: Buffer[] = [];
    const err: Buffer[] = [];

    const timer = setTimeout(() => {
      child.kill();

      reject(
        new Error("P03_CLI_TIMEOUT")
      );
    }, 90_000);

    child.stdout.on(
      "data",
      (chunk: Buffer) => out.push(chunk)
    );

    child.stderr.on(
      "data",
      (chunk: Buffer) => err.push(chunk)
    );

    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.once("close", (status) => {
      clearTimeout(timer);

      try {
        assert(status !== null);

        const stdout =
          Buffer.concat(out).toString("utf8");

        const stderr =
          Buffer.concat(err).toString("utf8");

        const json = JSON.parse(stdout);

        assert.equal(
          json.exitCode,
          status
        );

        resolve({
          status,

          json,

          stdout,

          stderr,
        });
      } catch {
        reject(
          new Error("P03_CLI_JSON_INVALID")
        );
      }
    });
  });
}

/**
 * 零外部程序、零磁盘证书文件。
 * 最小 X.509 v3 自签证书，SAN 仅包含 DNS:localhost。
 */
function der(
  tag: number,
  ...parts: Buffer[]
): Buffer {
  const value = Buffer.concat(parts);

  const n = value.length;

  const length = n < 128
    ? Buffer.from([n])
    : n < 256
      ? Buffer.from([0x81, n])
      : Buffer.from([
          0x82,

          (n >> 8) & 255,

          n & 255,
        ]);

  return Buffer.concat([
    Buffer.from([tag]),

    length,

    value,
  ]);
}

function seq(...parts: Buffer[]): Buffer {
  return der(0x30, ...parts);
}

function utcTime(date: Date): Buffer {
  const text = date.toISOString()
    .slice(2, 19)
    .replace(/[-:T]/g, "") + "Z";

  return der(
    0x17,
    Buffer.from(text, "ascii")
  );
}

export function localCertificate() {
  const pair = generateKeyPairSync(
    "rsa",

    {
      modulusLength: 2048,
    }
  );

  const algorithm = Buffer.from(
    "300d06092a864886f70d01010b0500",
    "hex"
  );

  const name = seq(
    der(
      0x31,

      seq(
        Buffer.from("0603550403", "hex"),

        der(
          0x0c,

          Buffer.from("localhost", "utf8")
        )
      )
    )
  );

  const now = Date.now();

  const validity = seq(
    utcTime(
      new Date(now - 86_400_000)
    ),

    utcTime(
      new Date(now + 7 * 86_400_000)
    )
  );

  const extension = seq(
    Buffer.from("0603551d11", "hex"),

    der(
      0x04,

      seq(
        der(
          0x82,

          Buffer.from("localhost", "ascii")
        )
      )
    )
  );

  const serial = randomBytes(16);

  serial[0] = (serial[0]! & 0x7f) | 0x01;

  const tbs = seq(
    der(
      0xa0,

      der(0x02, Buffer.from([2]))
    ),

    der(0x02, serial),

    algorithm,

    name,

    validity,

    name,

    pair.publicKey.export({
      type: "spki",

      format: "der",
    }),

    der(
      0xa3,

      seq(extension)
    )
  );

  const signature = sign(
    "sha256",

    tbs,

    pair.privateKey
  );

  const certificate = seq(
    tbs,

    algorithm,

    der(
      0x03,

      Buffer.from([0]),

      signature
    )
  );

  const base64 = certificate
    .toString("base64")
    .match(/.{1,64}/g)!
    .join("\n");

  return {
    cert:
      "-----BEGIN CERTIFICATE-----\n" +
      base64 +
      "\n-----END CERTIFICATE-----\n",

    key: pair.privateKey.export({
      type: "pkcs8",

      format: "pem",
    }).toString(),
  };
}
