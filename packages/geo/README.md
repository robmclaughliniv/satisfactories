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
MapLibre `image` source), `affineFromBounds`, and the Track 1a stubs `fitAffine` and `parseCalibration`.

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

## D-P2a: percent pins stay percent in storage

A deliberate deviation from decisions-log amendment 4. While the manual v10 model exists, factory pins are
stored as percent of the image. They are converted with `percentToWorld` at render time, and a drag converts
back with `worldToPercent` and writes through the existing `movePin` path (it ends up as `legacyMutation`). The
storage migration to world cm happens when the manual model retires.
