// Read assets copied into the web bundle's directory.
export async function readWebAsset(file) {
  const response = await fetch(new URL(file, import.meta.url));
  if (!response.ok) throw new Error(`Could not load ${file} (HTTP ${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Normalize Uint8Array, DataView, other ArrayBufferView, ArrayBuffer, or array-like to Uint8Array. */
export function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data || 0);
}
