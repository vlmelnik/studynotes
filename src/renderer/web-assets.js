// Read assets copied into the web bundle's directory.
export async function readWebAsset(file) {
  const response = await fetch(new URL(file, import.meta.url));
  if (!response.ok) throw new Error(`Could not load ${file} (HTTP ${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}
