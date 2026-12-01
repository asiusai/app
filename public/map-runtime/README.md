# Mapbox GL JS decoders

These runtime assets support Mapbox GL JS 3.32.0. Serve them locally with the app.
Map content uses the authenticated Asius API proxy.

| File | Upstream source |
| --- | --- |
| `draco.wasm` | https://api.mapbox.com/mapbox-gl-js/draco_decoder_gltf_v1.5.6.wasm |
| `meshopt.wasm` | https://api.mapbox.com/mapbox-gl-js/meshopt_base_v1.2.wasm |
| `buildings.wasm` | https://api.mapbox.com/mapbox-gl-js/building-gen/building_gen_v1.2.6.wasm |

Use these files with the Mapbox SDK. Keep the upstream versions consistent with the installed SDK.
The base Meshopt decoder also supports browsers without WebAssembly SIMD.
