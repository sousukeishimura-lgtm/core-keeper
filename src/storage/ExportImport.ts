import { ExportedSaveBundle, SavedWorldMeta } from '../types/save';
import { CHUNK_TILE_COUNT } from '../types/world';

const EXPECTED_CHUNK_BYTE_LENGTH = CHUNK_TILE_COUNT * 4;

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
  let binary: string;
  try {
    binary = atob(b64);
  } catch {
    throw new Error('チャンクデータのBase64デコードに失敗しました');
  }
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
    const stream = new Blob([jsonBytes]).stream().pipeThrough(new CompressionStream('gzip'));
    const compressed = await new Response(stream).arrayBuffer();
    return new Blob([compressed], { type: 'application/gzip' });
  }

  return new Blob([jsonBytes], { type: 'application/json' });
}

export async function parseImportedSaveFile(file: Blob): Promise<{
  meta: SavedWorldMeta;
  chunks: { cx: number; cy: number; buffer: ArrayBuffer }[];
}> {
  const raw = await file.arrayBuffer();
  const bytes = new Uint8Array(raw);
  let text: string;

  // Detect gzip magic header (0x1f, 0x8b)
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzip) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('このブラウザは圧縮セーブデータ（gzip）の読み込みに対応していません');
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const decompressed = await new Response(stream).arrayBuffer();
    text = new TextDecoder().decode(decompressed);
  } else {
    text = new TextDecoder().decode(bytes);
  }

  let parsed: ExportedSaveBundle;
  try {
    parsed = JSON.parse(text) as ExportedSaveBundle;
  } catch {
    throw new Error('セーブデータのJSON解析に失敗しました');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.format !== 'abyssal-core-save-v1' ||
    !parsed.meta ||
    typeof parsed.meta !== 'object' ||
    !Array.isArray(parsed.chunks)
  ) {
    throw new Error('無効なセーブデータ形式です');
  }

  const seed = parsed.meta.config?.seed;
  if (typeof seed !== 'number' || !Number.isFinite(seed)) {
    throw new Error('無効なワールドシード値が含まれています');
  }

  const player = parsed.meta.player;
  if (
    !player ||
    typeof player !== 'object' ||
    !Array.isArray(player.hotbar) ||
    !Array.isArray(player.inventory)
  ) {
    throw new Error('プレイヤーデータが破損または欠落しています');
  }

  const decodedChunks: { cx: number; cy: number; buffer: ArrayBuffer }[] = [];
  for (const c of parsed.chunks) {
    if (
      !c ||
      typeof c !== 'object' ||
      !Number.isInteger(c.cx) ||
      !Number.isInteger(c.cy) ||
      typeof c.base64 !== 'string'
    ) {
      throw new Error('チャンク座標またはデータ形式が不正です');
    }
    const buffer = base64ToArrayBuffer(c.base64);
    if (buffer.byteLength !== EXPECTED_CHUNK_BYTE_LENGTH) {
      throw new Error(
        `チャンク (${c.cx}, ${c.cy}) のサイズが不正です (${buffer.byteLength}B / 期待値 ${EXPECTED_CHUNK_BYTE_LENGTH}B)`,
      );
    }
    decodedChunks.push({
      cx: c.cx,
      cy: c.cy,
      buffer,
    });
  }

  return {
    meta: parsed.meta,
    chunks: decodedChunks,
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
