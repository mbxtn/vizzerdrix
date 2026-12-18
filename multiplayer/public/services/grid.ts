import { CARD_ASPECT_RATIO, type Point } from '@shared/types';

/** Base grid step in normalized card-width units (0.25 * 80px = 20px at default zoom). */
export const GRID_STEP_UNITS = 0.25;

export function unitsToPx(units: number, cardWidthPx: number): number {
    return Math.round(units * cardWidthPx);
}

export function pxToUnits(px: number, cardWidthPx: number): number {
    return Number((px / Math.max(1, cardWidthPx)).toFixed(4));
}

export function cardHeightPx(cardWidthPx: number): number {
    return Math.round(cardWidthPx * CARD_ASPECT_RATIO);
}

export function snapPointUnits(pt: Point, snapEnabled: boolean): Point {
    if (!snapEnabled) {
        return {
            x: Math.max(0, Number(pt.x.toFixed(4))),
            y: Math.max(0, Number(pt.y.toFixed(4))),
        };
    }
    return {
        x: Math.max(0, Math.round(pt.x / GRID_STEP_UNITS) * GRID_STEP_UNITS),
        y: Math.max(0, Math.round(pt.y / GRID_STEP_UNITS) * GRID_STEP_UNITS),
    };
}

export function getGridStepPx(cardWidthPx: number): number {
    return Math.max(4, Math.round(cardWidthPx * GRID_STEP_UNITS));
}
