export interface MicRecorder {
  stop(): Promise<void>;
}

const AUDIO_START_TIMEOUT_MS = 5000;
const AUDIO_START_FAILED =
  'The browser could not start audio. Check that a sound device is enabled in your system settings, then try again.';

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Starts the mic and calls onChunk with 16 kHz PCM16 chunks (~100 ms each).
 * onEnded fires if the mic goes away on its own (unplugged, permission revoked, OS took it).
 */
export async function startMic(
  onChunk: (pcm: ArrayBuffer) => void,
  onLevel: (rms: number) => void,
  onEnded?: () => void,
): Promise<MicRecorder> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access needs a secure page (HTTPS or localhost) and a current browser.');
  }
  if (typeof AudioWorkletNode === 'undefined') {
    throw new Error('This browser does not support AudioWorklet. Use a current Chrome, Edge, Firefox or Safari.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const ctx = new AudioContext();
  let stopped = false;
  try {
    // Safari and some mobile browsers create the context suspended until resumed. Without a working sound
    // output (Firefox with no audio device, for example) resume() never settles, so do not wait forever.
    if (ctx.state === 'suspended') await withTimeout(ctx.resume(), AUDIO_START_TIMEOUT_MS, AUDIO_START_FAILED);
    await ctx.audioWorklet.addModule('/pcm-worklet.js');
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    // Not awaited: on a broken audio stack close() can hang just like resume().
    void ctx.close().catch(() => {});
    throw err;
  }
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'pcm-processor');
  node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
    onChunk(e.data.pcm);
    onLevel(e.data.level);
  };
  source.connect(node);

  for (const track of stream.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (!stopped) onEnded?.();
    });
  }

  return {
    async stop() {
      if (stopped) return;
      stopped = true;
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close().catch(() => {});
    },
  };
}
