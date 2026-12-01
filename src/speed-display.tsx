import './speed-display.css'

export function SpeedDisplay({ speed, cruise, unit }: { speed: number; cruise?: number; unit: string }) {
  return (
    <>
      <div className="home-current-speed" aria-label={`Speed: ${speed} ${unit}`}>
        <strong>{speed}</strong>
        <span>{unit}</span>
      </div>
      {cruise !== undefined ? (
        <div className="home-cruise-speed" aria-label={`Cruise set speed: ${cruise} ${unit}`}>
          <strong>{cruise}</strong>
        </div>
      ) : null}
    </>
  )
}
