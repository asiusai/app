// Playback benchmark with real recordings and a simulated network.
// Usage: node scripts/bench-route-playback.mjs DIR [SECONDS]
// DIR holds consecutive segment folders (`<route>--<n>/fcamera.mp4`). Files stay local.
// BENCH_LATENCY_MS (default 120), BENCH_MBPS (default 40), BENCH_RATE (default 1), BENCH_HEVC=software|auto.
import { readdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createServer, searchForWorkspaceRoot } from 'vite'
import { chromium } from 'playwright'

const [directory, seconds = '40'] = process.argv.slice(2)
if (!directory) throw new Error('Usage: node scripts/bench-route-playback.mjs DIR [SECONDS]')
const camera = process.env.BENCH_CAMERA ?? 'fcamera.mp4'
const folders = (await readdir(directory)).filter((name) => /--\d+$/.test(name)).sort((a, b) => Number(a.split('--').at(-1)) - Number(b.split('--').at(-1)))
const root = await mkdtemp(join(tmpdir(), 'asius-bench-'))
const appRoot = fileURLToPath(new URL('..', import.meta.url))
let server, browser
try {
  for (const [index, folder] of folders.entries()) await symlink(resolve(directory, folder, camera), join(root, `${index}.mp4`))
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(root, 'index.html'), '<video muted playsinline></video><script type="module" src="/bench.ts"></script>')
  await writeFile(
    join(root, 'bench.ts'),
    `
    import { RoutePlayback } from ${JSON.stringify(resolve(appRoot, 'src/route-playback.ts'))};
    import { withMp4Audio } from ${JSON.stringify(resolve(appRoot, 'src/mp4-playback.ts'))};
    import { FMP4Demuxer } from ${JSON.stringify(resolve(appRoot, 'node_modules/@hevcjs/core/dist/index.js'))};
    const latency = ${Number(process.env.BENCH_LATENCY_MS ?? 120)}, bytesPerMs = ${Number(process.env.BENCH_MBPS ?? 40)} * 1e6 / 8 / 1000;
    const sleep = (ms, signal) => new Promise((resolve, reject) => { const timer = setTimeout(resolve, ms); signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true }); });
    // One shared link: transfers queue behind each other, request latency overlaps.
    let linkFree = 0;
    const transfer = async (length, signal) => {
      await sleep(latency, signal);
      const start = Math.max(performance.now(), linkFree);
      linkFree = start + length / bytesPerMs;
      await sleep(linkFree - performance.now(), signal);
    };
    window.requests = 0;
    const files = [];
    for (let segment = 0; segment < ${folders.length}; segment++) {
      const bytes = new Uint8Array(await (await fetch('/' + segment + '.mp4')).arrayBuffer());
      const view = new DataView(bytes.buffer);
      const boxes = [];
      for (let offset = 0; offset < bytes.length;) {
        let size = view.getUint32(offset);
        if (size === 1) size = Number(view.getBigUint64(offset + 8));
        boxes.push({ type: new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8)), offset, size });
        offset += size;
      }
      const moofs = boxes.filter((box) => box.type === 'moof');
      const demux = new FMP4Demuxer();
      await demux.parseInit(bytes.subarray(0, moofs[0].offset));
      const fragments = [{ kind: 'init', offset: 0, length: moofs[0].offset }];
      for (const moof of moofs) {
        const mdat = boxes[boxes.indexOf(moof) + 1];
        const length = mdat.offset + mdat.size - moof.offset;
        const samples = demux.parseSegment(bytes.subarray(moof.offset, moof.offset + length));
        const time = Math.min(...samples.map((s) => s.dts)), end = Math.max(...samples.map((s) => s.dts + s.duration));
        fragments.push({ kind: 'media', offset: moof.offset, length, timeMs: (time / demux.videoTrack.timescale) * 1000, durationMs: ((end - time) / demux.videoTrack.timescale) * 1000 });
      }
      const manifest = { codec: demux.videoTrack.codec, contentType: 'video/mp4; codecs="' + demux.videoTrack.codec + '"', fragments, startOffsetMs: 0 };
      files.push({
        segment,
        manifest: async (signal) => { await transfer(4096, signal); return manifest; },
        read: async (fragment, signal) => { window.requests++; await transfer(fragment.length, signal); return bytes.slice(fragment.offset, fragment.offset + fragment.length); },
      });
    }
    const video = document.querySelector('video');
    const decoders = [];
    const errors = [];
    window.result = (async () => {
      const started = performance.now();
      let firstFrame, stalls = 0, stalled = 0, stallStart;
      video.addEventListener('waiting', () => { if (firstFrame !== undefined && stallStart === undefined) { stalls++; stallStart = performance.now(); } });
      video.addEventListener('playing', () => { firstFrame ??= performance.now() - started; if (stallStart !== undefined) { stalled += performance.now() - stallStart; stallStart = undefined; } });
      const player = new RoutePlayback(video, withMp4Audio(files), (error) => errors.push(error.message), { hevcDecoder: ${JSON.stringify(process.env.BENCH_HEVC ?? 'auto')}, onDecoder: (decoder) => decoders.push(decoder.mode) });
      video.playbackRate = ${Number(process.env.BENCH_RATE ?? 1)};
      await player.start(0);
      video.playbackRate = ${Number(process.env.BENCH_RATE ?? 1)};
      await video.play().catch(() => {});
      const deadline = performance.now() + ${Number(seconds)} * 1000;
      while (performance.now() < deadline && !errors.length) await sleep(250);
      if (stallStart !== undefined) stalled += performance.now() - stallStart;
      const wall = (performance.now() - started) / 1000;
      return { firstFrameMs: Math.round(firstFrame ?? -1), mediaSeconds: +video.currentTime.toFixed(1), wallSeconds: +wall.toFixed(1), stalls, stalledSeconds: +(stalled / 1000).toFixed(1), requests: window.requests, decoder: [...new Set(decoders)].join(','), errors };
    })();
  `,
  )
  server = await createServer({
    configFile: false,
    root,
    logLevel: 'error',
    resolve: { alias: { '@hevcjs/hevc-decode.js': resolve(appRoot, 'node_modules/@hevcjs/core/dist/wasm/hevc-decode.js') } },
    optimizeDeps: { include: ['@hevcjs/hevc-decode.js'] },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [root, searchForWorkspaceRoot(appRoot), resolve(directory)] } },
    worker: { format: 'es' },
  })
  await server.listen()
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  page.on('pageerror', (error) => console.error(error.message))
  await page.goto(server.resolvedUrls.local[0])
  await page.waitForFunction(() => window.result, null, { timeout: 120000 })
  const result = await page.evaluate(() => window.result)
  if (process.env.BENCH_SHOT) await page.locator('video').screenshot({ path: process.env.BENCH_SHOT })
  console.log(JSON.stringify({ camera, segments: folders.length, latencyMs: Number(process.env.BENCH_LATENCY_MS ?? 120), mbps: Number(process.env.BENCH_MBPS ?? 40), rate: Number(process.env.BENCH_RATE ?? 1), ...result }))
} finally {
  await browser?.close()
  await server?.close()
  await rm(root, { recursive: true, force: true })
}
