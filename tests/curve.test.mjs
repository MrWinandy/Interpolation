// Run with: npm test   (compiles, then runs node --test)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    autoTangentAt, buildSegments, cubicCoefficients, hermite, length, resolveTangents, sampleCurve,
    slopeOf, snapValue, sortByX, tangentFromSlope, toBezier,
} from "../dist/geometry.js";
import { exportCurve, pgfPolynomial, polynomial } from "../dist/export.js";
import { decodePoints, encodePoints, Store } from "../dist/state.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const pts = (...xy) => xy.map(([x, y], i) => ({ id: i + 1, x, y }));
const sample = pts([-4, 0], [-3, 2], [0, -1], [6, 3]);

test("Catmull-Rom tangents", () => {
    const s = sortByX(sample);
    assert.deepEqual(autoTangentAt(s, 0), { x: 1, y: 2 });
    assert.deepEqual(autoTangentAt(s, 1), { x: 2, y: -0.5 });
    assert.deepEqual(autoTangentAt(s, 3), { x: 6, y: 4 });
});

test("auto tangents are clamped to 1.5 × the shorter chord; manual ones are not", () => {
    const t = resolveTangents(sample);
    assert.deepEqual(t.get(4), { x: 6, y: 4 }); // under its limit: unchanged
    // (0,0),(0.5,0),(10,0): Catmull-Rom at the middle is (5,0), limit is 1.5 × 0.5
    close(length(resolveTangents(pts([0, 0], [0.5, 0], [10, 0])).get(2)), 0.75);
    const manual = [{ ...sample[0], tangent: { x: 100, y: 0 } }, ...sample.slice(1)];
    assert.deepEqual(resolveTangents(manual).get(1), { x: 100, y: 0 });
});

test("the curve passes through every point and is C1 at the joins", () => {
    const segs = buildSegments(sample, true);
    segs.forEach((s, i) => {
        assert.deepEqual(hermite(s, 0), s.p0);
        close(hermite(s, 1).x, s.p1.x);
        close(hermite(s, 1).y, s.p1.y);
        if (i > 0) assert.deepEqual(s.m0, segs[i - 1].m1);
    });
});

test("default sample has no loops (x never decreases)", () => {
    const xs = sampleCurve(buildSegments(sample, true), 64).map(p => p.x);
    for (let i = 1; i < xs.length; i++) assert.ok(xs[i] >= xs[i - 1] - 1e-9);
});

test("linear mode gives straight segments", () => {
    for (const s of buildSegments(sample, false)) {
        const mid = hermite(s, 0.5);
        close(mid.x, (s.p0.x + s.p1.x) / 2);
        close(mid.y, (s.p0.y + s.p1.y) / 2);
    }
});

test("Bézier and polynomial forms match the Hermite curve", () => {
    for (const s of buildSegments(sample, true)) {
        const [p0, c1, c2, p1] = toBezier(s);
        const { x, y } = cubicCoefficients(s);
        for (const u of [0, 0.25, 0.5, 0.9, 1]) {
            const h = hermite(s, u);
            const v = 1 - u;
            close(v ** 3 * p0.x + 3 * v * v * u * c1.x + 3 * v * u * u * c2.x + u ** 3 * p1.x, h.x);
            close(x[0] * u ** 3 + x[1] * u ** 2 + x[2] * u + x[3], h.x);
            close(y[0] * u ** 3 + y[1] * u ** 2 + y[2] * u + y[3], h.y);
        }
    }
});

test("slope helpers", () => {
    const t = tangentFromSlope(2, Math.sqrt(5));
    close(t.x, 1);
    close(t.y, 2);
    close(slopeOf(t), 2);
    assert.equal(slopeOf({ x: 0, y: 1 }), Infinity);
    assert.equal(snapValue(0.1 + 0.2, 0.1), 0.3);
});

test("polynomial formatting", () => {
    assert.equal(polynomial([0, 0, 2, -4], "t"), "2 t - 4");
    assert.equal(polynomial([-1, 0.5, 0, 0], "(t - 1)"), "-(t - 1)^3 + 0.5 (t - 1)^2");
    assert.equal(polynomial([0, 0, 0, 0], "t"), "0");
});

test("parametric export evaluates to the drawn curve", () => {
    const res = exportCurve("parametric", sample, true, 48);
    assert.ok(res.ok);
    const m = /^Curve\((.*), t, 0, 3\)$/.exec(res.text);
    assert.ok(m, res.text);
    // Turn the GeoGebra expression into JS: If(c1, v1, c2, v2, else) → nested ternaries
    const js = m[1]
        .replace(/\^/g, "**")
        .replace(/(\d|\))\s+(t|\()/g, "$1*$2");
    const If = (...a) => { for (let i = 0; i + 1 < a.length; i += 2) if (a[i]) return a[i + 1]; return a[a.length - 1]; };
    const [fx, fy] = splitTopLevel(js).map(e => new Function("t", "If", `return ${e}`));
    const samples = sampleCurve(buildSegments(sample, true), 10);
    samples.forEach((p, k) => {
        const t = Math.min(k / 10, 3 - 1e-12);
        close(fx(t, If), p.x, 1e-5);
        close(fy(t, If), p.y, 1e-5);
    });
});

test("exports need enough points", () => {
    assert.equal(exportCurve("polyline", pts([0, 0]), true, 10).ok, false);
    const csv = exportCurve("csv", pts([0, 0], [1, 1]), false, 2);
    assert.ok(csv.ok);
    assert.equal(csv.text, "x,y\n0,0\n0.5,0.5\n1,1");
});

test("pgfplots export: one exact \\addplot per segment", () => {
    assert.equal(pgfPolynomial([-1, 0, 0.5, 2], "\\t"), "-1*\\t^3 + 0.5*\\t + 2");
    const res = exportCurve("latex", sample, true, 40);
    assert.ok(res.ok);
    const plots = res.text.split("\n").filter(l => l.startsWith("\\addplot"));
    assert.equal(plots.length, 3);
    assert.ok(plots[0].includes("forget plot") && !plots[2].includes("forget plot"));
    const segs = buildSegments(sample, true);
    plots.forEach((line, i) => {
        const m = /\(\{(.*)\}, \{(.*)\}\);$/.exec(line);
        assert.ok(m, line);
        const [fx, fy] = [m[1], m[2]].map(e => new Function("t", `return ${e.replace(/\\t/g, "t").replace(/\^/g, "**")}`));
        for (const u of [0, 0.3, 1]) {
            close(fx(u), hermite(segs[i], u).x, 1e-5);
            close(fy(u), hermite(segs[i], u).y, 1e-5);
        }
    });
});

test("share/save encoding round-trips", () => {
    const withTangent = [...sample.slice(0, 3), { ...sample[3], tangent: { x: 1.25, y: -2 } }];
    const text = encodePoints(withTangent);
    assert.equal(text, "-4,0;-3,2;0,-1;6,3,1.25,-2");
    assert.deepEqual(decodePoints(text), withTangent);
    assert.equal(decodePoints("1,2;oops"), null);
});

test("store: undo/redo and gestures", () => {
    const store = new Store();
    const a = store.addPoint({ x: 0, y: 0 });
    store.addPoint({ x: 1, y: 1 });
    store.beginGesture();
    store.movePoint(a.id, { x: 0.5, y: 0 });
    store.movePoint(a.id, { x: 0.7, y: 0 });
    store.endGesture();
    assert.equal(store.points[0].x, 0.7);
    store.undo(); // the whole drag is one step
    assert.equal(store.points[0].x, 0);
    store.undo();
    assert.equal(store.points.length, 1);
    store.redo();
    store.redo();
    assert.equal(store.points[0].x, 0.7);
    assert.equal(store.canRedo, false);
});

function splitTopLevel(s) {
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
        if (s[i] === "(") depth++;
        else if (s[i] === ")") depth--;
        else if (s[i] === "," && depth === 0) return [s.slice(0, i), s.slice(i + 1)];
    }
    throw new Error("no top-level comma");
}
