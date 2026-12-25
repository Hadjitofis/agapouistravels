import type { Renderer } from './renderer';
import type { Timeline } from './timeline';
import type { VideoSettings } from './types';

export interface ExportJob {
  onProgress: (fraction: number, message: string) => void;
  signal: AbortSignal;
}

export interface ExportResult {
  blob: Blob;
  ext: 'webm' | 'mp4';
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  return { canvas, ctx };
}

export function pickRecorderMime(): string {
  const types = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4;codecs=avc1.640028',
    'video/mp4',
  ];
  return types.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) ?? '';
}

export const supportsMediaRecorder = () => typeof MediaRecorder !== 'undefined' && !!pickRecorderMime();
export const supportsWebCodecs = () => typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';

/** Walk the camera through the trip so tiles land in the browser cache before a real-time recording. */
export async function warmTiles(renderer: Renderer, tl: Timeline, job: ExportJob) {
  const step = 0.5;
  for (let t = 0; t <= tl.duration; t += step) {
    if (job.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    renderer.render(tl.frameAt(t));
    await renderer.settle(1500);
    job.onProgress(t / tl.duration, 'Pre-loading map tiles…');
  }
}

/**
 * Primary path: real-time capture of the composited canvas with MediaRecorder.
 * Works everywhere MediaRecorder exists (Chrome, Edge, Firefox, Safari).
 */
export async function recordRealtime(
  renderer: Renderer,
  tl: Timeline,
  s: VideoSettings,
  size: { width: number; height: number },
  job: ExportJob,
): Promise<ExportResult> {
  const mime = pickRecorderMime();
  if (!mime) throw new Error('MediaRecorder is not supported in this browser.');
  const { canvas, ctx } = makeCanvas(size.width, size.height);
  const stream = canvas.captureStream(s.fps);
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: s.bitrateMbps * 1_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise<void>((r) => (recorder.onstop = () => r()));

  // Paint the first frame before recording begins so the video doesn't start blank.
  renderer.render(tl.frameAt(0));
  await renderer.settle(4000);
  renderer.map.redraw();
  renderer.composite(ctx, size.width, size.height);

  recorder.start(250);
  const t0 = performance.now();
  await new Promise<void>((resolve, reject) => {
    const tick = () => {
      if (job.signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const t = (performance.now() - t0) / 1000;
      const frame = tl.frameAt(Math.min(t, tl.duration));
      renderer.render(frame);
      renderer.map.redraw(); // synchronous: map canvas now matches the overlay
      renderer.composite(ctx, size.width, size.height);
      job.onProgress(Math.min(1, t / tl.duration), `Recording ${t.toFixed(1)}s / ${tl.duration.toFixed(1)}s`);
      if (t >= tl.duration + 0.15) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }).finally(() => {
    if (recorder.state !== 'inactive') recorder.stop();
    stream.getTracks().forEach((tr) => tr.stop());
  });
  await stopped;
  const type = mime.split(';')[0];
  return { blob: new Blob(chunks, { type }), ext: type === 'video/mp4' ? 'mp4' : 'webm' };
}

/**
 * Frame-perfect render with WebCodecs (via mediabunny): every frame waits for its
 * tiles, timestamps are exact, and the output can be MP4/H.264 directly.
 */
export async function recordFramePerfect(
  renderer: Renderer,
  tl: Timeline,
  s: VideoSettings,
  size: { width: number; height: number },
  container: 'mp4' | 'webm',
  job: ExportJob,
): Promise<ExportResult> {
  const mb = await import('mediabunny');
  const bitrate = s.bitrateMbps * 1_000_000;
  const candidates: ('avc' | 'vp9' | 'av1' | 'vp8')[] = container === 'mp4' ? ['avc', 'vp9', 'av1'] : ['vp9', 'vp8', 'av1'];
  const codec = await mb.getFirstEncodableVideoCodec(candidates, { width: size.width, height: size.height, bitrate });
  if (!codec) throw new Error('No WebCodecs video encoder is available for this resolution.');

  const { canvas, ctx } = makeCanvas(size.width, size.height);
  const output = new mb.Output({
    format: container === 'mp4' ? new mb.Mp4OutputFormat({ fastStart: 'in-memory' }) : new mb.WebMOutputFormat(),
    target: new mb.BufferTarget(),
  });
  const source = new mb.CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2, latencyMode: 'realtime' });
  output.addVideoTrack(source, { frameRate: s.fps });
  await output.start();

  const total = Math.ceil(tl.duration * s.fps);
  try {
    for (let i = 0; i <= total; i++) {
      if (job.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const t = i / s.fps;
      await renderer.prepareFrame(tl.frameAt(t), i === 0 ? 6000 : 2500);
      renderer.composite(ctx, size.width, size.height);
      await source.add(t, 1 / s.fps);
      job.onProgress(i / total, `Rendering frame ${i} / ${total} (${codec.toUpperCase()})`);
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => undefined);
    throw e;
  }
  const buf = (output.target as InstanceType<typeof mb.BufferTarget>).buffer!;
  return { blob: new Blob([buf], { type: container === 'mp4' ? 'video/mp4' : 'video/webm' }), ext: container };
}

// ---------- ffmpeg.wasm (single-threaded core: no SharedArrayBuffer, no COOP/COEP) ----------

let ffmpegPromise: Promise<import('@ffmpeg/ffmpeg').FFmpeg> | null = null;

async function loadFFmpeg(onProgress: (f: number, m: string) => void) {
  if (!ffmpegPromise) {
    ffmpegPromise = (async () => {
      const [{ FFmpeg }, coreURL, wasmURL] = await Promise.all([
        import('@ffmpeg/ffmpeg'),
        import('@ffmpeg/core?url').then((m) => m.default),
        import('@ffmpeg/core/wasm?url').then((m) => m.default),
      ]);
      const { toBlobURL } = await import('@ffmpeg/util');
      onProgress(0, 'Downloading ffmpeg.wasm (~35 MB, cached afterwards)…');
      const ff = new FFmpeg();
      const abs = (u: string) => new URL(u, document.baseURI).href;
      await ff.load({
        coreURL: await toBlobURL(abs(coreURL), 'text/javascript'),
        wasmURL: await toBlobURL(abs(wasmURL), 'application/wasm', true, ({ received, total }) => {
          if (total > 0) onProgress(received / total, `Downloading ffmpeg.wasm… ${Math.round((received / total) * 100)}%`);
        }),
      });
      return ff;
    })().catch((e) => {
      ffmpegPromise = null;
      throw e;
    });
  }
  return ffmpegPromise;
}

/**
 * Re-encode a recording to MP4/H.264 with the browser's own (usually hardware)
 * video encoder. Returns null when the browser can't, so the caller can fall
 * back to ffmpeg.wasm.
 */
async function convertWithWebCodecs(input: Blob, s: VideoSettings, job: ExportJob): Promise<ExportResult | null> {
  if (!supportsWebCodecs()) return null;
  const mb = await import('mediabunny');
  if (!(await mb.canEncodeVideo('avc', { bitrate: s.bitrateMbps * 1_000_000 }).catch(() => false))) return null;
  const conv = await mb.Conversion.init({
    input: new mb.Input({ source: new mb.BlobSource(input), formats: mb.ALL_FORMATS }),
    output: new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new mb.BufferTarget() }),
    video: { codec: 'avc', bitrate: s.bitrateMbps * 1_000_000, forceTranscode: true },
    audio: { discard: true },
  });
  if (!conv.isValid) return null;
  conv.onProgress = (p) => job.onProgress(p, `Converting to MP4… ${Math.round(p * 100)}%`);
  const abort = () => void conv.cancel();
  job.signal.addEventListener('abort', abort);
  try {
    job.onProgress(0, 'Converting to MP4…');
    await conv.execute();
  } catch (e) {
    if (job.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    throw e;
  } finally {
    job.signal.removeEventListener('abort', abort);
  }
  const buf = (conv.output.target as InstanceType<typeof mb.BufferTarget>).buffer!;
  return { blob: new Blob([buf], { type: 'video/mp4' }), ext: 'mp4' };
}

/**
 * MediaRecorder WebM files have no duration in their header, so players can't
 * show a length or seek. Rewrite the container (no re-encoding) to fix that.
 */
export async function fixWebmDuration(res: ExportResult): Promise<ExportResult> {
  if (res.ext !== 'webm') return res;
  try {
    const mb = await import('mediabunny');
    const conv = await mb.Conversion.init({
      input: new mb.Input({ source: new mb.BlobSource(res.blob), formats: mb.ALL_FORMATS }),
      output: new mb.Output({ format: new mb.WebMOutputFormat(), target: new mb.BufferTarget() }),
    });
    if (!conv.isValid) return res;
    await conv.execute();
    const buf = (conv.output.target as InstanceType<typeof mb.BufferTarget>).buffer!;
    return { blob: new Blob([buf], { type: 'video/webm' }), ext: 'webm' };
  } catch {
    return res; // the original recording still plays
  }
}

export async function convertToMp4(input: Blob, s: VideoSettings, job: ExportJob): Promise<ExportResult> {
  try {
    const fast = await convertWithWebCodecs(input, s, job);
    if (fast) return fast;
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    console.warn('[export] WebCodecs conversion failed, using ffmpeg.wasm', e);
  }
  const ff = await loadFFmpeg(job.onProgress);
  const onProg = ({ progress }: { progress: number }) =>
    job.onProgress(Math.max(0, Math.min(1, progress)), `Converting to MP4… ${Math.round(progress * 100)}%`);
  ff.on('progress', onProg);
  const abort = () => ff.terminate();
  job.signal.addEventListener('abort', abort);
  try {
    job.onProgress(0, 'Converting to MP4…');
    await ff.writeFile('in.webm', new Uint8Array(await input.arrayBuffer()));
    const code = await ff.exec([
      '-i', 'in.webm',
      '-r', String(s.fps),
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-an',
      'out.mp4',
    ]);
    if (code !== 0) throw new Error(`ffmpeg exited with code ${code}`);
    const data = (await ff.readFile('out.mp4')) as Uint8Array;
    await ff.deleteFile('in.webm').catch(() => undefined);
    await ff.deleteFile('out.mp4').catch(() => undefined);
    return { blob: new Blob([data.slice().buffer], { type: 'video/mp4' }), ext: 'mp4' };
  } catch (e) {
    if (job.signal.aborted) {
      ffmpegPromise = null; // terminated worker can't be reused
      throw new DOMException('Aborted', 'AbortError');
    }
    throw e;
  } finally {
    ff.off('progress', onProg);
    job.signal.removeEventListener('abort', abort);
  }
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export { sleep };
