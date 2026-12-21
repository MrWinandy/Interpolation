"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
const plotDiv = document.getElementById("plot");
const pointsPanel = document.getElementById("pointsPanel");
const resetBtn = document.getElementById("resetBtn");
const splineToggle = document.getElementById("splineToggle");
const editTangents = document.getElementById("editTangents");
const snapGrid = document.getElementById("snapGrid");
const gridStepInput = document.getElementById("gridStep");
const gridStepValue = document.getElementById("gridStepValue");
let points = [];
let nextId = 1;
// ---- Drag state ----
let draggingHandlePointId = null;
let draggingPointId = null;
// For click-suppression after a drag (works for mouse/touch/pen)
let isPointerDown = false;
let dragDistanceSq = 0;
let lastPointerPos = null;
let suppressNextClick = false;
// Picking tolerances in screen pixels, so picking feels the same at any zoom level
const HANDLE_TOL = 10;
const POINT_TOL = 10;
// Catmull-Rom tension: 0 = standard Catmull-Rom, 1 = zero tangents
const TENSION = 0;
// At most this many grid lines per axis; the snap step can be finer than the drawn grid
const MAX_GRID_LINES = 50;
// ------- Plotly setup -------
const layout = {
    margin: { l: 50, r: 20, t: 30, b: 50 },
    hovermode: false,
    xaxis: { tickmode: "linear", dtick: 1, showgrid: true, range: [-10, 10], gridcolor: "#eee" },
    yaxis: { tickmode: "linear", dtick: 1, showgrid: true, range: [-5, 5], gridcolor: "#eee" },
    gridwidth: 1,
    showgrid: true,
    showlegend: false,
    dragmode: "pan",
    //width: plotDiv.clientWidth,
    //height: plotDiv.clientWidth,
};
const traceCurve = {
    x: [],
    y: [],
    mode: "lines",
    line: { color: "#ff7f0e", width: 3 }, // custom Hermite curve
    name: "Curve",
};
const traceMarkers = {
    x: [],
    y: [],
    mode: "markers",
    marker: { color: "#1f77b4", size: 8 },
    name: "Points",
};
const traceHandles = {
    x: [],
    y: [],
    mode: "markers",
    marker: { color: "#ff7f0e", size: 8, symbol: "square" },
    name: "Handles",
    visible: true,
};
const traceHandleLinks = {
    x: [],
    y: [],
    mode: "lines",
    line: { color: "#ff7f0e", width: 1, dash: "dot" },
    name: "Handle Links",
    visible: true,
};
const config = {
    displayModeBar: true,
    scrollZoom: true, // wheel zoom enabled
    doubleClick: false, // no double-click autoscale
    modeBarButtonsToRemove: [
        'zoom2d', 'pan2d', 'select2d', 'lasso2d',
        'zoomIn2d', 'zoomOut2d', 'autoScale2d', 'resetScale2d'
    ],
    responsive: true,
};
Plotly.newPlot(plotDiv, [traceCurve, traceMarkers, traceHandleLinks, traceHandles], layout, config);
// ------- Math helpers -------
function H00(t) { return 2 * t * t * t - 3 * t * t + 1; }
function H10(t) { return t * t * t - 2 * t * t + t; }
function H01(t) { return -2 * t * t * t + 3 * t * t; }
function H11(t) { return t * t * t - t * t; }
function add(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
function mul(a, s) { return { x: a.x * s, y: a.y * s }; }
function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
function len(a) { return Math.hypot(a.x, a.y); }
function clampMagnitude(h, maxMag) {
    const mag = len(h);
    if (mag <= maxMag)
        return h;
    return mul(h, maxMag / mag);
}
// Points ordered by x; ties broken by id so the order is stable.
function sortedPoints() {
    return points.slice().sort((a, b) => a.x - b.x || a.id - b.id);
}
// Longest tangent allowed at sorted[i]: 1.5 × the shorter of its neighbouring chords.
// One limit per point (not per segment) keeps the tangent identical on both sides of the
// point, so the curve stays C1, and stops long tangents from looping on short segments.
function maxTangentAt(sorted, i) {
    const p = sorted[i];
    const chords = [];
    if (i > 0)
        chords.push(len(sub(p, sorted[i - 1])));
    if (i < sorted.length - 1)
        chords.push(len(sub(sorted[i + 1], p)));
    if (chords.length === 0)
        return Infinity;
    return Math.max(0.0001, 1.5 * Math.min(...chords));
}
// Catmull-Rom tangent for sorted[i] (before clamping).
function autoTangentAt(sorted, i) {
    const n = sorted.length;
    if (n < 2)
        return { x: 0, y: 0 };
    const k = 1 - TENSION;
    if (i === 0)
        return mul(sub(sorted[1], sorted[0]), k);
    if (i === n - 1)
        return mul(sub(sorted[n - 1], sorted[n - 2]), k);
    return mul(sub(sorted[i + 1], sorted[i - 1]), k / 2);
}
// The tangent actually used for every point: the manual one if set, else Catmull-Rom,
// always clamped. The curve, the handles, the table and every export use this one map.
function resolveTangents(sorted) {
    const m = {};
    sorted.forEach((p, i) => {
        const raw = isManual(p) ? { x: p.tx, y: p.ty } : autoTangentAt(sorted, i);
        m[p.id] = clampMagnitude(raw, maxTangentAt(sorted, i));
    });
    return m;
}
function isManual(p) {
    return p.tx !== undefined && p.ty !== undefined;
}
// Clamp a tangent the user is setting on p, using the same rule as resolveTangents.
function clampTangentFor(p, h) {
    const sorted = sortedPoints();
    const i = sorted.findIndex(s => s.id === p.id);
    return i < 0 ? h : clampMagnitude(h, maxTangentAt(sorted, i));
}
// The Hermite segments of the current curve. With "Smooth spline" off both tangents are
// the chord, which makes the Hermite segment an exact straight line.
function buildSegments() {
    const sorted = sortedPoints();
    const tangents = resolveTangents(sorted);
    const smooth = splineToggle.checked;
    const segs = [];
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
function gridStep() {
    const v = parseFloat(gridStepInput.value);
    return isFinite(v) && v > 0 ? v : 1;
}
function snapVal(v, step) {
    return Math.round(v / step) * step;
}
function snapPoint(p, step) {
    return { x: snapVal(p.x, step), y: snapVal(p.y, step) };
}
function snapIfEnabled(p, shiftBypass) {
    if (!snapGrid.checked || shiftBypass)
        return p;
    return snapPoint(p, gridStep());
}
// Grid-line spacing for an axis: the snap step, or a multiple of it when the snap step
// would draw more than MAX_GRID_LINES lines across the visible range.
function tickSpacing(range) {
    const step = gridStep();
    const span = range && range.length === 2 ? Math.abs(range[1] - range[0]) : 20;
    return step * Math.max(1, Math.ceil(span / step / MAX_GRID_LINES));
}
// Layout for the next Plotly.react call. It is a new object built from the plot's current
// layout, so Plotly sees the dtick change and keeps the user's pan and zoom.
function nextLayout() {
    var _a, _b, _c;
    const cur = (_a = plotDiv.layout) !== null && _a !== void 0 ? _a : layout;
    return Object.assign(Object.assign({}, cur), { xaxis: Object.assign(Object.assign({}, cur.xaxis), { dtick: tickSpacing((_b = cur.xaxis) === null || _b === void 0 ? void 0 : _b.range) }), yaxis: Object.assign(Object.assign({}, cur.yaxis), { dtick: tickSpacing((_c = cur.yaxis) === null || _c === void 0 ? void 0 : _c.range) }) });
}
// ------- Rendering -------
function redraw(renderPanel = true) {
    const sorted = sortedPoints();
    const tangents = resolveTangents(sorted);
    const curveXs = [];
    const curveYs = [];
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
    const handleXs = [];
    const handleYs = [];
    const linkXs = [];
    const linkYs = [];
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
        Object.assign(Object.assign({}, traceCurve), { x: curveXs, y: curveYs }),
        Object.assign(Object.assign({}, traceMarkers), { x: markerXs, y: markerYs }),
        Object.assign(Object.assign({}, traceHandleLinks), { x: linkXs, y: linkYs, visible: showHandles }),
        Object.assign(Object.assign({}, traceHandles), { x: handleXs, y: handleYs, visible: showHandles }),
    ], nextLayout());
    // Render editable list below (skipped while dragging; redrawn on pointerup)
    if (renderPanel)
        renderPointsPanel(sorted, tangents);
}
// Keep the grid spacing sensible when the user zooms or pans.
plotDiv.on("plotly_relayout", () => {
    var _a, _b, _c, _d;
    const cur = plotDiv.layout;
    const dx = tickSpacing((_a = cur.xaxis) === null || _a === void 0 ? void 0 : _a.range);
    const dy = tickSpacing((_b = cur.yaxis) === null || _b === void 0 ? void 0 : _b.range);
    if (((_c = cur.xaxis) === null || _c === void 0 ? void 0 : _c.dtick) !== dx || ((_d = cur.yaxis) === null || _d === void 0 ? void 0 : _d.dtick) !== dy) {
        Plotly.relayout(plotDiv, { "xaxis.dtick": dx, "yaxis.dtick": dy });
    }
});
// ------- Coordinate conversion & picking -------
function eventToDataCoords(ev) {
    var _a, _b, _c, _d;
    const full = plotDiv._fullLayout;
    if (!full || !full.xaxis || !full.yaxis)
        return null;
    const rect = plotDiv.getBoundingClientRect();
    const xPixel = ev.clientX - rect.left;
    const yPixel = ev.clientY - rect.top;
    // _size holds the real plot-area offsets (they differ from margin once Plotly auto-margins)
    const size = full._size;
    if (!size || typeof size.w !== "number" || typeof size.h !== "number")
        return null;
    const { w, h } = size;
    const innerX = xPixel - ((_a = size.l) !== null && _a !== void 0 ? _a : 0);
    const innerY = yPixel - ((_b = size.t) !== null && _b !== void 0 ? _b : 0);
    if (innerX < 0 || innerY < 0 || innerX > w || innerY > h)
        return null;
    const pxToX = (_c = full.xaxis.p2c) !== null && _c !== void 0 ? _c : full.xaxis.p2l;
    const pxToY = (_d = full.yaxis.p2c) !== null && _d !== void 0 ? _d : full.yaxis.p2l;
    if (typeof pxToX !== "function" || typeof pxToY !== "function")
        return null;
    const x = pxToX(innerX);
    const y = pxToY(innerY);
    return (typeof x === "number" && typeof y === "number") ? { x, y } : null;
}
function currentTangents() {
    return resolveTangents(sortedPoints());
}
// Screen distance in pixels between two points given in data units.
function pixelDistance(a, b) {
    const full = plotDiv._fullLayout;
    const xa = full === null || full === void 0 ? void 0 : full.xaxis, ya = full === null || full === void 0 ? void 0 : full.yaxis;
    if (!(xa === null || xa === void 0 ? void 0 : xa.l2p) || !(ya === null || ya === void 0 ? void 0 : ya.l2p))
        return Infinity;
    return Math.hypot(xa.l2p(a.x) - xa.l2p(b.x), ya.l2p(a.y) - ya.l2p(b.y));
}
// Find nearest handle to mouse (tolerance in pixels)
function findNearestHandle(mouse, tol = HANDLE_TOL) {
    const tangents = currentTangents();
    let best = null;
    for (const p of points) {
        const t = tangents[p.id];
        const d = pixelDistance(mouse, { x: p.x + t.x, y: p.y + t.y });
        if (best === null || d < best.dist)
            best = { id: p.id, dist: d };
    }
    return (best && best.dist <= tol) ? best : null;
}
// Find nearest point to mouse (tolerance in pixels)
function findNearestPoint(mouse, tol = POINT_TOL) {
    let best = null;
    for (const p of points) {
        const d = pixelDistance(mouse, p);
        if (best === null || d < best.dist)
            best = { id: p.id, dist: d };
    }
    return (best && best.dist <= tol) ? best : null;
}
// ------- Deletion helpers -------
function deleteNearestPoint(mouse, tol = POINT_TOL) {
    const pick = findNearestPoint(mouse, tol);
    if (!pick)
        return false;
    points = points.filter(pt => pt.id !== pick.id);
    return true;
}
function clearNearestHandle(mouse, tol = HANDLE_TOL) {
    const pick = findNearestHandle(mouse, tol);
    if (!pick)
        return false;
    const p = points.find(pt => pt.id === pick.id);
    if (!p)
        return false;
    p.tx = undefined;
    p.ty = undefined;
    return true;
}
// Sample Hermite segment between p0 and p1 with tangents m0, m1
function sampleHermiteSegment(p0, p1, m0, m1, steps = 32) {
    const pts = [];
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const b0 = H00(t), b1 = H10(t), b2 = H01(t), b3 = H11(t);
        const p = add(add(mul(p0, b0), mul(m0, b1)), add(mul(p1, b2), mul(m1, b3)));
        pts.push(p);
    }
    return pts;
}
// ------- Interactions (Pointer Events) -------
plotDiv.addEventListener("pointerdown", (ev) => {
    isPointerDown = true;
    dragDistanceSq = 0;
    lastPointerPos = { x: ev.clientX, y: ev.clientY };
    const dataPos = eventToDataCoords(ev);
    if (!dataPos)
        return;
    if (editTangents.checked) {
        const h = findNearestHandle(dataPos, HANDLE_TOL);
        const p = findNearestPoint(dataPos, POINT_TOL);
        let picked = null;
        if (h && p)
            picked = (h.dist <= p.dist) ? "handle" : "point";
        else if (h)
            picked = "handle";
        else if (p)
            picked = "point";
        if (picked === "handle" && h) {
            draggingHandlePointId = h.id;
        }
        else if (picked === "point" && p) {
            draggingPointId = p.id;
        }
        if (picked) {
            plotDiv.setPointerCapture(ev.pointerId);
            ev.preventDefault();
        }
    }
});
plotDiv.addEventListener("pointermove", (ev) => {
    if (!isPointerDown)
        return;
    if (lastPointerPos) {
        const dx = ev.clientX - lastPointerPos.x;
        const dy = ev.clientY - lastPointerPos.y;
        dragDistanceSq += dx * dx + dy * dy;
        lastPointerPos = { x: ev.clientX, y: ev.clientY };
    }
    const mouse = eventToDataCoords(ev);
    if (!mouse)
        return;
    const shiftBypass = !!ev.shiftKey;
    // Dragging a handle
    if (draggingHandlePointId !== null) {
        const p = points.find(pt => pt.id === draggingHandlePointId);
        if (!p)
            return;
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
        if (!p)
            return;
        const snapped = snapIfEnabled(mouse, shiftBypass);
        p.x = snapped.x;
        p.y = snapped.y;
        redraw(false);
    }
});
plotDiv.addEventListener("pointerup", (ev) => {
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
    if (wasDragging)
        redraw(); // the table was not refreshed during the drag
    try {
        plotDiv.releasePointerCapture(ev.pointerId);
    }
    catch (_a) { }
});
plotDiv.addEventListener("click", (ev) => {
    if (suppressNextClick) {
        suppressNextClick = false;
        return;
    }
    const mouse = eventToDataCoords(ev);
    if (!mouse)
        return;
    // Alt+Click deletion first (works in any mode)
    if (ev.altKey) {
        const deletedPoint = deleteNearestPoint(mouse, POINT_TOL);
        if (!deletedPoint && editTangents.checked) {
            const clearedHandle = clearNearestHandle(mouse, HANDLE_TOL);
            if (clearedHandle)
                redraw();
            return;
        }
        if (deletedPoint) {
            redraw();
            return;
        }
        return;
    }
    // Add point (only when not editing tangents)
    if (editTangents.checked)
        return;
    const snapped = snapIfEnabled(mouse, !!ev.shiftKey);
    points.push({ id: nextId++, x: snapped.x, y: snapped.y });
    redraw();
});
// ------- Points Panel (editable list) -------
function deg(rad) { return rad * (180 / Math.PI); }
function rad(degVal) { return degVal * (Math.PI / 180); }
function renderPointsPanel(sorted, tangents) {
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
    var _a, _b, _c;
    const target = ev.target;
    const role = (_a = target === null || target === void 0 ? void 0 : target.dataset) === null || _a === void 0 ? void 0 : _a.role;
    const id = parseInt(((_b = target === null || target === void 0 ? void 0 : target.dataset) === null || _b === void 0 ? void 0 : _b.id) || "", 10);
    if (!role || Number.isNaN(id))
        return;
    const p = points.find(pt => pt.id === id);
    if (!p)
        return;
    if (target.value === "") {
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
    const cur = (_c = currentTangents()[p.id]) !== null && _c !== void 0 ? _c : { x: 0, y: 0 };
    let h = null;
    if (role === "tx")
        h = { x: val, y: cur.y };
    else if (role === "ty")
        h = { x: cur.x, y: val };
    else if (role === "angle") {
        const mag = len(cur);
        h = { x: mag * Math.cos(rad(val)), y: mag * Math.sin(rad(val)) };
    }
    else if (role === "mag") {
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
    var _a, _b, _c;
    const target = ev.target;
    const role = (_a = target === null || target === void 0 ? void 0 : target.dataset) === null || _a === void 0 ? void 0 : _a.role;
    const id = parseInt(((_b = target === null || target === void 0 ? void 0 : target.dataset) === null || _b === void 0 ? void 0 : _b.id) || "", 10);
    if (!role || Number.isNaN(id))
        return;
    const p = points.find(pt => pt.id === id);
    if (!p)
        return;
    if (role === "manual") {
        const input = target;
        if (input.checked) {
            // enable manual: seed from the (clamped) auto tangent in use
            const t0 = (_c = currentTangents()[p.id]) !== null && _c !== void 0 ? _c : { x: 0, y: 0 };
            p.tx = t0.x;
            p.ty = t0.y;
        }
        else {
            // disable: return to auto
            p.tx = undefined;
            p.ty = undefined;
        }
        redraw();
        return;
    }
    if (role === "clear") {
        p.tx = undefined;
        p.ty = undefined;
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
/** Sample the current Hermite curve at N points per segment. */
function sampleCurvePoints(stepsPerSeg) {
    const out = [];
    buildSegments().forEach((s, i) => {
        const seg = sampleHermiteSegment(s.p0, s.p1, s.m0, s.m1, stepsPerSeg);
        const startIdx = (i === 0) ? 0 : 1; // avoid duplicating the join point
        for (let k = startIdx; k < seg.length; k++)
            out.push({ x: seg[k].x, y: seg[k].y });
    });
    return out;
}
/** Format list literal: {(x1,y1),(x2,y2),...} with fixed decimals. */
function toGeogebraListLiteral(pts, decimals = 6) {
    const fmt = (v) => Number.isFinite(v) ? v.toFixed(decimals) : "NaN";
    return "{ " + pts.map(p => `(${fmt(p.x)},${fmt(p.y)})`).join(", ") + " }";
}
/** Build Polyline command: list + polyline. */
function makeGeogebraPolyline(samplesPerSeg = 48) {
    const pts = sampleCurvePoints(samplesPerSeg);
    const list = toGeogebraListLiteral(pts);
    return `Polyline(${list})`;
}
/** Build Spline command through clicked (sorted) points; optional order / weight. */
function makeGeogebraSpline(order = null, weight = "default") {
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
function makeGeogebraParametric() {
    // Same segments (and clamped tangents) as the curve on screen
    const segs = buildSegments();
    const nSeg = segs.length;
    if (nSeg === 0)
        return "// Add at least two points";
    const coefsX = [];
    const coefsY = [];
    for (let i = 0; i < nSeg; i++) {
        const { p0, p1, m0, m1 } = segs[i];
        const axX = 2 * p0.x - 2 * p1.x + m0.x + m1.x;
        const bxX = -3 * p0.x + 3 * p1.x - 2 * m0.x - m1.x;
        const cxX = m0.x;
        const dxX = p0.x;
        const axY = 2 * p0.y - 2 * p1.y + m0.y + m1.y;
        const bxY = -3 * p0.y + 3 * p1.y - 2 * m0.y - m1.y;
        const cxY = m0.y;
        const dxY = p0.y;
        coefsX.push({ ax: axX, bx: bxX, cx: cxX, dx: dxX });
        coefsY.push({ ax: axY, bx: bxY, cx: cxY, dx: dxY });
    }
    // Compose If(...) chains over t in [0,1]; local s = nSeg*t - i
    const D = 8; // decimals
    const fmt = (v) => Number.isFinite(v) ? v.toFixed(D) : "NaN";
    const pieceX = [];
    const pieceY = [];
    for (let i = 0; i < nSeg; i++) {
        const s = `( ${nSeg} * t - ${i} )`;
        const cond = i < nSeg - 1 ? `(t < ${(i + 1) / nSeg})` : null;
        const c = coefsX[i];
        const exprX = `${fmt(c.ax)}*(${s})^3 + ${fmt(c.bx)}*(${s})^2 + ${fmt(c.cx)}*(${s}) + ${fmt(c.dx)}`;
        const d = coefsY[i];
        const exprY = `${fmt(d.ax)}*(${s})^3 + ${fmt(d.bx)}*(${s})^2 + ${fmt(d.cx)}*(${s}) + ${fmt(d.dx)}`;
        pieceX.push(cond ? `If${cond ? `(${cond}, ${exprX}, ` : ""}` : exprX);
        pieceY.push(cond ? `If${cond ? `(${cond}, ${exprY}, ` : ""}` : exprY);
    }
    // Close nested If(...) chains by appending final expressions and ')' brackets
    const closeIfs = (arr) => {
        let out = "";
        for (let i = 0; i < arr.length; i++) {
            if (i < arr.length - 1)
                out += arr[i];
            else
                out += arr[i]; // last piece is the "else"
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
function makeCSV(samplesPerSeg = 48) {
    const pts = sampleCurvePoints(samplesPerSeg);
    const lines = ["x,y", ...pts.map(p => `${p.x},${p.y}`)];
    return lines.join("\n");
}
/** Utils: copy to clipboard & download text file */
function copyToClipboard(text) {
    return __awaiter(this, void 0, void 0, function* () {
        try {
            yield navigator.clipboard.writeText(text);
        }
        catch (_a) { }
    });
}
function downloadTextFile(text, filename) {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 0);
}
// ---------- Wire export panel ----------
const btnExportPolyline = document.getElementById("btnExportPolyline");
const btnExportSpline = document.getElementById("btnExportSpline");
const btnExportParam = document.getElementById("btnExportParam");
const btnDownloadCSV = document.getElementById("btnDownloadCSV");
const samplesPerSegment = document.getElementById("samplesPerSegment");
const ggbOut = document.getElementById("ggbOut");
function currentSamples() {
    const n = parseInt(samplesPerSegment.value || "48", 10);
    return Number.isFinite(n) && n >= 2 ? n : 48;
}
btnExportPolyline.addEventListener("click", () => __awaiter(void 0, void 0, void 0, function* () {
    const script = makeGeogebraPolyline(currentSamples());
    ggbOut.value = script;
    yield copyToClipboard(script);
}));
btnExportSpline.addEventListener("click", () => __awaiter(void 0, void 0, void 0, function* () {
    // Default: cubic (order omitted) and GeoGebra’s default weight sqrt(x^2+y^2)
    const script = makeGeogebraSpline(null, "default");
    ggbOut.value = script;
    yield copyToClipboard(script);
}));
btnExportParam.addEventListener("click", () => __awaiter(void 0, void 0, void 0, function* () {
    const script = makeGeogebraParametric();
    ggbOut.value = script;
    yield copyToClipboard(script);
}));
btnDownloadCSV.addEventListener("click", () => {
    const csv = makeCSV(currentSamples());
    downloadTextFile(csv, "curve_points.csv");
});
