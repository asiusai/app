export const relayChallenge = (room: string, identity: string, challenge: string, admission = '') => new TextEncoder().encode(`asius-room-auth-pq-v1\n${room}\n${identity}\n${challenge}\n${admission}`)

export async function admissionHash(invitation: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(invitation)))].map((n) => n.toString(16).padStart(2, '0')).join('')
}
