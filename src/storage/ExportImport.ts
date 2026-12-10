import { ExportedSaveBundle, SavedWorldMeta } from '../types/save';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function serializeSaveBundleToGzip(
  meta: SavedWorldMeta,
  chunks: { cx: number; cy: number; buffer: ArrayBuffer }[],
): Promise<Blob> {
  const bundle: ExportedSaveBundle = {
    format: 'abyssal-core-save-v1',
    meta,
    chunks: chunks.map((c) => ({
      cx: c.cx,
      cy: c.cy,
      base64: arrayBufferToBase64(c.buffer),
    })),
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(bundle));

  if (typeof CompressionStream !== 'undefined') {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    await writer.write(jsonBytes);
    await writer.close();
    const compressed = await new Response(cs.readable).arrayBuffer();
    return new Blob([compressed], { type: 'application/gzip' });
  }

  return new Blob([jsonBytes], { type: 'application/json' });
}

export async function parseImportedSaveFile(file: File): Promise<{
  meta: SavedWorldMeta;
  chunks: { cx: number; cy: number; buffer: ArrayBuffer }[];
}> {
  const raw = await file.arrayBuffer();
  const bytes = new Uint8Array(raw);
  let text: string;

  // Detect gzip magic header (0x1f, 0x8b)
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzip && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    await writer.write(bytes);
    await writer.close();
    const decompressed = await new Response(ds.readable).arrayBuffer();
    text = new TextDecoder().decode(decompressed);
  } else {
    text = new TextDecoder().decode(bytes);
  }

  const parsed = JSON.parse(text) as ExportedSaveBundle;
  if (parsed.format !== 'abyssal-core-save-v1' || !parsed.meta || !Array.isArray(parsed.chunks)) {
    throw new Error('無効なセーブデータ形式です');
  }

  return {
    meta: parsed.meta,
    chunks: parsed.chunks.map((c) => ({
      cx: c.cx,
      cy: c.cy,
      buffer: base64ToArrayBuffer(c.base64),
    })),
  };
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
