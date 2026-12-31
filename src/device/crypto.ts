import { identityFromPublic, ml_dsa65, signingKeyFromRoot, verifyPqSignature } from './pqc.ts'
import { fromBase64Url, toBase64Url } from './encoding.ts'

export { base58ToBytes, bytesToBase58, decodeJWT, fromBase64Url, parseJSON, toBase64Url } from './encoding.ts'

export const generateKeypair = async () => {
  const privateKey = toBase64Url(crypto.getRandomValues(new Uint8Array(64)))
  const publicKey = await publicKeyFromPrivateKey(privateKey)
  if (!publicKey) throw new Error('Failed to derive identity')
  return { publicKey, privateKey }
}

export const signingPublicKeyFromPrivateKey = (privateKey: string) => {
  const key = signingKeyFromRoot(fromBase64Url(privateKey))
  try {
    return toBase64Url(key.publicKey)
  } finally {
    key.secretKey.fill(0)
  }
}

export const publicKeyFromPrivateKey = async (privateKey: string) => {
  try {
    return identityFromPublic(fromBase64Url(signingPublicKeyFromPrivateKey(privateKey)))
  } catch {
    return undefined
  }
}

export const signMLDSA65 = async (message: Uint8Array, privateKey: string) => {
  const key = signingKeyFromRoot(fromBase64Url(privateKey))
  try {
    return ml_dsa65.sign(message, key.secretKey)
  } finally {
    key.secretKey.fill(0)
  }
}

export const verifyMLDSA65 = async (signature: Uint8Array, message: Uint8Array, identity: string, publicKey: string) => verifyPqSignature(identity, fromBase64Url(publicKey), signature, message)
