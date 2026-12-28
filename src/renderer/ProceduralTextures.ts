import * as THREE from 'three';

export interface ProceduralTextureBundle {
  faceTexture: THREE.CanvasTexture;
  armorTexture: THREE.CanvasTexture;
  cloakTexture: THREE.CanvasTexture;
  contactShadowTexture: THREE.CanvasTexture;
  lightHaloTexture: THREE.CanvasTexture;
  glowSpriteTexture: THREE.CanvasTexture;
  dispose: () => void;
}

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for procedural texture');
  }
  return { canvas, ctx };
}

function finalizePixelTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function finalizeSmoothTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates crisp Core Keeper-inspired pixel-art character textures plus soft radial
 * contact shadow, additive ground halo, and projectile glow sprites. Zero external assets.
 */
export function createProceduralTextures(): ProceduralTextureBundle {
  // 1. Expressive 16x16 pixel-art explorer face
  const face = makeCanvas(16, 16);
  const fctx = face.ctx;
  fctx.fillStyle = '#f4cca6';
  fctx.fillRect(0, 0, 16, 16);
  // Soft forehead/brow shadow & cheek/chin shading
  fctx.fillStyle = '#d39d76';
  fctx.fillRect(0, 0, 16, 2);
  fctx.fillRect(0, 14, 16, 2);
  fctx.fillStyle = '#e4ae86';
  fctx.fillRect(0, 2, 16, 1);
  fctx.fillRect(0, 12, 16, 2);
  fctx.fillRect(0, 0, 1, 16);
  fctx.fillRect(15, 0, 1, 16);
  // Subtle brows
  fctx.fillStyle = '#8b5e42';
  fctx.fillRect(3, 5, 3, 1);
  fctx.fillRect(10, 5, 3, 1);
  // Left & right pixel eyes with iris tint and crisp white glint
  fctx.fillStyle = '#141926';
  fctx.fillRect(3, 6, 3, 4);
  fctx.fillRect(10, 6, 3, 4);
  fctx.fillStyle = '#334155';
  fctx.fillRect(4, 9, 2, 1);
  fctx.fillRect(11, 9, 2, 1);
  fctx.fillStyle = '#ffffff';
  fctx.fillRect(3, 6, 1, 1);
  fctx.fillRect(10, 6, 1, 1);
  // Soft rosy cheeks
  fctx.fillStyle = '#ea9384';
  fctx.fillRect(2, 10, 2, 1);
  fctx.fillRect(12, 10, 2, 1);
  // Tiny determined mouth
  fctx.fillStyle = '#9c6248';
  fctx.fillRect(7, 11, 2, 1);
  const faceTexture = finalizePixelTexture(face.canvas);

  // 2. Neutral-tinted 16x16 armor/tunic plate texture (multiplied by equipment color)
  const armor = makeCanvas(16, 16);
  const actx = armor.ctx;
  actx.fillStyle = '#d8dce3';
  actx.fillRect(0, 0, 16, 16);
  // Beveled pauldrons & top shoulder sheen
  actx.fillStyle = '#f8fafc';
  actx.fillRect(0, 0, 16, 2);
  actx.fillRect(1, 2, 4, 2);
  actx.fillRect(11, 2, 4, 2);
  // Vertical chest ridge highlight & seam
  actx.fillStyle = '#eef2f6';
  actx.fillRect(6, 2, 1, 8);
  actx.fillStyle = '#aeb6c4';
  actx.fillRect(7, 3, 2, 10);
  actx.fillRect(0, 12, 16, 4);
  // Corner metallic rivets
  actx.fillStyle = '#64748b';
  actx.fillRect(2, 3, 1, 1);
  actx.fillRect(13, 3, 1, 1);
  actx.fillRect(2, 8, 1, 1);
  actx.fillRect(13, 8, 1, 1);
  // Shaded belt band with beveled brass center buckle
  actx.fillStyle = '#475569';
  actx.fillRect(0, 10, 16, 2);
  actx.fillStyle = '#f59e0b';
  actx.fillRect(6, 10, 4, 2);
  actx.fillStyle = '#fef3c7';
  actx.fillRect(6, 10, 3, 1);
  // Edge border bevel
  actx.fillStyle = '#8b95a5';
  actx.fillRect(0, 0, 1, 16);
  actx.fillRect(15, 0, 1, 16);
  const armorTexture = finalizePixelTexture(armor.canvas);

  // 3. Woven 16x16 cloak mantle texture with multi-tone folds & stitched hem trim
  const cloak = makeCanvas(16, 16);
  const cctx = cloak.ctx;
  cctx.fillStyle = '#e5e7eb';
  cctx.fillRect(0, 0, 16, 16);
  // Shoulder sheen
  cctx.fillStyle = '#f8fafc';
  cctx.fillRect(0, 0, 16, 2);
  // Multi-tone vertical fabric folds
  cctx.fillStyle = '#c4c9d4';
  cctx.fillRect(3, 1, 2, 12);
  cctx.fillRect(11, 1, 2, 12);
  cctx.fillStyle = '#d1d5db';
  cctx.fillRect(7, 2, 2, 11);
  cctx.fillStyle = '#f1f5f9';
  cctx.fillRect(5, 2, 1, 10);
  cctx.fillRect(10, 2, 1, 10);
  // Stitched lower border trim
  cctx.fillStyle = '#9ca3af';
  cctx.fillRect(0, 13, 16, 3);
  cctx.fillStyle = '#f8fafc';
  for (let x = 1; x < 16; x += 3) {
    cctx.fillRect(x, 14, 1, 1);
  }
  const cloakTexture = finalizePixelTexture(cloak.canvas);

  // 4. Soft radial contact shadow disc (64x64)
  const shadow = makeCanvas(64, 64);
  const sctx = shadow.ctx;
  const sGrad = sctx.createRadialGradient(32, 32, 4, 32, 32, 31);
  sGrad.addColorStop(0, 'rgba(2, 4, 10, 0.82)');
  sGrad.addColorStop(0.55, 'rgba(2, 4, 10, 0.44)');
  sGrad.addColorStop(1, 'rgba(2, 4, 10, 0.0)');
  sctx.fillStyle = sGrad;
  sctx.fillRect(0, 0, 64, 64);
  const contactShadowTexture = finalizeSmoothTexture(shadow.canvas);

  // 5. Soft additive radial ground light halo (128x128)
  const halo = makeCanvas(128, 128);
  const hctx = halo.ctx;
  const hGrad = hctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  hGrad.addColorStop(0, 'rgba(255, 255, 255, 0.78)');
  hGrad.addColorStop(0.28, 'rgba(255, 255, 255, 0.32)');
  hGrad.addColorStop(0.62, 'rgba(255, 255, 255, 0.08)');
  hGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  hctx.fillStyle = hGrad;
  hctx.fillRect(0, 0, 128, 128);
  const lightHaloTexture = finalizeSmoothTexture(halo.canvas);

  // 6. Soft glowing sprite for projectiles & sparks (64x64)
  const glow = makeCanvas(64, 64);
  const gctx = glow.ctx;
  const gGrad = gctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  gGrad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  gGrad.addColorStop(0.32, 'rgba(255, 255, 255, 0.6)');
  gGrad.addColorStop(0.7, 'rgba(255, 255, 255, 0.14)');
  gGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  gctx.fillStyle = gGrad;
  gctx.fillRect(0, 0, 64, 64);
  const glowSpriteTexture = finalizeSmoothTexture(glow.canvas);

  return {
    faceTexture,
    armorTexture,
    cloakTexture,
    contactShadowTexture,
    lightHaloTexture,
    glowSpriteTexture,
    dispose: () => {
      faceTexture.dispose();
      armorTexture.dispose();
      cloakTexture.dispose();
      contactShadowTexture.dispose();
      lightHaloTexture.dispose();
      glowSpriteTexture.dispose();
    },
  };
}
