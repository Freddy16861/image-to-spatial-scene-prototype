# Project Brief

## Project Name

image-to-spatial-scene-prototype

## Goal

Create a runnable first-version visual prototype:

```text
image input -> depth map -> colored 3D point cloud -> mild camera parallax -> scatter / restore controls
```

This is not a full product. It is a visual proof to judge whether ordinary images become interesting spatial scenes after depth-based point-cloud conversion.

## Status

```text
pending-validation
```

## Scope

Included:

- Built-in test images.
- Local upload.
- Browser-local depth fallback.
- ShaderMaterial point cloud.
- Scatter / Restore.
- Local pointer disturbance.
- Restricted camera parallax.
- GUI and status panel.
- License and implementation notes.

Excluded:

- MediaPipe gesture control.
- Full 3D mesh reconstruction.
- Gaussian Splatting.
- Multi-image reconstruction.
- Video depth.
- Paid APIs.
- User accounts.
- Database.
- Public deployment.

## Visual Direction

Dark spatial environment with readable midtones, original image color particles, soft depth layering, mild spatial mist, and controlled normal blending.

The scene should avoid pure black, heavy Bloom, neon borders, washed-out additive color, large blocky particles, and uniform explosion motion.
