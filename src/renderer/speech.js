// Speech to text in the renderer: the settings, model downloads with progress,
// and audio files for the chat – decoded here (Chromium reads mp3, wav, m4a,
// ogg, webm …) to 16 kHz mono and turned into text on this computer
// (src/main/speech-engine.js).
import sm from '../shared/speech-models.js';

const listeners = new Map();
if (window.api && window.api.onSpeechProgress) window.api.onSpeechProgress((id, n, verifying) => { const cb = listeners.get(id); if (cb) cb(n, verifying); });

/** settings.speech with every field set (older settings migrated). */
export function speechSettings(settings) {
  return sm.speechSettings(settings);
}

export async function decodeAudio(bytes) {
  const ctx = new AudioContext();
  let buf;
  try { buf = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); } finally { ctx.close(); }
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(buf.duration * 16000)), 16000);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  return (await off.startRendering()).getChannelData(0);
}

/** Downloads a model: progress(bytes, verifying). → { cancelled } */
export function downloadModel(id, progress) {
  const key = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  if (progress) listeners.set(key, progress);
  return window.api.speechDownload(id, key).finally(() => listeners.delete(key));
}

/** An audio file → { text, language } (language: null for Auto). */
export async function transcribe(bytes, _settings, progress) {
  const samples = await decodeAudio(bytes);
  progress?.(0);
  return window.api.speechTranscribe(samples, {});
}
