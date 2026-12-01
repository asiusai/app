#!/usr/bin/env python3
import argparse
import json

from route_data import frame_dict, load_route


def main() -> None:
  parser = argparse.ArgumentParser()
  parser.add_argument("log")
  parser.add_argument("output")
  parser.add_argument("--fps", type=int, default=20)
  parser.add_argument("--duration", type=float, default=5)
  parser.add_argument("--width", type=int, default=1280)
  parser.add_argument("--height", type=int, default=802)
  args = parser.parse_args()

  route = load_route(args.log)
  fixture = {
    "fps": args.fps,
    "width": args.width,
    "height": args.height,
    "frames": [frame_dict(route, frame / args.fps) for frame in range(round(args.duration * args.fps))],
  }
  with open(args.output, "w") as output:
    json.dump(fixture, output, separators=(",", ":"))


if __name__ == "__main__":
  main()
