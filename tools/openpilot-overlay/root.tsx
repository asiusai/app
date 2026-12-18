import { Composition } from 'remotion'
import fixture from './demo-overlay.json'
import { OpenpilotOverlay } from './OpenpilotOverlay.tsx'

export const RemotionRoot = () => (
  <>
    <Composition
      id="OpenpilotOverlay"
      component={OpenpilotOverlay}
      durationInFrames={fixture.frames.length}
      fps={fixture.fps}
      width={fixture.width}
      height={fixture.height}
      defaultProps={{ camera: 'road' as const, fixture, video: 'demo/recordings/00000001--0d3e0d3e0d/files/0/fcamera.mp4' }}
    />
    <Composition
      id="OpenpilotOverlayWide"
      component={OpenpilotOverlay}
      durationInFrames={fixture.frames.length}
      fps={fixture.fps}
      width={fixture.width}
      height={fixture.height}
      defaultProps={{ camera: 'wideRoad' as const, fixture, video: 'demo/recordings/00000001--0d3e0d3e0d/files/0/ecamera.mp4' }}
    />
  </>
)
