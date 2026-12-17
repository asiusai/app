#!/usr/bin/env bun
/**
 * asius-ssh: OpenSSH ProxyCommand for remote SSH to an Asius device over the Asius relay.
 *
 *   Host *.asius
 *     User vamos
 *     ProxyCommand asius-ssh %n
 *
 *   Host four
 *     User vamos
 *     ProxyCommand asius-ssh <device address>
 *
 * Use %n, not %h: OpenSSH lowercases %h, and device addresses are case-sensitive.
 * The device admits a key from its GithubSshKeys setting while SSH is on (VamOS docs/vamosd.md, "Remote SSH").
 * Each run uses a new in-memory relay identity. The SSH key signs this device and session, then sshd checks it again.
 * The bytes travel as an "ssh" byte stream (device/byte-stream.ts), the same stream as the app terminal.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { ByteStream, SSH_STREAM } from '../device/byte-stream.ts'
import { RelayClient } from '../device/client.ts'

export const CONTEXT = 'asius-ssh-v1'
export const NAMESPACE = 'asius-ssh'
const UPLOAD_BYTES_PER_SECOND = 768 * 1024
const KEEPALIVE_MS = 30_000
const DEFAULT_KEYS = ['id_ed25519', 'id_ecdsa', 'id_ed25519_sk', 'id_ecdsa_sk', 'id_rsa', 'id_mldsa44_ed25519']
const USAGE = 'Usage: asius-ssh [-i key] [--api https://api.asius.ai] <device-address>[.asius]'

export type SshKey = { key: string; agent: boolean; file?: string }

/** The device address from an SSH host name: `<address>.asius` or `<address>`. */
export function deviceAddress(host: string) {
  const address = host.replace(/\.asius\.?$/i, '')
  if (/^[1-9a-z]{43,44}$/.test(address) && address === address.toLowerCase()) throw new Error('The device address is lowercase. Use %n, not %h, in ProxyCommand.')
  if (!/^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(address)) throw new Error(`Not an Asius device address: ${host}`)
  return address
}

/** The relay WebSocket origin for an API origin. */
export function relayOrigin(api: string) {
  const url = new URL(api)
  if (url.username || url.password || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) throw new Error('Use an API origin without a path')
  if (url.protocol === 'https:' || url.protocol === 'wss:') return `wss://${url.host}`
  // A local development relay only.
  if ((url.protocol === 'http:' || url.protocol === 'ws:') && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return `ws://${url.host}`
  throw new Error('The API must use https')
}

/** Key type and blob of an OpenSSH public key line, without the comment. The device uses the same form. */
export function keyId(line: string) {
  const [type, blob] = line.trim().split(/\s+/)
  return type && blob && /^[a-z0-9@.-]+$/.test(type) && blob.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(blob) ? `${type} ${blob}` : undefined
}

export async function admission(key: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${CONTEXT}\n${key}`))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export const signedMessage = (device: string, sid: string) => `${CONTEXT}\n${device}\n${sid}`

export function parseArgs(argv: string[]) {
  let identity: string | undefined
  let api = process.env.ASIUS_API ?? 'https://api.asius.ai'
  let host: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-i' || arg === '--identity') identity = argv[++i]
    else if (arg === '--api') api = argv[++i]
    else if (arg === '-h' || arg === '--help') throw new Error(USAGE)
    else if (!arg.startsWith('-') && !host) host = arg
    else throw new Error(USAGE)
  }
  if (!host || (identity !== undefined && !identity) || !api) throw new Error(USAGE)
  return { host, identity, api }
}

/** Candidate keys: the -i key, else ssh-agent keys, then the default key files. */
export function sshKeys(identity?: string, home = homedir()): SshKey[] {
  const keys: SshKey[] = []
  const add = (line: string, agent: boolean, file?: string) => {
    const key = keyId(line)
    if (key && !keys.some((entry) => entry.key === key)) keys.push({ key, agent, file })
  }
  if (identity) {
    const file = identity.endsWith('.pub') ? identity.slice(0, -4) : identity
    if (!existsSync(`${file}.pub`)) throw new Error(`Public key ${file}.pub is missing`)
    add(readFileSync(`${file}.pub`, 'utf8'), false, file)
    return keys
  }
  if (process.env.SSH_AUTH_SOCK) {
    const agent = spawnSync('ssh-add', ['-L'], { encoding: 'utf8' })
    if (agent.status === 0) for (const line of agent.stdout.split('\n')) add(line, true)
  }
  for (const name of DEFAULT_KEYS) {
    const file = join(home, '.ssh', name)
    if (existsSync(`${file}.pub`)) add(readFileSync(`${file}.pub`, 'utf8'), false, file)
  }
  return keys
}

/** An SSHSIG signature (ssh-keygen -Y sign) with the private key file or ssh-agent. */
function sign(key: SshKey, message: string) {
  const directory = mkdtempSync(join(tmpdir(), 'asius-ssh-'))
  try {
    let file = key.file && existsSync(key.file) ? key.file : undefined
    if (!file || key.agent) {
      // ssh-keygen signs with ssh-agent when it gets only the public key.
      file = join(directory, 'key.pub')
      writeFileSync(file, `${key.key}\n`, { mode: 0o600 })
    }
    const result = spawnSync('ssh-keygen', ['-Y', 'sign', '-n', NAMESPACE, '-f', file], { input: message, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
    if (result.status !== 0 || !result.stdout.includes('BEGIN SSH SIGNATURE')) throw new Error(`ssh-keygen could not sign with ${key.key.split(' ')[0]}: ${result.stderr.trim()}`)
    return result.stdout
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const fail = (message: string): never => {
  process.stderr.write(`asius-ssh: ${message}\n`)
  process.exit(255)
}

const write = (data: Uint8Array) => new Promise<void>((resolve, reject) => process.stdout.write(data, (error) => (error ? reject(error) : resolve())))

async function tunnel(client: RelayClient, device: string, key: SshKey) {
  let finished = false
  let writing = Promise.resolve()
  let lastSend = Date.now()
  const send = async (payload: Record<string, unknown>) => {
    lastSend = Date.now()
    if (!(await client.sendText(device, JSON.stringify({ type: 'event', name: 'ssh', payload })))) fail('The relay connection is too slow or closed')
  }
  // The relay allows an app 2 MB/s. Base64 and encryption add about 80 %.
  let tokens = SSH_STREAM.window
  let refilled = Date.now()
  const pace = async (bytes: number) => {
    for (;;) {
      const now = Date.now()
      tokens = Math.min(SSH_STREAM.window, tokens + ((now - refilled) / 1000) * UPLOAD_BYTES_PER_SECOND)
      refilled = now
      if (tokens >= bytes) break
      await Bun.sleep(((bytes - tokens) / UPLOAD_BYTES_PER_SECOND) * 1000)
    }
    tokens -= bytes
  }
  const sessionId = crypto.randomUUID().replaceAll('-', '')
  const stream = new ByteStream(sessionId, SSH_STREAM, send, pace)
  const finish = async (code: number, message?: string) => {
    if (finished) return
    finished = true
    stream.close()
    if (message) process.stderr.write(`asius-ssh: ${message}\n`)
    await writing.catch(() => {})
    client.close()
    process.exit(code)
  }

  let opened!: () => void
  const open = new Promise<void>((resolve, reject) => {
    opened = resolve
    setTimeout(() => reject(new Error('The device did not open SSH')), 15_000)
  })
  client.onclose = () => void finish(255, 'The device connection closed')
  client.onerror = (error) => void finish(255, error)
  client.onmessage = (text, from) => {
    if (from !== device) return
    const body = JSON.parse(text)
    if (body?.type !== 'event' || body.name !== 'ssh' || body.payload?.sessionId !== sessionId) return
    const message = body.payload
    if (message.action === 'opened') opened()
    else if (message.action === 'data' && typeof message.data === 'string') {
      const data = Buffer.from(message.data, 'base64')
      writing = writing.then(async () => {
        await write(data)
        stream.consumed(data.length)
      })
      writing.catch((error) => void finish(255, `Cannot write output: ${error.message}`))
    } else if (message.action === 'ack') {
      if (!stream.acknowledged(message.bytes)) void finish(255, 'Invalid message from the device')
    } else if (message.action === 'close') void finish(0)
    else void finish(255, 'Invalid message from the device')
  }

  await client.establish(device)
  const sid = client.session.sessionId(device)
  if (!sid) throw new Error('The secure session is not ready')
  await send({ action: 'open', sessionId, key: key.key, signature: sign(key, signedMessage(device, sid)) })
  await open

  const keepalive = setInterval(() => {
    if (Date.now() - lastSend >= KEEPALIVE_MS) void send({ action: 'ping', sessionId })
  }, KEEPALIVE_MS / 3)
  for await (const input of process.stdin as AsyncIterable<Uint8Array>) await stream.write(input)
  clearInterval(keepalive)
  await send({ action: 'close', sessionId })
  await finish(0)
}

export async function main(argv: string[]) {
  let options: ReturnType<typeof parseArgs>
  try {
    options = parseArgs(argv)
  } catch (error) {
    return fail((error as Error).message)
  }
  const device = deviceAddress(options.host)
  const relay = relayOrigin(options.api)
  const keys = sshKeys(options.identity)
  if (!keys.length) fail('No SSH public key found. Add a key to ssh-agent or use -i <key>.')
  let lastError = ''
  for (const key of keys) {
    const client = await RelayClient.fromRandomKeys()
    try {
      // The admission is sha256("asius-ssh-v1\n<key>"). The relay drops other keys before the device sees them.
      await client.connect(relay, device, `${CONTEXT}\n${key.key}`)
    } catch (error) {
      lastError = (error as Error).message
      client.close()
      continue
    }
    try {
      return await tunnel(client, device, key)
    } catch (error) {
      client.close()
      return fail((error as Error).message)
    }
  }
  fail(`No key was accepted (${lastError}). Check that the device is online, SSH is on, and your GitHub username is set in the Asius app.`)
}

if (import.meta.main) void main(process.argv.slice(2)).catch((error) => fail(error instanceof Error ? error.message : String(error)))
