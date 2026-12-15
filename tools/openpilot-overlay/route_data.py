from bisect import bisect_right
from dataclasses import dataclass
from typing import Any

from openpilot.tools.lib.logreader import LogReader


@dataclass
class RouteData:
  device_type: str
  start_time: int
  messages: dict[str, list[Any]]
  times: dict[str, list[int]]

  def at(self, service: str, seconds: float):
    index = bisect_right(self.times[service], self.start_time + int(seconds * 1e9)) - 1
    return self.messages[service][max(index, 0)]


def load_route(path: str) -> RouteData:
  wanted = {"modelV2", "extrinsicsCalibration", "narrowRoadCameraState"}
  messages = {service: [] for service in wanted}
  times = {service: [] for service in wanted}
  device_type = None
  start_time = None
  for message in LogReader(path):
    service = message.which()
    if service == "initData":
      device_type = str(message.initData.deviceType)
    if service == "narrowRoadEncodeIdx" and start_time is None:
      start_time = message.narrowRoadEncodeIdx.timestampEof
    if service in wanted:
      messages[service].append(message)
      times[service].append(message.logMonoTime)
  if device_type is None or start_time is None or any(not service_messages for service_messages in messages.values()):
    raise RuntimeError("route is missing camera timing or overlay services")
  return RouteData(device_type, start_time, messages, times)


def path_dict(path) -> dict[str, list[float]]:
  return {"x": list(path.x), "y": list(path.y), "z": list(path.z)}


def frame_dict(route: RouteData, seconds: float) -> dict:
  model = route.at("modelV2", seconds).modelV2
  calibration = route.at("extrinsicsCalibration", seconds).extrinsicsCalibration
  camera = route.at("narrowRoadCameraState", seconds).narrowRoadCameraState
  return {
    "calibration": {
      "rpyCalib": list(calibration.rpyCalib),
      "wideFromDeviceEuler": list(calibration.wideFromDeviceEuler),
      "sensor": str(camera.sensor),
    },
    "model": {
      "position": path_dict(model.position),
      "laneLines": [path_dict(line) for line in model.laneLines],
      "laneLineProbs": list(model.laneLineProbs),
      "roadEdges": [path_dict(edge) for edge in model.roadEdges],
      "roadEdgeStds": list(model.roadEdgeStds),
    },
  }
