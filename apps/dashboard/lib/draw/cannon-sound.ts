// Synthesised with Web Audio rather than shipped as a file, so the offline build
// (opened from file://) needs no extra asset.
const BOOM_SECONDS = 1.1;
const PEAK_GAIN = 0.7;

export interface CannonSound {
  // Must be called from the click that starts a draw: browsers keep an audio
  // context suspended until a user gesture resumes it.
  unlock(): void;
  fire(): void;
  dispose(): void;
}

// Sound is decoration: a browser without Web Audio still gets the full draw.
export function createCannonSound(): CannonSound {
  let ctx: AudioContext | null = null;
  let noise: AudioBuffer | null = null;

  return {
    unlock() {
      try {
        ctx ??= new AudioContext();
        noise ??= createNoise(ctx);
        if (ctx.state === "suspended") ctx.resume().catch(() => {});
      } catch {
        ctx = null;
      }
    },
    fire() {
      if (ctx && noise && ctx.state === "running") playBoom(ctx, noise);
    },
    dispose() {
      ctx?.close().catch(() => {});
      ctx = null;
      noise = null;
    },
  };
}

function createNoise(ctx: AudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * BOOM_SECONDS), ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  return buffer;
}

// Two layers: filtered noise for the blast and its rumble, and a sine dropping in
// pitch for the thump.
function playBoom(ctx: AudioContext, noise: AudioBuffer): void {
  const t = ctx.currentTime;
  const end = t + BOOM_SECONDS;

  // Consecutive shots overlap at high playback speed; the compressor stops them clipping.
  const out = ctx.createDynamicsCompressor();
  out.connect(ctx.destination);

  const blast = ctx.createBufferSource();
  blast.buffer = noise;
  const lowpass = ctx.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.setValueAtTime(3200, t);
  lowpass.frequency.exponentialRampToValueAtTime(90, t + 0.6);
  blast.connect(lowpass).connect(envelope(ctx, t, end, PEAK_GAIN)).connect(out);

  const thump = ctx.createOscillator();
  thump.type = "sine";
  thump.frequency.setValueAtTime(160, t);
  thump.frequency.exponentialRampToValueAtTime(38, t + 0.35);
  thump.connect(envelope(ctx, t, t + 0.7, PEAK_GAIN)).connect(out);

  blast.onended = () => out.disconnect();
  blast.start(t);
  blast.stop(end);
  thump.start(t);
  thump.stop(t + 0.7);
}

function envelope(ctx: AudioContext, start: number, end: number, peak: number): GainNode {
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.001, end);
  return gain;
}
