# @satisfactories/geo

Map ↔ world translation (spec §4). Pure TypeScript: no DOM, no MapLibre, no other workspace packages.
It is the only place image-pixel ↔ world-cm conversion happens.

## Contracts (Phase 2.1 Track 0)

| Name | What it is |
| --- | --- |
| `WorldPoint {x, y}` | Game world, cm |
| `ImagePoint {px, py}` | Map image pixels, origin top-left, `py` grows down |
| `PercentPoint {x, y}` | Legacy pin, percent of the image (0–100), origin top-left |
| `MercatorUnitPoint {u, v}` | MapLibre `MercatorCoordinate` x/y (0–1, origin north-west). The app calls `new maplibregl.MercatorCoordinate(u, v).toLngLat()` |
| `Affine [a, b, c, d, e, f]` | World → image: `px = a·x + b·y + c`, `py = d·x + e·y + f` |
| `Calibration` | `{ imageId, imageWidth, imageHeight, affine, controlPoints: [{world, image, label}], residualPx }`. `residualPx` is the RMS fit error in image px, or `null` when unfitted |

Functions: `worldToImage`, `imageToWorld`, `percentToWorld`, `worldToPercent`, `worldToMercatorUnit`,
`mercatorUnitToWorld`, `imageCornersMercatorUnit` (top-left, top-right, bottom-right, bottom-left, for the
MapLibre `image` source), `affineFromBounds`, `fitAffine` (least squares from ≥ 3 non-collinear control points,
returns per-point residuals, RMS and max in image px) and `parseCalibration` (validates a committed or exported
JSON file and throws a readable error naming the bad key).

### Conventions every track relies on

- **Mercator placement:** the image is scaled uniformly and centred in the unit square, with its longer edge
  spanning `MERCATOR_EXTENT` (0.5). A square image covers u, v ∈ [0.25, 0.75]. Keep `renderWorldCopies: false`.
- **Default calibration:** `DEFAULT_CALIBRATION` maps the wiki bounds (x −324,600 → 425,300, y −375,000 →
  375,000 cm) onto the full base image, `imageId` `base-2400` (`apps/web/public/assets/map.jpg`, which is
  2400 × 2400 PNG data despite the `.jpg` name).
- **Y orientation:** game +y is treated as image down (no flip), set by `DEFAULT_FLIP_Y`. This is an assumption
  until the calibration tool checks it against real markers.

## Committed calibrations

`calibration/map-<imageId>.json`, exactly the `Calibration` keys. Rob produces them with the
`?debug=calibration` tool (Track 1a); Track 2 loads the committed one in place of `DEFAULT_CALIBRATION`.
Swapping the image means a new `imageId` and a re-calibration, never a data migration.

## How to make the calibration (`?debug=calibration`)

A hidden, full-screen tool. It draws the map image with snapshot objects on top, each at the position the
current calibration gives it, and fits a new calibration from points you match by hand.

1. **Open it.** Close other tabs of the app first (the snapshot store allows one tab), then open the app with
   `?debug=calibration` on the end of the URL. Use the same site you imported your saves into, because each
   origin has its own snapshot store: the deployed site, or `pnpm dev` at `localhost:5173`.
2. **Pick a save** in the Snapshot dropdown (L33 Andarr or CeedaPak). The overlay toggles show map markers,
   resource nodes and production buildings; extractors and generators are off by default.
3. **Look before you click.** The start is the wiki-bounds calibration. If everything looks mirrored top to
   bottom, tick "Wiki bounds with y flipped" to compare. This only changes the starting guess: once you have 3
   points, the fit decides, and the "game +y" line says which way it found.
4. **Add 6 to 10 control points spread over the whole map**, near the four corners and the middle, never in a
   line. For each one:
   - Press **Add control point**, zoom in (wheel) and click the exact spot on the image.
   - Then give its true world position, whichever is easiest: click the matching dot (hover shows its name and
     coordinates; dots sit where the *current* calibration puts them, so before the first fit they can be well
     off), search markers and resource nodes by name, or type x and y in cm.
   - Best sources: a map marker you placed in game on a landmark you can find on the image, or a resource node
     whose spot is visible on the image. Esc cancels a half-made point.
5. **Read the residuals.** One image px is about 3 m. Aim for RMS under about 2 px. A point in red (over 6 px) is
   almost always a wrong match: remove it with × and redo it. Removing points refits straight away.
6. **Sanity check.** Production dots should sit on land and cluster on the factories you know, and "% of shown
   objects land outside the image" should be near 0. Flip Preview between fitted and wiki bounds to see what
   changed.
7. **Export.** Press **Export calibration JSON** (or Copy), save it as
   `packages/geo/calibration/map-base-2400.json`, commit it, and report the RMS and max from the panel.
   Committing the file is the whole switch: `apps/web/src/map/calibration.ts` picks it up at build time for
   the map, the machine layer and the debug preview, and a malformed file fails the web unit tests rather than
   falling back to the stub quietly.

Your points are kept in this browser (localStorage) until you press Clear all, so a reload doesn't lose them. To
refine a committed file later, paste it into "Load a saved calibration to keep editing".

On the deployed (production) build the tool reads the whole snapshot once to find markers and nodes, which can
take a few seconds on a big save; `pnpm dev` uses lean queries instead.

## D-P2a: percent pins stay percent in storage

A deliberate deviation from decisions-log amendment 4. While the manual v10 model exists, factory pins are
stored as percent of the image. They are converted with `percentToWorld` at render time, and a drag converts
back with `worldToPercent` and writes through the existing `movePin` path (it ends up as `legacyMutation`). The
storage migration to world cm happens when the manual model retires.
