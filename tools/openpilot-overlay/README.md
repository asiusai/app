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
- Feeds: the demo recording in `public/demo/recordings/00000001--0d3e0d3e0d/files/0/`: `fcamera.mp4` (road), `ecamera.mp4` (wide), `dcamera.mp4` (driver), and the sanitized, 60 s clipped `rlog.zst`.
- The files are in storage form: a device-signed index (64 KiB `uuid` box) before the fragmented MP4. FFmpeg and Remotion read them as they are.

The app demo device uses the same recording.

## Regenerate comparisons

The Python tools require an initialized openpilot environment and its Python dependencies.

```sh
python tools/openpilot-overlay/export_overlay_fixture.py public/demo/recordings/00000001--0d3e0d3e0d/files/0/rlog.zst tools/openpilot-overlay/demo-overlay.json
python tools/openpilot-overlay/render_comma_reference.py public/demo/recordings/00000001--0d3e0d3e0d/files/0/fcamera.mp4 public/demo/recordings/00000001--0d3e0d3e0d/files/0/rlog.zst tools/openpilot-overlay/output/comma-overlay-road.mp4
```

Road and wide views use their respective camera intrinsics and calibration transforms.
These comparisons validate rendering. They do not validate device control or physical camera calibration.
