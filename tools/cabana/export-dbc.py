#!/usr/bin/env python3
"""Export the pinned opendbc primary databases for the app's recorded CAN view."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

APP = Path(__file__).resolve().parents[2]
OPENPILOT = Path(os.environ.get("OPENPILOT_ROOT", APP.parent / "openpilot")).resolve()
sys.path[:0] = [str(OPENPILOT), str(OPENPILOT / "opendbc_repo")]
from opendbc import DBC_PATH, get_generated_dbcs
from openpilot.tools.cabana.dbc.generate_dbc_json import generate_dbc_dict

output = APP / "src/dbc"
output.mkdir(exist_ok=True)
mapping = generate_dbc_dict()
generated = get_generated_dbcs()
hashes = {}
for name in sorted(set(mapping.values())):
  text = generated.get(name)
  if text is None:
    text = (Path(DBC_PATH) / f"{name}.dbc").read_text()
  (output / f"{name}.dbc").write_text(text)
  hashes[name] = hashlib.sha256(text.encode()).hexdigest()
for path in output.glob("*.dbc"):
  if path.stem not in hashes:
    path.unlink()
manifest = {
  "revision": subprocess.check_output(["git", "-C", str(OPENPILOT / "opendbc_repo"), "rev-parse", "HEAD"], text=True).strip(),
  "fingerprints": dict(sorted(mapping.items())),
  "sha256": hashes,
}
(output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
licenses = APP / "public/licenses"
licenses.mkdir(exist_ok=True)
(licenses / "opendbc.txt").write_text((OPENPILOT / "opendbc_repo/LICENSE").read_text())
print(f"Exported {len(hashes)} databases for {len(mapping)} fingerprints.")
