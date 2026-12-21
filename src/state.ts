// App state: the points, the settings, the selection and undo/redo history.
// Views subscribe to the store and re-render; they never keep their own copy of the points.

import type { Point, Vec } from "./geometry.js";
import type { ExportFormat } from "./export.js";

export interface Settings {
    smooth: boolean;
    snap: boolean;
    gridStep: number;
    showAllTangents: boolean;
    exportFormat: ExportFormat;
    samples: number;
}

export const DEFAULT_SETTINGS: Settings = {
    smooth: true,
    snap: true,
    gridStep: 1,
    showAllTangents: false,
    exportFormat: "parametric",
    samples: 48,
};

const HISTORY_LIMIT = 200;

type Snapshot = string;

export class Store {
    points: Point[] = [];
    selectedId: number | null = null;
    settings: Settings = { ...DEFAULT_SETTINGS };

    private nextId = 1;
    private undoStack: Snapshot[] = [];
    private redoStack: Snapshot[] = [];
    private gestureStart: Snapshot | null = null;
    private listeners = new Set<() => void>();

    subscribe(fn: () => void): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    private emit(): void {
        for (const fn of this.listeners) fn();
    }

    get selected(): Point | undefined {
        return this.points.find(p => p.id === this.selectedId);
    }

    get canUndo(): boolean {
        return this.undoStack.length > 0;
    }

    get canRedo(): boolean {
        return this.redoStack.length > 0;
    }

    // ---- History ----

    private snapshot(): Snapshot {
        return JSON.stringify(this.points);
    }

    private restore(s: Snapshot): void {
        this.points = JSON.parse(s) as Point[];
        this.nextId = this.points.reduce((m, p) => Math.max(m, p.id), 0) + 1;
        if (!this.points.some(p => p.id === this.selectedId)) this.selectedId = null;
    }

    private record(before: Snapshot): void {
        this.undoStack.push(before);
        if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
        this.redoStack = [];
    }

    /** Apply a change to the points as one undo step (or as part of the running gesture). */
    private edit(fn: () => void): void {
        const before = this.snapshot();
        fn();
        if (this.gestureStart === null && before !== this.snapshot()) this.record(before);
        this.emit();
    }

    /** Group every change until endGesture() into one undo step (used for drags). */
    beginGesture(): void {
        this.gestureStart = this.snapshot();
    }

    endGesture(): void {
        const start = this.gestureStart;
        this.gestureStart = null;
        if (start !== null && start !== this.snapshot()) this.record(start);
        this.emit();
    }

    undo(): boolean {
        const s = this.undoStack.pop();
        if (s === undefined) return false;
        this.redoStack.push(this.snapshot());
        this.restore(s);
        this.emit();
        return true;
    }

    redo(): boolean {
        const s = this.redoStack.pop();
        if (s === undefined) return false;
        this.undoStack.push(this.snapshot());
        this.restore(s);
        this.emit();
        return true;
    }

    // ---- Point edits ----

    addPoint(at: Vec): Point {
        const p: Point = { id: this.nextId++, x: at.x, y: at.y };
        this.edit(() => {
            this.points.push(p);
            this.selectedId = p.id;
        });
        return p;
    }

    movePoint(id: number, to: Vec): void {
        this.edit(() => {
            const p = this.points.find(q => q.id === id);
            if (p) {
                p.x = to.x;
                p.y = to.y;
            }
        });
    }

    /** Set a manual tangent, or pass undefined to go back to the auto tangent. */
    setTangent(id: number, tangent: Vec | undefined): void {
        this.edit(() => {
            const p = this.points.find(q => q.id === id);
            if (!p) return;
            if (tangent) p.tangent = { x: tangent.x, y: tangent.y };
            else delete p.tangent;
        });
    }

    removePoint(id: number): void {
        this.edit(() => {
            this.points = this.points.filter(p => p.id !== id);
            if (this.selectedId === id) this.selectedId = null;
        });
    }

    clear(): void {
        this.edit(() => {
            this.points = [];
            this.selectedId = null;
        });
    }

    /** Replace all points (loading). Recorded as one undo step unless `record` is false. */
    load(points: Point[], record = true): void {
        const apply = () => {
            this.points = points.map((p, i) => ({ ...p, id: i + 1 }));
            this.nextId = this.points.length + 1;
            this.selectedId = null;
        };
        if (record) this.edit(apply);
        else {
            apply();
            this.emit();
        }
    }

    // ---- Selection & settings (not part of undo history) ----

    select(id: number | null): void {
        if (this.selectedId === id) return;
        this.selectedId = id;
        this.emit();
    }

    setSettings(patch: Partial<Settings>): void {
        this.settings = { ...this.settings, ...patch };
        this.emit();
    }
}

// ---- Serialisation (local storage and share links) ----

const STORAGE_KEY = "interpolation:v2";

const n = (v: number): string => String(Number(v.toFixed(6)));

/** Compact text form: "x,y;x,y,tx,ty;…" (tangent only when manual). */
export function encodePoints(points: readonly Point[]): string {
    return points
        .map(p => [p.x, p.y, ...(p.tangent ? [p.tangent.x, p.tangent.y] : [])].map(n).join(","))
        .join(";");
}

export function decodePoints(text: string): Point[] | null {
    if (!text.trim()) return [];
    const out: Point[] = [];
    for (const [i, part] of text.split(";").entries()) {
        const nums = part.split(",").map(Number);
        if ((nums.length !== 2 && nums.length !== 4) || nums.some(v => !Number.isFinite(v))) return null;
        const p: Point = { id: i + 1, x: nums[0], y: nums[1] };
        if (nums.length === 4) p.tangent = { x: nums[2], y: nums[3] };
        out.push(p);
    }
    return out;
}

export interface SavedState {
    points: Point[];
    settings: Partial<Settings>;
}

export function saveToStorage(store: Store): void {
    try {
        const data = { points: encodePoints(store.points), settings: store.settings };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
        // Storage can be full or disabled (private mode): saving is best effort.
    }
}

export function loadFromStorage(): SavedState | null {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw) as { points?: string; settings?: Partial<Settings> };
        const points = decodePoints(data.points ?? "");
        return points ? { points, settings: sanitizeSettings(data.settings ?? {}) } : null;
    } catch {
        return null;
    }
}

/** Points from a share link (#p=…), if the URL has one. */
export function loadFromHash(hash: string): Point[] | null {
    const m = /^#p=(.*)$/.exec(hash);
    return m ? decodePoints(decodeURIComponent(m[1])) : null;
}

export function shareUrl(points: readonly Point[], base: string): string {
    return `${base}#p=${encodeURIComponent(encodePoints(points))}`;
}

function sanitizeSettings(s: Partial<Settings>): Partial<Settings> {
    const out: Partial<Settings> = {};
    if (typeof s.smooth === "boolean") out.smooth = s.smooth;
    if (typeof s.snap === "boolean") out.snap = s.snap;
    if (typeof s.showAllTangents === "boolean") out.showAllTangents = s.showAllTangents;
    if (typeof s.gridStep === "number" && s.gridStep > 0) out.gridStep = s.gridStep;
    if (typeof s.samples === "number" && s.samples >= 1) out.samples = Math.round(s.samples);
    if (s.exportFormat === "parametric" || s.exportFormat === "polyline" || s.exportFormat === "spline" || s.exportFormat === "csv") {
        out.exportFormat = s.exportFormat;
    }
    return out;
}
