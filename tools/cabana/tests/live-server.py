#!/usr/bin/env python3
"""Local integration fixture. Uses isolated Params and msgq, never device data."""

import asyncio
import contextlib
import json
import traceback
from openpilot.common.prefix import OpenpilotPrefix
from openpilot.cereal import messaging
from openpilot.system.webrtc.helpers import StreamRequestBody
from dataclasses import asdict
from openpilot.common.params import Params
from openpilot.system.webrtc.webrtcd import ServerState, handle_get_stream, on_shutdown


async def main():
    state = ServerState()
    publisher = messaging.PubMaster(["can", "carParams"])

    async def offer(body):
        assert (
            body["cameras"] == []
            and body["bridge_services_out"] in (["can"], ["can", "carParams"])
            and "m=audio" not in body["sdp"]
            and "m=video" not in body["sdp"]
        )
        status, response, _ = await handle_get_stream(
            state,
            json.dumps(
                asdict(StreamRequestBody(body["sdp"], body["cameras"], True, [], body["bridge_services_out"]))
            ).encode(),
            "application/json",
        )
        assert status == 200
        session = next(iter(state.streams.values()))
        assert (
            session.incoming_bridge is None
            and session.bitrate_controller is None
            and not session.video_tracks
        )
        assert session.session_timeout is None
        assert not Params().get_bool("IsLiveStreaming")
        return json.loads(response)

    async def publish():
        index = 0
        while True:
            message = messaging.new_message("can", 1)
            message.logMonoTime = 10000000000000000 + index * 10000000
            message.valid = True
            message.can[0].address = 256
            message.can[0].src = 0
            message.can[0].dat = bytes([0, 128, 255, index % 256])
            publisher.send("can", message)
            if index % 100 == 0:
                car = messaging.new_message("carParams")
                car.valid = True
                car.carParams.carFingerprint = "FORD FOCUS 4TH GEN"
                car.carParams.init("carFw", 1)[0].fwVersion = bytes([0, 128, 255])
                publisher.send("carParams", car)
            index += 1
            await asyncio.sleep(0.01)

    async def handle(reader, writer):
        try:
            headers = (await reader.readuntil(b"\r\n\r\n")).decode()
            if headers.startswith("OPTIONS "):
                writer.write(b"HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Headers: content-type\r\nAccess-Control-Allow-Private-Network: true\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                await writer.drain()
                return
            length = int(
                next(
                    line.split(":", 1)[1]
                    for line in headers.split("\r\n")
                    if line.lower().startswith("content-length:")
                )
            )
            result = await offer(json.loads(await reader.readexactly(length)))
            encoded = json.dumps(result).encode()
            writer.write(
                f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {len(encoded)}\r\nConnection: close\r\n\r\n".encode()
                + encoded
            )
            await writer.drain()
        except asyncio.IncompleteReadError:
            pass
        except Exception:
            traceback.print_exc()
        finally:
            writer.close()
            await writer.wait_closed()

    server = await asyncio.start_server(handle, "127.0.0.1", 4113)
    task = asyncio.create_task(publish())
    print("Cabana CAN fixture on 127.0.0.1:4113", flush=True)
    try:
        await asyncio.Event().wait()
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        await on_shutdown(state)
        server.close()
        await server.wait_closed()


if __name__ == "__main__":
    with OpenpilotPrefix():
        asyncio.run(main())
