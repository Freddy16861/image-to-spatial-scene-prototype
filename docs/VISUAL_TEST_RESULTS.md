# Visual Test Results

## Status

```text
pending-validation
```

## Test Matrix

| Category | Sample | Spatial Feeling | Edge Streaking | Breakage | Color Hold | Point Count | FPS | Recommended Depth Range | Suitable |
|---|---|---|---|---|---|---:|---:|---|---|
| Indoor room | synthetic indoor-room | Real depth separates floor/table/wall more evenly; heuristic has stronger artificial central warping | Real depth is cleaner, less radial | Medium; synthetic image limits true model judgment | Good | 299,880 | Not used as criterion | `depthScale` 0.75-1.05 | Yes for model comparison |
| Architecture | synthetic street-block | Real depth gives flatter but more plausible street/building layering; heuristic exaggerates tunnel-like center | Moderate | Medium; synthetic drawing is not a natural photo | Good | 300,300 | Not used as criterion | 0.75-1.15 | Yes for first comparison |
| Person | synthetic portrait | Real depth clearly separates head from background; heuristic mostly creates a generic face-centered bulge | Good around head silhouette | Low-medium; face itself remains fairly smooth | Good | 299,925 | Not used as criterion | 0.65-0.95 | Yes |
| Product | synthetic product | Strong foreground object depth; product shape reads well | Good along product edges | Medium; table/background depth is approximate | Good; blue product color preserved | 299,880 | 19-26 | 0.65-0.9 | Yes |
| Nature | synthetic botanical | Not fully reviewed in screenshots | Pending deeper review | Pending deeper review | Pending deeper review | 299,880 target | Pending | 0.8-1.2 | Pending |

## Required Screenshots

Planned screenshot paths:

```text
screenshots/01-default-gathered.png
screenshots/02-camera-parallax.png
screenshots/03-scatter-40.png
screenshots/04-scatter-80.png
screenshots/05-restore-process.png
screenshots/06-another-image-sample.png
screenshots/07-performance-panel.png
screenshots/compare-portrait-heuristic.png
screenshots/compare-portrait-real-depth.png
screenshots/compare-portrait-heuristic-scatter40.png
screenshots/compare-portrait-real-depth-scatter40.png
screenshots/compare-indoor-heuristic.png
screenshots/compare-indoor-real-depth.png
screenshots/compare-street-heuristic.png
screenshots/compare-street-real-depth.png
screenshots/render-mesh-front-real-depth.png
screenshots/render-mesh-left15-real-depth.png
screenshots/render-mesh-right15-real-depth.png
screenshots/render-point-cloud-real-depth.png
screenshots/render-hybrid-gather-real-depth.png
screenshots/render-hybrid-scatter40-real-depth.png
```

## Visual Notes

- Default gathered state is now readable after lifting the WebGL clear color and particle dark floor.
- Scatter 40 keeps a visible room silhouette but is still more fragmented than ideal.
- Scatter 80 has clear spatial breakup and particle flow, but it is close to the limit where the original scene becomes hard to recognize.
- Restore uses easing and does not snap back.
- Browser automation did not select a private local file through the native file picker; the local upload control is present and restricted to JPG/JPEG/PNG/WEBP.
- Real Depth Anything V2 Small mode works in-browser after first model download.
- First model load used `onnx/model_q4f16.onnx`; initial portrait real-depth generation took about 49.9 seconds including first load and inference. Later real-depth runs were about 3-17 seconds depending on cached state and sample.
- For the synthetic portrait, real depth is visibly better than heuristic for head/background separation. It does not add much fine facial relief because the built-in portrait is a flat drawing, not a real face photo.
- For indoor and architecture synthetic samples, real depth is more geometrically plausible and less radial than heuristic, but the synthetic drawing style limits how confidently this predicts real-photo performance.
- Current conclusion: real depth is worth continuing, but the decisive test should use actual user-provided portrait/interior/building photographs rather than procedural drawings.

## Render Mode Notes

- Textured Depth Mesh preserves the original image much better than Point Cloud in Gather state. It removes the scanline/point-grid look and is the better default for judging pure depth quality.
- The 15° fixed views make parallax easier to inspect without using extreme camera angles.
- Depth Break Threshold successfully prevents some obvious rubber-sheet stretching, but visible cuts can appear as dark cracks on synthetic hard-edged drawings. This is preferable to connecting foreground and background with distorted triangles during depth-quality review.
- Hybrid mode works as intended: Gather remains a continuous textured mesh, and the point cloud layer appears only when Scatter rises.
- No Bloom was added and the scene is not washed out.
