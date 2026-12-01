export const isSelectedPeer = (selectedPublicKey: string, senderPublicKey: string) => selectedPublicKey.length > 0 && selectedPublicKey === senderPublicKey

export const selectedDeviceId = (selectedPublicKey: string, reportedDeviceId?: unknown, parameterDeviceId?: unknown) => reportedDeviceId ?? parameterDeviceId ?? selectedPublicKey
