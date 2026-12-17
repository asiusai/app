import { expect, test } from 'bun:test'
import { verifyMLDSA65 } from '../crypto'
import { admissionHash, relayChallenge } from '../relay-auth'
import { createIdentity, signIdentity } from '../session'

test('room proofs bind all context without using the client clock', async () => {
  const sender = await createIdentity(),
    owner = await createIdentity()
  const admission = await admissionHash('invitation-secret')
  const signature = await signIdentity(sender, relayChallenge(owner.publicKey, sender.publicKey, 'fresh', admission))
  expect(await verifyMLDSA65(signature, relayChallenge(owner.publicKey, sender.publicKey, 'fresh', admission), sender.publicKey, sender.signingPublicKey)).toBe(true)
  for (const [room, identity, challenge, otherAdmission] of [
    [sender.publicKey, sender.publicKey, 'fresh', admission],
    [owner.publicKey, owner.publicKey, 'fresh', admission],
    [owner.publicKey, sender.publicKey, 'old', admission],
    [owner.publicKey, sender.publicKey, 'fresh', 'different'],
  ])
    expect(await verifyMLDSA65(signature, relayChallenge(room!, identity!, challenge!, otherAdmission!), sender.publicKey, sender.signingPublicKey)).toBe(false)
})
