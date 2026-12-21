// App state: the points, the settings, the selection and undo/redo history.
// Views subscribe to the store and re-render; they never keep their own copy of the points.
export const DEFAULT_SETTINGS = {
    smooth: true,
    snap: true,
    gridStep: 1,
    showAllTangents: false,
    exportFormat: "parametric",
    samples: 48,
};
const HISTORY_LIMIT = 200;
export class Store {
    constructor() {
        this.points = [];
        this.selectedId = null;
        this.settings = { ...DEFAULT_SETTINGS };
        this.nextId = 1;
        this.undoStack = [];
        this.redoStack = [];
        this.gestureStart = null;
        this.listeners = new Set();
    }
    subscribe(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }
    emit() {
        for (const fn of this.listeners)
            fn();
    }
    get selected() {
        return this.points.find(p => p.id === this.selectedId);
    }
    get canUndo() {
        return this.undoStack.length > 0;
    }
    get canRedo() {
        return this.redoStack.length > 0;
    }
    // ---- History ----
    snapshot() {
        return JSON.stringify(this.points);
    }
    restore(s) {
        this.points = JSON.parse(s);
        this.nextId = this.points.reduce((m, p) => Math.max(m, p.id), 0) + 1;
        if (!this.points.some(p => p.id === this.selectedId))
            this.selectedId = null;
    }
    record(before) {
        this.undoStack.push(before);
        if (this.undoStack.length > HISTORY_LIMIT)
            this.undoStack.shift();
        this.redoStack = [];
    }
    /** Apply a change to the points as one undo step (or as part of the running gesture). */
    edit(fn) {
        const before = this.snapshot();
        fn();
        if (this.gestureStart === null && before !== this.snapshot())
            this.record(before);
        this.emit();
    }
    /** Group every change until endGesture() into one undo step (used for drags). */
    beginGesture() {
        this.gestureStart = this.snapshot();
    }
    endGesture() {
        const start = this.gestureStart;
        this.gestureStart = null;
        if (start !== null && start !== this.snapshot())
            this.record(start);
        this.emit();
    }
    undo() {
        const s = this.undoStack.pop();
        if (s === undefined)
            return false;
        this.redoStack.push(this.snapshot());
        this.restore(s);
        this.emit();
        return true;
    }
    redo() {
        const s = this.redoStack.pop();
        if (s === undefined)
            return false;
        this.undoStack.push(this.snapshot());
        this.restore(s);
        this.emit();
        return true;
    }
    // ---- Point edits ----
    addPoint(at) {
        const p = { id: this.nextId++, x: at.x, y: at.y };
        this.edit(() => {
            this.points.push(p);
            this.selectedId = p.id;
        });
        return p;
    }
    movePoint(id, to) {
        this.edit(() => {
            const p = this.points.find(q => q.id === id);
            if (p) {
                p.x = to.x;
                p.y = to.y;
            }
        });
    }
    /** Set a manual tangent, or pass undefined to go back to the auto tangent. */
    setTangent(id, tangent) {
        this.edit(() => {
            const p = this.points.find(q => q.id === id);
            if (!p)
                return;
            if (tangent)
                p.tangent = { x: tangent.x, y: tangent.y };
            else
                delete p.tangent;
        });
    }
    removePoint(id) {
        this.edit(() => {
            this.points = this.points.filter(p => p.id !== id);
            if (this.selectedId === id)
                this.selectedId = null;
        });
    }
    clear() {
        this.edit(() => {
            this.points = [];
            this.selectedId = null;
        });
    }
    /** Replace all points (loading). Recorded as one undo step unless `record` is false. */
    load(points, record = true) {
        const apply = () => {
            this.points = points.map((p, i) => ({ ...p, id: i + 1 }));
            this.nextId = this.points.length + 1;
            this.selectedId = null;
        };
        if (record)
            this.edit(apply);
        else {
            apply();
            this.emit();
        }
    }
    // ---- Selection & settings (not part of undo history) ----
    select(id) {
        if (this.selectedId === id)
            return;
        this.selectedId = id;
        this.emit();
    }
    setSettings(patch) {
        this.settings = { ...this.settings, ...patch };
        this.emit();
    }
}
// ---- Serialisation (local storage and share links) ----
const STORAGE_KEY = "interpolation:v2";
const n = (v) => String(Number(v.toFixed(6)));
/** Compact text form: "x,y;x,y,tx,ty;…" (tangent only when manual). */
export function encodePoints(points) {
    return points
        .map(p => [p.x, p.y, ...(p.tangent ? [p.tangent.x, p.tangent.y] : [])].map(n).join(","))
        .join(";");
}
export function decodePoints(text) {
    if (!text.trim())
        return [];
    const out = [];
    for (const [i, part] of text.split(";").entries()) {
        const nums = part.split(",").map(Number);
        if ((nums.length !== 2 && nums.length !== 4) || nums.some(v => !Number.isFinite(v)))
            return null;
        const p = { id: i + 1, x: nums[0], y: nums[1] };
        if (nums.length === 4)
            p.tangent = { x: nums[2], y: nums[3] };
        out.push(p);
    }
    return out;
}
export function saveToStorage(store) {
    try {
        const data = { points: encodePoints(store.points), settings: store.settings };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    }
    catch {
        // Storage can be full or disabled (private mode): saving is best effort.
    }
}
export function loadFromStorage() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw)
            return null;
        const data = JSON.parse(raw);
        const points = decodePoints(data.points ?? "");
        return points ? { points, settings: sanitizeSettings(data.settings ?? {}) } : null;
    }
    catch {
        return null;
    }
}
/** Points from a share link (#p=…), if the URL has one. */
export function loadFromHash(hash) {
    const m = /^#p=(.*)$/.exec(hash);
    return m ? decodePoints(decodeURIComponent(m[1])) : null;
}
export function shareUrl(points, base) {
    return `${base}#p=${encodeURIComponent(encodePoints(points))}`;
}
function sanitizeSettings(s) {
    const out = {};
    if (typeof s.smooth === "boolean")
        out.smooth = s.smooth;
    if (typeof s.snap === "boolean")
        out.snap = s.snap;
    if (typeof s.showAllTangents === "boolean")
        out.showAllTangents = s.showAllTangents;
    if (typeof s.gridStep === "number" && s.gridStep > 0)
        out.gridStep = s.gridStep;
    if (typeof s.samples === "number" && s.samples >= 1)
        out.samples = Math.round(s.samples);
    if (s.exportFormat === "parametric" || s.exportFormat === "polyline" || s.exportFormat === "spline" || s.exportFormat === "csv") {
        out.exportFormat = s.exportFormat;
    }
    return out;
}
