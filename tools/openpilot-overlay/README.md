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

The bundled media come from comma's public comma four clip route.
Openpilot also identifies this route as `DEMO_ROUTE` in `tools/clip/run.py`.

- Route: `5beb9b58bd12b691/0000010a--a51155e496`.
- Source window: segment 1, seconds 30-50.
- Feeds: `fcamera.hevc`, `ecamera.hevc`, `dcamera.hevc`, and the matching `rlog.zst`.

The normal app demo uses these same recordings.

## Regenerate comparisons

The Python tools require an initialized openpilot environment and its Python dependencies.

```sh
python tools/openpilot-overlay/export_overlay_fixture.py public/demo-route-rlog.zst tools/openpilot-overlay/demo-overlay.json
python tools/openpilot-overlay/render_comma_reference.py public/demo-road.mp4 public/demo-route-rlog.zst tools/openpilot-overlay/output/comma-overlay-road.mp4
```

Road and wide views use their respective camera intrinsics and calibration transforms.
These comparisons validate rendering. They do not validate device control or physical camera calibration.
