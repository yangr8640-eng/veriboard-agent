export const EXTENSION_UUID =
  "41bc3e4ae6a748c08cab9d31e675c2f0";

export const EXTENSION_VERSION = "0.1.0";

export const ENTRY = "main.js";

export const CALLBACKS = [
  "vbSchSummary",
  "vbSchComponent",
  "vbPcbSummary",
  "vbPcbComponent",
  "vbPcbPad",
  "vbPcbNet",
  "vbStudioGuide",
] as const;

type Callback = typeof CALLBACKS[number];

function leaf(
  id: string,
  title: string,
  registerFn: Callback
) {
  return {
    id,
    title,
    registerFn,
  };
}

export function makeManifest() {
  return {
    name: "veriboard-companion",

    uuid: EXTENSION_UUID,

    displayName: "VeriBoard 只读伴侣",

    description:
      "查看当前工程摘要，在原理图及 PCB 中定位器件、焊盘和网络。",

    version: EXTENSION_VERSION,

    publisher: "VeriBoard",

    engines: {
      eda: "^4.1.0",
    },

    categories: [
      "Schematic",
      "PCB",
      "Project",
    ],

    keywords: [
      "VeriBoard",
      "PCB",
      "Schematic",
      "ReadOnly",
    ],

    entry: ENTRY,

    headerMenus: {
      schematic: [
        {
          id: "vb-sch-root",

          title: "VeriBoard",

          menuItems: [
            leaf(
              "vb-sch-summary",
              "当前工程只读摘要",
              "vbSchSummary"
            ),

            leaf(
              "vb-sch-component",
              "定位当前页器件",
              "vbSchComponent"
            ),

            leaf(
              "vb-sch-guide",
              "Studio 接入说明",
              "vbStudioGuide"
            ),
          ],
        },
      ],

      pcb: [
        {
          id: "vb-pcb-root",

          title: "VeriBoard",

          menuItems: [
            leaf(
              "vb-pcb-summary",
              "当前工程只读摘要",
              "vbPcbSummary"
            ),

            leaf(
              "vb-pcb-component",
              "定位器件",
              "vbPcbComponent"
            ),

            leaf(
              "vb-pcb-pad",
              "定位焊盘",
              "vbPcbPad"
            ),

            leaf(
              "vb-pcb-net",
              "定位网络",
              "vbPcbNet"
            ),

            leaf(
              "vb-pcb-guide",
              "Studio 接入说明",
              "vbStudioGuide"
            ),
          ],
        },
      ],
    },
  };
}
