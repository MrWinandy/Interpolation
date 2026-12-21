// Pure curve math: no DOM access, so it can be unit-tested in Node.

export interface Vec {
    x: number;
    y: number;
}

export interface Point extends Vec {
    id: number;
    /** Manual tangent. When undefined the Catmull-Rom (auto) tangent is used. */
    tangent?: Vec;
}

/** One cubic Hermite piece from p0 to p1 with end tangents m0, m1 (parameter u in [0, 1]). */
export interface Segment {
    p0: Vec;
    p1: Vec;
    m0: Vec;
    m1: Vec;
}

export type Cubic = [a: number, b: number, c: number, d: number]; // a u³ + b u² + c u + d

export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec, s: number): Vec => ({ x: a.x * s, y: a.y * s });
export const length = (a: Vec): number => Math.hypot(a.x, a.y);

/**
 * A tangent may be at most this many times the shorter of the point's two neighbouring
 * chords. Longer tangents make the curve overshoot and loop on short segments.
 */
export const MAX_TANGENT_RATIO = 1.5;

/** Points in curve order: by x, ties broken by id so the order is stable. */
export function sortByX<T extends Point>(points: readonly T[]): T[] {
    return [...points].sort((a, b) => a.x - b.x || a.id - b.id);
}

export function clampLength(v: Vec, max: number): Vec {
    const l = length(v);
    return l <= max ? v : scale(v, max / l);
}

/** Longest tangent allowed at sorted[i]. The same limit applies on both sides of the point, so the curve stays C1. */
export function maxTangentAt(sorted: readonly Vec[], i: number): number {
    const chords: number[] = [];
    if (i > 0) chords.push(length(sub(sorted[i], sorted[i - 1])));
    if (i < sorted.length - 1) chords.push(length(sub(sorted[i + 1], sorted[i])));
    if (chords.length === 0) return Infinity;
    return Math.max(1e-9, MAX_TANGENT_RATIO * Math.min(...chords));
}

/** Catmull-Rom tangent at sorted[i]; one-sided differences at the two ends. */
export function autoTangentAt(sorted: readonly Vec[], i: number, tension = 0): Vec {
    const n = sorted.length;
    if (n < 2) return { x: 0, y: 0 };
    const k = 1 - tension;
    if (i === 0) return scale(sub(sorted[1], sorted[0]), k);
    if (i === n - 1) return scale(sub(sorted[n - 1], sorted[n - 2]), k);
    return scale(sub(sorted[i + 1], sorted[i - 1]), k / 2);
}

/**
 * The tangent actually used at every point (manual or auto, always clamped), keyed by id.
 * The canvas, the table and every export read tangents from here, so they always agree.
 */
export function resolveTangents(points: readonly Point[], tension = 0): Map<number, Vec> {
    const sorted = sortByX(points);
    const out = new Map<number, Vec>();
    sorted.forEach((p, i) => {
        const raw = p.tangent ?? autoTangentAt(sorted, i, tension);
        out.set(p.id, clampLength(raw, maxTangentAt(sorted, i)));
    });
    return out;
}

/** Clamp a tangent the user is setting on point `id` with the same rule as resolveTangents. */
export function clampTangentFor(points: readonly Point[], id: number, v: Vec): Vec {
    const sorted = sortByX(points);
    const i = sorted.findIndex(p => p.id === id);
    return i < 0 ? v : clampLength(v, maxTangentAt(sorted, i));
}

/**
 * The pieces of the curve. With smooth = false both tangents of a piece are its chord,
 * which makes the Hermite piece an exact straight line traversed at constant speed.
 */
export function buildSegments(points: readonly Point[], smooth: boolean): Segment[] {
    const sorted = sortByX(points);
    const tangents = resolveTangents(sorted);
    const segments: Segment[] = [];
    for (let i = 0; i + 1 < sorted.length; i++) {
        const p0 = { x: sorted[i].x, y: sorted[i].y };
        const p1 = { x: sorted[i + 1].x, y: sorted[i + 1].y };
        const chord = sub(p1, p0);
        segments.push({
            p0,
            p1,
            m0: smooth ? tangents.get(sorted[i].id)! : chord,
            m1: smooth ? tangents.get(sorted[i + 1].id)! : chord,
        });
    }
    return segments;
}

export function hermite(s: Segment, u: number): Vec {
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    return {
        x: h00 * s.p0.x + h10 * s.m0.x + h01 * s.p1.x + h11 * s.m1.x,
        y: h00 * s.p0.y + h10 * s.m0.y + h01 * s.p1.y + h11 * s.m1.y,
    };
}

/** Polynomial coefficients of a segment, per axis: P(u) = a u³ + b u² + c u + d. */
export function cubicCoefficients(s: Segment): { x: Cubic; y: Cubic } {
    const axis = (p0: number, p1: number, m0: number, m1: number): Cubic => [
        2 * p0 - 2 * p1 + m0 + m1,
        -3 * p0 + 3 * p1 - 2 * m0 - m1,
        m0,
        p0,
    ];
    return {
        x: axis(s.p0.x, s.p1.x, s.m0.x, s.m1.x),
        y: axis(s.p0.y, s.p1.y, s.m0.y, s.m1.y),
    };
}

/** The same segment as a cubic Bézier: control points sit at p0 + m0/3 and p1 − m1/3. */
export function toBezier(s: Segment): [Vec, Vec, Vec, Vec] {
    return [s.p0, add(s.p0, scale(s.m0, 1 / 3)), sub(s.p1, scale(s.m1, 1 / 3)), s.p1];
}

/** Sample the whole curve with `stepsPerSegment` steps per piece (join points not repeated). */
export function sampleCurve(segments: readonly Segment[], stepsPerSegment: number): Vec[] {
    const steps = Math.max(1, Math.round(stepsPerSegment));
    const out: Vec[] = [];
    segments.forEach((s, i) => {
        for (let k = i === 0 ? 0 : 1; k <= steps; k++) out.push(hermite(s, k / steps));
    });
    return out;
}

/** Slope dy/dx of a tangent, or Infinity when it is vertical. */
export function slopeOf(t: Vec): number {
    return Math.abs(t.x) < 1e-12 ? Infinity : t.y / t.x;
}

/** A tangent with the given slope and length, pointing in the +x direction. */
export function tangentFromSlope(slope: number, len: number): Vec {
    const d = Math.hypot(1, slope);
    return { x: len / d, y: (len * slope) / d };
}

export function snapValue(v: number, step: number): number {
    const r = Math.round(v / step) * step;
    // Remove float noise such as 0.30000000000000004
    return Number(r.toFixed(10));
}

export function snapVec(v: Vec, step: number): Vec {
    return { x: snapValue(v.x, step), y: snapValue(v.y, step) };
}
