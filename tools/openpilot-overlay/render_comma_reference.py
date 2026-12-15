#!/usr/bin/env python3
import argparse
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

from openpilot.common.transformations.camera import DEVICE_CAMERAS
from openpilot.tools.replay.lib.ui_helpers import Calibration, UP, get_blank_lid_overlay, plot_model
from route_data import load_route


def main() -> None:
  parser = argparse.ArgumentParser()
  parser.add_argument("video")
  parser.add_argument("log")
  parser.add_argument("output")
  parser.add_argument("--fps", type=int, default=20)
  parser.add_argument("--duration", type=float, default=5)
  args = parser.parse_args()

  route = load_route(args.log)
  with tempfile.TemporaryDirectory() as directory:
    frames = Path(directory)
    subprocess.run(
      ["ffmpeg", "-loglevel", "error", "-i", args.video, "-t", str(args.duration), "-vf", f"fps={args.fps}", str(frames / "%05d.png")],
      check=True,
    )
    for index, path in enumerate(sorted(frames.glob("*.png"))):
      seconds = index / args.fps
      model = route.at("modelV2", seconds).modelV2
      calibration_data = route.at("extrinsicsCalibration", seconds).extrinsicsCalibration
      camera_state = route.at("narrowRoadCameraState", seconds).narrowRoadCameraState
      frame = np.asarray(Image.open(path).convert("RGB")).copy()
      overlay = np.zeros_like(frame)
      camera = DEVICE_CAMERAS[(route.device_type, str(camera_state.sensor))]
      calibration = Calibration(
        frame.shape[0] * frame.shape[1],
        np.asarray(calibration_data.rpyCalib),
        camera.fcam.intrinsics,
        camera.fcam.width / frame.shape[1],
      )
      plot_model(model, overlay, calibration, (None, get_blank_lid_overlay(UP)))
      mask = np.any(overlay > 0, axis=2)
      frame[mask] = overlay[mask]
      Image.fromarray(frame).save(path)
    subprocess.run(
      [
        "ffmpeg", "-y", "-loglevel", "error", "-framerate", str(args.fps), "-i", str(frames / "%05d.png"),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", args.output,
      ],
      check=True,
    )


if __name__ == "__main__":
  main()
