
// Assume Plotly is globally available from CDN
declare const Plotly: any;

type Point = {
    id: number;
    x: number;
    y: number;
    // Manual tangent vector (in data units). If undefined, auto tangent is used.
    tx?: number;
    ty?: number;
};

type Vec = { x: number; y: number };

const plotDiv = document.getElementById("plot") as HTMLDivElement;
const pointsPanel = document.getElementById("pointsPanel") as HTMLDivElement;

const resetBtn = document.getElementById("resetBtn") as HTMLButtonElement;
const splineToggle = document.getElementById("splineToggle") as HTMLInputElement;
const editTangents = document.getElementById("editTangents") as HTMLInputElement;

const snapGrid = document.getElementById("snapGrid") as HTMLInputElement;
const gridStepInput = document.getElementById("gridStep") as HTMLInputElement;
const gridStepValue = document.getElementById("gridStepValue") as HTMLSpanElement;

let points: Point[] = [];
let nextId = 1;

// ---- Drag state ----
let draggingHandlePointId: number | null = null;
let draggingPointId: number | null = null;

// For click-suppression after a drag (works for mouse/touch/pen)
let isPointerDown = false;
let dragDistanceSq = 0;
let lastPointerPos: { x: number; y: number } | null = null;
let suppressNextClick = false;

// Picking tolerances in screen pixels, so picking feels the same at any zoom level
const HANDLE_TOL = 10;
const POINT_TOL = 10;

// Catmull-Rom tension: 0 = standard Catmull-Rom, 1 = zero tangents
const TENSION = 0;

// At most this many grid lines per axis; the snap step can be finer than the drawn grid
const MAX_GRID_LINES = 50;

// ------- Plotly setup -------
const layout: any = {
    margin: { l: 50, r: 20, t: 30, b: 50 },
    hovermode: false,
    xaxis: { tickmode: "linear", dtick: 1, showgrid: true, range: [-10, 10], gridcolor: "#eee" },
    yaxis: { tickmode: "linear", dtick: 1, showgrid: true, range: [-5, 5], gridcolor: "#eee" },
    gridwidth:1,
    showgrid: true,
    showlegend: false,
    dragmode: "pan",
    //width: plotDiv.clientWidth,
    //height: plotDiv.clientWidth,
};

const traceCurve: any = {
    x: [],
    y: [],
    mode: "lines",
    line: { color: "#ff7f0e", width: 3 }, // custom Hermite curve
    name: "Curve",
};

const traceMarkers: any = {
    x: [],
    y: [],
    mode: "markers",
    marker: { color: "#1f77b4", size: 8 },
    name: "Points",
};

const traceHandles: any = {
    x: [],
    y: [],
    mode: "markers",
    marker: { color: "#ff7f0e", size: 8, symbol: "square" },
    name: "Handles",
    visible: true,
};

const traceHandleLinks: any = {
    x: [],
    y: [],
    mode: "lines",
    line: { color: "#ff7f0e", width: 1, dash: "dot" },
    name: "Handle Links",
    visible: true,
};

const config = {
    displayModeBar: true,
    scrollZoom: true,         // wheel zoom enabled
    doubleClick: false,       // no double-click autoscale
    modeBarButtonsToRemove: [
        'zoom2d', 'pan2d', 'select2d', 'lasso2d',
        'zoomIn2d', 'zoomOut2d', 'autoScale2d', 'resetScale2d'
    ],
    responsive: true,
};

Plotly.newPlot(plotDiv, [traceCurve, traceMarkers, traceHandleLinks, traceHandles], layout, config);

// ------- Math helpers -------

function H00(t: number) { return 2*t*t*t - 3*t*t + 1; }
function H10(t: number) { return t*t*t - 2*t*t + t; }
function H01(t: number) { return -2*t*t*t + 3*t*t; }
function H11(t: number) { return t*t*t - t*t; }

function add(a: Vec, b: Vec): Vec { return { x: a.x + b.x, y: a.y + b.y }; }
function mul(a: Vec, s: number): Vec { return { x: a.x * s, y: a.y * s }; }
function sub(a: Vec, b: Vec): Vec { return { x: a.x - b.x, y: a.y - b.y }; }
function len(a: Vec): number { return Math.hypot(a.x, a.y); }

function clampMagnitude(h: Vec, maxMag: number): Vec {
    const mag = len(h);
    if (mag <= maxMag) return h;
    return mul(h, maxMag / mag);
}

// Points ordered by x; ties broken by id so the order is stable.
function sortedPoints(): Point[] {
    return points.slice().sort((a, b) => a.x - b.x || a.id - b.id);
}

// Longest tangent allowed at sorted[i]: 1.5 × the shorter of its neighbouring chords.
// One limit per point (not per segment) keeps the tangent identical on both sides of the
// point, so the curve stays C1, and stops long tangents from looping on short segments.
function maxTangentAt(sorted: Point[], i: number): number {
    const p = sorted[i];
    const chords: number[] = [];
    if (i > 0) chords.push(len(sub(p, sorted[i - 1])));
    if (i < sorted.length - 1) chords.push(len(sub(sorted[i + 1], p)));
    if (chords.length === 0) return Infinity;
    return Math.max(0.0001, 1.5 * Math.min(...chords));
}

// Catmull-Rom tangent for sorted[i] (before clamping).
function autoTangentAt(sorted: Point[], i: number): Vec {
    const n = sorted.length;
    if (n < 2) return { x: 0, y: 0 };
    const k = 1 - TENSION;
    if (i === 0) return mul(sub(sorted[1], sorted[0]), k);
    if (i === n - 1) return mul(sub(sorted[n - 1], sorted[n - 2]), k);
    return mul(sub(sorted[i + 1], sorted[i - 1]), k / 2);
}

// The tangent actually used for every point: the manual one if set, else Catmull-Rom,
// always clamped. The curve, the handles, the table and every export use this one map.
function resolveTangents(sorted: Point[]): Record<number, Vec> {
    const m: Record<number, Vec> = {};
    sorted.forEach((p, i) => {
        const raw = isManual(p) ? { x: p.tx!, y: p.ty! } : autoTangentAt(sorted, i);
        m[p.id] = clampMagnitude(raw, maxTangentAt(sorted, i));
    });
    return m;
}

function isManual(p: Point): boolean {
    return p.tx !== undefined && p.ty !== undefined;
}

// Clamp a tangent the user is setting on p, using the same rule as resolveTangents.
function clampTangentFor(p: Point, h: Vec): Vec {
    const sorted = sortedPoints();
    const i = sorted.findIndex(s => s.id === p.id);
    return i < 0 ? h : clampMagnitude(h, maxTangentAt(sorted, i));
}

type Segment = { p0: Vec; p1: Vec; m0: Vec; m1: Vec };

// The Hermite segments of the current curve. With "Smooth spline" off both tangents are
// the chord, which makes the Hermite segment an exact straight line.
function buildSegments(): Segment[] {
    const sorted = sortedPoints();
    const tangents = resolveTangents(sorted);
    const smooth = splineToggle.checked;
    const segs: Segment[] = [];
    for (let i = 0; i + 1 < sorted.length; i++) {
        const p0 = { x: sorted[i].x, y: sorted[i].y };
        const p1 = { x: sorted[i + 1].x, y: sorted[i + 1].y };
        const chord = sub(p1, p0);
        segs.push({
            p0, p1,
            m0: smooth ? tangents[sorted[i].id] : chord,
            m1: smooth ? tangents[sorted[i + 1].id] : chord,
        });
    }
    return segs;
}

// ------- Grid snapping -------

function gridStep(): number {
    const v = parseFloat(gridStepInput.value);
    return isFinite(v) && v > 0 ? v : 1;
}

function snapVal(v: number, step: number): number {
    return Math.round(v / step) * step;
}

function snapPoint(p: Vec, step: number): Vec {
    return { x: snapVal(p.x, step), y: snapVal(p.y, step) };
}

function snapIfEnabled(p: Vec, shiftBypass: boolean): Vec {
    if (!snapGrid.checked || shiftBypass) return p;
    return snapPoint(p, gridStep());
}

// Grid-line spacing for an axis: the snap step, or a multiple of it when the snap step
// would draw more than MAX_GRID_LINES lines across the visible range.
function tickSpacing(range: number[] | undefined): number {
    const step = gridStep();
    const span = range && range.length === 2 ? Math.abs(range[1] - range[0]) : 20;
    return step * Math.max(1, Math.ceil(span / step / MAX_GRID_LINES));
}

// Layout for the next Plotly.react call. It is a new object built from the plot's current
// layout, so Plotly sees the dtick change and keeps the user's pan and zoom.
function nextLayout(): any {
    const cur = (plotDiv as any).layout ?? layout;
    return {
        ...cur,
        xaxis: { ...cur.xaxis, dtick: tickSpacing(cur.xaxis?.range) },
        yaxis: { ...cur.yaxis, dtick: tickSpacing(cur.yaxis?.range) },
    };
}

// ------- Rendering -------

function redraw(renderPanel = true) {
    const sorted = sortedPoints();
    const tangents = resolveTangents(sorted);

    const curveXs: number[] = [];
    const curveYs: number[] = [];
    const steps = splineToggle.checked ? 48 : 1;

    buildSegments().forEach((s, i) => {
        const seg = sampleHermiteSegment(s.p0, s.p1, s.m0, s.m1, steps);
        const startIdx = (i === 0) ? 0 : 1;
        for (let k = startIdx; k < seg.length; k++) {
            curveXs.push(seg[k].x);
            curveYs.push(seg[k].y);
        }
    });

    const markerXs = sorted.map(p => p.x);
    const markerYs = sorted.map(p => p.y);

    const showHandles = !!editTangents.checked;
    const handleXs: number[] = [];
    const handleYs: number[] = [];
    const linkXs: number[] = [];
    const linkYs: number[] = [];

    if (showHandles) {
        for (const p of sorted) {
            const tVec = tangents[p.id];
            const hx = p.x + tVec.x;
            const hy = p.y + tVec.y;
            handleXs.push(hx);
            handleYs.push(hy);
            linkXs.push(p.x, hx, NaN);
            linkYs.push(p.y, hy, NaN);
        }
    }

    Plotly.react(plotDiv, [
        { ...traceCurve, x: curveXs, y: curveYs },
        { ...traceMarkers, x: markerXs, y: markerYs },
        { ...traceHandleLinks, x: linkXs, y: linkYs, visible: showHandles },
        { ...traceHandles, x: handleXs, y: handleYs, visible: showHandles },
    ], nextLayout());

    // Render editable list below (skipped while dragging; redrawn on pointerup)
    if (renderPanel) renderPointsPanel(sorted, tangents);
}

// Keep the grid spacing sensible when the user zooms or pans.
(plotDiv as any).on("plotly_relayout", () => {
    const cur = (plotDiv as any).layout;
    const dx = tickSpacing(cur.xaxis?.range);
    const dy = tickSpacing(cur.yaxis?.range);
    if (cur.xaxis?.dtick !== dx || cur.yaxis?.dtick !== dy) {
        Plotly.relayout(plotDiv, { "xaxis.dtick": dx, "yaxis.dtick": dy });
    }
});

// ------- Coordinate conversion & picking -------

function eventToDataCoords(ev: MouseEvent | PointerEvent): Vec | null {
    const full = (plotDiv as any)._fullLayout;
    if (!full || !full.xaxis || !full.yaxis) return null;

    const rect = plotDiv.getBoundingClientRect();
    const xPixel = ev.clientX - rect.left;
    const yPixel = ev.clientY - rect.top;

    // _size holds the real plot-area offsets (they differ from margin once Plotly auto-margins)
    const size = full._size;
    if (!size || typeof size.w !== "number" || typeof size.h !== "number") return null;
    const { w, h } = size;

    const innerX = xPixel - (size.l ?? 0);
    const innerY = yPixel - (size.t ?? 0);

    if (innerX < 0 || innerY < 0 || innerX > w || innerY > h) return null;

    const pxToX = full.xaxis.p2c ?? full.xaxis.p2l;
    const pxToY = full.yaxis.p2c ?? full.yaxis.p2l;
    if (typeof pxToX !== "function" || typeof pxToY !== "function") return null;

    const x = pxToX(innerX);
    const y = pxToY(innerY);
    return (typeof x === "number" && typeof y === "number") ? { x, y } : null;
}

function currentTangents(): Record<number, Vec> {
    return resolveTangents(sortedPoints());
}

// Screen distance in pixels between two points given in data units.
function pixelDistance(a: Vec, b: Vec): number {
    const full = (plotDiv as any)._fullLayout;
    const xa = full?.xaxis, ya = full?.yaxis;
    if (!xa?.l2p || !ya?.l2p) return Infinity;
    return Math.hypot(xa.l2p(a.x) - xa.l2p(b.x), ya.l2p(a.y) - ya.l2p(b.y));
}

// Find nearest handle to mouse (tolerance in pixels)
function findNearestHandle(mouse: Vec, tol = HANDLE_TOL): { id: number; dist: number } | null {
    const tangents = currentTangents();
    let best: { id: number; dist: number } | null = null;

    for (const p of points) {
        const t = tangents[p.id];
        const d = pixelDistance(mouse, { x: p.x + t.x, y: p.y + t.y });
        if (best === null || d < best.dist) best = { id: p.id, dist: d };
    }

    return (best && best.dist <= tol) ? best : null;
}

// Find nearest point to mouse (tolerance in pixels)
function findNearestPoint(mouse: Vec, tol = POINT_TOL): { id: number; dist: number } | null {
    let best: { id: number; dist: number } | null = null;
    for (const p of points) {
        const d = pixelDistance(mouse, p);
        if (best === null || d < best.dist) best = { id: p.id, dist: d };
    }
    return (best && best.dist <= tol) ? best : null;
}

// ------- Deletion helpers -------

function deleteNearestPoint(mouse: Vec, tol = POINT_TOL): boolean {
    const pick = findNearestPoint(mouse, tol);
    if (!pick) return false;
    points = points.filter(pt => pt.id !== pick.id);
    return true;
}

function clearNearestHandle(mouse: Vec, tol = HANDLE_TOL): boolean {
    const pick = findNearestHandle(mouse, tol);
    if (!pick) return false;
    const p = points.find(pt => pt.id === pick.id);
    if (!p) return false;
    p.tx = undefined;
    p.ty = undefined;
    return true;
}

// Sample Hermite segment between p0 and p1 with tangents m0, m1
function sampleHermiteSegment(p0: Vec, p1: Vec, m0: Vec, m1: Vec, steps = 32): Vec[] {
    const pts: Vec[] = [];
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const b0 = H00(t), b1 = H10(t), b2 = H01(t), b3 = H11(t);
        const p = add(add(mul(p0, b0), mul(m0, b1)), add(mul(p1, b2), mul(m1, b3)));
        pts.push(p);
    }
    return pts;
}

// ------- Interactions (Pointer Events) -------

plotDiv.addEventListener("pointerdown", (ev: PointerEvent) => {
    isPointerDown = true;
    dragDistanceSq = 0;
    lastPointerPos = { x: ev.clientX, y: ev.clientY };

    const dataPos = eventToDataCoords(ev);
    if (!dataPos) return;

    if (editTangents.checked) {
        const h = findNearestHandle(dataPos, HANDLE_TOL);
        const p = findNearestPoint(dataPos, POINT_TOL);

        let picked: "handle" | "point" | null = null;
        if (h && p) picked = (h.dist <= p.dist) ? "handle" : "point";
        else if (h) picked = "handle";
        else if (p) picked = "point";

        if (picked === "handle" && h) {
            draggingHandlePointId = h.id;
        } else if (picked === "point" && p) {
            draggingPointId = p.id;
        }

        if (picked) {
            plotDiv.setPointerCapture(ev.pointerId);
            ev.preventDefault();
        }
    }
});

plotDiv.addEventListener("pointermove", (ev: PointerEvent) => {
    if (!isPointerDown) return;

    if (lastPointerPos) {
        const dx = ev.clientX - lastPointerPos.x;
        const dy = ev.clientY - lastPointerPos.y;
        dragDistanceSq += dx * dx + dy * dy;
        lastPointerPos = { x: ev.clientX, y: ev.clientY };
    }

    const mouse = eventToDataCoords(ev);
    if (!mouse) return;

    const shiftBypass = !!ev.shiftKey;

    // Dragging a handle
    if (draggingHandlePointId !== null) {
        const p = points.find(pt => pt.id === draggingHandlePointId);
        if (!p) return;

        const target = snapIfEnabled(mouse, shiftBypass);
        const h = clampTangentFor(p, { x: target.x - p.x, y: target.y - p.y });

        p.tx = h.x;
        p.ty = h.y;
        redraw(false);
        return;
    }

    // Dragging a point
    if (draggingPointId !== null) {
        const p = points.find(pt => pt.id === draggingPointId);
        if (!p) return;

        const snapped = snapIfEnabled(mouse, shiftBypass);
        p.x = snapped.x;
        p.y = snapped.y;
        redraw(false);
    }
});

plotDiv.addEventListener("pointerup", (ev: PointerEvent) => {
    isPointerDown = false;
    lastPointerPos = null;

    const DRAG_SUPPRESS_THRESHOLD_SQ = 25; // ~5px
    if (dragDistanceSq >= DRAG_SUPPRESS_THRESHOLD_SQ) {
        suppressNextClick = true;
    }
    dragDistanceSq = 0;

    const wasDragging = draggingHandlePointId !== null || draggingPointId !== null;
    draggingHandlePointId = null;
    draggingPointId = null;
    if (wasDragging) redraw(); // the table was not refreshed during the drag

    try { plotDiv.releasePointerCapture(ev.pointerId); } catch {}
});

plotDiv.addEventListener("click", (ev: MouseEvent) => {
    if (suppressNextClick) { suppressNextClick = false; return; }

    const mouse = eventToDataCoords(ev);
    if (!mouse) return;

    // Alt+Click deletion first (works in any mode)
    if (ev.altKey) {
        const deletedPoint = deleteNearestPoint(mouse, POINT_TOL);
        if (!deletedPoint && editTangents.checked) {
            const clearedHandle = clearNearestHandle(mouse, HANDLE_TOL);
            if (clearedHandle) redraw();
            return;
        }
        if (deletedPoint) {
            redraw();
            return;
        }
        return;
    }

    // Add point (only when not editing tangents)
    if (editTangents.checked) return;

    const snapped = snapIfEnabled(mouse, !!ev.shiftKey);
    points.push({ id: nextId++, x: snapped.x, y: snapped.y });
    redraw();
});

// ------- Points Panel (editable list) -------

function deg(rad: number): number { return rad * (180 / Math.PI); }
function rad(degVal: number): number { return degVal * (Math.PI / 180); }

function renderPointsPanel(sorted: Point[], tangents: Record<number, Vec>) {
    const rows = sorted.map((p, idx) => {
        const manual = isManual(p);
        const t = tangents[p.id];
        const angleDeg = deg(Math.atan2(t.y, t.x));
        const mag = Math.hypot(t.x, t.y);

        // Disable inputs when tangent is auto
        const disabled = manual ? "" : "disabled";

        return `
      <tr>
        <td>${idx + 1}</td>
        <td><input type="number" step="0.05" value="${p.x.toFixed(3)}" data-id="${p.id}" data-role="x" /></td>
        <td><input type="number" step="0.05" value="${p.y.toFixed(3)}" data-id="${p.id}" data-role="y" /></td>

        <td>
          <label>
            <input type="checkbox" ${manual ? "checked" : ""} data-id="${p.id}" data-role="manual" />
            Manual
          </label>
        </td>

        <td><input class="small" type="number" step="1" value="${angleDeg.toFixed(1)}" ${disabled} data-id="${p.id}" data-role="angle" />°</td>
        <td><input class="small" type="number" step="0.05" value="${mag.toFixed(3)}" ${disabled} data-id="${p.id}" data-role="mag" /></td>
        <td><input type="number" step="0.05" value="${t.x.toFixed(3)}" ${disabled} data-id="${p.id}" data-role="tx" /></td>
        <td><input type="number" step="0.05" value="${t.y.toFixed(3)}" ${disabled} data-id="${p.id}" data-role="ty" /></td>

        <td class="actions">
          <button data-id="${p.id}" data-role="clear">Clear tangent</button>
          <button data-id="${p.id}" data-role="delete">Delete point</button>
        </td>
      </tr>
    `;
    }).join("");

    pointsPanel.innerHTML = `
    <table class="points">
      <thead>
        <tr>
          <th>#</th>
          <th>X</th>
          <th>Y</th>
          <th>Tangent</th>
          <th>Angle</th>
          <th>Magnitude</th>
          <th>TX</th>
          <th>TY</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        ${rows || `<tr><td colspan="9" style="text-align:center;color:#777;">No points yet</td></tr>`}
      </tbody>
    </table>
  `;
}

// Delegate input changes from the panel
pointsPanel.addEventListener("change", (ev) => {

    const target = ev.target as HTMLInputElement;
    const role = target?.dataset?.role;
    const id = parseInt(target?.dataset?.id || "", 10);
    if (!role || Number.isNaN(id)) return;

    const p = points.find(pt => pt.id === id);
    if (!p) return;

    if (target.value === ""){
        target.value = "0";
    }
    const val = parseFloat(target.value);


    if (role === "x") {
        const snapped = snapIfEnabled({ x: val, y: p.y }, false);
        p.x = snapped.x;
        redraw();
        return;
    }
    if (role === "y") {
        const snapped = snapIfEnabled({ x: p.x, y: val }, false);
        p.y = snapped.y;
        redraw();
        return;
    }

    // Tangent fields: typed values are used as typed (no grid snapping), only clamped.
    // The starting tangent is the one currently in use, so untouched components are kept.
    const cur = currentTangents()[p.id] ?? { x: 0, y: 0 };
    let h: Vec | null = null;
    if (role === "tx") h = { x: val, y: cur.y };
    else if (role === "ty") h = { x: cur.x, y: val };
    else if (role === "angle") {
        const mag = len(cur);
        h = { x: mag * Math.cos(rad(val)), y: mag * Math.sin(rad(val)) };
    } else if (role === "mag") {
        const ang = Math.atan2(cur.y, cur.x);
        h = { x: val * Math.cos(ang), y: val * Math.sin(ang) };
    }
    if (h) {
        h = clampTangentFor(p, h);
        p.tx = h.x;
        p.ty = h.y;
        redraw();
    }
});

// Delegate clicks (manual toggle, clear tangent, delete point)
pointsPanel.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    const role = target?.dataset?.role;
    const id = parseInt(target?.dataset?.id || "", 10);
    if (!role || Number.isNaN(id)) return;

    const p = points.find(pt => pt.id === id);
    if (!p) return;

    if (role === "manual") {
        const input = target as HTMLInputElement;
        if (input.checked) {
            // enable manual: seed from the (clamped) auto tangent in use
            const t0 = currentTangents()[p.id] ?? { x: 0, y: 0 };
            p.tx = t0.x; p.ty = t0.y;
        } else {
            // disable: return to auto
            p.tx = undefined; p.ty = undefined;
        }
        redraw();
        return;
    }

    if (role === "clear") {
        p.tx = undefined; p.ty = undefined;
        redraw();
        return;
    }

    if (role === "delete") {
        points = points.filter(pt => pt.id !== id);
        redraw();
        return;
    }
});

// ------- Controls -------

resetBtn.addEventListener("click", () => {
    points = [];
    nextId = 1;
    redraw();
});

splineToggle.addEventListener("change", () => redraw());

editTangents.addEventListener("change", () => {
    redraw();
});

snapGrid.addEventListener("change", () => {
    gridStepValue.textContent = gridStep().toFixed(2);
    redraw();
});

gridStepInput.addEventListener("input", () => {
    gridStepValue.textContent = gridStep().toFixed(2);
    redraw();
});

// Initial render
gridStepValue.textContent = gridStep().toFixed(2);
redraw();



// ---------- GeoGebra export helpers ----------

type XY = { x: number; y: number };

/** Sample the current Hermite curve at N points per segment. */
function sampleCurvePoints(stepsPerSeg: number): XY[] {
    const out: XY[] = [];
    buildSegments().forEach((s, i) => {
        const seg = sampleHermiteSegment(s.p0, s.p1, s.m0, s.m1, stepsPerSeg);
        const startIdx = (i === 0) ? 0 : 1; // avoid duplicating the join point
        for (let k = startIdx; k < seg.length; k++) out.push({ x: seg[k].x, y: seg[k].y });
    });
    return out;
}

/** Format list literal: {(x1,y1),(x2,y2),...} with fixed decimals. */
function toGeogebraListLiteral(pts: XY[], decimals = 6): string {
    const fmt = (v: number) => Number.isFinite(v) ? v.toFixed(decimals) : "NaN";
    return "{ " + pts.map(p => `(${fmt(p.x)},${fmt(p.y)})`).join(", ") + " }";
}

/** Build Polyline command: list + polyline. */
function makeGeogebraPolyline(samplesPerSeg = 48): string {
    const pts = sampleCurvePoints(samplesPerSeg);
    const list = toGeogebraListLiteral(pts);
    return `Polyline(${list})`;
}

/** Build Spline command through clicked (sorted) points; optional order / weight. */
function makeGeogebraSpline(order: number | null = null, weight: "default" | "absx" = "default"): string {
    const sorted = sortedPoints().map(p => ({ x: p.x, y: p.y }));
    const list = toGeogebraListLiteral(sorted);
    const weightExpr = weight === "absx" ? "abs(x)+0*y" : "sqrt(x^2+y^2)";
    if (order && order >= 3) {
        return [
            `list1 = ${list}`,
            `spl = Spline(list1, ${order}, ${weightExpr})`
        ].join("\n");
    }
    return [
        `list1 = ${list}`,
        `spl = Spline(list1)`
    ].join("\n");
}

/** Build piecewise Hermite parametric Curve(x(t), y(t), t, 0, 1) with If(...) pieces. */
function makeGeogebraParametric(): string {
    // Same segments (and clamped tangents) as the curve on screen
    const segs = buildSegments();
    const nSeg = segs.length;
    if (nSeg === 0) return "// Add at least two points";

    // Build cubic coefficients per segment: x(s)=ax s^3 + bx s^2 + cx s + dx, s in [0,1]
    type Coefs = { ax: number; bx: number; cx: number; dx: number };
    const coefsX: Coefs[] = [];
    const coefsY: Coefs[] = [];

    for (let i = 0; i < nSeg; i++) {
        const { p0, p1, m0, m1 } = segs[i];

        const axX = 2*p0.x - 2*p1.x + m0.x + m1.x;
        const bxX = -3*p0.x + 3*p1.x - 2*m0.x - m1.x;
        const cxX = m0.x;
        const dxX = p0.x;

        const axY = 2*p0.y - 2*p1.y + m0.y + m1.y;
        const bxY = -3*p0.y + 3*p1.y - 2*m0.y - m1.y;
        const cxY = m0.y;
        const dxY = p0.y;

        coefsX.push({ ax: axX, bx: bxX, cx: cxX, dx: dxX });
        coefsY.push({ ax: axY, bx: bxY, cx: cxY, dx: dxY });
    }

    // Compose If(...) chains over t in [0,1]; local s = nSeg*t - i
    const D = 8; // decimals
    const fmt = (v: number) => Number.isFinite(v) ? v.toFixed(D) : "NaN";
    const pieceX: string[] = [];
    const pieceY: string[] = [];

    for (let i = 0; i < nSeg; i++) {
        const s = `( ${nSeg} * t - ${i} )`;
        const cond = i < nSeg - 1 ? `(t < ${(i+1)/nSeg})` : null;

        const c = coefsX[i];
        const exprX = `${fmt(c.ax)}*(${s})^3 + ${fmt(c.bx)}*(${s})^2 + ${fmt(c.cx)}*(${s}) + ${fmt(c.dx)}`;
        const d = coefsY[i];
        const exprY = `${fmt(d.ax)}*(${s})^3 + ${fmt(d.bx)}*(${s})^2 + ${fmt(d.cx)}*(${s}) + ${fmt(d.dx)}`;

        pieceX.push(cond ? `If${cond ? `(${cond}, ${exprX}, ` : ""}` : exprX);
        pieceY.push(cond ? `If${cond ? `(${cond}, ${exprY}, ` : ""}` : exprY);
    }

    // Close nested If(...) chains by appending final expressions and ')' brackets
    const closeIfs = (arr: string[]) => {
        let out = "";
        for (let i = 0; i < arr.length; i++) {
            if (i < arr.length - 1) out += arr[i]; else out += arr[i]; // last piece is the "else"
        }
        // add closing parentheses: one ')' per 'If(' used
        const ifCount = arr.length - 1;
        out += ")".repeat(ifCount);
        return out;
    };

    const xExpr = closeIfs(pieceX);
    const yExpr = closeIfs(pieceY);

    return `Curve( ${xExpr}, ${yExpr}, t, 0, 1 )`;
}

/** CSV blob of sampled points: columns x,y with header. */
function makeCSV(samplesPerSeg = 48): string {
    const pts = sampleCurvePoints(samplesPerSeg);
    const lines = ["x,y", ...pts.map(p => `${p.x},${p.y}`)];
    return lines.join("\n");
}

/** Utils: copy to clipboard & download text file */
async function copyToClipboard(text: string) {
    try { await navigator.clipboard.writeText(text); } catch {}
}
function downloadTextFile(text: string, filename: string) {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 0);
}

// ---------- Wire export panel ----------
const btnExportPolyline = document.getElementById("btnExportPolyline") as HTMLButtonElement;
const btnExportSpline   = document.getElementById("btnExportSpline") as HTMLButtonElement;
const btnExportParam    = document.getElementById("btnExportParam") as HTMLButtonElement;
const btnDownloadCSV    = document.getElementById("btnDownloadCSV") as HTMLButtonElement;
const samplesPerSegment = document.getElementById("samplesPerSegment") as HTMLInputElement;
const ggbOut            = document.getElementById("ggbOut") as HTMLTextAreaElement;

function currentSamples(): number {
    const n = parseInt(samplesPerSegment.value || "48", 10);
    return Number.isFinite(n) && n >= 2 ? n : 48;
}

btnExportPolyline.addEventListener("click", async () => {
    const script = makeGeogebraPolyline(currentSamples());
    ggbOut.value = script;
    await copyToClipboard(script);
});

btnExportSpline.addEventListener("click", async () => {
    // Default: cubic (order omitted) and GeoGebra’s default weight sqrt(x^2+y^2)
    const script = makeGeogebraSpline(null, "default");
    ggbOut.value = script;
    await copyToClipboard(script);
});

btnExportParam.addEventListener("click", async () => {
    const script = makeGeogebraParametric();
    ggbOut.value = script;
    await copyToClipboard(script);
});

btnDownloadCSV.addEventListener("click", () => {
    const csv = makeCSV(currentSamples());
    downloadTextFile(csv, "curve_points.csv");
});
