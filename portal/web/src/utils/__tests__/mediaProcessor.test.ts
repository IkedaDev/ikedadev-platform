import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSanitizedFileName,
  computeTargetDimensions,
  extensionForMime,
  getImagePolicyForContext,
  isBlockedSvgFile,
  prepareFileForUpload,
  resolveProcessorFamily,
} from '../mediaProcessor';

describe('mediaProcessor pure policies & helpers', () => {
  it('returns expected maxDimension and quality per MediaContext', () => {
    assert.deepEqual(getImagePolicyForContext('avatars'), { maxDimension: 512, quality: 0.82 });
    assert.deepEqual(getImagePolicyForContext('branding'), { maxDimension: 1024, quality: 0.85 });
    assert.deepEqual(getImagePolicyForContext('catalog'), { maxDimension: 1920, quality: 0.82 });
    assert.deepEqual(getImagePolicyForContext('content'), { maxDimension: 1920, quality: 0.82 });
    assert.deepEqual(getImagePolicyForContext('general'), { maxDimension: 1920, quality: 0.82 });
  });

  it('scales down large images preserving aspect ratio and never upscales smaller ones', () => {
    // Landscape downscale
    assert.deepEqual(computeTargetDimensions(3840, 2160, 1920), { width: 1920, height: 1080 });
    // Portrait downscale
    assert.deepEqual(computeTargetDimensions(1000, 2000, 512), { width: 256, height: 512 });
    // Smaller image must NOT be upscaled
    assert.deepEqual(computeTargetDimensions(400, 300, 1920), { width: 400, height: 300 });
    assert.deepEqual(computeTargetDimensions(512, 512, 512), { width: 512, height: 512 });
  });

  it('maps real MIME types to canonical extensions and sanitizes filenames', () => {
    assert.equal(extensionForMime('image/webp'), 'webp');
    assert.equal(extensionForMime('image/jpeg'), 'jpg');
    assert.equal(extensionForMime('image/png'), 'png');
    assert.equal(extensionForMime('image/avif'), 'avif');
    assert.equal(extensionForMime('image/svg+xml'), null);

    assert.equal(buildSanitizedFileName('Mi Foto Vacaciones.JPG', 'webp'), 'Mi-Foto-Vacaciones.webp');
    assert.equal(buildSanitizedFileName('../../etc/logo.png', 'png'), 'logo.png');
    assert.equal(buildSanitizedFileName('...png', 'webp'), 'imagen.webp');
  });

  it('blocks SVG files early by MIME type or extension', async () => {
    const svgByMime = new File(['<svg></svg>'], 'icon.png', { type: 'image/svg+xml' });
    const svgByExt = new File(['<svg></svg>'], 'icon.svg', { type: 'image/png' });

    assert.equal(isBlockedSvgFile(svgByMime), true);
    assert.equal(isBlockedSvgFile(svgByExt), true);

    await assert.rejects(
      () => prepareFileForUpload(svgByMime, 'branding'),
      /SVG no están permitidos/i,
    );
    await assert.rejects(
      () => prepareFileForUpload(svgByExt, 'general'),
      /SVG no están permitidos/i,
    );
  });

  it('uses passthrough strategy for future non-image MIME families without invoking canvas', async () => {
    assert.equal(resolveProcessorFamily('image/jpeg'), 'image');
    assert.equal(resolveProcessorFamily('application/pdf'), 'passthrough');
    assert.equal(resolveProcessorFamily('audio/mpeg'), 'passthrough');

    const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'brochure.pdf', {
      type: 'application/pdf',
    });
    const prepared = await prepareFileForUpload(pdf, 'general');
    assert.equal(prepared.file, pdf);
    assert.equal(prepared.wasProcessed, false);
    assert.equal(prepared.width, null);
    assert.equal(prepared.height, null);
    assert.equal(prepared.originalSizeBytes, 4);
    assert.equal(prepared.processedSizeBytes, 4);
  });
});
