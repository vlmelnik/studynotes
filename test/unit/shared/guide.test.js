const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { GUIDE_ENTRIES } = require('../../../src/shared/guide');
const { PRO_FEATURES } = require('../../../src/shared/pro-features');

test('guide topics have unique ids and cover every Pro feature', () => {
  const ids = GUIDE_ENTRIES.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  // A Pro feature may have several topics (the AI assistant also explains study sessions).
  assert.deepEqual([...new Set(GUIDE_ENTRIES.map(({ pro }) => pro).filter(Boolean))].sort(),
    PRO_FEATURES.map(({ id }) => id).sort());
});

// A WebP's pixel size from its header (VP8, VP8L or VP8X chunk).
function webpSize(data) {
  assert.equal(data.toString('latin1', 0, 4) + data.toString('latin1', 8, 12), 'RIFFWEBP');
  const chunk = data.toString('latin1', 12, 16);
  if (chunk === 'VP8X') return [1 + data.readUIntLE(24, 3), 1 + data.readUIntLE(27, 3)];
  if (chunk === 'VP8L') { const bits = data.readUInt32LE(21); return [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)]; }
  return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff];
}

test('every guide topic has a clip or a screenshot named after it, within the media budget', () => {
  const dir = path.join(__dirname, '../../../docs/guide/media');
  for (const { id, media } of GUIDE_ENTRIES) {
    assert.ok(media === id + '.webm' || media === id + '.webp', `${id}: ${media}`);
    const file = path.join(dir, media);
    const { size } = fs.statSync(file);
    const still = media.endsWith('.webp');
    assert.ok(size > 0 && size <= (still ? 250_000 : 1_500_000), `${media}: ${size} bytes`);
    // One size for all, so the placeholder has the final shape while loading.
    if (still) assert.deepEqual(webpSize(fs.readFileSync(file)), [1280, 800], media);
  }
});
