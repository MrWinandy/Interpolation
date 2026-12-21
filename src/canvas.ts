// The drawing surface: an SVG with a pannable, zoomable coordinate grid.
//
// Interactions (no modes):
//   click empty grid      add a point (snapped unless Shift is held)
//   drag a point          move it
//   drag a handle         set that point's tangent (handles are shown for the selected point)
//   double-click a point  reset its tangent to auto
//   Alt+click / right-click a point   delete it
//   drag empty grid       pan;   wheel / pinch   zoom

import {
    add, buildSegments, clampTangentFor, length, resolveTangents, scale, snapVec, sub, toBezier,
    type Vec,
} from "./geometry.js";
import type { Store } from "./state.js";

const POINT_HIT = 14; // px
const HANDLE_HIT = 12; // px
const DRAG_THRESHOLD = 4; // px before a press on the grid counts as a pan
const MIN_SCALE = 2; // px per unit
const MAX_SCALE = 5000;
const DEFAULT_HALF_WIDTH = 10; // initial view shows x from -10 to 10

type Hit = { kind: "point"; id: number } | { kind: "handle"; id: number; side: 1 | -1 } | null;

type Drag =
    | { kind: "point"; id: number; offset: Vec; moved: boolean }
    | { kind: "handle"; id: number; side: 1 | -1 }
    | { kind: "pan"; start: Vec; center: Vec; moved: boolean }
    | { kind: "pinch"; dist: number; scale: number; anchor: Vec };

export class CurveCanvas {
    /** Called with the grid position under the pointer (snapped when it would add a point), or null. */
    onPointer?: (pos: Vec | null) => void;

    private center: Vec = { x: 0, y: 0 };
    private pxPerUnit = 40;
    private width = 0;
    private height = 0;
    private initialised = false;

    private drag: Drag | null = null;
    private pointers = new Map<number, Vec>();
    private hover: Hit = null;
    private mouse: Vec | null = null;
    private shift = false;
    private frame = 0;

    constructor(private svg: SVGSVGElement, private store: Store) {
        new ResizeObserver(() => this.resize()).observe(svg);
        svg.addEventListener("pointerdown", e => this.onDown(e));
        svg.addEventListener("pointermove", e => this.onMove(e));
        svg.addEventListener("pointerup", e => this.onUp(e));
        svg.addEventListener("pointercancel", e => this.onUp(e, true));
        svg.addEventListener("pointerleave", () => this.onLeave());
        svg.addEventListener("dblclick", e => this.onDoubleClick(e));
        svg.addEventListener("contextmenu", e => this.onContextMenu(e));
        svg.addEventListener("wheel", e => this.onWheel(e), { passive: false });
        window.addEventListener("keydown", e => this.trackShift(e));
        window.addEventListener("keyup", e => this.trackShift(e));
        store.subscribe(() => this.requestRender());
    }

    // ---- Coordinates ----

    toScreen(v: Vec): Vec {
        return {
            x: this.width / 2 + (v.x - this.center.x) * this.pxPerUnit,
            y: this.height / 2 - (v.y - this.center.y) * this.pxPerUnit,
        };
    }

    toGrid(s: Vec): Vec {
        return {
            x: this.center.x + (s.x - this.width / 2) / this.pxPerUnit,
            y: this.center.y - (s.y - this.height / 2) / this.pxPerUnit,
        };
    }

    private eventPos(e: MouseEvent): Vec {
        const r = this.svg.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    private snap(v: Vec, bypass: boolean): Vec {
        const { snap, gridStep } = this.store.settings;
        return snap && !bypass ? snapVec(v, gridStep) : v;
    }

    // ---- View ----

    /** Zoom so that `gridPt` stays under screen position `screenPt`. */
    private zoomAt(screenPt: Vec, newScale: number, gridPt = this.toGrid(screenPt)): void {
        this.pxPerUnit = Math.min(MAX_SCALE, Math.max(MIN_SCALE, newScale));
        this.center = {
            x: gridPt.x - (screenPt.x - this.width / 2) / this.pxPerUnit,
            y: gridPt.y + (screenPt.y - this.height / 2) / this.pxPerUnit,
        };
        this.requestRender();
    }

    zoomBy(factor: number): void {
        this.zoomAt({ x: this.width / 2, y: this.height / 2 }, this.pxPerUnit * factor);
    }

    /** Frame all points (and the curve's control points), or the default view when empty. */
    fit(): void {
        if (!this.width || !this.height) return;
        const pts = this.store.points;
        if (pts.length === 0) {
            this.center = { x: 0, y: 0 };
            this.pxPerUnit = this.width / (2 * DEFAULT_HALF_WIDTH);
            this.requestRender();
            return;
        }
        const all: Vec[] = [...pts];
        if (this.store.settings.smooth) for (const s of buildSegments(pts, true)) all.push(...toBezier(s));
        const xs = all.map(p => p.x);
        const ys = all.map(p => p.y);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const w = Math.max(x1 - x0, 2);
        const h = Math.max(y1 - y0, 2);
        this.center = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
        this.pxPerUnit = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min(this.width / (w * 1.3), this.height / (h * 1.3))));
        this.requestRender();
    }

    private resize(): void {
        const r = this.svg.getBoundingClientRect();
        if (!r.width || !r.height) return;
        if (!this.initialised) {
            this.width = r.width;
            this.height = r.height;
            this.initialised = true;
            this.fit();
            if (this.store.points.length === 0) this.pxPerUnit = r.width / (2 * DEFAULT_HALF_WIDTH);
        } else {
            this.width = r.width;
            this.height = r.height;
        }
        this.svg.setAttribute("viewBox", `0 0 ${this.width} ${this.height}`);
        this.requestRender();
    }

    // ---- Hit testing ----

    /** Handles currently on screen: the selected point's, or every point's when "all tangents" is on. */
    private visibleHandles(): { id: number; side: 1 | -1; at: Vec }[] {
        const { smooth, showAllTangents } = this.store.settings;
        if (!smooth) return [];
        const tangents = resolveTangents(this.store.points);
        const out: { id: number; side: 1 | -1; at: Vec }[] = [];
        for (const p of this.store.points) {
            if (!showAllTangents && p.id !== this.store.selectedId) continue;
            const t = tangents.get(p.id)!;
            if (length(t) < 1e-9) continue;
            out.push({ id: p.id, side: 1, at: add(p, scale(t, 1 / 3)) });
            out.push({ id: p.id, side: -1, at: sub(p, scale(t, 1 / 3)) });
        }
        return out;
    }

    private hitTest(s: Vec): Hit {
        let best: Hit = null;
        let bestDist = Infinity;
        for (const h of this.visibleHandles()) {
            const d = length(sub(this.toScreen(h.at), s));
            if (d <= HANDLE_HIT && d < bestDist) {
                best = { kind: "handle", id: h.id, side: h.side };
                bestDist = d;
            }
        }
        for (const p of this.store.points) {
            const d = length(sub(this.toScreen(p), s));
            // Points win ties with handles so a point stays easy to grab
            if (d <= POINT_HIT && d <= bestDist + 2) {
                best = { kind: "point", id: p.id };
                bestDist = d;
            }
        }
        return best;
    }

    // ---- Pointer handling ----

    private onDown(e: PointerEvent): void {
        if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
        const pos = this.eventPos(e);
        this.svg.setPointerCapture(e.pointerId);
        this.pointers.set(e.pointerId, pos);

        if (this.pointers.size === 2) {
            // Second finger: switch to pinch-zoom and abandon whatever the first finger did
            if (this.drag && (this.drag.kind === "point" || this.drag.kind === "handle")) this.store.endGesture();
            const [a, b] = [...this.pointers.values()];
            const mid = scale(add(a, b), 0.5);
            this.drag = { kind: "pinch", dist: length(sub(a, b)), scale: this.pxPerUnit, anchor: this.toGrid(mid) };
            return;
        }
        if (this.pointers.size > 2) return;

        const hit = e.button === 1 ? null : this.hitTest(pos);
        if (hit?.kind === "point" && e.altKey) {
            this.store.removePoint(hit.id);
            return;
        }
        if (hit?.kind === "point") {
            const p = this.store.points.find(q => q.id === hit.id)!;
            this.store.select(hit.id);
            this.store.beginGesture();
            this.drag = { kind: "point", id: hit.id, offset: sub(p, this.toGrid(pos)), moved: false };
        } else if (hit?.kind === "handle") {
            this.store.beginGesture();
            this.drag = { kind: "handle", id: hit.id, side: hit.side };
        } else {
            this.drag = { kind: "pan", start: pos, center: { ...this.center }, moved: e.button === 1 };
        }
        this.updateCursor();
        e.preventDefault();
    }

    private onMove(e: PointerEvent): void {
        const pos = this.eventPos(e);
        if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, pos);
        this.shift = e.shiftKey;
        this.mouse = e.pointerType === "mouse" ? pos : null;
        const drag = this.drag;

        if (drag?.kind === "pinch" && this.pointers.size === 2) {
            const [a, b] = [...this.pointers.values()];
            const mid = scale(add(a, b), 0.5);
            this.zoomAt(mid, drag.scale * (length(sub(a, b)) / Math.max(drag.dist, 1)), drag.anchor);
        } else if (drag?.kind === "point") {
            const target = this.snap(add(this.toGrid(pos), drag.offset), e.shiftKey);
            const p = this.store.points.find(q => q.id === drag.id);
            if (p && (p.x !== target.x || p.y !== target.y)) {
                drag.moved = true;
                this.store.movePoint(drag.id, target);
            }
        } else if (drag?.kind === "handle") {
            const p = this.store.points.find(q => q.id === drag.id);
            if (p) {
                // The handle sits at p ± m/3 (the Bézier control point), so m = ±3 (handle − p)
                const target = this.snap(this.toGrid(pos), e.shiftKey);
                const m = scale(sub(target, p), 3 * drag.side);
                if (length(m) > 1e-9) this.store.setTangent(drag.id, clampTangentFor(this.store.points, drag.id, m));
            }
        } else if (drag?.kind === "pan") {
            if (!drag.moved && length(sub(pos, drag.start)) > DRAG_THRESHOLD) drag.moved = true;
            if (drag.moved) {
                this.center = {
                    x: drag.center.x - (pos.x - drag.start.x) / this.pxPerUnit,
                    y: drag.center.y + (pos.y - drag.start.y) / this.pxPerUnit,
                };
            }
        } else if (!drag) {
            this.hover = this.hitTest(pos);
        }

        this.updateCursor();
        this.reportPointer();
        this.requestRender();
    }

    private onUp(e: PointerEvent, cancelled = false): void {
        const pos = this.eventPos(e);
        this.pointers.delete(e.pointerId);
        try {
            this.svg.releasePointerCapture(e.pointerId);
        } catch {
            /* already released */
        }
        const drag = this.drag;

        if (drag?.kind === "pinch") {
            if (this.pointers.size === 0) this.drag = null;
            return;
        }
        this.drag = null;

        if (drag?.kind === "point" || drag?.kind === "handle") {
            this.store.endGesture();
        } else if (drag?.kind === "pan" && !drag.moved && !cancelled && !e.altKey) {
            // A click on empty grid adds a point
            this.store.addPoint(this.snap(this.toGrid(pos), e.shiftKey));
        }
        this.hover = this.hitTest(pos);
        this.updateCursor();
        this.requestRender();
    }

    private onLeave(): void {
        this.mouse = null;
        if (!this.drag) this.hover = null;
        this.onPointer?.(null);
        this.updateCursor();
        this.requestRender();
    }

    private onDoubleClick(e: MouseEvent): void {
        const hit = this.hitTest(this.eventPos(e));
        if (hit && this.store.points.find(p => p.id === hit.id)?.tangent) this.store.setTangent(hit.id, undefined);
    }

    private onContextMenu(e: MouseEvent): void {
        const hit = this.hitTest(this.eventPos(e));
        if (hit?.kind === "point") {
            e.preventDefault();
            this.store.removePoint(hit.id);
        }
    }

    private onWheel(e: WheelEvent): void {
        e.preventDefault();
        // Trackpad pinch arrives as wheel + ctrlKey with small deltas
        const speed = e.ctrlKey ? 0.01 : 0.0015;
        const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        this.zoomAt(this.eventPos(e), this.pxPerUnit * Math.exp(-delta * speed));
        this.reportPointer();
    }

    private trackShift(e: KeyboardEvent): void {
        if (e.key === "Shift" && this.shift !== e.shiftKey) {
            this.shift = e.shiftKey;
            this.reportPointer();
            this.requestRender();
        }
    }

    private reportPointer(): void {
        if (!this.onPointer) return;
        if (!this.mouse) return this.onPointer(null);
        const grid = this.toGrid(this.mouse);
        this.onPointer(this.showGhost() ? this.snap(grid, this.shift) : grid);
    }

    /** The "click here to add" preview is shown while hovering empty grid with the mouse. */
    private showGhost(): boolean {
        return this.mouse !== null && this.drag === null && this.hover === null;
    }

    private updateCursor(): void {
        const d = this.drag;
        let cursor = "crosshair";
        if (d && (d.kind === "point" || d.kind === "handle" || (d.kind === "pan" && d.moved) || d.kind === "pinch")) cursor = "grabbing";
        else if (this.hover) cursor = "grab";
        this.svg.style.cursor = cursor;
    }

    // ---- Rendering ----

    requestRender(): void {
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            this.render();
        });
    }

    private render(): void {
        if (!this.width || !this.height) return;
        const { points, selectedId, settings } = this.store;
        const parts: string[] = [this.renderGrid()];

        // Curve: each Hermite piece is drawn exactly as a cubic Bézier
        const segments = buildSegments(points, settings.smooth);
        if (segments.length) {
            const f = (v: Vec) => { const s = this.toScreen(v); return `${s.x.toFixed(2)},${s.y.toFixed(2)}`; };
            let d = `M${f(segments[0].p0)}`;
            for (const s of segments) {
                const [, c1, c2, p1] = toBezier(s);
                d += settings.smooth ? ` C${f(c1)} ${f(c2)} ${f(p1)}` : ` L${f(p1)}`;
            }
            parts.push(`<path class="curve" d="${d}"/>`);
        }

        // Tangent handles
        const handles = this.visibleHandles();
        const byPoint = new Map<number, Vec[]>();
        for (const h of handles) byPoint.set(h.id, [...(byPoint.get(h.id) ?? []), h.at]);
        for (const p of points) {
            const ends = byPoint.get(p.id);
            if (!ends) continue;
            const manual = p.tangent ? " manual" : "";
            const [a, b] = ends.map(v => this.toScreen(v));
            parts.push(`<line class="handle-line${manual}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`);
            for (const [i, s] of [a, b].entries()) {
                const side = i === 0 ? 1 : -1;
                const hovered = this.hover?.kind === "handle" && this.hover.id === p.id && this.hover.side === side;
                parts.push(`<rect class="handle${manual}${hovered ? " hover" : ""}" x="${s.x - 5}" y="${s.y - 5}" width="10" height="10" rx="2"/>`);
            }
        }

        // Points
        for (const p of points) {
            const s = this.toScreen(p);
            const cls = ["point"];
            if (p.id === selectedId) cls.push("selected");
            if (this.hover?.kind === "point" && this.hover.id === p.id) cls.push("hover");
            if (p.tangent) cls.push("manual");
            if (p.id === selectedId) parts.push(`<circle class="selection-ring" cx="${s.x}" cy="${s.y}" r="11"/>`);
            parts.push(`<circle class="${cls.join(" ")}" cx="${s.x}" cy="${s.y}" r="6"/>`);
        }

        // Where a click would add a point
        if (this.showGhost()) {
            const s = this.toScreen(this.snap(this.toGrid(this.mouse!), this.shift));
            parts.push(`<circle class="ghost" cx="${s.x}" cy="${s.y}" r="6"/>`);
        }

        this.svg.innerHTML = parts.join("");
    }

    /** Smallest 1-2-5 step whose spacing on screen is at least minPx. */
    private niceStep(minPx: number): number {
        const raw = minPx / this.pxPerUnit;
        const pow = 10 ** Math.floor(Math.log10(raw));
        for (const m of [1, 2, 5]) if (m * pow >= raw) return m * pow;
        return 10 * pow;
    }

    private renderGrid(): string {
        const snapStep = this.store.settings.gridStep;
        const minor = snapStep * this.pxPerUnit >= 10 ? snapStep : this.niceStep(10);
        const major = Math.max(this.niceStep(70), minor);
        const tl = this.toGrid({ x: 0, y: 0 });
        const br = this.toGrid({ x: this.width, y: this.height });
        const out: string[] = [];

        const lines = (step: number, cls: string) => {
            let d = "";
            for (let k = Math.ceil(tl.x / step); k * step <= br.x; k++) {
                const x = this.toScreen({ x: k * step, y: 0 }).x;
                d += `M${x.toFixed(1)},0V${this.height}`;
            }
            for (let k = Math.ceil(br.y / step); k * step <= tl.y; k++) {
                const y = this.toScreen({ x: 0, y: k * step }).y;
                d += `M0,${y.toFixed(1)}H${this.width}`;
            }
            out.push(`<path class="${cls}" d="${d}"/>`);
        };
        if (minor < major) lines(minor, "grid-minor");
        lines(major, "grid-major");

        // Axes, kept on screen so they stay readable when panned away
        const origin = this.toScreen({ x: 0, y: 0 });
        out.push(`<path class="axis" d="M0,${origin.y}H${this.width}M${origin.x},0V${this.height}"/>`);

        const decimals = Math.max(0, Math.ceil(-Math.log10(major) - 1e-9));
        const label = (v: number) => {
            const r = Number(v.toFixed(decimals));
            return (Object.is(r, -0) ? 0 : r).toLocaleString("en-US", { maximumFractionDigits: decimals }).replace("-", "−");
        };
        const labelY = Math.min(Math.max(origin.y + 16, 16), this.height - 6);
        const labelX = Math.min(Math.max(origin.x - 6, 30), this.width - 4);
        for (let k = Math.ceil(tl.x / major); k * major <= br.x; k++) {
            if (k === 0) continue;
            const x = this.toScreen({ x: k * major, y: 0 }).x;
            if (x < 14 || x > this.width - 14) continue; // would be clipped at the edge
            out.push(`<text class="tick tick-x" x="${x}" y="${labelY}">${label(k * major)}</text>`);
        }
        for (let k = Math.ceil(br.y / major); k * major <= tl.y; k++) {
            if (k === 0) continue;
            const y = this.toScreen({ x: 0, y: k * major }).y;
            if (y < 10 || y > this.height - 10) continue;
            out.push(`<text class="tick tick-y" x="${labelX}" y="${y + 4}">${label(k * major)}</text>`);
        }
        if (origin.x > 0 && origin.x < this.width && origin.y > 0 && origin.y < this.height) {
            out.push(`<text class="tick tick-y" x="${origin.x - 6}" y="${origin.y + 16}">0</text>`);
        }
        return out.join("");
    }
}

