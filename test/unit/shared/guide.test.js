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

test('guide clips are tracked under their topic ids and fit the media budget', () => {
  const dir = path.join(__dirname, '../../../docs/guide/media');
  for (const { id, media } of GUIDE_ENTRIES) {
    if (media === null) continue;
    assert.equal(media, id + '.webm');
    const file = fs.statSync(path.join(dir, media));
    assert.ok(file.isFile() && file.size > 0 && file.size <= 1_500_000, media);
  }
});
