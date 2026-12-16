import {
  deflateRawSync,

  crc32,
} from "node:zlib";

import {
  BOM_HEADER,

  CPL_HEADER,

  type ManufacturingBytes,
} from "../../apps/engineering-service/src/smt/index.ts";

type Placement = [
  string,

  number,
  number,

  number,
  number,

  number,

  number,

  boolean,
];

const placements: Placement[] = [
  ["C1",18.147,23.710,17.147,23.710,2,0,true],
  ["C2",31.676,17.547,32.376,17.547,2,180,true],
  ["C3",22.826,23.710,21.826,23.710,2,0,true],
  ["C4",24.309,12.278,24.309,12.978,2,270,true],
  ["C5",45.892,19.246,45.892,18.546,2,90,true],
  ["C6",31.271,14.519,30.571,14.519,2,0,true],
  ["C7",18.133,14.831,18.833,14.831,2,180,true],

  ["J1",33.032,34.103,29.222,34.103,4,0,false],

  ["LED1",33.082,6.702,32.333,6.702,2,0,true],

  ["R1",12.431,21.753,11.678,21.753,2,0,true],
  ["R2",12.431,14.315,11.678,14.315,2,0,true],
  ["R3",42.009,14.198,41.256,14.198,2,0,true],
  ["R4",45.532,14.198,44.779,14.198,2,0,true],
  ["R5",33.032,4.544,32.279,4.544,2,0,true],
  ["R6",34.849,14.519,34.096,14.519,2,0,true],

  ["U2",33.260,22.456,30.335,19.586,20,0,true],
  ["U3",20.647,10.206,18.742,7.523,8,0,true],
  ["U4",43.870,19.037,43.193,19.437,5,0,true],
  ["U5",12.608,18.131,11.658,16.982,6,0,true],

  ["USB1",5.715,18.034,7.421,13.709,16,270,false],
];

type Group = [
  string,
  string,
  string,
  string,
];

const groups: Group[] = [
  ["C1,C3","CL21A106KAYNNNE","C0805","C2980800"],

  [
    "C2,C4,C5,C6,C7",
    "CC0603KRX7R9BB104",
    "C0603",
    "C14663",
  ],

  [
    "J1",
    "PZ254V-11-04P",
    "HDR-TH_4P-P2.54-V-M",
    "C2691448",
  ],

  [
    "LED1",
    "19-217/GHC-YR1S2/3T",
    "LED0603-RD",
    "C72043",
  ],

  ["R1,R2","0603WAF5101T5E","R0603","C23186"],

  ["R3,R4","0603WAF1501T5E","R0603","C22843"],

  ["R5","0603WAF1001T5E","R0603","C21190"],

  ["R6","0603WAF1002T5E","R0603","C25804"],

  [
    "U2",
    "STM32G030F6P6TR",
    "TSSOP-20_L6.5-W4.4-P0.65-LS6.4-BL",
    "C529330",
  ],

  [
    "U3",
    "CH340N",
    "SOP-8_L4.9-W3.9-P1.27-LS6.0-BL",
    "C2977777",
  ],

  [
    "U4",
    "SHT40-AD1B-R2",
    "DFN-4_L1.5-W1.5-P0.8-TL-EP",
    "C2909890",
  ],

  [
    "U5",
    "USBLC6-2SC6",
    "SOT-23-6_L2.9-W1.6-P0.95-LS2.8-BL",
    "C7519",
  ],

  [
    "USB1",
    "TYPE-C-31-M-12",
    "USB-C_SMD-TYPE-C-31-M-12_1",
    "C165948",
  ],
];

export function twin(
  variant: "A" | "B"
): ManufacturingBytes {
  const parts: Group[] = [
    ...groups,

    variant === "A"
      ? [
          "U1",
          "AMS1117-3.3",
          "SOT-223-3_L6.5-W3.4-P2.30-LS7.0-BR",
          "C2891839",
        ]

      : [
          "U1",
          "TLV75533PDBVR",
          "SOT-23-5_L3.0-W1.7-P0.95-LS2.8-BR",
          "C404027",
        ],
  ];

  const points: Placement[] = [
    ...placements,

    variant === "A"
      ? ["U1",20.031,28.692,23.001,26.392,4,0,true]

      : ["U1",20.031,28.692,21.331,27.742,5,0,true],
  ];

  const bom = [
    BOM_HEADER.join("\t"),

    ...parts.map(
      ([refs, mpn, footprint, sku], i) =>
        [
          i + 1,

          refs.split(",").length,

          mpn,

          refs,

          footprint,

          "",

          mpn,

          "",

          sku,

          "LCSC",
        ].join("\t")
    ),
  ].join("\n") + "\n";

  const cpl = [
    CPL_HEADER.join("\t"),

    ...points.map(
      ([ref, x, y, px, py, pins, rotation, smd]) => {
        const part = parts.find(
          (p) => p[0].split(",").includes(ref)
        )!;

        const device = ref === "U5"
          ? part[1] + "_C7519"
          : part[1];

        return [
          ref,
          device,

          part[2],

          x + "mm",
          y + "mm",

          x + "mm",
          y + "mm",

          px + "mm",
          py + "mm",

          pins,

          "T",

          rotation,

          smd ? "Yes" : "No",

          "", "", "", "LCSC", "",
        ].map(
          (value) =>
            '"' + String(value).replaceAll('"', '""') + '"'
        ).join("\t");
      }
    ),
  ].join("\r\n") + "\r\n";

  return {
    bom: Buffer.from(bom),

    cpl: Buffer.from(cpl),
  };
}

export function changeCpl(
  data: ManufacturingBytes,

  reference: string,

  index: number,

  replacement: string
): ManufacturingBytes {
  const lines = Buffer.from(data.cpl)
    .toString("utf8")
    .split("\r\n");

  const i = lines.findIndex(
    (v) => v.startsWith(`"${reference}"\t`)
  );

  if (i < 0) {
    throw new Error("TEST_REFERENCE_MISSING");
  }

  const cells = lines[i]!.split("\t");

  cells[index] =
    '"' + replacement.replaceAll('"', '""') + '"';

  lines[i] = cells.join("\t");

  return {
    ...data,

    cpl: Buffer.from(lines.join("\r\n")),
  };
}

export function makeZip(
  entries: readonly [
    string,

    string | Buffer,
  ][]
): Buffer {
  const local: Buffer[] = [];

  const directory: Buffer[] = [];

  let offset = 0;

  for (const [name, value] of entries) {
    const data = Buffer.from(value);

    const filename = Buffer.from(name);

    const packed = deflateRawSync(data);

    const checksum = crc32(data) >>> 0;

    const header = Buffer.alloc(30);

    header.writeUInt32LE(0x04034b50, 0);

    header.writeUInt16LE(20, 4);

    header.writeUInt16LE(0x800, 6);

    header.writeUInt16LE(8, 8);

    header.writeUInt32LE(checksum, 14);

    header.writeUInt32LE(packed.length, 18);

    header.writeUInt32LE(data.length, 22);

    header.writeUInt16LE(filename.length, 26);

    const record = Buffer.alloc(46);

    record.writeUInt32LE(0x02014b50, 0);

    record.writeUInt16LE(20, 4);

    record.writeUInt16LE(20, 6);

    record.writeUInt16LE(0x800, 8);

    record.writeUInt16LE(8, 10);

    record.writeUInt32LE(checksum, 16);

    record.writeUInt32LE(packed.length, 20);

    record.writeUInt32LE(data.length, 24);

    record.writeUInt16LE(filename.length, 28);

    record.writeUInt32LE(offset, 42);

    local.push(header, filename, packed);

    directory.push(record, filename);

    offset +=
      header.length +
      filename.length +
      packed.length;
  }

  const central = Buffer.concat(directory);

  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);

  end.writeUInt16LE(entries.length, 8);

  end.writeUInt16LE(entries.length, 10);

  end.writeUInt32LE(central.length, 12);

  end.writeUInt32LE(offset, 16);

  return Buffer.concat([
    ...local,

    central,

    end,
  ]);
}

export function drillFile(
  rows: string[],

  plated = true
): Buffer {
  return Buffer.from([
    plated
      ? ";TYPE=PLATED"
      : ";TYPE=NON_PLATED",

    "M48",

    "METRIC,LZ,0000.00000",

    "T01C0.30505",

    "T02C0.80000",

    "T03C1.10002",

    "T04C0.60000",

    "%",

    "G05",

    "G90",

    ...rows,

    "M30",

    "",
  ].join("\n"));
}

export const MASK_MACRO = [
  "%AMRoundRect*",

  "1,1,$1,$2,$3*",
  "1,1,$1,$4,$5*",

  "1,1,$1,0-$2,0-$3*",
  "1,1,$1,0-$4,0-$5*",

  "20,1,$1,$2,$3,$4,$5,0*",

  "20,1,$1,$4,$5,0-$2,0-$3,0*",

  "20,1,$1,0-$2,0-$3,0-$4,0-$5,0*",

  "20,1,$1,0-$4,0-$5,$2,$3,0*",

  "4,1,4,$2,$3,$4,$5,0-$2,0-$3,0-$4,0-$5,$2,$3,0*%",
].join("");

export const SENSOR_MASK = [
  "%FSLAX45Y45*%",

  "%MOMM*%",

  MASK_MACRO,

  "%ADD22RoundRect,0.1016X-0.2525X0.20999X0.2525X0.20999*%",

  "%ADD23RoundRect,0.1016X-0.2X0.55X0.2X0.55*%",

  "G75*",

  "G54D22*",

  "G01X4319267Y1943687D03*",

  "G01X4319267Y1863677D03*",

  "G01X4454751Y1863677D03*",

  "G01X4454751Y1943687D03*",

  "G54D23*",

  "G01X4387009Y1903682D03*",

  "M02*",
].join("\n");

export const SENSOR_PASTE = [
  "%FSLAX45Y45*%",

  "%MOMM*%",

  "%ADD18R,0.505X0.41999*%",

  "%ADD19R,0.4X1.1*%",

  "G75*",

  "G54D18*",

  "G01X4319267Y1943687D03*",

  "G01X4319267Y1863677D03*",

  "G01X4454751Y1863677D03*",

  "G01X4454751Y1943687D03*",

  "G54D19*",

  "G01X4387009Y1903682D03*",

  "M02*",
].join("\n");

export const OUTLINE = [
  "%FSLAX45Y45*%",

  "%MOMM*%",

  "%ADD10C,0.254*%",

  "G75*",

  "G54D10*",

  "G01X0Y0D02*",

  "G01X0Y3600000D01*",

  "G01X4800001Y3600000D01*",

  "G01X4800001Y0D01*",

  "G01X0Y0D01*",

  "M02*",
].join("\n");
