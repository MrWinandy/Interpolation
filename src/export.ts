// Export the curve as GeoGebra commands or CSV. Pure functions: no DOM access.

import { buildSegments, cubicCoefficients, sampleCurve, sortByX, type Cubic, type Point } from "./geometry.js";

export type ExportFormat = "parametric" | "polyline" | "spline" | "csv";

export interface FormatInfo {
    label: string;
    description: string;
    usesSamples: boolean;
    filename: string;
}

export const FORMATS: Record<ExportFormat, FormatInfo> = {
    parametric: {
        label: "Curve",
        description: "Exact piecewise-cubic Curve(x(t), y(t), t, 0, n). Paste it into GeoGebra's Input Bar.",
        usesSamples: false,
        filename: "curve-geogebra.txt",
    },
    polyline: {
        label: "Polyline",
        description: "The curve sampled into a Polyline. Paste it into GeoGebra's Input Bar.",
        usesSamples: true,
        filename: "polyline-geogebra.txt",
    },
    spline: {
        label: "Spline",
        description: "GeoGebra's own Spline through your points. It ignores your tangents, so it differs from the curve shown.",
        usesSamples: false,
        filename: "spline-geogebra.txt",
    },
    csv: {
        label: "CSV",
        description: "Sampled x,y values with a header row, for spreadsheets or other tools.",
        usesSamples: true,
        filename: "curve-points.csv",
    },
};

export type ExportResult = { ok: true; text: string } | { ok: false; message: string };

export function exportCurve(format: ExportFormat, points: readonly Point[], smooth: boolean, samples: number): ExportResult {
    const sorted = sortByX(points);
    const minPoints = format === "spline" ? 3 : 2;
    if (sorted.length < minPoints) {
        return { ok: false, message: `Add at least ${minPoints} points to export a ${FORMATS[format].label.toLowerCase()}.` };
    }
    const segments = buildSegments(sorted, smooth);
    switch (format) {
        case "parametric":
            return { ok: true, text: toParametric(segments.map(cubicCoefficients)) };
        case "polyline":
            return { ok: true, text: `Polyline(${pointList(sampleCurve(segments, samples))})` };
        case "spline":
            return { ok: true, text: `Spline(${pointList(sorted)})` };
        case "csv":
            return { ok: true, text: ["x,y", ...sampleCurve(segments, samples).map(p => `${num(p.x)},${num(p.y)}`)].join("\n") };
    }
}

/** Number for output: up to 6 decimals, no trailing zeros, never "-0". */
export function num(v: number, decimals = 6): string {
    const r = Number(v.toFixed(decimals));
    return Object.is(r, -0) ? "0" : String(r);
}

function pointList(pts: readonly { x: number; y: number }[]): string {
    return "{" + pts.map(p => `(${num(p.x)}, ${num(p.y)})`).join(", ") + "}";
}

/** a u³ + b u² + c u + d written out readably, dropping zero terms. */
export function polynomial(c: Cubic, u: string): string {
    const terms: string[] = [];
    c.forEach((coef, i) => {
        const power = 3 - i;
        const abs = Number(Math.abs(coef).toFixed(6));
        if (abs === 0) return;
        const sign = coef < 0 ? "-" : "+";
        let body: string;
        if (power === 0) body = num(abs);
        else {
            const variable = power === 1 ? u : `${u}^${power}`;
            body = abs === 1 ? variable : `${num(abs)} ${variable}`;
        }
        terms.push(terms.length === 0 ? (sign === "-" ? `-${body}` : body) : ` ${sign} ${body}`);
    });
    return terms.length ? terms.join("") : "0";
}

/** Curve(x(t), y(t), t, 0, n): piece i covers t in [i, i + 1] with local parameter t − i. */
function toParametric(coefs: { x: Cubic; y: Cubic }[]): string {
    const n = coefs.length;
    const local = (i: number) => (i === 0 ? "t" : `(t - ${i})`);
    const piecewise = (axis: "x" | "y") => {
        const pieces = coefs.map((c, i) => polynomial(c[axis], local(i)));
        if (n === 1) return pieces[0];
        // GeoGebra's If(c1, v1, c2, v2, …, else)
        const args: string[] = [];
        for (let i = 0; i < n - 1; i++) args.push(`t < ${i + 1}`, pieces[i]);
        args.push(pieces[n - 1]);
        return `If(${args.join(", ")})`;
    };
    return `Curve(${piecewise("x")}, ${piecewise("y")}, t, 0, ${n})`;
}
