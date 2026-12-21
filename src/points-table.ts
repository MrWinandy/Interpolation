// Editable list of points: exact coordinates, slope and length of each tangent.

import { clampTangentFor, length, resolveTangents, scale, slopeOf, sortByX, tangentFromSlope } from "./geometry.js";
import type { Store } from "./state.js";

const fmt = (v: number, decimals = 3): string => {
    if (!Number.isFinite(v)) return "∞";
    const r = Number(v.toFixed(decimals));
    return String(Object.is(r, -0) ? 0 : r);
};

/** Accepts "1.5", "1,5" (decimal comma) and "−2" (typographic minus). */
const parse = (text: string): number => Number(text.trim().replace(",", ".").replace("−", "-"));

export class PointsTable {
    private dirty = false;

    constructor(private body: HTMLTableSectionElement, private store: Store) {
        body.addEventListener("change", e => this.onChange(e));
        body.addEventListener("click", e => this.onClick(e));
        body.addEventListener("focusin", e => {
            const row = (e.target as HTMLElement).closest("tr");
            if (row?.dataset.id) store.select(Number(row.dataset.id));
        });
        body.addEventListener("focusout", () => {
            // Re-render what we skipped while an input had focus
            requestAnimationFrame(() => {
                if (this.dirty && !this.body.contains(document.activeElement)) this.render();
            });
        });
        body.addEventListener("keydown", e => {
            const input = e.target as HTMLInputElement;
            if (input.tagName !== "INPUT") return;
            if (e.key === "Enter") input.blur();
            if (e.key === "Escape") {
                input.value = input.defaultValue;
                input.blur();
            }
        });
    }

    render(): void {
        // Never rebuild the rows under the user's cursor while they type
        if (this.body.contains(document.activeElement)) {
            this.dirty = true;
            this.syncSelection();
            return;
        }
        this.dirty = false;
        const { points, selectedId, settings } = this.store;
        const sorted = sortByX(points);
        const tangents = resolveTangents(points);

        if (sorted.length === 0) {
            this.body.innerHTML = `<tr class="empty"><td colspan="7">No points yet. Click on the grid to add one.</td></tr>`;
            return;
        }

        const tangentOff = settings.smooth ? "" : " disabled";
        this.body.innerHTML = sorted
            .map((p, i) => {
                const t = tangents.get(p.id)!;
                const manual = !!p.tangent;
                const mode = manual ? "Manual" : "Auto";
                const modeTitle = manual
                    ? "Manual tangent. Click to go back to the automatic tangent."
                    : "Automatic (Catmull-Rom) tangent. Click to fix it as a manual tangent, or edit the slope or length, or drag a handle.";
                return `<tr data-id="${p.id}"${p.id === selectedId ? ' class="selected"' : ""}>
  <td class="idx">${i + 1}</td>
  <td><input data-field="x" inputmode="decimal" aria-label="x of point ${i + 1}" value="${fmt(p.x)}"></td>
  <td><input data-field="y" inputmode="decimal" aria-label="y of point ${i + 1}" value="${fmt(p.y)}"></td>
  <td><input data-field="slope" inputmode="decimal" aria-label="Tangent slope at point ${i + 1}" value="${fmt(slopeOf(t))}"${tangentOff}></td>
  <td><input data-field="length" inputmode="decimal" aria-label="Tangent length at point ${i + 1}" value="${fmt(length(t))}"${tangentOff}></td>
  <td><button type="button" class="chip${manual ? " on" : ""}" data-action="mode" title="${modeTitle}" aria-pressed="${manual}"${tangentOff}>${mode}</button></td>
  <td><button type="button" class="icon-btn danger" data-action="delete" aria-label="Delete point ${i + 1}" title="Delete point">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></td>
</tr>`;
            })
            .join("");
    }

    private syncSelection(): void {
        for (const row of this.body.querySelectorAll<HTMLTableRowElement>("tr[data-id]")) {
            row.classList.toggle("selected", Number(row.dataset.id) === this.store.selectedId);
        }
    }

    private onChange(e: Event): void {
        const input = e.target as HTMLInputElement;
        const id = Number(input.closest("tr")?.dataset.id);
        const p = this.store.points.find(q => q.id === id);
        const value = parse(input.value);
        if (!p || !Number.isFinite(value)) {
            input.value = input.defaultValue; // reject the edit
            return;
        }
        const current = resolveTangents(this.store.points).get(id)!;
        switch (input.dataset.field) {
            case "x":
                this.store.movePoint(id, { x: value, y: p.y });
                break;
            case "y":
                this.store.movePoint(id, { x: p.x, y: value });
                break;
            case "slope": {
                const len = length(current) || 1;
                this.store.setTangent(id, clampTangentFor(this.store.points, id, tangentFromSlope(value, len)));
                break;
            }
            case "length": {
                const len = Math.abs(value);
                const dir = length(current) > 1e-12 ? scale(current, 1 / length(current)) : { x: 1, y: 0 };
                this.store.setTangent(id, clampTangentFor(this.store.points, id, scale(dir, len)));
                break;
            }
        }
        input.defaultValue = input.value;
    }

    private onClick(e: Event): void {
        const target = e.target as HTMLElement;
        const row = target.closest("tr");
        const id = Number(row?.dataset.id);
        if (!row?.dataset.id) return;
        const action = target.closest<HTMLElement>("[data-action]")?.dataset.action;
        if (action === "delete") this.store.removePoint(id);
        else if (action === "mode") {
            // Manual → back to auto; Auto → keep the current tangent as a manual one
            const p = this.store.points.find(q => q.id === id);
            this.store.setTangent(id, p?.tangent ? undefined : resolveTangents(this.store.points).get(id));
        }
        else this.store.select(id);
    }
}
