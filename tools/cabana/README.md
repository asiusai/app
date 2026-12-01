# Cabana tools

The app uses React CAN panels for recorded routes and live devices.
`src/route-cabana.tsx` and `src/live-cabana.tsx` share message inspection, filters, and signal decoding.

Run these browser checks against the development server:

```sh
node scripts/check-route-cabana.mjs
node scripts/check-route-can-cache.mjs
```

Set `APP_ORIGIN` for a server other than `http://localhost:4100`.

## Live integration

The live fixture uses the openpilot WebRTC implementation with isolated Params and messaging resources.
It does not connect to physical devices or read their recordings.

With an initialized [Asius openpilot](https://github.com/asiusai/openpilot) checkout beside this repository:

```sh
PYTHONPATH=../openpilot ../openpilot/.venv/bin/python tools/cabana/tests/live-server.py
```

In another terminal:

```sh
node scripts/check-live-cabana.mjs
```

This checks ordered CAN delivery, exact bytes, DBC selection, pause, packet gaps, reconnection, and cleanup.
It does not establish physical-device or TURN-path operation.

## DBC assets

Normal builds use committed databases and require no Python or openpilot checkout.
To regenerate them, initialize openpilot and its pinned opendbc submodule, then run:

```sh
../openpilot/.venv/bin/python tools/cabana/export-dbc.py
```

Set `OPENPILOT_ROOT` if that checkout is elsewhere.
The exporter updates `src/dbc/`, its revision and checksum manifest, and the opendbc license.
