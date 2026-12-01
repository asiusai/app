import { AbsoluteFill, OffthreadVideo, staticFile, useCurrentFrame } from 'remotion'
import { CommaModelOverlay } from './CommaModelOverlay.tsx'
import { type Camera, type Calibration, type Point3 } from './projection.ts'

type ModelFrame = {
  calibration: Calibration
  model: {
    position: Point3
    laneLines: Point3[]
    laneLineProbs: number[]
    roadEdges: Point3[]
    roadEdgeStds: number[]
  }
}

type Fixture = { fps: number; width: number; height: number; frames: ModelFrame[] }

export const OpenpilotOverlay = ({ camera, fixture, video }: { camera: Camera; fixture: Fixture; video: string }) => {
  const frame = useCurrentFrame()
  const sample = fixture.frames[Math.min(frame, fixture.frames.length - 1)]
  const { width, height } = fixture

  return (
    <AbsoluteFill style={{ backgroundColor: 'black' }}>
      <OffthreadVideo src={staticFile(video)} style={{ width: '100%', height: '100%', objectFit: 'fill' }} muted />
      <CommaModelOverlay calibration={sample.calibration} camera={camera} height={height} model={sample.model} width={width} />
    </AbsoluteFill>
  )
}
