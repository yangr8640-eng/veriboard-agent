/**
 * @veriboard/placement/decoupling
 * Multi-orientation pad-relative decoupling capacitor snapping solver (`<= 2.4mm` / `94.488 mil`).
 *
 * Evaluates all 4 cardinal directions and all 4 orthogonal rotations (`0, 90, 180, 270`),
 * enforcing both mechanical collision clearance and real power-pad-to-power-pad E06 proximity,
 * while ranking legal candidates lexicographically to avoid blocking adjacent IC signal escape corridors
 * and to minimize high-frequency power/ground loop area.
 */

import {
  anchorFromCenter,
  insideBoard,
  overlaps,
  rotatedSize,
  rotatePcbVector,
  type OrthogonalRotation,
  type Point2D,
  type Rect,
} from "./geometry.ts";

export const DEFAULT_MAX_DECOUPLING_DIST_MM = 2.4;
export const DEFAULT_MAX_DECOUPLING_DIST_MIL = DEFAULT_MAX_DECOUPLING_DIST_MM / 0.0254;

export interface PadPointMil {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export interface SolveDecouplingSnapInput {
  padMil: PadPointMil;
  icCenterMil: Point2D;
  icRectMil: Rect;
  capSizeMil: { w: number; h: number };
  occupiedRectsMil: readonly Rect[];
  maxDistMil?: number;
  maxPowerPadDistMil?: number;
  capPowerPadLocalMil?: Point2D;
  capGndPadLocalMil?: Point2D;
  icGndPadMil?: Point2D;
  otherActiveIcPadsMil?: readonly Point2D[];
  boardSizeMil?: { w: number; h: number; marginMil?: number };
  capBboxCenterOffsetMil?: Point2D;
  icClearanceMil?: number;
  obstacleClearanceMil?: number;
  /** @deprecated Alias for `obstacleClearanceMil` & `icClearanceMil` when unified */
  clearanceMil?: number;
  preferAlternateRank?: number;
}

export interface DecouplingSnapSolution {
  centerMil: Point2D;
  anchorMil: Point2D;
  rectMil: Rect;
  rotationDeg: OrthogonalRotation;
  centerDistMil: number;
  powerPadDistMil: number;
  blockedEscapeCount: number;
}

function distanceToExitRectAlongNormal(
  padMil: Point2D,
  rect: Rect,
  normal: Point2D
): number {
  if (normal.x > 0.5) {
    return Math.max(0, rect.cx + rect.w / 2 - padMil.x);
  }
  if (normal.x < -0.5) {
    return Math.max(0, padMil.x - (rect.cx - rect.w / 2));
  }
  if (normal.y > 0.5) {
    return Math.max(0, rect.cy + rect.h / 2 - padMil.y);
  }
  return Math.max(0, padMil.y - (rect.cy - rect.h / 2));
}

function orderedOrthogonalNormals(
  padMil: Point2D,
  icCenterMil: Point2D,
  icRectMil: Rect
): Point2D[] {
  const vx = padMil.x - icCenterMil.x;
  const vy = padMil.y - icCenterMil.y;
  const dirs: Point2D[] = [
    { x: 1, y: 0 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 0, y: -1 },
  ];
  return dirs.sort((a, b) => {
    const exitA = distanceToExitRectAlongNormal(padMil, icRectMil, a);
    const exitB = distanceToExitRectAlongNormal(padMil, icRectMil, b);
    if (Math.abs(exitA - exitB) > 12) {
      return exitA - exitB;
    }
    const dotA = a.x * vx + a.y * vy;
    const dotB = b.x * vx + b.y * vy;
    return dotB - dotA;
  });
}

function buildSignalEscapeCorridor(sp: Point2D, icRect: Rect): Rect {
  const dEast = Math.abs(icRect.cx + icRect.w / 2 - sp.x);
  const dWest = Math.abs(sp.x - (icRect.cx - icRect.w / 2));
  const dNorth = Math.abs(icRect.cy + icRect.h / 2 - sp.y);
  const dSouth = Math.abs(sp.y - (icRect.cy - icRect.h / 2));
  const minD = Math.min(dEast, dWest, dNorth, dSouth);
  const escapeLen = 68;
  const escapeW = 18;

  if (minD === dNorth) {
    return {
      cx: sp.x,
      cy: icRect.cy + icRect.h / 2 + escapeLen / 2,
      w: escapeW,
      h: escapeLen,
    };
  }
  if (minD === dSouth) {
    return {
      cx: sp.x,
      cy: icRect.cy - icRect.h / 2 - escapeLen / 2,
      w: escapeW,
      h: escapeLen,
    };
  }
  if (minD === dEast) {
    return {
      cx: icRect.cx + icRect.w / 2 + escapeLen / 2,
      cy: sp.y,
      w: escapeLen,
      h: escapeW,
    };
  }
  return {
    cx: icRect.cx - icRect.w / 2 - escapeLen / 2,
    cy: sp.y,
    w: escapeLen,
    h: escapeW,
  };
}

function rectIntersectionArea(a: Rect, b: Rect): number {
  const ox = Math.max(
    0,
    Math.min(a.cx + a.w / 2, b.cx + b.w / 2) -
      Math.max(a.cx - a.w / 2, b.cx - b.w / 2)
  );
  const oy = Math.max(
    0,
    Math.min(a.cy + a.h / 2, b.cy + b.h / 2) -
      Math.max(a.cy - a.h / 2, b.cy - b.h / 2)
  );
  return ox * oy;
}

interface ScoredCandidate extends DecouplingSnapSolution {
  blockedAreaMil2: number;
  gndReturnDistMil: number;
  absTangentMil: number;
}

export function solveDecouplingSnap(
  input: SolveDecouplingSnapInput
): DecouplingSnapSolution | null {
  const {
    padMil,
    icCenterMil,
    icRectMil,
    capSizeMil,
    occupiedRectsMil,
    maxDistMil = DEFAULT_MAX_DECOUPLING_DIST_MIL,
    maxPowerPadDistMil,
    capPowerPadLocalMil,
    capGndPadLocalMil,
    icGndPadMil,
    otherActiveIcPadsMil = [],
    boardSizeMil,
    capBboxCenterOffsetMil = { x: 0, y: 0 },
    clearanceMil,
    icClearanceMil = clearanceMil ?? 6,
    obstacleClearanceMil = clearanceMil ?? 6,
    preferAlternateRank = 0,
  } = input;

  const effectiveMaxPowerPadDistMil = maxPowerPadDistMil ?? maxDistMil;
  const normals = orderedOrthogonalNormals(padMil, icCenterMil, icRectMil);
  const rotations: readonly OrthogonalRotation[] = [0, 90, 180, 270];
  const tangentOffsetsMil = [0, 12, -12, 24, -24, 38, -38, 54, -54, 72, -72, 86, -86];
  const radialExtraStepsMil = [0, 8, 16];

  const escapeCorridors: Rect[] = otherActiveIcPadsMil.map((sp) =>
    buildSignalEscapeCorridor(sp, icRectMil)
  );

  const candidates: ScoredCandidate[] = [];

  for (const normal of normals) {
    const isHorizontal = Math.abs(normal.x) > 0.5;
    const tangent: Point2D = { x: -normal.y, y: normal.x };

    for (const rot of rotations) {
      const rotCap = rotatedSize(capSizeMil.w, capSizeMil.h, rot);
      const capHalfAlongN = isHorizontal ? rotCap.w / 2 : rotCap.h / 2;
      const padHalfAlongN = isHorizontal
        ? (padMil.width ?? 24) / 2
        : (padMil.height ?? 24) / 2;

      const minPadDist = padHalfAlongN + capHalfAlongN + 8;
      const minIcExitDist =
        distanceToExitRectAlongNormal(padMil, icRectMil, normal) +
        capHalfAlongN +
        icClearanceMil +
        0.5;
      const baseNormalDist = Math.max(minPadDist, minIcExitDist);

      for (const extraRadial of radialExtraStepsMil) {
        const dNormal = baseNormalDist + extraRadial;
        if (dNormal > maxDistMil + 32) continue;

        for (const tOff of tangentOffsetsMil) {
          const centerMil: Point2D = {
            x: padMil.x + normal.x * dNormal + tangent.x * tOff,
            y: padMil.y + normal.y * dNormal + tangent.y * tOff,
          };
          const centerDistMil = Math.hypot(
            centerMil.x - padMil.x,
            centerMil.y - padMil.y
          );
          if (centerDistMil > maxDistMil + 1e-6) {
            continue;
          }

          const anchorMil = anchorFromCenter(
            centerMil,
            capBboxCenterOffsetMil,
            rot,
            "pcb"
          );

          let powerPadDistMil = centerDistMil;
          if (capPowerPadLocalMil) {
            const rotPwrVec = rotatePcbVector(capPowerPadLocalMil, rot);
            const pwrWorldX = anchorMil.x + rotPwrVec.x;
            const pwrWorldY = anchorMil.y + rotPwrVec.y;
            powerPadDistMil = Math.hypot(
              pwrWorldX - padMil.x,
              pwrWorldY - padMil.y
            );
            if (powerPadDistMil > effectiveMaxPowerPadDistMil + 1e-6) {
              continue;
            }
          }

          const rectMil: Rect = {
            cx: centerMil.x,
            cy: centerMil.y,
            w: rotCap.w,
            h: rotCap.h,
          };

          if (boardSizeMil) {
            const marginMil = boardSizeMil.marginMil ?? 0.3 / 0.0254;
            if (!insideBoard(rectMil, boardSizeMil.w, boardSizeMil.h, marginMil)) {
              continue;
            }
          }

          if (overlaps(rectMil, icRectMil, icClearanceMil)) {
            continue;
          }

          let collided = false;
          for (const occ of occupiedRectsMil) {
            if (overlaps(rectMil, occ, obstacleClearanceMil)) {
              collided = true;
              break;
            }
          }
          if (collided) continue;

          let blockedEscapeCount = 0;
          let blockedAreaMil2 = 0;
          for (const esc of escapeCorridors) {
            const area = rectIntersectionArea(rectMil, esc);
            if (area > 1e-3) {
              blockedEscapeCount += 1;
              blockedAreaMil2 += area;
            }
          }

          let gndReturnDistMil = 0;
          if (icGndPadMil && capGndPadLocalMil) {
            const rotGndVec = rotatePcbVector(capGndPadLocalMil, rot);
            gndReturnDistMil = Math.hypot(
              anchorMil.x + rotGndVec.x - icGndPadMil.x,
              anchorMil.y + rotGndVec.y - icGndPadMil.y
            );
          } else if (icGndPadMil) {
            gndReturnDistMil = Math.hypot(
              centerMil.x - icGndPadMil.x,
              centerMil.y - icGndPadMil.y
            );
          }

          candidates.push({
            centerMil,
            anchorMil,
            rectMil,
            rotationDeg: rot,
            centerDistMil,
            powerPadDistMil,
            blockedEscapeCount,
            blockedAreaMil2,
            gndReturnDistMil,
            absTangentMil: Math.abs(tOff),
          });
        }
      }
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => {
    if (a.blockedEscapeCount !== b.blockedEscapeCount) {
      return a.blockedEscapeCount - b.blockedEscapeCount;
    }
    if (Math.abs(a.blockedAreaMil2 - b.blockedAreaMil2) > 1) {
      return a.blockedAreaMil2 - b.blockedAreaMil2;
    }
    if (Math.abs(a.powerPadDistMil - b.powerPadDistMil) > 0.5) {
      return a.powerPadDistMil - b.powerPadDistMil;
    }
    if (Math.abs(a.gndReturnDistMil - b.gndReturnDistMil) > 1.0) {
      return a.gndReturnDistMil - b.gndReturnDistMil;
    }
    if (Math.abs(a.centerDistMil - b.centerDistMil) > 0.5) {
      return a.centerDistMil - b.centerDistMil;
    }
    if (a.absTangentMil !== b.absTangentMil) {
      return a.absTangentMil - b.absTangentMil;
    }
    return a.rotationDeg - b.rotationDeg;
  });

  const idx =
    preferAlternateRank > 0 && candidates.length > 1
      ? Math.min(preferAlternateRank, candidates.length - 1)
      : 0;
  const winner = candidates[idx]!;
  return {
    centerMil: winner.centerMil,
    anchorMil: winner.anchorMil,
    rectMil: winner.rectMil,
    rotationDeg: winner.rotationDeg,
    centerDistMil: winner.centerDistMil,
    powerPadDistMil: winner.powerPadDistMil,
    blockedEscapeCount: winner.blockedEscapeCount,
  };
}
