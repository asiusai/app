import type { NavigationInstruction, RoutePreview } from './navigation-api.ts'

export type RouteDirection = Pick<NavigationInstruction, 'maneuverPrimaryText' | 'maneuverType' | 'maneuverModifier' | 'maneuverDistance'>

export function routeDirections(route: RoutePreview | undefined, instruction?: NavigationInstruction): RouteDirection[] {
  const steps = route?.legs?.flatMap((leg) => leg.steps) ?? []
  const directions = steps.map((step, index) => ({
    maneuverPrimaryText: step.maneuver.instruction,
    maneuverType: step.maneuver.type,
    maneuverModifier: step.maneuver.modifier,
    maneuverDistance: index ? steps[index - 1].distance : 0,
  }))
  if (!instruction) return directions

  // Device guidance is authoritative. Append preview steps only when its remaining
  // distance and maneuver agree with this route. A reroute must not show old turns.
  let remaining = 0
  for (let index = steps.length - 1; index >= 0; index--) {
    remaining += steps[index].distance
    const step = steps[index]
    // A roundabout banner can have a different type from its exit maneuver.
    const maneuvers = [step.maneuver, ...(steps[index - 1]?.bannerInstructions?.map((banner) => banner.primary) ?? [])]
    if (
      Math.abs(remaining - (instruction.distanceRemaining - instruction.maneuverDistance)) < 25 &&
      maneuvers.some((maneuver) => instruction.maneuverType === maneuver.type && (instruction.maneuverModifier || '') === (maneuver.modifier || ''))
    )
      return [instruction, ...directions.slice(index + 1)]
  }
  return [instruction]
}
