import { expect, test } from 'bun:test'
import { generateKeypair, signingPublicKeyFromPrivateKey } from '../crypto'
import { signRelayChallenge, verifyRelayChallenge } from '../relay-auth'

test('room proofs bind all context without using the client clock', async () => {
  const sender = await generateKeypair(),
    owner = await generateKeypair()
  const key = signingPublicKeyFromPrivateKey(sender.privateKey)
  const signature = await signRelayChallenge(owner.publicKey, sender.publicKey, 'fresh', 'capability', sender.privateKey)
  expect(await verifyRelayChallenge(owner.publicKey, sender.publicKey, 'fresh', 'capability', signature, key)).toBe(true)
  for (const [room, identity, challenge, admission] of [
    [sender.publicKey, sender.publicKey, 'fresh', 'capability'],
    [owner.publicKey, owner.publicKey, 'fresh', 'capability'],
    [owner.publicKey, sender.publicKey, 'old', 'capability'],
    [owner.publicKey, sender.publicKey, 'fresh', 'different'],
  ])
    expect(await verifyRelayChallenge(room!, identity!, challenge!, admission!, signature, key)).toBe(false)
})
