export const PROBE_3C = {
  libraryUuid: "0819f05c4eef4c71ace90d822a990e87",
  limit: 12,
  ids: "C2891839 C6186 C82942 C5446 C28191 C77055 C105580 C114668 C98220 C22548 C14663 C23186 C22843 C25804 C21190 C2980800 C45783 C23058 C14890".split(
    " "
  ),
  ldo: "AP2112K-3.3 TLV75533P TLV70033 TLV73333P MCP1700T-3302 MIC5205-3.3 TPS7A2033 TPS73633 HT7333 XC6204 XC6209 XC6219 XC6220 RT9013-33 RT9193-33 LP2985-33 LD1117S33 LM1117MP-3.3 AMS1117-1.8 AMS1117-5.0 ME6211C30 TPS7A10".split(
    " "
  ),
  resistor: ["0402", "0603", "0805"].flatMap((p) =>
    ["5K1", "1K5", "10K", "1K"].map((v) => `RC${p}FR-07${v}L`)
  ),
  capacitor: [
    "CL05B104",
    "CL10B104",
    "CL10A104",
    "CL10F104",
    "CL21B104",
    "GRM188R71H104",
    "GRM188R71C104",
    "CC0603KRX7R7BB104",
    "0603 100nF Y5V",
    "0402 100nF X7R",
    "0805 100nF X7R",
    "CL10A106",
    "CL21A106",
    "CL21B106",
    "GRM21BR61",
  ],
} as const;

export function isCandidateId(id: unknown): id is string {
  return typeof id === "string" && /^C(?!99)[1-9]\d*$/.test(id);
}
