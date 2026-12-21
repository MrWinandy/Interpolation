# Interpolation

Draw a smooth curve through points, shape it with tangents, and export it to GeoGebra.

**Live:** https://mrwinandy.github.io/Interpolation/

## Using it

- **Click** the grid to add a point; **drag** a point to move it.
- **Select** a point to show its tangent handles; drag a handle to change the tangent.
  **Double-click** the point to go back to the automatic tangent.
- **Right-click** or **Alt-click** a point (or press Delete) to remove it.
- **Drag** the empty grid to pan, **scroll** or pinch to zoom, **F** to fit.
- Hold **Shift** to place points off the grid. **Ctrl/⌘ Z** undoes anything.
- The points table takes exact values (decimal comma works too).
- **Export:** an exact GeoGebra `Curve(…)`, a sampled `Polyline(…)`, pgfplots `\addplot` commands for a LaTeX
  `axis` environment (exact cubic pieces), or CSV.
- Your curve is saved in the browser; **Share** copies a link that opens it.

## How the curve is built

Points are joined from left to right by cubic Hermite pieces. Each point's tangent is either
automatic (Catmull-Rom: half the vector between its neighbours) or set by you. Automatic tangents
are limited to 1.5 × the shorter of the two neighbouring chords, so the curve cannot loop; tangents
you set are used exactly as given. A point has one tangent for both sides, so the curve is C1.
The square handles are drawn at point ± tangent / 3, which are the equivalent Bézier control
points, so a handle always sits where you drag it.

## Development

No runtime dependencies. TypeScript compiles `src/` to `dist/`, which is committed because GitHub
Pages serves the repository as it is.

```bash
npm install      # TypeScript only
npm run watch    # recompile on change
npm run serve    # http://localhost:8000, no caching (ES modules need a server, not file://)
npm test         # compile + unit tests (node --test)
```

| File | What it does |
| --- | --- |
| `src/geometry.ts` | Curve math: tangents, clamping, Hermite/Bézier/polynomial forms, sampling |
| `src/state.ts` | Store with undo/redo, settings, local storage and share-link encoding |
| `src/export.ts` | GeoGebra, pgfplots (LaTeX) and CSV export |
| `src/canvas.ts` | SVG grid, drawing, pointer/zoom/pinch interaction |
| `src/points-table.ts` | Editable points table |
| `src/main.ts` | Wiring: toolbar, export panel, shortcuts, toasts |
