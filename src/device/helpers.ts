import { base58ToBytes } from './crypto.ts'
import { z } from 'zod'

export {
  base58ToBytes,
  bytesToBase58,
  decodeJWT,
  fromBase64Url,
  generateKeypair,
  generateSecret,
  parseJSON,
  publicKeyFromPrivateKey,
  publicKeyFromPrivateKeyAsync,
  signJWT,
  toBase64Url,
  verifyJWT,
} from './crypto.ts'

export const Address = z.string().refine((value) => {
  try {
    base58ToBytes(value)
    return true
  } catch {
    return false
  }
}, 'Invalid identity fingerprint')

const PeerMessage = z.object({
  type: z.literal('peer'),
  from: Address,
  to: Address,
  payload: z.string(),
})

const ErrorMessage = z.object({
  type: z.literal('error'),
  error: z.string(),
})

export const Message = z.discriminatedUnion('type', [PeerMessage, ErrorMessage])

export const IdentityToken = z.object({ iat: z.number().optional(), nbf: z.number().optional(), exp: z.number().optional(), identity: Address })
export const PairingToken = z.object({
  jti: z.string().min(32).max(128),
  iat: z.number().optional(),
  nbf: z.number().optional(),
  exp: z.number().optional(),
  type: z.literal('pair'),
  to: Address,
})
