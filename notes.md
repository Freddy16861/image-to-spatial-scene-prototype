# Notes

## Current Status

```text
pending-validation
```

## Project Context

This project is managed by AI-3D-Toolkit and lives under `05-projects`.

## v2 Rewrite

The v1 prototype was rewritten around a two-layer Layered Depth Image with a
correct perspective unprojection. Rationale and the specific defects it fixes
are in `docs/V2_CHANGES.md`.

Superseded v1 modules (point cloud, Scatter/Restore, hand-traced layered scene,
synthetic samples, lil-gui panel, OrbitControls) are archived under `legacy/`
rather than deleted.

`docs/VISUAL_TEST_RESULTS.md` describes the v1 test matrix and is **superseded**:
it was measured on procedurally drawn samples, which cannot validate monocular
depth behaviour. Re-measure on real photographs.

## Depth Pipeline

Real depth is Depth Anything V2 Small via Transformers.js, running locally in
the browser. The heuristic estimator is retained only as an instant preview
while model weights download; it must never be described as neural depth.

## Deployment

No deployment platform is bound.

## Approval

Do not mark as `user-approved` until the user explicitly approves the running
prototype on their own photographs.
