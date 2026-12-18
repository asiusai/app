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
      defaultProps={{ camera: 'road' as const, fixture, video: 'fcamera.mp4' }}
    />
    <Composition
      id="OpenpilotOverlayWide"
      component={OpenpilotOverlay}
      durationInFrames={fixture.frames.length}
      fps={fixture.fps}
      width={fixture.width}
      height={fixture.height}
      defaultProps={{ camera: 'wideRoad' as const, fixture, video: 'ecamera.mp4' }}
    />
  </>
)
