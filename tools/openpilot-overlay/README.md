# Camera overlay comparisons

These Remotion compositions use the same overlay renderer as live video and route playback.
Run commands from the app repository:

```sh
bun run overlay:studio
bun run overlay:render
bun run overlay:render:wide
```

Renders go to the ignored `tools/openpilot-overlay/output/` directory.

## Demo source

The bundled media come from an Asius v0 recording on a Tesla Model 3 running the big driving model on the NPU (param `BigModel`).

- Source window: full 60 s segment (1200 frames at 20 fps, 1344x760).
- Feeds: `demo-road.mp4`, `demo-wide-road.mp4`, `demo-driver.mp4`, and the sanitized, 60 s clipped `demo-route-rlog.zst`.

The normal app demo uses these same recordings.

## Regenerate comparisons

The Python tools require an initialized openpilot environment and its Python dependencies.

```sh
python tools/openpilot-overlay/export_overlay_fixture.py public/demo-route-rlog.zst tools/openpilot-overlay/demo-overlay.json
python tools/openpilot-overlay/render_comma_reference.py public/demo-road.mp4 public/demo-route-rlog.zst tools/openpilot-overlay/output/comma-overlay-road.mp4
```

Road and wide views use their respective camera intrinsics and calibration transforms.
These comparisons validate rendering. They do not validate device control or physical camera calibration.
