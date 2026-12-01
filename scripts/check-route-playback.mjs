// Requires ffmpeg and Playwright browsers. Uses generated images and tones, not route data.
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { build } from 'vite'
import { chromium, firefox, webkit } from 'playwright'

const root = await mkdtemp(join(tmpdir(), 'asius-playback-'))
const appRoot = fileURLToPath(new URL('..', import.meta.url))
let server
try {
  for (const [name, encoder] of [
    ['h264', 'libx264'],
    ['hevc', 'libx265'],
    ['late', 'libx264'],
  ]) {
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=20',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000',
        '-t',
        name === 'late' ? '14' : '60',
        '-c:v',
        encoder,
        '-preset',
        'ultrafast',
        '-threads',
        '2',
        '-g',
        '40',
        '-bf',
        '0',
        ...(name === 'hevc' ? ['-x265-params', 'pools=2:log-level=error', '-tag:v', 'hvc1'] : []),
        '-c:a',
        'aac',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        join(root, `${name}.mp4`),
      ],
      { stdio: 'pipe' },
    )
  }
  await writeFile(join(root, 'index.html'), '<video muted playsinline></video><script type="module" src="/test.ts"></script>')
  await writeFile(
    join(root, 'test.ts'),
    `
    import { RoutePlayback } from ${JSON.stringify(resolve(appRoot, 'src/route-playback.ts'))};
    import { withMp4Audio } from ${JSON.stringify(resolve(appRoot, 'src/mp4-playback.ts'))};
    import { FMP4Demuxer } from ${JSON.stringify(resolve(appRoot, 'node_modules/@hevcjs/core/dist/index.js'))};
    const video = document.querySelector('video');
    const workers = new Set();
    const OriginalWorker = window.Worker;
    window.Worker = new Proxy(OriginalWorker, { construct(Target, args) {
      const worker = Reflect.construct(Target, args); workers.add(worker);
      const stop = worker.terminate.bind(worker);
      worker.terminate = () => { workers.delete(worker); stop(); };
      return worker;
    } });
    const sources = {};
    for (const name of ['h264', 'hevc', 'late']) {
      const bytes = new Uint8Array(await (await fetch('/' + name + '.mp4')).arrayBuffer());
      const view = new DataView(bytes.buffer);
      const offsets = [];
      for (let offset = 0; offset < bytes.length;) {
        const size = view.getUint32(offset);
        if (size < 8 || offset + size > bytes.length) throw Error('Invalid test MP4');
        if (new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8)) === 'moof') offsets.push(offset);
        offset += size;
      }
      const demux = new FMP4Demuxer();
      await demux.parseInit(bytes.subarray(0, offsets[0]));
      const fragments = [{ kind: 'init', offset: 0, length: offsets[0] }];
      for (let i = 0; i < offsets.length; i++) {
        const offset = offsets[i], length = (offsets[i + 1] ?? bytes.length) - offset;
        const samples = demux.parseSegment(bytes.subarray(offset, offset + length));
        if (!samples.length) continue;
        const time = Math.min(...samples.map(s => s.dts));
        const end = Math.max(...samples.map(s => s.dts + s.duration));
        fragments.push({ kind: 'media', offset, length, timeMs: time / demux.videoTrack.timescale * 1000, durationMs: (end - time) / demux.videoTrack.timescale * 1000 });
      }
      sources[name] = { manifest: async () => ({ codec: demux.videoTrack.codec, contentType: '', fragments, startOffsetMs: name === 'late' ? 46000 : 0 }), read: async (fragment, signal) => { signal.throwIfAborted(); return bytes.slice(fragment.offset, fragment.offset + fragment.length); } };
    }
    const errors = [], decoders = [];
    window.load = async (names, hevcDecoder, time = 0) => {
      window.player?.destroy(); errors.length = 0; decoders.length = 0;
      const player = window.player = new RoutePlayback(video, withMp4Audio(names.map((name, segment) => ({ ...sources[name], segment }))), error => errors.push(error.message), { hevcDecoder, onDecoder: decoder => decoders.push(decoder) });
      await player.start(time); await Promise.race([video.play(), new Promise((_, reject) => setTimeout(() => reject(Error(JSON.stringify({ errors, state: video.readyState, paused: video.paused, time: video.currentTime, end: video.buffered.length ? video.buffered.end(0) : null, mediaError: video.error?.message }))), 12000))]);
    };
    Object.assign(window, { errors, decoders, workers, ready: true });
  `,
  )
  await build({ configFile: false, root, logLevel: 'error', resolve: { alias: { '@hevcjs/hevc-decode.js': resolve(appRoot, 'node_modules/@hevcjs/core/dist/wasm/hevc-decode.js') } }, build: { outDir: 'dist', target: 'esnext' } })
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      const path = new URL(request.url).pathname
      if (path === '/favicon.ico') return new Response(null, { status: 204 })
      if (path.includes('..')) return new Response('', { status: 400 })
      return new Response(Bun.file(join(root, path.endsWith('.mp4') ? path.slice(1) : `dist${path === '/' ? '/index.html' : path}`)))
    },
  })
  for (const engine of [chromium, firefox, webkit].filter((engine) => (process.env.BROWSERS ?? 'chromium,firefox,webkit').split(',').includes(engine.name()))) {
    const browser = await engine.launch({ headless: true })
    try {
      const page = await browser.newPage()
      const failures = []
      page.on('console', (message) => {
        if (message.type() === 'error') console.log('browser:', message.text())
      })
      page.on('pageerror', (error) => failures.push(error.message))
      await page.goto(`http://127.0.0.1:${server.port}`)
      await page.waitForFunction(() => window.ready)
      for (const names of [['h264'], ['hevc'], ['h264', 'hevc'], ['hevc', 'h264']]) {
        await page
          .evaluate((names) => window.load(names, 'software'), names)
          .catch(async (error) => {
            console.log(await page.evaluate(() => ({ errors: window.errors, mediaError: document.querySelector('video').error?.message, modes: window.decoders })))
            throw error
          })
        await page.waitForFunction(() => document.querySelector('video').currentTime > 0.2)
        assert.equal(await page.evaluate(() => window.decoders.at(-1)?.mode), names[0] === 'hevc' ? 'software' : 'browser')
        // Rapid seeks must cancel previous decoding and finish at the requested position.
        await page.evaluate(() => {
          const v = document.querySelector('video')
          v.currentTime = 45
          v.currentTime = 12
          v.currentTime = 55
        })
        await page.waitForFunction(
          () => {
            const v = document.querySelector('video')
            return !v.seeking && v.currentTime >= 55 && v.readyState >= 2
          },
          null,
          { timeout: 30000 },
        )
        if (names.length > 1) {
          await page.evaluate(() => {
            document.querySelector('video').currentTime = 59.4
          })
          await page.waitForFunction(() => document.querySelector('video').currentTime > 60.2, null, { timeout: 30000 })
          assert.equal(await page.evaluate(() => window.decoders.at(-1)?.mode), names[1] === 'hevc' ? 'software' : 'browser')
        }
        assert.deepEqual(await page.evaluate(() => window.errors), [])
        console.log(engine.name(), names.join(' -> '), 'playback, audio metadata, seek and mode passed')
      }
      const nativeHevc = await page.evaluate(() => MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L30.90, mp4a.40.2"'))
      await page.evaluate(() => {
        window.savedEncoder = window.VideoEncoder
        window.VideoEncoder = undefined
      })
      if (nativeHevc) {
        await page.evaluate(() => window.load(['hevc'], 'software'))
        await page.waitForFunction(() => window.decoders.at(-1)?.mode === 'browser')
        assert.match(await page.evaluate(() => window.decoders.at(-1).reason), /Software decoding is unavailable/)
        console.log(engine.name(), 'browser fallback without VideoEncoder passed')
      } else {
        const error = await page.evaluate(() =>
          window.load(['hevc']).then(
            () => '',
            (error) => error.message,
          ),
        )
        assert.match(error, /cannot play HEVC/)
        console.log(engine.name(), 'unsupported browser error passed')
      }
      await page.evaluate(() => {
        window.VideoEncoder = window.savedEncoder
      })
      await page.evaluate(() => window.load(['hevc'], 'auto'))
      await page.waitForFunction(() => document.querySelector('video').currentTime > 0.2)
      assert.equal(await page.evaluate(() => window.decoders.at(-1)?.mode), nativeHevc ? 'browser' : 'software')
      // The default must prefer working browser HEVC without starting a worker.
      await page.evaluate(() => window.load(['hevc']))
      await page.waitForFunction(() => document.querySelector('video').currentTime > 0.2)
      assert.equal(await page.evaluate(() => window.decoders.at(-1)?.mode), nativeHevc ? 'browser' : 'software')
      if (nativeHevc) {
        assert.equal(await page.evaluate(() => window.workers.size), 0)
        await page.evaluate(() => window.load(['hevc'], undefined, 12))
        await page.waitForFunction(() => window.player.mediaSource.readyState === 'open' && !window.player.sourceBuffer.updating)
        await page.evaluate(() => {
          document.querySelector('video').playbackRate = 1.5
          window.player.mediaSource.endOfStream('decode')
        })
        await page.waitForFunction(() => window.decoders.at(-1)?.mode === 'software' && document.querySelector('video').currentTime > 12.2)
        assert.equal(await page.evaluate(() => document.querySelector('video').playbackRate), 1.5)
        assert.deepEqual(await page.evaluate(() => window.errors), [])
      }
      // Some browsers advertise HEVC but reject SourceBuffer creation.
      await page.evaluate(() => {
        window.savedSupport = MediaSource.isTypeSupported
        window.savedAddBuffer = MediaSource.prototype.addSourceBuffer
        MediaSource.isTypeSupported = (type) => /hvc1|hev1/.test(type) || window.savedSupport.call(MediaSource, type)
        MediaSource.prototype.addSourceBuffer = function (type) {
          if (/hvc1|hev1/.test(type)) throw new DOMException('Simulated HEVC decoder rejection', 'NotSupportedError')
          return window.savedAddBuffer.call(this, type)
        }
      })
      await page.evaluate(() => window.load(['hevc'], undefined, 12))
      await page.waitForFunction(() => document.querySelector('video').currentTime > 12.2)
      assert.equal(await page.evaluate(() => window.decoders.at(-1)?.mode), 'software')
      assert.deepEqual(await page.evaluate(() => window.errors), [])
      // Also fail while switching from H.264. Resume at the segment boundary.
      await page.evaluate(() => window.load(['h264', 'hevc'], undefined, 59))
      await page.waitForFunction(() => document.querySelector('video').currentTime > 60.2, null, { timeout: 30000 })
      assert.equal(await page.evaluate(() => window.decoders.at(-1)?.mode), 'software')
      assert.deepEqual(await page.evaluate(() => window.errors), [])
      await page.evaluate(() => {
        MediaSource.isTypeSupported = window.savedSupport
        MediaSource.prototype.addSourceBuffer = window.savedAddBuffer
      })
      console.log(engine.name(), 'default decoder, unsupported advertised HEVC, and mid-route recovery passed')
      // Native playback must buffer across a same-codec segment boundary and
      // preserve every second, rather than jumping to a later buffered range.
      await page.evaluate((name) => window.load([name, name], 'auto', 55), nativeHevc ? 'hevc' : 'h264')
      await page.waitForFunction(() => {
        const v = document.querySelector('video')
        return v.buffered.length && v.buffered.end(v.buffered.length - 1) > 65
      })
      assert(await page.evaluate(() => document.querySelector('video').currentTime < 59))
      await page.evaluate(() => {
        const v = document.querySelector('video')
        window.boundaryTimes = [v.currentTime]
        v.addEventListener('timeupdate', () => window.boundaryTimes.push(v.currentTime))
      })
      await page.waitForFunction(() => document.querySelector('video').currentTime > 61, null, { timeout: 15000 })
      const times = await page.evaluate(() => window.boundaryTimes)
      assert(times.slice(1).every((time, i) => time - times[i] >= 0 && time - times[i] < 1))
      assert.deepEqual(await page.evaluate(() => window.errors), [])
      console.log(engine.name(), 'native segment preloading and continuous boundary playback passed')
      // A first keyframe at segment second 46 must retain that position.
      // Its fourteen seconds lead directly into segment 1 at second 60.
      await page.evaluate(() => window.load(['late', 'h264'], 'auto'))
      assert(
        await page.evaluate(() => {
          const time = document.querySelector('video').currentTime
          return time >= 46 && time < 47
        }),
      )
      await page.evaluate(() => {
        document.querySelector('video').currentTime = 0
      })
      await page.waitForFunction(() => {
        const v = document.querySelector('video')
        return !v.seeking && v.currentTime >= 46 && v.currentTime < 47
      })
      await page.evaluate(() => {
        const v = document.querySelector('video')
        v.currentTime = 58
        window.boundaryTimes = []
      })
      await page.waitForFunction(() => document.querySelector('video').currentTime > 61, null, { timeout: 15000 })
      const lateTimes = await page.evaluate(() => window.boundaryTimes)
      assert(lateTimes.length > 3)
      assert(lateTimes.slice(1).every((time, i) => time - lateTimes[i] >= 0 && time - lateTimes[i] < 1))
      assert.deepEqual(await page.evaluate(() => window.errors), [])
      console.log(engine.name(), 'late recording starts at 46 seconds and crosses 60 seconds continuously')
      // Exercise iPhone's API shape even when this engine exposes regular MSE.
      await page.evaluate(() => {
        window.ManagedMediaSource ??= window.MediaSource
        window.MediaSource = undefined
      })
      await page.evaluate(() => window.load(['hevc'], 'software'))
      await page.waitForFunction(() => document.querySelector('video').currentTime > 0.2)
      assert.equal(await page.evaluate(() => window.decoders.at(-1)?.mode), 'software')
      await page.evaluate(() => window.player.destroy())
      assert.equal(await page.evaluate(() => window.workers.size), 0)
      assert.deepEqual(failures, [])
      console.log(engine.name(), 'ManagedMediaSource path passed')
    } finally {
      await browser.close()
    }
  }
} finally {
  server?.stop()
  await rm(root, { recursive: true, force: true })
}
