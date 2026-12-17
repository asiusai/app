import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { admission, deviceAddress, keyId, parseArgs, relayOrigin, signedMessage, sshKeys } from './asius-ssh.ts'

const device = '52yB3TkPVYr5Mgj4WRV8kCdpN1wdnRWvYFVBdaNZBVtb'

test('device addresses keep their case; a lowercased %h is refused', () => {
  expect(deviceAddress(`${device}.asius`)).toBe(device)
  expect(deviceAddress(device)).toBe(device)
  expect(() => deviceAddress(`${device.toLowerCase()}.asius`)).toThrow('%n')
  expect(() => deviceAddress('four.asius')).toThrow('Not an Asius device address')
})

test('relay origins are https, or http on loopback only', () => {
  expect(relayOrigin('https://api.asius.ai')).toBe('wss://api.asius.ai')
  expect(relayOrigin('http://127.0.0.1:8791')).toBe('ws://127.0.0.1:8791')
  expect(() => relayOrigin('http://api.asius.ai')).toThrow('https')
  expect(() => relayOrigin('https://api.asius.ai/v1')).toThrow('path')
})

test('keys, admissions, and the signed message match vamosd remote_ssh.py', async () => {
  expect(keyId('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA== me@pc\n')).toBe('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA==')
  expect(keyId('not a key!')).toBeUndefined()
  // sha256("asius-ssh-v1\nssh-ed25519 AAAA")
  expect(await admission('ssh-ed25519 AAAA')).toBe(new Bun.CryptoHasher('sha256').update('asius-ssh-v1\nssh-ed25519 AAAA').digest('hex'))
  expect(signedMessage(device, 'sid')).toBe(`asius-ssh-v1\n${device}\nsid`)
})

test('arguments and default key files', () => {
  expect(parseArgs(['-i', '/k', '--api', 'https://x.example', 'host'])).toEqual({ host: 'host', identity: '/k', api: 'https://x.example' })
  expect(() => parseArgs([])).toThrow('Usage')
  const home = mkdtempSync(join(tmpdir(), 'asius-ssh-test-'))
  mkdirSync(join(home, '.ssh'))
  writeFileSync(join(home, '.ssh', 'id_ed25519.pub'), 'ssh-ed25519 AAAA one\n')
  writeFileSync(join(home, '.ssh', 'id_rsa.pub'), 'ssh-rsa BBBB two\n')
  const saved = process.env.SSH_AUTH_SOCK
  delete process.env.SSH_AUTH_SOCK
  try {
    expect(sshKeys(undefined, home).map((key) => key.key)).toEqual(['ssh-ed25519 AAAA', 'ssh-rsa BBBB'])
    expect(sshKeys(join(home, '.ssh', 'id_rsa'), home)).toEqual([{ key: 'ssh-rsa BBBB', agent: false, file: join(home, '.ssh', 'id_rsa') }])
  } finally {
    if (saved !== undefined) process.env.SSH_AUTH_SOCK = saved
  }
})

test('the app shows an SSH config with the case-sensitive address in ProxyCommand', async () => {
  const { sshConfig, ASIUS_SSH_INSTALL } = await import('../remote-ssh-setup.tsx')
  expect(sshConfig(device, 'Four')).toBe(`Host four\n  User vamos\n  ProxyCommand asius-ssh ${device}`)
  expect(sshConfig(device, '  ')).toContain('Host asius\n')
  expect(ASIUS_SSH_INSTALL).toBe('curl -fsSL https://dist.asius.ai/asius-ssh/install.sh | sh')
})
