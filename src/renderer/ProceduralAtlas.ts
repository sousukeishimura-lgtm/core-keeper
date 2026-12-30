import * as THREE from 'three';
import { ALL_ITEMS, GROUND_DEFS, OVERLAY_DEFS, WALL_DEFS } from '../data/registry';

export const ATLAS_GRID = 16; // 16 x 16 tiles = 256 tile slots
export const TILE_PX = 16;
export const ATLAS_PX = ATLAS_GRID * TILE_PX; // 256x256 sharp pixel atlas

function pxHash(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 668265263);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function shadeRgb(rgb: [number, number, number], factor: number): string {
  const r = Math.min(255, Math.max(0, Math.round(rgb[0] * factor)));
  const g = Math.min(255, Math.max(0, Math.round(rgb[1] * factor)));
  const b = Math.min(255, Math.max(0, Math.round(rgb[2] * factor)));
  return `rgb(${r},${g},${b})`;
}

export interface ProceduralAtlasBundle {
  texture: THREE.CanvasTexture;
  iconUrls: Map<string, string>;
  getUvRect: (tileIndex: number) => [number, number, number, number];
  dispose: () => void;
}

/**
 * Generates all 16x16 pixel-art sprites procedurally via Canvas (OffscreenCanvas / HTMLCanvasElement)
 * with zero external asset files.
 */
export function createProceduralAtlas(maxAnisotropy = 1): ProceduralAtlasBundle {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_PX;
  canvas.height = ATLAS_PX;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, ATLAS_PX, ATLAS_PX);

  const tileOrigin = (tileIndex: number): [number, number] => [
    (tileIndex % ATLAS_GRID) * TILE_PX,
    Math.floor(tileIndex / ATLAS_GRID) * TILE_PX,
  ];

  // 1. Ground tiles (0..12)
  for (const g of GROUND_DEFS.values()) {
    const [ox, oy] = tileOrigin(g.atlasTile);
    const base = hexToRgb(g.baseHex);
    const accent = hexToRgb(g.accentHex);

    for (let py = 0; py < TILE_PX; py++) {
      for (let px = 0; px < TILE_PX; px++) {
        const n = pxHash(px, py, g.id * 101 + 7);
        const n2 = pxHash(px >> 1, py >> 1, g.id * 179 + 31);
        if (g.key === 'void') {
          ctx.fillStyle =
            n > 0.985 ? '#64748b' : n > 0.955 ? '#1e293b' : n > 0.8 ? '#0a0f1c' : '#05070c';
        } else if (g.key === 'water') {
          const wave = (px + Math.floor(py * 1.5)) % 8;
          const crest = (wave === 0 && n > 0.35) || (wave === 4 && py % 4 < 2 && n > 0.55);
          ctx.fillStyle = crest
            ? '#7dd3fc'
            : n > 0.72
              ? shadeRgb(accent, 0.95)
              : n2 > 0.45
                ? shadeRgb(base, 1.04)
                : shadeRgb(base, 0.82);
        } else if (g.key === 'lava') {
          const veinA = (px + py * 2) % 7 === 0 || (px * 2 - py + 32) % 9 === 0;
          const hot = veinA && n > 0.25;
          const crust = !hot && n2 < 0.38;
          ctx.fillStyle = hot
            ? n > 0.65
              ? '#fef08a'
              : '#fb923c'
            : crust
              ? '#5c180f'
              : n > 0.6
                ? '#ea580c'
                : '#b91c1c';
        } else if (g.key === 'sanctuary') {
          const border = px === 0 || py === 0;
          const innerMortar = (px === 8 && py < 8) || (py === 8 && px >= 8);
          const highlight = (px === 1 && py > 0) || (py === 1 && px > 0);
          const cornerAccent = (px === 2 && py === 2) || (px === 14 && py === 14);
          const grain = 0.94 + n * 0.14;
          ctx.fillStyle = border
            ? shadeRgb(base, 0.56)
            : innerMortar
              ? shadeRgb(base, 0.7)
              : cornerAccent
                ? '#7dd3fc'
                : highlight
                  ? shadeRgb(accent, 1.24)
                  : n > 0.72
                    ? shadeRgb(accent, grain)
                    : shadeRgb(base, grain * 1.06);
        } else if (g.key === 'stone') {
          const row = Math.floor(py / 8);
          const offX = (px + row * 4) % 8;
          const offY = py % 8;
          const mortar = offY === 0 || offX === 0;
          const bevelHi = offY === 1 || offX === 1;
          ctx.fillStyle = mortar
            ? shadeRgb(base, 0.62)
            : bevelHi
              ? shadeRgb(accent, 1.12 + n * 0.08)
              : shadeRgb(n2 > 0.5 ? base : accent, 0.92 + n * 0.16);
        } else if (g.key === 'clay') {
          const curve = Math.floor(Math.sin((px + n * 0.6) * 0.6) * 1.4);
          const band = (py + curve + 16) % 5;
          ctx.fillStyle =
            band === 0
              ? shadeRgb(base, 0.84 + n * 0.08)
              : band === 2
                ? shadeRgb(accent, 1.1 + n * 0.08)
                : shadeRgb(n > 0.5 ? base : accent, 0.95 + n * 0.12);
        } else if (g.key === 'forest') {
          const tuft = n > 0.84 && py > 1;
          const dew = n > 0.975;
          ctx.fillStyle = dew
            ? '#a7f3d0'
            : tuft
              ? shadeRgb(accent, 1.22)
              : n2 > 0.52
                ? shadeRgb(accent, 0.92 + n * 0.14)
                : shadeRgb(base, 0.86 + n * 0.18);
        } else if (g.key === 'sunken_sand') {
          const ripple = (py + Math.floor(Math.sin(px * 0.5) * 0.8) + 8) % 4 === 0;
          const shell = n > 0.965;
          ctx.fillStyle = shell
            ? '#e0f2fe'
            : ripple
              ? shadeRgb(accent, 1.12)
              : shadeRgb(n > 0.45 ? base : accent, 0.92 + n * 0.12);
        } else if (g.key === 'desert_sand') {
          const ridge = (px + py * 2) % 8;
          ctx.fillStyle =
            ridge === 0
              ? shadeRgb(accent, 1.18)
              : ridge === 4
                ? shadeRgb(base, 0.86)
                : shadeRgb(n > 0.55 ? accent : base, 0.94 + n * 0.12);
        } else if (g.key === 'crystal') {
          const facetA = (px + py) % 8 === 0;
          const facetB = (px - py + 16) % 8 === 0;
          const glint = facetA && facetB && n > 0.4;
          ctx.fillStyle = glint
            ? '#f5d0fe'
            : facetA || facetB
              ? shadeRgb(accent, 1.18)
              : shadeRgb(n2 > 0.5 ? base : accent, 0.92 + n * 0.16);
        } else if (g.key === 'fossil') {
          const rib = (px + Math.floor(Math.sin(py * 0.7) * 1.1) + 16) % 7 === 0 && py >= 2 && py <= 13;
          ctx.fillStyle = rib
            ? '#cbbca0'
            : n > 0.85
              ? shadeRgb(accent, 1.1)
              : shadeRgb(n2 > 0.5 ? base : accent, 0.9 + n * 0.15);
        } else if (g.key === 'void_rift') {
          const vein = (px + py * 2 + 16) % 11 === 0 && n > 0.42;
          const star = n > 0.975;
          ctx.fillStyle = star
            ? '#f0abfc'
            : vein
              ? '#a855f7'
              : n2 > 0.55
                ? shadeRgb(accent, 0.85 + n * 0.18)
                : shadeRgb(base, 0.9 + n * 0.15);
        } else {
          // Rich organic dirt soil with warm pebble highlights and tiny dark root flecks
          const root = n < 0.08 && n2 < 0.45;
          const pebble = n > 0.87 ? 1.2 : n < 0.14 ? 0.82 : 0.96 + n * 0.14;
          ctx.fillStyle = root
            ? shadeRgb(base, 0.68)
            : n2 > 0.5
              ? shadeRgb(base, pebble)
              : shadeRgb(accent, pebble * 1.04);
        }
        ctx.fillRect(ox + px, oy + py, 1, 1);
      }
    }
  }

  // 2. Wall top & front tiles (16..42)
  for (const w of WALL_DEFS.values()) {
    const base = hexToRgb(w.baseHex);
    const accent = hexToRgb(w.accentHex);

    // Top face: crisp beveled rim, top-left catchlight & biome-specific texture
    const [tx, ty] = tileOrigin(w.atlasTop);
    for (let py = 0; py < TILE_PX; py++) {
      for (let px = 0; px < TILE_PX; px++) {
        const n = pxHash(px, py, w.id * 313 + 19);
        const isEdge = px === 0 || py === 0 || px === 15 || py === 15;
        const isCatchlight = (py === 1 && px > 0 && px < 15) || (px === 1 && py > 0 && py < 15);
        let col = shadeRgb(base, 0.9 + n * 0.22);
        if (isEdge) {
          col = shadeRgb(accent, 0.66);
        } else if (isCatchlight) {
          col = shadeRgb(base, 1.28);
        } else if (w.key === 'wood') {
          const seam = px % 4 === 0;
          col = seam ? shadeRgb(base, 0.62) : shadeRgb(n > 0.4 ? base : accent, 0.92 + n * 0.16);
        } else if (w.key === 'stone' || w.key === 'great_barrier') {
          const seam = (py === 7 && px % 2 === 0) || py === 8 || (px === 8 && py > 1 && py < 14);
          col =
            w.key === 'great_barrier' && (px === 4 || px === 11) && (py === 5 || py === 10)
              ? '#38bdf8'
              : seam
                ? shadeRgb(base, 0.64)
                : shadeRgb(n > 0.35 ? base : accent, 0.92 + n * 0.18);
        } else if (w.key === 'crystal' || w.key === 'obsidian') {
          const facet = (px + py) % 6 === 0;
          col = facet ? shadeRgb(accent, 1.24) : shadeRgb(n > 0.3 ? base : accent, 0.88 + n * 0.22);
        } else if (w.key === 'forest') {
          col = n > 0.68 ? shadeRgb(accent, 1.14) : shadeRgb(base, 0.88 + n * 0.18);
        } else if (n < 0.2) {
          col = shadeRgb(accent, 0.9);
        }
        ctx.fillStyle = col;
        ctx.fillRect(tx + px, ty + py, 1, 1);
      }
    }

    // Front face: distinct biome architecture (planks, masonry, vines, crystal facets, rock strata)
    const [fx, fy] = tileOrigin(w.atlasFront);
    for (let py = 0; py < TILE_PX; py++) {
      for (let px = 0; px < TILE_PX; px++) {
        const n = pxHash(px, py, w.id * 521 + 43);
        let col: string;
        if (w.key === 'wood') {
          const seam = px % 4 === 0;
          const rail = py === 4 || py === 11;
          const nail = rail && (px % 4 === 2);
          let factor = 0.84 + n * 0.18;
          if (py === 0) factor = 1.18;
          else if (py >= 14) factor = 0.56;
          else if (seam) factor = 0.54;
          else if (rail) factor = 0.72;
          col = nail ? '#cbd5e1' : shadeRgb(n > 0.42 ? base : accent, factor);
        } else if (w.key === 'stone' || w.key === 'great_barrier') {
          const course = Math.floor(py / 5);
          const mortarH = py === 5 || py === 11;
          const mortarV = (px + course * 4) % 8 === 0;
          const rune =
            w.key === 'great_barrier' &&
            py >= 6 &&
            py <= 9 &&
            (px === 3 || px === 4 || px === 11 || px === 12);
          let factor = 0.84 + n * 0.16;
          if (py === 0) factor = 1.22;
          else if (py >= 14) factor = 0.54;
          else if (mortarH || mortarV) factor = 0.58;
          col = rune ? '#38bdf8' : shadeRgb(n > 0.4 ? base : accent, factor);
        } else if (w.key === 'forest') {
          const vineLen = 4 + Math.floor(pxHash(px, 99, 733) * 7);
          const isVine = (px === 2 || px === 6 || px === 10 || px === 13) && py <= vineLen;
          const strata = py === 5 || py === 10;
          let factor = 0.82 + n * 0.18;
          if (py === 0) factor = 1.18;
          else if (py >= 14) factor = 0.54;
          else if (strata) factor = 0.66;
          col = isVine
            ? shadeRgb(accent, py === vineLen ? 1.28 : 1.08)
            : shadeRgb(n > 0.45 ? base : accent, factor);
        } else if (w.key === 'crystal' || w.key === 'obsidian') {
          const diagA = (px + py) % 6 === 0;
          const diagB = (px - py + 16) % 7 === 0;
          let factor = 0.82 + n * 0.2;
          if (py === 0) factor = 1.26;
          else if (py >= 14) factor = 0.54;
          else if (diagA) factor = 1.24;
          else if (diagB) factor = 0.64;
          col = shadeRgb(diagA || n > 0.58 ? accent : base, factor);
        } else {
          const overhang = py <= 1;
          const strata = py === 4 || py === 10;
          let factor = 0.82 + n * 0.18;
          if (overhang) factor = py === 0 ? 1.2 : 1.06;
          else if (py >= 13) factor = py >= 14 ? 0.52 : 0.66;
          else if (strata) factor = 0.66;
          col = shadeRgb(n > 0.45 ? base : accent, factor);
        }
        ctx.fillStyle = col;
        ctx.fillRect(fx + px, fy + py, 1, 1);
      }
    }
  }

  // 3. Overlays: Bridge, Torch, Mushroom, Ores, Core Pedestal
  for (const o of OVERLAY_DEFS.values()) {
    const [ox, oy] = tileOrigin(o.atlasTile);
    const rgb = hexToRgb(o.baseHex);

    if (o.key === 'wood_bridge') {
      // Wooden planks with horizontal rails and nail dots
      for (let py = 0; py < TILE_PX; py++) {
        for (let px = 0; px < TILE_PX; px++) {
          const isGap = px % 4 === 0 && py > 1 && py < 14;
          if (isGap) continue;
          const isRail = py <= 1 || py >= 14;
          const n = pxHash(px, py, 709);
          ctx.fillStyle = isRail
            ? shadeRgb(rgb, 0.72 + n * 0.12)
            : shadeRgb(rgb, 0.96 + n * 0.16);
          ctx.fillRect(ox + px, oy + py, 1, 1);
        }
      }
    } else if (o.key === 'torch') {
      // Stick + iron collar + warm glowing flame
      ctx.fillStyle = '#5c3b1e';
      ctx.fillRect(ox + 7, oy + 7, 2, 8);
      ctx.fillStyle = '#3f4654';
      ctx.fillRect(ox + 6, oy + 6, 4, 2);
      ctx.fillStyle = '#ea580c';
      ctx.fillRect(ox + 5, oy + 3, 6, 4);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(ox + 6, oy + 2, 4, 4);
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(ox + 7, oy + 3, 2, 2);
    } else if (o.key === 'glow_mushroom') {
      // Bioluminescent cave mushroom cluster
      ctx.fillStyle = '#d6d3c9';
      ctx.fillRect(ox + 6, oy + 9, 2, 5);
      ctx.fillRect(ox + 10, oy + 10, 2, 4);
      ctx.fillStyle = '#0284c7';
      ctx.fillRect(ox + 3, oy + 6, 8, 4);
      ctx.fillRect(ox + 8, oy + 8, 6, 3);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(ox + 4, oy + 5, 6, 3);
      ctx.fillRect(ox + 9, oy + 7, 4, 2);
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(ox + 5, oy + 6, 2, 1);
      ctx.fillRect(ox + 10, oy + 8, 1, 1);
    } else if (o.isOre) {
      // Glinting crystalline ore nuggets embedded into dark rock sockets
      const clusters = [
        [3, 3, 4, 3],
        [9, 4, 4, 4],
        [4, 9, 5, 4],
        [10, 10, 3, 3],
      ];
      for (const [cx, cy, cw, ch] of clusters) {
        ctx.fillStyle = shadeRgb(rgb, 0.42);
        ctx.fillRect(ox + cx - 1, oy + cy - 1, cw + 2, ch + 2);
        ctx.fillStyle = shadeRgb(rgb, 0.72);
        ctx.fillRect(ox + cx, oy + cy, cw, ch);
        ctx.fillStyle = shadeRgb(rgb, 1.18);
        ctx.fillRect(ox + cx, oy + cy, cw - 1, ch - 1);
        ctx.fillStyle = shadeRgb(rgb, 1.28);
        ctx.fillRect(ox + cx, oy + cy, Math.max(1, cw - 2), 1);
        ctx.fillStyle = '#fffbeb';
        ctx.fillRect(ox + cx, oy + cy, 1, 1);
      }
    } else if (o.key === 'core_pedestal') {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(ox + 2, oy + 2, 12, 12);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(ox + 5, oy + 5, 6, 6);
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(ox + 7, oy + 7, 2, 2);
    }
  }

  // 4. Pickaxe Tool Icons (64..69, 74..75)
  const pickaxes: [number, string, string][] = [
    [64, '#a67449', '#6e492a'], // Wood
    [65, '#e07a3c', '#9c481c'], // Copper
    [66, '#cbd5e1', '#64748b'], // Iron
    [67, '#b0c4ce', '#64748b'], // Tin
    [68, '#ef4444', '#991b1b'], // Crimson
    [69, '#fde047', '#ca8a04'], // Solar
    [74, '#38bdf8', '#0284c7'], // Azure
    [75, '#c084fc', '#7e22ce'], // Stardust
  ];
  for (const [tileIdx, headHex, shadeHex] of pickaxes) {
    const [ox, oy] = tileOrigin(tileIdx);
    for (let i = 0; i < 9; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#7c4f2b' : '#9c683d';
      ctx.fillRect(ox + 3 + i, oy + 12 - i, 2, 2);
    }
    ctx.fillStyle = shadeHex;
    ctx.fillRect(ox + 6, oy + 2, 7, 2);
    ctx.fillRect(ox + 11, oy + 3, 3, 6);
    ctx.fillStyle = headHex;
    ctx.fillRect(ox + 5, oy + 2, 6, 2);
    ctx.fillRect(ox + 10, oy + 3, 2, 5);
    ctx.fillStyle = '#fff7ed';
    ctx.fillRect(ox + 7, oy + 2, 2, 1);
  }

  // 5. Crack Damage Overlays (70..73 = stages 1..4)
  for (let stage = 1; stage <= 4; stage++) {
    const [ox, oy] = tileOrigin(69 + stage);
    ctx.fillStyle = 'rgba(10, 8, 6, 0.85)';
    const lines = stage * 2;
    for (let i = 0; i < lines; i++) {
      let cx = 7 + ((i % 3) - 1);
      let cy = 7 + (Math.floor(i / 3) - 1);
      for (let s = 0; s < stage + 3; s++) {
        ctx.fillRect(ox + Math.min(14, Math.max(1, cx)), oy + Math.min(14, Math.max(1, cy)), 1, 1);
        cx += pxHash(i, s, stage * 31) > 0.5 ? 1 : -1;
        cy += pxHash(s, i, stage * 53) > 0.5 ? 1 : -1;
      }
    }
  }

  // 6. Stations & Chest Icons (80..90)
  // 80: Wooden Chest
  {
    const [ox, oy] = tileOrigin(80);
    ctx.fillStyle = '#5c3a1e';
    ctx.fillRect(ox + 2, oy + 4, 12, 10);
    ctx.fillStyle = '#9c6638';
    ctx.fillRect(ox + 3, oy + 5, 10, 8);
    ctx.fillStyle = '#c29346';
    ctx.fillRect(ox + 2, oy + 7, 12, 2);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(ox + 7, oy + 7, 2, 3);
  }
  // 81: Smelting Furnace
  {
    const [ox, oy] = tileOrigin(81);
    ctx.fillStyle = '#3f4654';
    ctx.fillRect(ox + 2, oy + 3, 12, 11);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(ox + 3, oy + 4, 10, 4);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(ox + 5, oy + 8, 6, 5);
    ctx.fillStyle = '#ea580c';
    ctx.fillRect(ox + 6, oy + 9, 4, 4);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(ox + 7, oy + 10, 2, 2);
  }
  // 82: Reinforce Bench (Anvil + Emerald rune)
  {
    const [ox, oy] = tileOrigin(82);
    ctx.fillStyle = '#475569';
    ctx.fillRect(ox + 2, oy + 6, 12, 4);
    ctx.fillRect(ox + 5, oy + 10, 6, 4);
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(ox + 3, oy + 5, 10, 2);
    ctx.fillStyle = '#34d399';
    ctx.fillRect(ox + 6, oy + 2, 4, 3);
    ctx.fillStyle = '#a7f3d0';
    ctx.fillRect(ox + 7, oy + 2, 2, 1);
  }
  // 83..90: 8-Tier Workbenches
  const wbColors: [number, string][] = [
    [83, '#a87744'],
    [84, '#e07a3c'],
    [85, '#b0c4ce'],
    [86, '#9aa6c4'],
    [87, '#ef4444'],
    [88, '#38bdf8'],
    [89, '#c084fc'],
    [90, '#fde047'],
  ];
  for (const [tileIdx, trimHex] of wbColors) {
    const [ox, oy] = tileOrigin(tileIdx);
    ctx.fillStyle = '#5c3a1e';
    ctx.fillRect(ox + 2, oy + 6, 12, 8);
    ctx.fillStyle = '#8b5a2b';
    ctx.fillRect(ox + 3, oy + 7, 10, 3);
    ctx.fillStyle = trimHex;
    ctx.fillRect(ox + 2, oy + 4, 12, 3);
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(ox + 4, oy + 5, 3, 1);
    ctx.fillStyle = '#3b2412';
    ctx.fillRect(ox + 5, oy + 10, 6, 4);
  }
  // 91: Cooking Pot (Iron cauldron over warm fire)
  {
    const [ox, oy] = tileOrigin(91);
    ctx.fillStyle = '#ea580c';
    ctx.fillRect(ox + 4, oy + 12, 8, 2);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(ox + 6, oy + 12, 4, 2);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(ox + 2, oy + 6, 12, 6);
    ctx.fillStyle = '#334155';
    ctx.fillRect(ox + 3, oy + 5, 10, 6);
    ctx.fillStyle = '#f97316';
    ctx.fillRect(ox + 4, oy + 5, 8, 2);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(ox + 6, oy + 4, 2, 1);
    ctx.fillRect(ox + 9, oy + 3, 1, 2);
  }

  // 7. Weapons (96..99, 185..190)
  const swords: [number, string, string, string][] = [
    [96, '#e07a3c', '#9c481c', '#c29346'], // Copper Sword
    [97, '#e2e8f0', '#64748b', '#c29346'], // Iron Sword
    [185, '#38bdf8', '#0284c7', '#7dd3fc'], // Azure Blade
    [187, '#c084fc', '#7e22ce', '#f0abfc'], // Stardust Blade
    [189, '#fde047', '#ca8a04', '#fef08a'], // Solar Greatsword
  ];
  for (const [tileIdx, bladeHex, shadeHex, guardHex] of swords) {
    const [ox, oy] = tileOrigin(tileIdx);
    const isHeavy = tileIdx === 189;
    for (let i = 0; i < (isHeavy ? 9 : 8); i++) {
      ctx.fillStyle = shadeHex;
      ctx.fillRect(ox + (isHeavy ? 4 : 5) + i, oy + 10 - i, isHeavy ? 3 : 2, 2);
      ctx.fillStyle = bladeHex;
      ctx.fillRect(ox + (isHeavy ? 4 : 5) + i, oy + 9 - i, isHeavy ? 3 : 2, 2);
    }
    ctx.fillStyle = guardHex;
    ctx.fillRect(ox + 3, oy + 9, 5, 2);
    ctx.fillStyle = '#6b4423';
    ctx.fillRect(ox + 2, oy + 11, 3, 3);
  }
  // 98, 186, 188, 190: Magic Staves (Arcane, Azure, Stardust, Void Arc)
  const staves: [number, string, string, string, string][] = [
    [98, '#6b4423', '#0284c7', '#38bdf8', '#e0f2fe'], // Arcane Staff
    [186, '#334155', '#0369a1', '#38bdf8', '#f0f9ff'], // Azure Staff
    [188, '#4c1d95', '#7e22ce', '#c084fc', '#fae8ff'], // Stardust Staff
    [190, '#1e1b4b', '#6b21a8', '#a855f7', '#fde047'], // Void Arc Staff
  ];
  for (const [tileIdx, shaftHex, darkGemHex, gemHex, gleamHex] of staves) {
    const [ox, oy] = tileOrigin(tileIdx);
    for (let i = 0; i < 9; i++) {
      ctx.fillStyle = shaftHex;
      ctx.fillRect(ox + 3 + i, oy + 12 - i, 2, 2);
    }
    ctx.fillStyle = darkGemHex;
    ctx.fillRect(ox + 9, oy + 2, 5, 5);
    ctx.fillStyle = gemHex;
    ctx.fillRect(ox + 10, oy + 3, 3, 3);
    ctx.fillStyle = gleamHex;
    ctx.fillRect(ox + 11, oy + 3, 1, 1);
  }
  // 99: Crimson Axe
  {
    const [ox, oy] = tileOrigin(99);
    for (let i = 0; i < 9; i++) {
      ctx.fillStyle = '#5c3a1e';
      ctx.fillRect(ox + 3 + i, oy + 12 - i, 2, 2);
    }
    ctx.fillStyle = '#991b1b';
    ctx.fillRect(ox + 7, oy + 2, 6, 6);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(ox + 8, oy + 3, 4, 4);
    ctx.fillStyle = '#fca5a5';
    ctx.fillRect(ox + 11, oy + 3, 2, 4);
  }

  // 8. Shields (100..101, 183..184)
  const shields: [number, string, string][] = [
    [100, '#a6703d', '#c29346'], // Wood Shield
    [101, '#94a3b8', '#e2e8f0'], // Iron Shield
    [183, '#0284c7', '#7dd3fc'], // Azure Shield
    [184, '#ca8a04', '#fef08a'], // Solar Aegis
  ];
  for (const [tileIdx, bodyHex, rimHex] of shields) {
    const [ox, oy] = tileOrigin(tileIdx);
    ctx.fillStyle = rimHex;
    ctx.fillRect(ox + 3, oy + 2, 10, 9);
    ctx.fillRect(ox + 5, oy + 11, 6, 2);
    ctx.fillRect(ox + 7, oy + 13, 2, 1);
    ctx.fillStyle = bodyHex;
    ctx.fillRect(ox + 4, oy + 3, 8, 8);
    ctx.fillRect(ox + 6, oy + 11, 4, 1);
    ctx.fillStyle = rimHex;
    ctx.fillRect(ox + 7, oy + 5, 2, 4);
  }

  // 9. Armor (102..107, 174..182) & Rings (108..109)
  const armorSets: [number, string, string][] = [
    [102, '#e07a3c', '#9c481c'], // Copper
    [105, '#cbd5e1', '#64748b'], // Iron
    [174, '#38bdf8', '#0284c7'], // Azure (T6)
    [177, '#c084fc', '#7e22ce'], // Stardust (T7)
    [180, '#fde047', '#ca8a04'], // Solar (T8)
  ];
  for (const [baseTile, mainHex, darkHex] of armorSets) {
    // Helmet
    {
      const [ox, oy] = tileOrigin(baseTile);
      ctx.fillStyle = darkHex;
      ctx.fillRect(ox + 3, oy + 3, 10, 9);
      ctx.fillStyle = mainHex;
      ctx.fillRect(ox + 4, oy + 4, 8, 5);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(ox + 5, oy + 8, 6, 3);
    }
    // Chest
    {
      const [ox, oy] = tileOrigin(baseTile + 1);
      ctx.fillStyle = darkHex;
      ctx.fillRect(ox + 2, oy + 3, 12, 10);
      ctx.fillStyle = mainHex;
      ctx.fillRect(ox + 4, oy + 4, 8, 8);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(ox + 6, oy + 3, 4, 2);
    }
    // Legs
    {
      const [ox, oy] = tileOrigin(baseTile + 2);
      ctx.fillStyle = darkHex;
      ctx.fillRect(ox + 3, oy + 3, 10, 4);
      ctx.fillRect(ox + 3, oy + 7, 4, 6);
      ctx.fillRect(ox + 9, oy + 7, 4, 6);
      ctx.fillStyle = mainHex;
      ctx.fillRect(ox + 4, oy + 4, 8, 3);
      ctx.fillRect(ox + 4, oy + 7, 2, 5);
      ctx.fillRect(ox + 10, oy + 7, 2, 5);
    }
  }
  const rings: [number, string][] = [
    [108, '#facc15'],
    [109, '#38bdf8'],
  ];
  for (const [tileIdx, gemHex] of rings) {
    const [ox, oy] = tileOrigin(tileIdx);
    ctx.fillStyle = '#d97706';
    ctx.fillRect(ox + 4, oy + 5, 8, 8);
    ctx.clearRect(ox + 6, oy + 7, 4, 4);
    ctx.fillStyle = gemHex;
    ctx.fillRect(ox + 6, oy + 3, 4, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 7, oy + 4, 1, 1);
  }

  // 10. Consumable & Materials (110..118)
  // 110: Slime Potion
  {
    const [ox, oy] = tileOrigin(110);
    ctx.fillStyle = '#a17244';
    ctx.fillRect(ox + 6, oy + 2, 4, 2);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(ox + 5, oy + 4, 6, 2);
    ctx.fillStyle = '#15803d';
    ctx.fillRect(ox + 4, oy + 6, 8, 7);
    ctx.fillStyle = '#4ade80';
    ctx.fillRect(ox + 5, oy + 7, 6, 5);
    ctx.fillStyle = '#dcfce7';
    ctx.fillRect(ox + 6, oy + 8, 2, 2);
  }
  // 111: Wood Plank
  {
    const [ox, oy] = tileOrigin(111);
    ctx.fillStyle = '#6e4522';
    ctx.fillRect(ox + 2, oy + 4, 12, 8);
    ctx.fillStyle = '#a6703d';
    ctx.fillRect(ox + 3, oy + 5, 10, 3);
    ctx.fillRect(ox + 3, oy + 9, 10, 2);
  }
  // 112: Slime Gel
  {
    const [ox, oy] = tileOrigin(112);
    ctx.fillStyle = '#16a34a';
    ctx.fillRect(ox + 3, oy + 6, 10, 7);
    ctx.fillStyle = '#4ade80';
    ctx.fillRect(ox + 4, oy + 5, 8, 6);
    ctx.fillStyle = '#bbf7d0';
    ctx.fillRect(ox + 6, oy + 6, 2, 2);
  }
  // 113: Ancient Shard
  {
    const [ox, oy] = tileOrigin(113);
    ctx.fillStyle = '#0369a1';
    ctx.fillRect(ox + 5, oy + 2, 6, 12);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(ox + 6, oy + 3, 4, 10);
    ctx.fillStyle = '#e0f2fe';
    ctx.fillRect(ox + 7, oy + 4, 2, 4);
  }
  // 114..118: Ingots
  const ingots: [number, string, string][] = [
    [114, '#e07a3c', '#9c481c'],
    [115, '#cbd5e1', '#64748b'],
    [116, '#9aa6c4', '#475569'],
    [117, '#facc15', '#b45309'],
    [118, '#ef4444', '#991b1b'],
  ];
  for (const [tileIdx, mainHex, darkHex] of ingots) {
    const [ox, oy] = tileOrigin(tileIdx);
    ctx.fillStyle = darkHex;
    ctx.fillRect(ox + 2, oy + 6, 12, 6);
    ctx.fillStyle = mainHex;
    ctx.fillRect(ox + 3, oy + 5, 10, 5);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 4, oy + 6, 5, 1);
  }

  // 11. Boss Cores (120..122)
  const bossCores: [number, string, string][] = [
    [120, '#4ade80', '#166534'],
    [121, '#fb923c', '#9a3412'],
    [122, '#c084fc', '#581c87'],
  ];
  for (const [tileIdx, glowHex, darkHex] of bossCores) {
    const [ox, oy] = tileOrigin(tileIdx);
    ctx.fillStyle = darkHex;
    ctx.fillRect(ox + 3, oy + 3, 10, 10);
    ctx.fillStyle = glowHex;
    ctx.fillRect(ox + 4, oy + 4, 8, 8);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 6, oy + 6, 4, 4);
  }

  // 12. Phase 3 Currency, Cooked Meal & Culinary Ingredients (123..131)
  // 123: Ancient Coin
  {
    const [ox, oy] = tileOrigin(123);
    ctx.fillStyle = '#b45309';
    ctx.fillRect(ox + 4, oy + 3, 8, 10);
    ctx.fillRect(ox + 3, oy + 4, 10, 8);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(ox + 4, oy + 4, 8, 8);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(ox + 5, oy + 5, 3, 2);
    ctx.fillStyle = '#d97706';
    ctx.fillRect(ox + 7, oy + 6, 2, 4);
  }
  // 124: Cooked Meal (Steaming hearty bowl)
  {
    const [ox, oy] = tileOrigin(124);
    ctx.fillStyle = '#9a6c3e';
    ctx.fillRect(ox + 2, oy + 8, 12, 4);
    ctx.fillRect(ox + 4, oy + 12, 8, 2);
    ctx.fillStyle = '#ea580c';
    ctx.fillRect(ox + 3, oy + 6, 10, 3);
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(ox + 4, oy + 6, 4, 2);
    ctx.fillStyle = '#4ade80';
    ctx.fillRect(ox + 9, oy + 6, 2, 2);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(ox + 5, oy + 3, 1, 2);
    ctx.fillRect(ox + 9, oy + 2, 1, 3);
  }
  // 125: Cave Berry
  {
    const [ox, oy] = tileOrigin(125);
    ctx.fillStyle = '#22c55e';
    ctx.fillRect(ox + 6, oy + 3, 4, 2);
    ctx.fillStyle = '#9f1239';
    ctx.fillRect(ox + 3, oy + 6, 5, 5);
    ctx.fillRect(ox + 8, oy + 6, 5, 5);
    ctx.fillRect(ox + 5, oy + 9, 6, 4);
    ctx.fillStyle = '#f43f5e';
    ctx.fillRect(ox + 4, oy + 6, 3, 3);
    ctx.fillRect(ox + 9, oy + 6, 3, 3);
    ctx.fillRect(ox + 6, oy + 9, 4, 3);
    ctx.fillStyle = '#ffe4e6';
    ctx.fillRect(ox + 5, oy + 7, 1, 1);
    ctx.fillRect(ox + 10, oy + 7, 1, 1);
  }
  // 126: Golden Cave Berry
  {
    const [ox, oy] = tileOrigin(126);
    ctx.fillStyle = '#84cc16';
    ctx.fillRect(ox + 6, oy + 3, 4, 2);
    ctx.fillStyle = '#b45309';
    ctx.fillRect(ox + 3, oy + 6, 5, 5);
    ctx.fillRect(ox + 8, oy + 6, 5, 5);
    ctx.fillRect(ox + 5, oy + 9, 6, 4);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(ox + 4, oy + 6, 3, 3);
    ctx.fillRect(ox + 9, oy + 6, 3, 3);
    ctx.fillRect(ox + 6, oy + 9, 4, 3);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 5, oy + 6, 1, 1);
    ctx.fillRect(ox + 10, oy + 6, 1, 1);
  }
  // 127: Slime Meat
  {
    const [ox, oy] = tileOrigin(127);
    ctx.fillStyle = '#9f1239';
    ctx.fillRect(ox + 3, oy + 5, 10, 7);
    ctx.fillStyle = '#fb7185';
    ctx.fillRect(ox + 4, oy + 6, 8, 5);
    ctx.fillStyle = '#fecdd3';
    ctx.fillRect(ox + 5, oy + 7, 2, 3);
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(ox + 9, oy + 7, 2, 2);
  }
  // 128: Golden Glow Mushroom
  {
    const [ox, oy] = tileOrigin(128);
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(ox + 6, oy + 9, 3, 5);
    ctx.fillStyle = '#d97706';
    ctx.fillRect(ox + 3, oy + 5, 10, 5);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(ox + 4, oy + 4, 8, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 6, oy + 5, 2, 1);
    ctx.fillRect(ox + 10, oy + 6, 1, 1);
  }
  // 129: Amber Larva (Permanent Max HP +25)
  {
    const [ox, oy] = tileOrigin(129);
    ctx.fillStyle = '#92400e';
    ctx.fillRect(ox + 3, oy + 6, 10, 6);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ox + 4, oy + 5, 8, 6);
    ctx.fillStyle = '#fde68a';
    ctx.fillRect(ox + 5, oy + 6, 2, 2);
    ctx.fillRect(ox + 8, oy + 6, 2, 2);
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(ox + 11, oy + 7, 1, 2);
  }
  // 130: Abyssal Heart Fruit (Legendary Permanent Max HP +35)
  {
    const [ox, oy] = tileOrigin(130);
    ctx.fillStyle = '#581c87';
    ctx.fillRect(ox + 3, oy + 4, 10, 7);
    ctx.fillRect(ox + 5, oy + 11, 6, 2);
    ctx.fillRect(ox + 7, oy + 13, 2, 1);
    ctx.fillStyle = '#c084fc';
    ctx.fillRect(ox + 4, oy + 5, 8, 6);
    ctx.fillRect(ox + 6, oy + 11, 4, 1);
    ctx.fillStyle = '#f5d0fe';
    ctx.fillRect(ox + 5, oy + 6, 2, 2);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(ox + 7, oy + 2, 2, 2);
  }
  // 131: Cave Fish
  {
    const [ox, oy] = tileOrigin(131);
    ctx.fillStyle = '#0e7490';
    ctx.fillRect(ox + 3, oy + 6, 8, 5);
    ctx.fillRect(ox + 11, oy + 5, 3, 7);
    ctx.fillStyle = '#22d3ee';
    ctx.fillRect(ox + 4, oy + 7, 7, 3);
    ctx.fillStyle = '#cffafe';
    ctx.fillRect(ox + 5, oy + 7, 2, 1);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(ox + 4, oy + 8, 1, 1);
  }

  // 13. Phase 4 Electrical Automation, Logic Circuits, Logistics & Ore Boulders (132..150)
  // 132: Wire
  {
    const [ox, oy] = tileOrigin(132);
    ctx.fillStyle = '#92400e';
    ctx.fillRect(ox + 2, oy + 6, 12, 4);
    ctx.fillRect(ox + 6, oy + 2, 4, 12);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(ox + 3, oy + 7, 10, 2);
    ctx.fillRect(ox + 7, oy + 3, 2, 10);
    ctx.fillStyle = '#e0f2fe';
    ctx.fillRect(ox + 7, oy + 7, 2, 2);
  }
  // 133: Generator
  {
    const [ox, oy] = tileOrigin(133);
    ctx.fillStyle = '#334155';
    ctx.fillRect(ox + 2, oy + 3, 12, 11);
    ctx.fillStyle = '#d97706';
    ctx.fillRect(ox + 3, oy + 4, 2, 9);
    ctx.fillRect(ox + 11, oy + 4, 2, 9);
    ctx.fillStyle = '#0ea5e9';
    ctx.fillRect(ox + 5, oy + 5, 6, 7);
    ctx.fillStyle = '#bae6fd';
    ctx.fillRect(ox + 7, oy + 6, 2, 5);
  }
  // 134: Lever
  {
    const [ox, oy] = tileOrigin(134);
    ctx.fillStyle = '#475569';
    ctx.fillRect(ox + 3, oy + 10, 10, 4);
    ctx.fillStyle = '#92400e';
    ctx.fillRect(ox + 7, oy + 5, 2, 6);
    ctx.fillRect(ox + 9, oy + 3, 2, 3);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ox + 9, oy + 2, 3, 3);
  }
  // 135: Pressure Plate
  {
    const [ox, oy] = tileOrigin(135);
    ctx.fillStyle = '#334155';
    ctx.fillRect(ox + 2, oy + 8, 12, 5);
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(ox + 3, oy + 6, 10, 4);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ox + 6, oy + 7, 4, 2);
  }
  // 136: Kinetic Dynamo
  {
    const [ox, oy] = tileOrigin(136);
    ctx.fillStyle = '#475569';
    ctx.fillRect(ox + 3, oy + 3, 10, 10);
    ctx.fillStyle = '#ca8a04';
    ctx.fillRect(ox + 4, oy + 4, 8, 8);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(ox + 7, oy + 5, 3, 3);
    ctx.fillRect(ox + 6, oy + 8, 3, 3);
  }
  // 137: Logic Circuit
  {
    const [ox, oy] = tileOrigin(137);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(ox + 2, oy + 2, 12, 12);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(ox + 3, oy + 3, 10, 10);
    ctx.fillStyle = '#a855f7';
    ctx.fillRect(ox + 5, oy + 5, 6, 6);
    ctx.fillStyle = '#f3e8ff';
    ctx.fillRect(ox + 7, oy + 3, 2, 3);
    ctx.fillRect(ox + 7, oy + 7, 2, 2);
  }
  // 138: Cross Circuit
  {
    const [ox, oy] = tileOrigin(138);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(ox + 2, oy + 2, 12, 12);
    ctx.fillStyle = '#06b6d4';
    ctx.fillRect(ox + 2, oy + 7, 12, 2);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ox + 7, oy + 2, 2, 12);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(ox + 6, oy + 6, 4, 4);
  }
  // 139: Delay Circuit
  {
    const [ox, oy] = tileOrigin(139);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(ox + 2, oy + 2, 12, 12);
    ctx.fillStyle = '#ea580c';
    ctx.fillRect(ox + 4, oy + 4, 8, 8);
    ctx.fillStyle = '#ffedd5';
    ctx.fillRect(ox + 7, oy + 5, 2, 4);
    ctx.fillRect(ox + 8, oy + 8, 3, 2);
  }
  // 140: Electric Lamp
  {
    const [ox, oy] = tileOrigin(140);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(ox + 5, oy + 11, 6, 3);
    ctx.fillStyle = '#ca8a04';
    ctx.fillRect(ox + 4, oy + 4, 8, 7);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(ox + 5, oy + 3, 6, 7);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 6, oy + 4, 3, 3);
  }
  // 141: Electric Door
  {
    const [ox, oy] = tileOrigin(141);
    ctx.fillStyle = '#334155';
    ctx.fillRect(ox + 2, oy + 2, 12, 12);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(ox + 3, oy + 3, 4, 10);
    ctx.fillRect(ox + 9, oy + 3, 4, 10);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(ox + 7, oy + 3, 2, 10);
  }
  // 142: Conveyor
  {
    const [ox, oy] = tileOrigin(142);
    ctx.fillStyle = '#334155';
    ctx.fillRect(ox + 2, oy + 3, 12, 10);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(ox + 3, oy + 4, 10, 8);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ox + 5, oy + 5, 2, 6);
    ctx.fillRect(ox + 7, oy + 6, 2, 4);
    ctx.fillRect(ox + 9, oy + 7, 2, 2);
  }
  // 143: Drill
  {
    const [ox, oy] = tileOrigin(143);
    ctx.fillStyle = '#92400e';
    ctx.fillRect(ox + 2, oy + 4, 7, 8);
    ctx.fillStyle = '#d97706';
    ctx.fillRect(ox + 3, oy + 5, 5, 6);
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(ox + 9, oy + 5, 3, 6);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(ox + 12, oy + 6, 2, 4);
    ctx.fillRect(ox + 14, oy + 7, 1, 2);
  }
  // 144: Robot Arm
  {
    const [ox, oy] = tileOrigin(144);
    ctx.fillStyle = '#334155';
    ctx.fillRect(ox + 5, oy + 10, 6, 4);
    ctx.fillStyle = '#d97706';
    ctx.fillRect(ox + 6, oy + 6, 4, 5);
    ctx.fillRect(ox + 4, oy + 4, 8, 3);
    ctx.fillStyle = '#10b981';
    ctx.fillRect(ox + 11, oy + 3, 3, 5);
    ctx.fillStyle = '#a7f3d0';
    ctx.fillRect(ox + 12, oy + 4, 1, 3);
  }
  // 145: Fish Trap
  {
    const [ox, oy] = tileOrigin(145);
    ctx.fillStyle = '#78350f';
    ctx.fillRect(ox + 3, oy + 4, 10, 9);
    ctx.fillStyle = '#0891b2';
    ctx.fillRect(ox + 4, oy + 5, 8, 7);
    ctx.fillStyle = '#b45309';
    ctx.fillRect(ox + 6, oy + 4, 1, 9);
    ctx.fillRect(ox + 9, oy + 4, 1, 9);
    ctx.fillRect(ox + 3, oy + 8, 10, 1);
  }
  // 146..150: Ore Boulders (Copper, Tin, Iron, Gold, Crimson)
  const boulders: [number, string, string][] = [
    [146, '#e07a3c', '#fdba74'],
    [147, '#b0c4ce', '#f1f5f9'],
    [148, '#9aa6c4', '#dbeafe'],
    [149, '#facc15', '#fef9c3'],
    [150, '#ef4444', '#fecaca'],
  ];
  for (const [tileIdx, oreHex, gleamHex] of boulders) {
    const [ox, oy] = tileOrigin(tileIdx);
    ctx.fillStyle = '#334155';
    ctx.fillRect(ox + 2, oy + 4, 12, 10);
    ctx.fillRect(ox + 4, oy + 2, 8, 12);
    ctx.fillStyle = oreHex;
    ctx.fillRect(ox + 4, oy + 4, 4, 4);
    ctx.fillRect(ox + 9, oy + 6, 4, 4);
    ctx.fillRect(ox + 5, oy + 9, 4, 3);
    ctx.fillStyle = gleamHex;
    ctx.fillRect(ox + 5, oy + 5, 2, 1);
    ctx.fillRect(ox + 10, oy + 7, 2, 1);
  }

  // ===== PHASE 5 TILES & ICONS (151..173) =====
  // 151: Feeding Trough
  {
    const [ox, oy] = tileOrigin(151);
    ctx.fillStyle = '#78350f';
    ctx.fillRect(ox + 2, oy + 5, 12, 8);
    ctx.fillStyle = '#b45309';
    ctx.fillRect(ox + 3, oy + 6, 10, 6);
    ctx.fillStyle = '#eab308';
    ctx.fillRect(ox + 4, oy + 7, 8, 3);
    ctx.fillStyle = '#84cc16';
    ctx.fillRect(ox + 5, oy + 6, 3, 2);
    ctx.fillRect(ox + 9, oy + 7, 2, 2);
  }
  // 152: Hardened Sap (Amber glow)
  {
    const [ox, oy] = tileOrigin(152);
    ctx.fillStyle = '#92400e';
    ctx.fillRect(ox + 4, oy + 5, 8, 9);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ox + 5, oy + 4, 6, 9);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(ox + 6, oy + 5, 3, 4);
    ctx.fillStyle = '#a3e635';
    ctx.fillRect(ox + 11, oy + 3, 2, 2);
    ctx.fillRect(ox + 3, oy + 4, 2, 2);
  }
  // 153..155: Bombs (Basic, Large, Void)
  const bombSpecs: [number, string, string, string][] = [
    [153, '#334155', '#f97316', '#fde047'],
    [154, '#7f1d1d', '#ef4444', '#fef08a'],
    [155, '#3b0764', '#a855f7', '#e879f9'],
  ];
  for (const [tileIdx, bodyHex, bandHex, sparkHex] of bombSpecs) {
    const [ox, oy] = tileOrigin(tileIdx);
    ctx.fillStyle = bodyHex;
    ctx.fillRect(ox + 4, oy + 6, 8, 8);
    ctx.fillRect(ox + 5, oy + 5, 6, 10);
    ctx.fillStyle = bandHex;
    ctx.fillRect(ox + 4, oy + 9, 8, 2);
    ctx.fillStyle = '#d6d3d1';
    ctx.fillRect(ox + 7, oy + 3, 2, 2);
    ctx.fillStyle = sparkHex;
    ctx.fillRect(ox + 9, oy + 2, 3, 2);
  }
  // 156: Ranch Milk
  {
    const [ox, oy] = tileOrigin(156);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(ox + 5, oy + 5, 6, 9);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(ox + 6, oy + 6, 4, 7);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(ox + 6, oy + 3, 4, 2);
    ctx.fillRect(ox + 5, oy + 9, 6, 2);
  }
  // 157: Ranch Wool
  {
    const [ox, oy] = tileOrigin(157);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(ox + 3, oy + 5, 10, 8);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(ox + 4, oy + 4, 8, 8);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(ox + 6, oy + 6, 4, 4);
  }
  // 158: Ranch Shell Plate
  {
    const [ox, oy] = tileOrigin(158);
    ctx.fillStyle = '#365314';
    ctx.fillRect(ox + 3, oy + 4, 10, 9);
    ctx.fillStyle = '#65a30d';
    ctx.fillRect(ox + 4, oy + 5, 8, 7);
    ctx.fillStyle = '#bef264';
    ctx.fillRect(ox + 5, oy + 6, 6, 2);
    ctx.fillRect(ox + 5, oy + 9, 6, 1);
  }
  // 159: Ranch Egg
  {
    const [ox, oy] = tileOrigin(159);
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(ox + 5, oy + 4, 6, 9);
    ctx.fillRect(ox + 4, oy + 6, 8, 6);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ox + 6, oy + 6, 2, 2);
    ctx.fillRect(ox + 9, oy + 9, 2, 2);
  }
  // 160: Ranch Mucus Amber
  {
    const [ox, oy] = tileOrigin(160);
    ctx.fillStyle = '#b45309';
    ctx.fillRect(ox + 4, oy + 5, 8, 8);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ox + 5, oy + 4, 6, 8);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(ox + 6, oy + 5, 2, 3);
  }
  // 161: Ranch Prism Dust
  {
    const [ox, oy] = tileOrigin(161);
    ctx.fillStyle = '#a855f7';
    ctx.fillRect(ox + 5, oy + 6, 6, 6);
    ctx.fillStyle = '#e879f9';
    ctx.fillRect(ox + 4, oy + 4, 3, 3);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(ox + 9, oy + 4, 3, 3);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(ox + 7, oy + 8, 2, 2);
  }
  // 162: Ranch Kelp Pearl
  {
    const [ox, oy] = tileOrigin(162);
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(ox + 4, oy + 4, 8, 8);
    ctx.fillStyle = '#7dd3fc';
    ctx.fillRect(ox + 5, oy + 5, 6, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 6, oy + 5, 2, 2);
  }
  // 163: Live Bug
  {
    const [ox, oy] = tileOrigin(163);
    ctx.fillStyle = '#4d7c0f';
    ctx.fillRect(ox + 4, oy + 6, 8, 6);
    ctx.fillStyle = '#a3e635';
    ctx.fillRect(ox + 5, oy + 5, 6, 5);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(ox + 10, oy + 7, 2, 2);
  }
  // 164: Glow Kelp
  {
    const [ox, oy] = tileOrigin(164);
    ctx.fillStyle = '#0f766e';
    ctx.fillRect(ox + 5, oy + 3, 3, 11);
    ctx.fillRect(ox + 9, oy + 4, 3, 10);
    ctx.fillStyle = '#2dd4bf';
    ctx.fillRect(ox + 6, oy + 4, 2, 7);
    ctx.fillRect(ox + 10, oy + 6, 2, 6);
  }
  // 165: Berry Seed & 166: Kelp Seed
  {
    const [ox, oy] = tileOrigin(165);
    ctx.fillStyle = '#9f1239';
    ctx.fillRect(ox + 4, oy + 7, 3, 4);
    ctx.fillRect(ox + 9, oy + 6, 3, 4);
    ctx.fillStyle = '#fb7185';
    ctx.fillRect(ox + 6, oy + 4, 4, 5);
  }
  {
    const [ox, oy] = tileOrigin(166);
    ctx.fillStyle = '#115e59';
    ctx.fillRect(ox + 4, oy + 7, 3, 4);
    ctx.fillRect(ox + 9, oy + 6, 3, 4);
    ctx.fillStyle = '#2dd4bf';
    ctx.fillRect(ox + 6, oy + 4, 4, 5);
  }
  // 167: Ancient Gem
  {
    const [ox, oy] = tileOrigin(167);
    ctx.fillStyle = '#be185d';
    ctx.fillRect(ox + 4, oy + 5, 8, 6);
    ctx.fillRect(ox + 6, oy + 3, 4, 10);
    ctx.fillStyle = '#f472b6';
    ctx.fillRect(ox + 6, oy + 5, 4, 5);
    ctx.fillStyle = '#fbcfe8';
    ctx.fillRect(ox + 6, oy + 4, 2, 2);
  }
  // 168: Abyssal Rainbow Fish
  {
    const [ox, oy] = tileOrigin(168);
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(ox + 3, oy + 6, 8, 5);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(ox + 4, oy + 5, 6, 5);
    ctx.fillStyle = '#f472b6';
    ctx.fillRect(ox + 11, oy + 5, 3, 6);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(ox + 6, oy + 7, 2, 2);
  }
  // 173: Void Core Key
  {
    const [ox, oy] = tileOrigin(173);
    ctx.fillStyle = '#4c1d95';
    ctx.fillRect(ox + 3, oy + 3, 10, 10);
    ctx.fillStyle = '#a855f7';
    ctx.fillRect(ox + 5, oy + 5, 6, 6);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(ox + 7, oy + 6, 2, 4);
    ctx.fillRect(ox + 6, oy + 7, 4, 2);
  }

  // 192: Wood Log
  {
    const [ox, oy] = tileOrigin(192);
    ctx.fillStyle = '#5c3a1e';
    ctx.fillRect(ox + 2, oy + 5, 12, 7);
    ctx.fillStyle = '#8b5a2b';
    ctx.fillRect(ox + 3, oy + 6, 8, 5);
    ctx.fillStyle = '#d6a46c';
    ctx.fillRect(ox + 11, oy + 6, 2, 5);
    ctx.fillStyle = '#a16207';
    ctx.fillRect(ox + 12, oy + 7, 1, 3);
  }
  // 193..196: Late-game Ingots (Azure, Stardust, Solar, Void)
  const lateIngots: [number, string, string][] = [
    [193, '#38bdf8', '#0284c7'],
    [194, '#c084fc', '#7e22ce'],
    [195, '#fde047', '#ca8a04'],
    [196, '#8b5cf6', '#4c1d95'],
  ];
  for (const [tileIdx, mainHex, darkHex] of lateIngots) {
    const [ox, oy] = tileOrigin(tileIdx);
    ctx.fillStyle = darkHex;
    ctx.fillRect(ox + 2, oy + 6, 12, 6);
    ctx.fillStyle = mainHex;
    ctx.fillRect(ox + 3, oy + 5, 10, 5);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 4, oy + 6, 5, 1);
  }
  // 197, 199, 200: Ranged Bows (Copper, Crimson, Solar)
  const bows: [number, string, string][] = [
    [197, '#e07a3c', '#fde68a'],
    [199, '#ef4444', '#fca5a5'],
    [200, '#fde047', '#ffffff'],
  ];
  for (const [tileIdx, limbHex, stringHex] of bows) {
    const [ox, oy] = tileOrigin(tileIdx);
    ctx.fillStyle = limbHex;
    ctx.fillRect(ox + 5, oy + 2, 3, 2);
    ctx.fillRect(ox + 8, oy + 3, 2, 2);
    ctx.fillRect(ox + 9, oy + 5, 2, 6);
    ctx.fillRect(ox + 8, oy + 11, 2, 2);
    ctx.fillRect(ox + 5, oy + 12, 3, 2);
    ctx.fillStyle = stringHex;
    ctx.fillRect(ox + 5, oy + 3, 1, 10);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(ox + 4, oy + 7, 8, 2);
  }
  // 198: Crimson Blade
  {
    const [ox, oy] = tileOrigin(198);
    ctx.fillStyle = '#7f1d1d';
    ctx.fillRect(ox + 3, oy + 11, 3, 3);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ox + 5, oy + 9, 4, 2);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(ox + 7, oy + 4, 4, 6);
    ctx.fillRect(ox + 9, oy + 2, 4, 4);
    ctx.fillStyle = '#fecaca';
    ctx.fillRect(ox + 9, oy + 3, 2, 5);
  }

  // Generate 1:1 HUD icon data URLs from the exact same atlas!
  const iconUrls = new Map<string, string>();
  const iconCanvas = document.createElement('canvas');
  iconCanvas.width = TILE_PX;
  iconCanvas.height = TILE_PX;
  const iconCtx = iconCanvas.getContext('2d')!;
  iconCtx.imageSmoothingEnabled = false;

  const tileIconDataUrls = new Map<number, string>();
  for (const item of ALL_ITEMS) {
    let url = tileIconDataUrls.get(item.iconTile);
    if (!url) {
      const [ox, oy] = tileOrigin(item.iconTile);
      iconCtx.clearRect(0, 0, TILE_PX, TILE_PX);
      iconCtx.drawImage(canvas, ox, oy, TILE_PX, TILE_PX, 0, 0, TILE_PX, TILE_PX);
      url = iconCanvas.toDataURL('image/png');
      tileIconDataUrls.set(item.iconTile, url);
    }
    iconUrls.set(item.id, url);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.anisotropy = Math.min(maxAnisotropy, 4);
  texture.needsUpdate = true;

  // Three.js UV origin is bottom-left; canvas origin is top-left -> flip V cleanly
  const invGrid = 1 / ATLAS_GRID;
  const pad = 0.0005;
  const computeUvRect = (tileIndex: number): [number, number, number, number] => {
    const col = tileIndex % ATLAS_GRID;
    const row = Math.floor(tileIndex / ATLAS_GRID);
    const u0 = col * invGrid + pad;
    const u1 = (col + 1) * invGrid - pad;
    const v1 = 1 - row * invGrid - pad;
    const v0 = 1 - (row + 1) * invGrid + pad;
    return [u0, v0, u1, v1];
  };
  const totalSlots = ATLAS_GRID * ATLAS_GRID;
  const uvRectCache: [number, number, number, number][] = new Array(totalSlots);
  for (let i = 0; i < totalSlots; i++) {
    uvRectCache[i] = computeUvRect(i);
  }
  const getUvRect = (tileIndex: number): [number, number, number, number] => {
    if (tileIndex >= 0 && tileIndex < totalSlots) {
      return uvRectCache[tileIndex];
    }
    return computeUvRect(tileIndex);
  };

  return {
    texture,
    iconUrls,
    getUvRect,
    dispose: () => {
      texture.dispose();
    },
  };
}
