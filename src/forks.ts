export type Fork = 'openpilot' | 'unknown'

export function getFork(identity: { fork?: string } | null | undefined): Fork {
  return identity?.fork === 'openpilot' ? identity.fork : 'unknown'
}
