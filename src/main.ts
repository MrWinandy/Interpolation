// Entry point: wires the store to the canvas, the points table, the toolbar and the export panel.

import { CurveCanvas } from "./canvas.js";
import { exportCurve, FORMATS, num, type ExportFormat } from "./export.js";
import { snapValue } from "./geometry.js";
import { PointsTable } from "./points-table.js";
import { loadFromHash, loadFromStorage, saveToStorage, shareUrl, Store } from "./state.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const store = new Store();

// ---- Initial state: a share link wins over the last session ----
const fromHash = loadFromHash(location.hash);
const saved = loadFromStorage();
if (saved) store.setSettings(saved.settings);
if (fromHash) {
    store.load(fromHash, false);
    history.replaceState(null, "", location.pathname + location.search);
} else if (saved) {
    store.load(saved.points, false);
}

// A share link opened in a tab that already shows the app only changes the hash
window.addEventListener("hashchange", () => {
    const points = loadFromHash(location.hash);
    if (!points) return;
    store.load(points); // undoable, so the previous curve is one Ctrl+Z away
    history.replaceState(null, "", location.pathname + location.search);
    requestAnimationFrame(() => canvas.fit());
    toast("Opened the shared curve", { label: "Undo", run: () => store.undo() });
});

const canvas = new CurveCanvas($<HTMLElement>("canvas") as unknown as SVGSVGElement, store);
const table = new PointsTable($<HTMLTableSectionElement>("pointsBody"), store);

// ---- Toolbar ----
const modeButtons = document.querySelectorAll<HTMLButtonElement>("[data-curve]");
const snapToggle = $<HTMLInputElement>("snapToggle");
const gridStep = $<HTMLSelectElement>("gridStep");
const tangentsToggle = $<HTMLInputElement>("tangentsToggle");
const undoBtn = $<HTMLButtonElement>("undoBtn");
const redoBtn = $<HTMLButtonElement>("redoBtn");

for (const b of modeButtons) b.addEventListener("click", () => store.setSettings({ smooth: b.dataset.curve === "smooth" }));
snapToggle.addEventListener("change", () => store.setSettings({ snap: snapToggle.checked }));
gridStep.addEventListener("change", () => store.setSettings({ gridStep: Number(gridStep.value) }));
tangentsToggle.addEventListener("change", () => store.setSettings({ showAllTangents: tangentsToggle.checked }));
undoBtn.addEventListener("click", () => store.undo());
redoBtn.addEventListener("click", () => store.redo());
$("fitBtn").addEventListener("click", () => canvas.fit());
$("zoomInBtn").addEventListener("click", () => canvas.zoomBy(1.25));
$("zoomOutBtn").addEventListener("click", () => canvas.zoomBy(0.8));
$("clearBtn").addEventListener("click", clearAll);
$("shareBtn").addEventListener("click", share);
$("helpBtn").addEventListener("click", () => $<HTMLDialogElement>("helpDialog").showModal());
$("helpClose").addEventListener("click", () => $<HTMLDialogElement>("helpDialog").close());

// Make sure the saved grid step is one of the options
if (![...gridStep.options].some(o => Number(o.value) === store.settings.gridStep)) {
    gridStep.add(new Option(String(store.settings.gridStep), String(store.settings.gridStep)));
}

function clearAll(): void {
    const count = store.points.length;
    if (!count) return;
    store.clear();
    toast(`Cleared ${count} point${count === 1 ? "" : "s"}`, { label: "Undo", run: () => store.undo() });
}

async function share(): Promise<void> {
    if (!store.points.length) return toast("Add some points first");
    const url = shareUrl(store.points, location.origin + location.pathname);
    const ok = await copy(url);
    toast(ok ? "Link copied. It opens this exact curve." : "Could not copy the link");
}

// ---- Cursor readout ----
const readout = $("readout");
canvas.onPointer = pos => {
    readout.hidden = !pos;
    if (pos) readout.textContent = `x ${num(pos.x, 2)}   y ${num(pos.y, 2)}`;
};

// ---- Export panel ----
const formatTabs = document.querySelectorAll<HTMLButtonElement>("[data-format]");
const exportText = $<HTMLTextAreaElement>("exportText");
const exportHint = $("exportHint");
const samplesField = $("samplesField");
const samplesInput = $<HTMLInputElement>("samples");
const copyBtn = $<HTMLButtonElement>("copyBtn");
const downloadBtn = $<HTMLButtonElement>("downloadBtn");

for (const tab of formatTabs) {
    tab.addEventListener("click", () => store.setSettings({ exportFormat: tab.dataset.format as ExportFormat }));
    tab.addEventListener("keydown", e => {
        // Arrow keys move between tabs (WAI-ARIA tabs pattern)
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const tabs = [...formatTabs];
        const next = tabs[(tabs.indexOf(tab) + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
        next.focus();
        next.click();
    });
}
samplesInput.addEventListener("change", () => {
    const n = Math.round(Number(samplesInput.value));
    store.setSettings({ samples: Number.isFinite(n) ? Math.min(500, Math.max(1, n)) : store.settings.samples });
});
copyBtn.addEventListener("click", async () => {
    if (await copy(exportText.value)) flash(copyBtn, "Copied");
    else toast("Could not copy. Select the text and copy it manually.");
});
downloadBtn.addEventListener("click", () => {
    const blob = new Blob([exportText.value], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = FORMATS[store.settings.exportFormat].filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ---- Keyboard shortcuts ----
document.addEventListener("keydown", e => {
    const target = e.target as HTMLElement;
    const typing = target.closest("input, textarea, select, [contenteditable]") !== null;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    if (mod && key === "z" && !typing) {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
        return;
    }
    if (mod && key === "y" && !typing) {
        e.preventDefault();
        store.redo();
        return;
    }
    if (mod || e.altKey || typing || document.querySelector("dialog[open]")) return;

    const sel = store.selected;
    const step = store.settings.gridStep * (e.shiftKey ? 0.1 : 1);
    const nudge = (dx: number, dy: number) => {
        if (!sel) return;
        e.preventDefault();
        const snapped = (v: number) => (e.shiftKey ? v : snapValue(v, store.settings.gridStep));
        store.movePoint(sel.id, { x: snapped(sel.x + dx * step), y: snapped(sel.y + dy * step) });
    };

    switch (e.key) {
        case "Delete":
        case "Backspace":
            if (sel) {
                e.preventDefault();
                store.removePoint(sel.id);
            }
            break;
        case "Escape":
            store.select(null);
            break;
        case "ArrowLeft": nudge(-1, 0); break;
        case "ArrowRight": nudge(1, 0); break;
        case "ArrowUp": nudge(0, 1); break;
        case "ArrowDown": nudge(0, -1); break;
        case "f": canvas.fit(); break;
        case "+":
        case "=": canvas.zoomBy(1.25); break;
        case "-": canvas.zoomBy(0.8); break;
        case "t": store.setSettings({ showAllTangents: !store.settings.showAllTangents }); break;
        case "s": store.setSettings({ snap: !store.settings.snap }); break;
        case "l": store.setSettings({ smooth: !store.settings.smooth }); break;
        case "?":
            $<HTMLDialogElement>("helpDialog").showModal();
            break;
    }
});

// ---- Rendering the DOM parts (batched to one update per frame) ----
let uiFrame = 0;
let saveTimer = 0;
store.subscribe(() => {
    if (!uiFrame) uiFrame = requestAnimationFrame(() => { uiFrame = 0; syncUI(); });
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => saveToStorage(store), 250);
});

function syncUI(): void {
    const s = store.settings;
    for (const b of modeButtons) b.setAttribute("aria-pressed", String((b.dataset.curve === "smooth") === s.smooth));
    snapToggle.checked = s.snap;
    gridStep.value = String(s.gridStep);
    tangentsToggle.checked = s.showAllTangents;
    tangentsToggle.disabled = !s.smooth;
    undoBtn.disabled = !store.canUndo;
    redoBtn.disabled = !store.canRedo;

    const count = store.points.length;
    $("pointCount").textContent = String(count);
    $("emptyHint").hidden = count > 0;
    $<HTMLButtonElement>("clearBtn").disabled = count === 0;
    $<HTMLButtonElement>("shareBtn").disabled = count === 0;

    table.render();
    renderExport();
}

function renderExport(): void {
    const { exportFormat, samples, smooth } = store.settings;
    const info = FORMATS[exportFormat];
    for (const tab of formatTabs) {
        const active = tab.dataset.format === exportFormat;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
    }
    exportHint.textContent = info.description;
    samplesField.hidden = !info.usesSamples;
    if (document.activeElement !== samplesInput) samplesInput.value = String(samples);

    const result = exportCurve(exportFormat, store.points, smooth, samples);
    exportText.value = result.ok ? result.text : "";
    exportText.placeholder = result.ok ? "" : result.message;
    copyBtn.disabled = downloadBtn.disabled = !result.ok;
}

// ---- Small helpers ----

async function copy(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

function flash(button: HTMLButtonElement, text: string): void {
    const label = button.querySelector(".label") ?? button;
    const original = label.textContent;
    label.textContent = text;
    button.classList.add("done");
    setTimeout(() => {
        label.textContent = original;
        button.classList.remove("done");
    }, 1400);
}

let toastTimer = 0;
function toast(message: string, action?: { label: string; run: () => void }): void {
    const el = $("toast");
    el.replaceChildren(document.createTextNode(message));
    if (action) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = action.label;
        b.addEventListener("click", () => {
            action.run();
            el.classList.remove("show");
        });
        el.append(b);
    }
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => el.classList.remove("show"), action ? 6000 : 3000);
}

syncUI();
