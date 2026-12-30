import * as THREE from 'three';

export type FloatingTextKind =
  | 'normal'
  | 'crit'
  | 'player_hurt'
  | 'guard'
  | 'heal'
  | 'max_hp'
  | 'resisted';

interface FloatingTextItem {
  active: boolean;
  wx: number;
  wy: number;
  wz: number;
  vx: number;
  vy: number;
  vz: number;
  text: string;
  kind: FloatingTextKind;
  age: number;
  maxAge: number;
  order: number;
}

const MAX_FLOATING_TEXTS = 48;

interface KindStyle {
  fill: string;
  stroke: string;
  fontSize: number;
  bold: boolean;
  duration: number;
  riseSpeed: number;
  popScale: number;
}

const KIND_STYLES: Record<FloatingTextKind, KindStyle> = {
  normal: {
    fill: '#f8fafc',
    stroke: 'rgba(10, 14, 22, 0.92)',
    fontSize: 15,
    bold: true,
    duration: 0.72,
    riseSpeed: 1.45,
    popScale: 1.12,
  },
  crit: {
    fill: '#fde047',
    stroke: 'rgba(42, 18, 4, 0.95)',
    fontSize: 20,
    bold: true,
    duration: 0.88,
    riseSpeed: 1.75,
    popScale: 1.38,
  },
  player_hurt: {
    fill: '#f87171',
    stroke: 'rgba(35, 8, 8, 0.95)',
    fontSize: 17,
    bold: true,
    duration: 0.82,
    riseSpeed: 1.45,
    popScale: 1.22,
  },
  guard: {
    fill: '#38bdf8',
    stroke: 'rgba(7, 25, 42, 0.95)',
    fontSize: 15,
    bold: true,
    duration: 0.82,
    riseSpeed: 1.4,
    popScale: 1.18,
  },
  heal: {
    fill: '#4ade80',
    stroke: 'rgba(6, 30, 16, 0.94)',
    fontSize: 16,
    bold: true,
    duration: 0.86,
    riseSpeed: 1.3,
    popScale: 1.18,
  },
  max_hp: {
    fill: '#facc15',
    stroke: 'rgba(38, 24, 4, 0.96)',
    fontSize: 18,
    bold: true,
    duration: 1.15,
    riseSpeed: 1.15,
    popScale: 1.3,
  },
  resisted: {
    fill: '#94a3b8',
    stroke: 'rgba(10, 14, 22, 0.92)',
    fontSize: 13,
    bold: true,
    duration: 0.68,
    riseSpeed: 1.15,
    popScale: 1.08,
  },
};

/**
 * Lightweight 2D Canvas overlay mounted over the Three.js WebGL viewport that
 * projects 3D world-space combat/healing/mining feedback texts to 2D screen space
 * using a fixed-size zero-GC object pool.
 */
export class FloatingTextOverlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly pool: FloatingTextItem[];
  private readonly scratchVec = new THREE.Vector3();
  private width = 1;
  private height = 1;
  private dpr = 1;
  private spawnSeq = 0;
  private activeCount = 0;
  private needsClear = false;

  constructor(container: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('data-testid', 'floating-text-overlay');
    this.canvas.style.position = 'absolute';
    this.canvas.style.inset = '0';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.pointerEvents = 'none';
    this.canvas.style.zIndex = '5';
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    this.pool = new Array<FloatingTextItem>(MAX_FLOATING_TEXTS);
    for (let i = 0; i < MAX_FLOATING_TEXTS; i++) {
      this.pool[i] = {
        active: false,
        wx: 0,
        wy: 0,
        wz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        text: '',
        kind: 'normal',
        age: 0,
        maxAge: 0.75,
        order: 0,
      };
    }
  }

  public resize(width: number, height: number, dpr = Math.min(window.devicePixelRatio || 1, 2)): void {
    const safeW = Math.max(1, Math.floor(width));
    const safeH = Math.max(1, Math.floor(height));
    const safeDpr = Math.max(0.5, Math.min(2, dpr));
    const targetW = Math.round(safeW * safeDpr);
    const targetH = Math.round(safeH * safeDpr);
    if (
      safeW === this.width &&
      safeH === this.height &&
      safeDpr === this.dpr &&
      this.canvas.width === targetW &&
      this.canvas.height === targetH
    ) {
      return;
    }
    this.width = safeW;
    this.height = safeH;
    this.dpr = safeDpr;
    this.canvas.width = targetW;
    this.canvas.height = targetH;
  }

  public spawn(wx: number, wy: number, wz: number, text: string, kind: FloatingTextKind): void {
    if (!text) return;

    // Acquire an inactive slot, or recycle the oldest active slot
    let slot = this.pool[0];
    let foundFree = false;
    let oldestOrder = Number.POSITIVE_INFINITY;

    for (let i = 0; i < MAX_FLOATING_TEXTS; i++) {
      const candidate = this.pool[i];
      if (!candidate.active) {
        slot = candidate;
        foundFree = true;
        break;
      }
      if (candidate.order < oldestOrder) {
        oldestOrder = candidate.order;
        slot = candidate;
      }
    }

    const style = KIND_STYLES[kind];
    const jitterAngle = ((this.spawnSeq * 1.6180339) % 1) * Math.PI * 2;
    const jitterR = kind === 'crit' ? 0.24 : 0.18;

    slot.active = true;
    slot.wx = wx + Math.cos(jitterAngle) * jitterR;
    slot.wy = wy;
    slot.wz = wz + Math.sin(jitterAngle) * jitterR * 0.6;
    slot.vx = Math.cos(jitterAngle) * 0.35;
    slot.vy = style.riseSpeed;
    slot.vz = 0;
    slot.text = text;
    slot.kind = kind;
    slot.age = 0;
    slot.maxAge = style.duration;
    slot.order = ++this.spawnSeq;

    if (foundFree) {
      this.activeCount++;
    }
  }

  public updateAndRender(dt: number, camera: THREE.Camera): void {
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.activeCount <= 0) {
      if (this.needsClear) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.needsClear = false;
      }
      return;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    const safeDt = Math.min(0.1, Math.max(0, dt));
    let remaining = 0;

    for (let i = 0; i < MAX_FLOATING_TEXTS; i++) {
      const item = this.pool[i];
      if (!item.active) continue;

      item.age += safeDt;
      if (item.age >= item.maxAge) {
        item.active = false;
        continue;
      }
      remaining++;

      const t = item.age / item.maxAge;
      const damp = Math.max(0.25, 1 - t * 0.72);
      item.wx += item.vx * safeDt * damp;
      item.wy += item.vy * safeDt * damp;
      item.wz += item.vz * safeDt * damp;

      this.scratchVec.set(item.wx, item.wy, item.wz).project(camera);
      if (this.scratchVec.z < -1 || this.scratchVec.z > 1) {
        continue;
      }

      const sx = (this.scratchVec.x * 0.5 + 0.5) * this.width;
      const sy = (-this.scratchVec.y * 0.5 + 0.5) * this.height;
      if (sx < -80 || sx > this.width + 80 || sy < -60 || sy > this.height + 60) {
        continue;
      }

      const style = KIND_STYLES[item.kind];
      // Crisp pop-in during first 16% of lifetime, smooth ease-out fade during last 40%
      let scale = 1;
      if (t < 0.16) {
        const p = t / 0.16;
        scale = 0.8 + (style.popScale - 0.8) * Math.sin(p * Math.PI * 0.5);
      } else if (t < 0.34) {
        const p = (t - 0.16) / 0.18;
        scale = style.popScale + (1 - style.popScale) * p;
      }

      const alpha = t > 0.58 ? Math.max(0, 1 - (t - 0.58) / 0.42) : 1;
      const fontPx = Math.round(style.fontSize * scale);

      ctx.globalAlpha = alpha;
      ctx.font = `${style.bold ? '800 ' : '600 '}${fontPx}px "Inter", "Noto Sans JP", system-ui, sans-serif`;
      ctx.lineWidth = item.kind === 'crit' || item.kind === 'max_hp' ? 4 : 3;
      ctx.strokeStyle = style.stroke;
      ctx.fillStyle = style.fill;
      ctx.strokeText(item.text, sx, sy);
      ctx.fillText(item.text, sx, sy);
    }

    ctx.globalAlpha = 1;
    this.activeCount = remaining;
    this.needsClear = remaining > 0;
  }

  public clear(): void {
    for (let i = 0; i < MAX_FLOATING_TEXTS; i++) {
      this.pool[i].active = false;
    }
    this.activeCount = 0;
    if (this.ctx) {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.needsClear = false;
  }

  public dispose(): void {
    this.clear();
    if (this.canvas.parentElement) {
      this.canvas.parentElement.removeChild(this.canvas);
    }
  }
}
