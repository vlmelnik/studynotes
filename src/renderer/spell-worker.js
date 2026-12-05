import spell from '../core/spell.js';
import { readWebAsset } from './web-assets.js';

let dictionaries;
async function load() {
  const files = await Promise.all(spell.DICTIONARY_FILES.map(async (file) =>
    [file, await readWebAsset(`dict/${file}`)]
  ));
  const bytes = new Map(files);
  return spell.loadDictionaries((file) => bytes.get(file));
}

self.onmessage = async ({ data: { id, lines } }) => {
  try {
    const dicts = await (dictionaries ||= load().catch((error) => {
      dictionaries = null;
      throw error;
    }));
    self.postMessage({ id, result: spell.correctLines(lines, () => dicts) });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
