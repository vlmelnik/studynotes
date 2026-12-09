// A fake microphone recording the speech detector takes for a voice.
const fs = require('fs');

function wav(file, speech = 1.5, quiet = 1.5) {
  // by default 1.5 s speech-like formant voice, 1.5 s quiet (the fake microphone plays it in a loop;
  // pure sine tones are rejected by Silero VAD, whereas formant-filtered glottal pulses trigger it)
  const sr = 16000, voiced = Math.round(sr * speech), n = voiced + Math.round(sr * quiet), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  const vowels = [
    [730, 80, 1090, 100, 2440, 120],
    [530, 60, 1840, 90, 2480, 120],
    [270, 50, 2290, 90, 3010, 120],
    [570, 70, 840, 80, 2410, 120],
    [660, 70, 1720, 90, 2410, 120],
    [440, 60, 1020, 80, 2240, 120],
  ];
  const samples = new Float32Array(voiced);
  let phase = 0, prevGlot = 0, seed = 42, peak = 0;
  const y1 = [0, 0, 0], y2 = [0, 0, 0];
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5);
  for (let i = 0; i < voiced; i++) {
    const t = i / sr;
    const f0 = 130 + 30 * Math.sin(2 * Math.PI * 1.7 * t) + 12 * Math.sin(2 * Math.PI * 4.3 * t);
    phase += f0 / sr;
    if (phase >= 1) phase -= 1;
    const glot = phase < 0.45 ? Math.sin(Math.PI * phase / 0.45) : 0;
    const dglot = (glot - prevGlot) + 0.04 * rnd();
    prevGlot = glot;
    const syll = 0.25 + 0.75 * Math.pow(Math.abs(Math.sin(Math.PI * 3.8 * t)), 0.45);
    const v = vowels[Math.floor(t * 4.5) % vowels.length];
    let x = dglot * syll;
    for (let k = 0; k < 3; k++) {
      const F = v[k * 2], B = v[k * 2 + 1];
      const r = Math.exp(-Math.PI * B / sr);
      const a1 = -2 * r * Math.cos(2 * Math.PI * F / sr);
      const a2 = r * r;
      const y = (1 + a1 + a2) * x - a1 * y1[k] - a2 * y2[k];
      y2[k] = y1[k]; y1[k] = y;
      x = y;
    }
    samples[i] = x;
    if (Math.abs(x) > peak) peak = Math.abs(x);
  }
  const scale = 12000 / (peak || 1);
  for (let i = 0; i < voiced; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(samples[i] * scale))), 44 + i * 2);
  fs.writeFileSync(file, b);
}

module.exports = { wav };
