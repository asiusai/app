// Clip rendering runs muted (`muted: true` in route-render.tsx), so Mediabunny software audio encoders are never invoked.
export const registerAacEncoder = () => {}
export const registerMp3Encoder = () => {}
export const registerFlacEncoder = () => {}
