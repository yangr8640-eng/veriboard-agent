export const REPORT_STYLE = String.raw`
:root {
  color-scheme: light;
  --bg: #eef3f8;
  --paper: #ffffff;
  --ink: #12243a;
  --muted: #526579;
  --blue: #1257a5;
  --line: #d8e2ed;
  --green: #08784f;
  --red: #b32636;
  --amber: #8d5600;
  --night: #08192b;
  --accent: #37e4c0;
  --mono: "Cascadia Code", Consolas, monospace;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  color: var(--ink);
  background: var(--bg);
  font: 14px/1.6 system-ui, "Microsoft YaHei", sans-serif;
}

button, select, input { font: inherit; }

button, select {
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid #c8d5e4;
  border-radius: 7px;
  color: var(--ink);
  background: white;
}

button { cursor: pointer; }
button:hover { background: #e7f1fc; }
button:disabled { opacity: .46; cursor: not-allowed; }

button:focus-visible,
select:focus-visible,
input:focus-visible,
[tabindex]:focus-visible {
  outline: 3px solid #e69415;
  outline-offset: 3px;
}

button.primary {
  color: white;
  background: #1059ac;
  border-color: #1059ac;
}

button[aria-pressed="true"] {
  background: #ddecff;
  color: #083e84;
  border-color: #377dc1;
  font-weight: 700;
}

[hidden]:not([hidden="until-found"]) {
  display: none !important;
}

h1, h2, h3, h4, p { margin: 0 0 10px; }

h1 {
  font-size: clamp(22px, 3vw, 34px);
  letter-spacing: -.8px;
  line-height: 1.25;
}

h2 { font-size: 20px; }
h3 { font-size: 16px; }

small, .muted {
  color: var(--muted);
  font-size: 12px;
}

code, .mono {
  font-family: var(--mono);
  overflow-wrap: anywhere;
}

.pass { color: var(--green); font-weight: 700; }
.fail { color: var(--red); font-weight: 700; }
.warn { color: var(--amber); font-weight: 700; }

.shell {
  max-width: 1740px;
  margin: auto;
  padding: 22px clamp(12px, 3vw, 42px) 60px;
}

.hero {
  border-radius: 18px;
  padding: 28px;
  color: #f4fbff;
  background:
    radial-gradient(ellipse at 90% 10%, #12567b 0%, transparent 45%),
    linear-gradient(125deg, #071729, #0c2d4b);
  position: relative;
  overflow: hidden;
}

.hero::after {
  content: "";
  pointer-events: none;
  position: absolute;
  inset: 0;
  opacity: .12;
  background-image:
    linear-gradient(#7be3ee 1px, transparent 1px),
    linear-gradient(90deg, #7be3ee 1px, transparent 1px);
  background-size: 32px 32px;
  mask-image: linear-gradient(90deg, transparent, black);
}

.hero > * { position: relative; z-index: 1; }

.eyebrow {
  color: var(--accent);
  font: 600 12px/1.5 var(--mono);
  letter-spacing: 2px;
  margin-bottom: 9px;
}

.hero .muted { color: #c1d8ec; }

.flex, .toolbar, .chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.spread { justify-content: space-between; }

.toolbar {
  padding: 12px 0;
}

.kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  margin: 16px 0;
}

.kpi, .card, .panel-inner {
  border: 1px solid var(--line);
  border-radius: 13px;
  background: var(--paper);
  box-shadow: 0 3px 12px #183e6810;
}

.kpi {
  padding: 16px 18px;
  min-width: 0;
}

.kpi .number {
  font-size: clamp(20px, 2vw, 28px);
  font-weight: 760;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  margin: 7px 0;
}

.card {
  padding: 16px;
  min-width: 0;
  margin-bottom: 14px;
}

.panel-inner {
  padding: clamp(12px, 2vw, 24px);
  margin-bottom: 16px;
  min-width: 0;
}

.tabbar {
  display: flex;
  gap: 5px;
  overflow-x: auto;
  padding: 6px 4px 0;
  margin-bottom: 14px;
  border-bottom: 1px solid #c4d3e5;
}

.tabbar button {
  position: relative;
  flex: 0 0 auto;
  min-height: 48px;
  border: 0;
  border-radius: 8px 8px 0 0;
  background: transparent;
  font-weight: 600;
  white-space: nowrap;
}

.tabbar button[aria-selected="true"] {
  background: white;
  color: #124f9b;
}

.tabbar button[aria-selected="true"]::after {
  position: absolute;
  content: "";
  left: 10px;
  right: 10px;
  bottom: 0;
  height: 4px;
  background: #1165c2;
  border-radius: 3px 3px 0 0;
}

.table-wrapper {
  overflow: auto;
  max-height: 590px;
  container-type: inline-size;
  border: 1px solid var(--line);
  border-radius: 9px;
  margin: 10px 0 21px;
}

table {
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  min-width: 620px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

th, td {
  padding: 10px 12px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid #e5edf5;
  overflow-wrap: anywhere;
}

thead th {
  position: sticky;
  z-index: 2;
  top: 0;
  background: #eaf1f9;
  color: #304d6c;
  font-size: 12px;
}

tbody tr:last-child td { border-bottom: 0; }
tbody tr:hover { background: #f0f7ff; }

@container (max-width: 740px) {
  th, td { padding: 8px; font-size: 12px; }
}

.chip, .badge {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  min-height: 25px;
  padding: 3px 8px;
  border-radius: 6px;
  font: 600 12px/1.45 var(--mono);
  overflow-wrap: anywhere;
}

.chip {
  border: 1px solid #b4d0ef;
  color: #114d92;
  background: #edf5ff;
}

.chip.net {
  background: #e7f7f4;
  color: #056251;
  border-color: #a9d9ce;
}

.badge { background: #eaf0f6; }

.badge.pass { background: #e3f5eb; }
.badge.fail { background: #fde8ea; }
.badge.warn { background: #fff0cd; }

.notice {
  padding: 12px 15px;
  margin: 12px 0;
  border-left: 4px solid #2870b9;
  border-radius: 5px;
  color: #264a72;
  background: #edf5ff;
}

.notice.warning {
  border-color: #d88a14;
  color: #764709;
  background: #fff6e3;
}

.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 15px;
}

/*
 * Model review notes may contain long network identifiers,
 * component names, formulas and uninterrupted ASCII tokens.
 * Preserve their complete text while allowing line wrapping.
 */
.pair > article.card {
  min-width: 0;
  overflow-wrap: anywhere;
}

.pair > article.card :is(ul, li, p) {
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: normal;
}

.pcb-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(270px, 330px);
  gap: 15px;
  align-items: start;
}

.pcb-surface {
  min-width: 0;
  background: var(--night);
  color: #d7edff;
  border: 1px solid #173c5b;
  border-radius: 12px;
  overflow: hidden;
}

.pcb-surface svg {
  width: 100%;
  height: clamp(430px, 58vh, 780px);
  display: block;
  touch-action: none;
  user-select: none;
  cursor: grab;
}

.pcb-surface svg:active { cursor: grabbing; }

.pcb-surface svg [data-pick] { cursor: pointer; }

.pcb-surface svg [data-pick]:focus-visible {
  outline: none;
  filter: drop-shadow(0 0 5px #fff);
}

.pcb-label {
  background: #112d48;
  padding: 9px 13px;
  font-size: 12px;
}

.pcb-surface img {
  display: block;
  width: 100%;
  height: 275px;
  object-fit: contain;
  background: #061220;
}

.pcb-side { min-width: 0; }

.pcb-side .table-wrapper {
  max-height: 330px;
  margin-bottom: 8px;
}

.pcb-side table {
  min-width: 220px;
}

.pcb-side td, .pcb-side th {
  padding: 6px;
  font-size: 12px;
}

.layer-control {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  font-size: 13px;
}

.layer-control input {
  accent-color: #1569bb;
  width: 16px;
  height: 16px;
}

.swatch {
  width: 11px;
  height: 11px;
  display: inline-block;
  border-radius: 3px;
  border: 1px solid #0002;
}

.swatch.top { background: #ff816f; }
.swatch.bottom { background: #62b6ff; }
.swatch.old { background: #c8a3ff; }
.swatch.delta { background: #ffcf5a; }
.swatch.lock { background: #34e4af; }

.pcb-hit {
  transition: opacity .16s;
}

.pcb-muted { opacity: .16; }

.pcb-selected {
  filter: drop-shadow(0 0 5px #ffe681);
}

@keyframes highlight {
  0%, 100% { opacity: 1; }
  45% { opacity: .38; }
}

.pulse { animation: highlight .55s ease-in-out 2; }

.data-line {
  border-bottom: 1px solid #e4ebf3;
  padding: 7px 0;
  overflow-wrap: anywhere;
}

.data-line strong {
  display: block;
  color: #47617c;
  font-size: 12px;
}

.stage {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 24px 0 8px;
}

.stage-number {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: #0d4f96;
  color: white;
  font: 700 16px/34px var(--mono);
  text-align: center;
  flex-shrink: 0;
}

.stage h3 { margin: 0; }

details {
  margin: 8px 0;
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 11px 14px;
  background: white;
}

summary { cursor: pointer; font-weight: 650; }

pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: 12px/1.6 var(--mono);
  color: #284765;
  background: #f1f6fb;
  border-radius: 7px;
  padding: 12px;
}

.timeline {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 18px 0;
}

.timeline .card {
  margin: 0;
  border-top: 4px solid #1764b9;
}

.timeline .card:nth-child(3) { border-top-color: #d48a19; }
.timeline .card:nth-child(4) { border-top-color: #11976b; }

.hash {
  display: block;
  word-break: break-all;
  font: 12px/1.55 var(--mono);
}

.shot {
  margin: 0 0 14px;
  min-width: 0;
}

.shot img {
  width: 100%;
  height: auto;
  display: block;
  border: 1px solid #ccd9e6;
  border-radius: 10px;
  background: #091928;
}

figcaption {
  padding-top: 7px;
  font-size: 12px;
  color: var(--muted);
}

#live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

footer {
  font-size: 12px;
  color: var(--muted);
  padding-top: 15px;
}

@media (max-width: 1080px) {
  .pcb-workspace { grid-template-columns: 1fr; }
  .timeline { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 720px) {
  .shell { padding: 10px; }
  .hero { padding: 18px; }

  .pair {
    grid-template-columns: minmax(0, 1fr);
  }

  .pair > article.card ul {
    padding-inline-start: 1.45em;
  }

  .kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .kpi { padding: 12px; }

  .timeline {
    grid-template-columns: minmax(0, 1fr);
  }

  .pcb-surface svg { height: 420px; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    scroll-behavior: auto !important;
    animation: none !important;
    transition: none !important;
  }
}

.badge {
  white-space: nowrap;
  overflow-wrap: normal;
  word-break: normal;
  flex-shrink: 0;
}

.chip {
  word-break: normal;
}

.table-wrapper thead th {
  white-space: nowrap;
}

.table-wrapper td:has(> .badge:only-child) {
  width: 1%;
  white-space: nowrap;
}

.table-wrapper td .hash {
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-all;
}

@media print {
  @page { size: A4 landscape; margin: 10mm; }

  body { background: white; font-size: 10pt; }
  .shell { padding: 0; max-width: none; }
  .hero { color: #10243e; background: white; border: 1px solid #b8cada; }
  .hero .muted, .eyebrow { color: #274c75; }
  .hero::after, .tabbar, .no-print { display: none !important; }

  .panel-inner, .card, .kpi {
    box-shadow: none;
    border-radius: 3px;
  }

  .table-wrapper {
    max-height: none;
    overflow: visible;
    container-type: normal;
  }

  table { min-width: 0; font-size: 9pt; }
  thead { display: table-header-group; }
  thead th { position: static; }
  tr, figure, .timeline .card { break-inside: avoid; }
  .pcb-workspace { grid-template-columns: 1fr; }
  .pcb-surface svg { height: 145mm; }
  .pcb-surface { print-color-adjust: exact; }
  .pcb-side { display: none; }

  button {
    border: 0;
    padding: 1px 3px;
    background: transparent;
    min-height: 0;
  }
}
`;
