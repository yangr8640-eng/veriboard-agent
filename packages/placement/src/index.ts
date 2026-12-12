/**
 * @veriboard/placement
 * Designator-invariant schematic & metric PCB floorplanning and live pad-relative
 * decoupling capacitor solver (`<= 2.4mm`). Pure deterministic algorithms; zero EDA CLI or LLM deps.
 */

export * from "./geometry.ts";
export * from "./ownership.ts";
export * from "./decoupling.ts";
export * from "./schematic.ts";
export * from "./floorplan.ts";
