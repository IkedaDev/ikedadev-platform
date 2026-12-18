import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterDroppedFiles, hasTransferFiles } from '../mediaDropFilter';

function makeFile(name: string, type: string): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type });
}

describe('mediaUpload Drag & Drop pure helpers', () => {
  it('detects real OS file drags and ignores text/DOM drags', () => {
    assert.equal(hasTransferFiles(['Files']), true);
    assert.equal(hasTransferFiles(['text/plain', 'Files']), true);
    assert.equal(hasTransferFiles(['text/plain', 'text/uri-list']), false);
    assert.equal(hasTransferFiles([]), false);
    assert.equal(hasTransferFiles(null), false);
    assert.equal(hasTransferFiles(undefined), false);
  });

  it('blocks drops when disabled by RBAC or while already uploading', () => {
    const img = makeFile('foto.webp', 'image/webp');

    const disabledRes = filterDroppedFiles([img], {
      multiple: true,
      disabled: true,
    });
    assert.equal(disabledRes.blockedReason, 'disabled');
    assert.equal(disabledRes.accepted.length, 0);

    const busyRes = filterDroppedFiles([img], {
      multiple: true,
      isUploading: true,
    });
    assert.equal(busyRes.blockedReason, 'uploading');
    assert.equal(busyRes.accepted.length, 0);
  });

  it('keeps only the first valid file in single-file mode and counts ignored extras', () => {
    const files = [
      makeFile('bad.svg', 'image/svg+xml'),
      makeFile('first.jpg', 'image/jpeg'),
      makeFile('second.png', 'image/png'),
    ];
    const res = filterDroppedFiles(files, { multiple: false });
    assert.equal(res.blockedReason, null);
    assert.equal(res.accepted.length, 1);
    assert.equal(res.accepted[0].name, 'first.jpg');
    assert.equal(res.rejected.length, 1);
    assert.match(res.rejected[0].reason, /SVG/i);
    assert.equal(res.ignoredExtraCount, 1);
  });

  it('enforces remaining gallery slots in multiple mode without exceeding maxFiles', () => {
    const files = [
      makeFile('a.webp', 'image/webp'),
      makeFile('b.png', 'image/png'),
      makeFile('c.jpg', 'image/jpeg'),
      makeFile('d.avif', 'image/avif'),
    ];

    const partial = filterDroppedFiles(files, { multiple: true, maxFiles: 2 });
    assert.equal(partial.blockedReason, null);
    assert.deepEqual(
      partial.accepted.map((f) => f.name),
      ['a.webp', 'b.png'],
    );
    assert.equal(partial.ignoredExtraCount, 2);

    const full = filterDroppedFiles(files, { multiple: true, maxFiles: 0 });
    assert.equal(full.blockedReason, 'limit_reached');
    assert.equal(full.accepted.length, 0);
    assert.equal(full.ignoredExtraCount, 4);
  });

  it('rejects SVG (by MIME or extension) and unsupported non-image files', () => {
    const files = [
      makeFile('xss.svg', 'image/png'),
      makeFile('vector.png', 'image/svg+xml'),
      makeFile('doc.pdf', 'application/pdf'),
      makeFile('notes.txt', 'text/plain'),
    ];
    const res = filterDroppedFiles(files, { multiple: true });
    assert.equal(res.accepted.length, 0);
    assert.equal(res.rejected.length, 4);
    assert.match(res.rejected[0].reason, /SVG/i);
    assert.match(res.rejected[1].reason, /SVG/i);
    assert.match(res.rejected[2].reason, /formato no permitido/i);
    assert.match(res.rejected[3].reason, /formato no permitido/i);
  });
});
