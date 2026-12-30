import * as THREE from 'three';
import { getCattleSpeciesDef } from '../data/registry';
import { dampAngle, dampScalar } from '../simulation/CharacterMotion';
import { ActiveBomb, CattleColorGene, CattleEntity } from '../types/entity';
import { freezeStaticHierarchy, isWithinRenderRadiusSq } from './RenderOptimizations';

interface CattleVisual {
  root: THREE.Group;
  body: THREE.Group;
  speciesId: string;
  colorGene: CattleColorGene;
  bobPhase: number;
  renderX: number;
  renderY: number;
  renderYaw: number;
  smoothSpeed: number;
}

interface PooledCattleMats {
  bodyMat: THREE.MeshStandardMaterial;
  accentMat: THREE.MeshStandardMaterial;
}

const CATTLE_RENDER_RADIUS_SQ = 28 * 28;
const BOMB_RENDER_RADIUS_SQ = 30 * 30;

function hashIdToPhase(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 6283) / 1000;
}

interface BombVisual {
  root: THREE.Group;
  sphere: THREE.Mesh;
  sphereMat: THREE.MeshStandardMaterial;
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
}

function getGeneTint(gene: CattleColorGene): number | null {
  if (gene === 'golden') return 0xfacc15;
  if (gene === 'prism') return 0xe879f9;
  if (gene === 'abyssal') return 0x38bdf8;
  return null;
}

export class CattleRenderer {
  private scene: THREE.Scene;
  private cattleVisuals = new Map<string, CattleVisual>();
  private matPool = new Map<string, PooledCattleMats>();
  private bombVisuals = new Map<number, BombVisual>();
  private activeCattleIds = new Set<string>();
  private activeBombIds = new Set<number>();

  private bodyGeo = new THREE.BoxGeometry(0.56, 0.36, 0.72);
  private headGeo = new THREE.BoxGeometry(0.32, 0.28, 0.32);
  private wingGeo = new THREE.BoxGeometry(0.58, 0.06, 0.28);
  private eyeGeo = new THREE.BoxGeometry(0.06, 0.06, 0.05);
  private eyeMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
  private outlineMat = new THREE.MeshBasicMaterial({ color: 0x0b0e17, side: THREE.BackSide });
  private shadowGeo = new THREE.PlaneGeometry(0.95, 1.05);
  private shadowMat: THREE.MeshBasicMaterial;
  private bombGeo = new THREE.SphereGeometry(0.28, 12, 10);
  private ringGeo = new THREE.RingGeometry(0.88, 1.0, 24);

  constructor(scene: THREE.Scene, contactShadowTexture?: THREE.Texture) {
    this.scene = scene;
    this.ringGeo.rotateX(-Math.PI / 2);
    this.shadowGeo.rotateX(-Math.PI / 2);
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: contactShadowTexture,
      color: contactShadowTexture ? 0xffffff : 0x000000,
      transparent: true,
      opacity: contactShadowTexture ? 0.65 : 0.35,
      depthWrite: false,
    });
  }

  private getOrCreateMaterials(
    speciesId: string,
    colorGene: CattleColorGene,
  ): PooledCattleMats {
    const key = `${speciesId}:${colorGene}`;
    let entry = this.matPool.get(key);
    if (entry) return entry;

    const sp = getCattleSpeciesDef(speciesId);
    const geneTint = getGeneTint(colorGene);
    const primaryColor = geneTint ?? new THREE.Color(sp?.primaryHex ?? '#e2d4c0').getHex();
    const accentColor = new THREE.Color(sp?.accentHex ?? '#8c5a3c').getHex();

    const bodyMat = new THREE.MeshStandardMaterial({
      color: primaryColor,
      emissive: geneTint ? new THREE.Color(geneTint) : new THREE.Color(0x000000),
      emissiveIntensity: geneTint ? 0.28 : 0,
      roughness: 0.55,
      metalness: geneTint ? 0.35 : 0.08,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: accentColor,
      roughness: 0.65,
    });
    entry = { bodyMat, accentMat };
    this.matPool.set(key, entry);
    return entry;
  }

  private buildCattleVisual(c: CattleEntity): CattleVisual {
    const sp = getCattleSpeciesDef(c.speciesId);
    const { bodyMat, accentMat } = this.getOrCreateMaterials(c.speciesId, c.colorGene);
    const root = new THREE.Group();
    const shadow = new THREE.Mesh(this.shadowGeo, this.shadowMat);
    shadow.position.y = 0.018;
    root.add(shadow);

    const body = new THREE.Group();
    root.add(body);

    const torso = new THREE.Mesh(this.bodyGeo, bodyMat);
    torso.position.y = 0.28;
    body.add(torso);
    const torsoOutline = new THREE.Mesh(this.bodyGeo, this.outlineMat);
    torsoOutline.position.y = 0.28;
    torsoOutline.scale.set(1.07, 1.08, 1.06);
    body.add(torsoOutline);

    const head = new THREE.Mesh(this.headGeo, accentMat);
    head.position.set(0, 0.36, 0.44);
    body.add(head);
    const headOutline = new THREE.Mesh(this.headGeo, this.outlineMat);
    headOutline.position.set(0, 0.36, 0.44);
    headOutline.scale.set(1.09, 1.09, 1.09);
    body.add(headOutline);

    const eyeL = new THREE.Mesh(this.eyeGeo, this.eyeMat);
    eyeL.position.set(-0.1, 0.4, 0.6);
    body.add(eyeL);

    const eyeR = new THREE.Mesh(this.eyeGeo, this.eyeMat);
    eyeR.position.set(0.1, 0.4, 0.6);
    body.add(eyeR);

    if (sp?.feedType === 'bug' && c.speciesId === 'moth_prism') {
      const wing = new THREE.Mesh(this.wingGeo, accentMat);
      wing.position.set(0, 0.42, -0.04);
      body.add(wing);
    } else if (sp?.feedType === 'kelp') {
      const fin = new THREE.Mesh(this.wingGeo, accentMat);
      fin.rotation.z = Math.PI / 2;
      fin.scale.set(0.6, 1, 0.8);
      fin.position.set(0, 0.52, -0.08);
      body.add(fin);
    }

    // Freeze static child part matrices; only root and body animate per frame
    freezeStaticHierarchy(root, new Set<THREE.Object3D>([root, body]));

    this.scene.add(root);
    return {
      root,
      body,
      speciesId: c.speciesId,
      colorGene: c.colorGene,
      bobPhase: hashIdToPhase(c.id),
      renderX: c.x,
      renderY: c.y,
      renderYaw: Math.atan2(Math.cos(c.wanderAngle), Math.sin(c.wanderAngle)),
      smoothSpeed: 0,
    };
  }

  public syncCattle(
    cattle: CattleEntity[],
    elapsedSec: number,
    dt = 1 / 60,
    focusX?: number,
    focusZ?: number,
  ): void {
    if (cattle.length === 0 && this.cattleVisuals.size === 0) return;
    const active = this.activeCattleIds;
    active.clear();
    const safeDt = Math.max(0.001, dt);
    const useCull = focusX !== undefined && focusZ !== undefined;

    for (const c of cattle) {
      active.add(c.id);
      let vis = this.cattleVisuals.get(c.id);
      if (vis && (vis.speciesId !== c.speciesId || vis.colorGene !== c.colorGene)) {
        this.scene.remove(vis.root);
        this.cattleVisuals.delete(c.id);
        vis = undefined;
      }
      if (useCull && !isWithinRenderRadiusSq(c.x, c.y, focusX, focusZ, CATTLE_RENDER_RADIUS_SQ)) {
        if (vis) vis.root.visible = false;
        continue;
      }
      if (!vis) {
        vis = this.buildCattleVisual(c);
        this.cattleVisuals.set(c.id, vis);
      }

      vis.root.visible = true;
      const prevX = vis.renderX;
      const prevY = vis.renderY;
      if (Math.hypot(c.x - vis.renderX, c.y - vis.renderY) > 4) {
        vis.renderX = c.x;
        vis.renderY = c.y;
        vis.smoothSpeed = 0;
      } else {
        vis.renderX = dampScalar(vis.renderX, c.x, 14, safeDt);
        vis.renderY = dampScalar(vis.renderY, c.y, 14, safeDt);
        const instSpeed = Math.hypot(vis.renderX - prevX, vis.renderY - prevY) / safeDt;
        vis.smoothSpeed = dampScalar(vis.smoothSpeed, instSpeed, 10, safeDt);
      }

      const targetYaw = Math.atan2(Math.cos(c.wanderAngle), Math.sin(c.wanderAngle));
      vis.renderYaw = dampAngle(vis.renderYaw, targetYaw, 10, safeDt).angle;

      const moveBlend = Math.min(1, vis.smoothSpeed / 1.8);
      const walkBob = Math.abs(Math.sin(elapsedSec * 5.2 + vis.bobPhase)) * 0.055 * moveBlend;
      const idleBreath = Math.sin(elapsedSec * 2.2 + vis.bobPhase) * 0.015 * (1 - moveBlend);
      const waddleRoll = Math.sin(elapsedSec * 5.2 + vis.bobPhase) * 0.065 * moveBlend;

      vis.root.position.set(vis.renderX, 0, vis.renderY);
      const baseScale = c.isBaby ? 0.58 : 0.96;
      const breathScale = 1 + idleBreath;
      vis.body.scale.set(baseScale / breathScale, baseScale * breathScale, baseScale);
      vis.body.position.y = walkBob;
      vis.body.rotation.set(0, vis.renderYaw, waddleRoll);
    }

    for (const [id, vis] of this.cattleVisuals.entries()) {
      if (!active.has(id)) {
        this.scene.remove(vis.root);
        this.cattleVisuals.delete(id);
      }
    }
  }

  public syncBombs(
    bombs: ActiveBomb[],
    elapsedSec: number,
    focusX?: number,
    focusZ?: number,
    reducedMotion = false,
  ): void {
    if (bombs.length === 0 && this.bombVisuals.size === 0) return;
    const active = this.activeBombIds;
    active.clear();
    const useCull = focusX !== undefined && focusZ !== undefined;

    for (const b of bombs) {
      active.add(b.uid);
      let vis = this.bombVisuals.get(b.uid);
      if (useCull && !isWithinRenderRadiusSq(b.x, b.y, focusX, focusZ, BOMB_RENDER_RADIUS_SQ)) {
        if (vis) vis.root.visible = false;
        continue;
      }
      if (!vis) {
        const root = new THREE.Group();
        const sphereMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(b.colorHex),
          emissive: new THREE.Color(b.colorHex),
          emissiveIntensity: 0.5,
          roughness: 0.35,
          metalness: 0.4,
        });
        const sphere = new THREE.Mesh(this.bombGeo, sphereMat);
        sphere.position.y = 0.3;
        root.add(sphere);

        const ringMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(b.colorHex),
          transparent: true,
          opacity: 0.5,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const ring = new THREE.Mesh(this.ringGeo, ringMat);
        ring.position.y = 0.05;
        ring.scale.setScalar(b.radius);
        ring.updateMatrix();
        ring.matrixAutoUpdate = false;
        root.add(ring);

        this.scene.add(root);
        vis = { root, sphere, sphereMat, ring, ringMat };
        this.bombVisuals.set(b.uid, vis);
      }

      vis.root.visible = true;
      vis.root.position.set(b.x, 0, b.y);
      const progress = Math.max(0, Math.min(1, 1 - b.fuseRemainingSec / Math.max(0.1, b.maxFuseSec)));
      const flash = reducedMotion
        ? progress
        : 0.5 + Math.sin(elapsedSec * (14 + progress * 28)) * 0.5;
      vis.sphereMat.emissiveIntensity = 0.45 + flash * (reducedMotion ? 0.9 : 1.6);
      vis.ringMat.opacity = 0.25 + flash * (reducedMotion ? 0.3 : 0.45);
      const pulse = 1 + progress * 0.24 + (reducedMotion ? 0 : flash * 0.08);
      vis.sphere.scale.setScalar(pulse);
    }

    for (const [uid, vis] of this.bombVisuals.entries()) {
      if (!active.has(uid)) {
        this.scene.remove(vis.root);
        vis.sphereMat.dispose();
        vis.ringMat.dispose();
        this.bombVisuals.delete(uid);
      }
    }
  }

  public dispose(): void {
    for (const vis of this.cattleVisuals.values()) {
      this.scene.remove(vis.root);
    }
    this.cattleVisuals.clear();
    for (const entry of this.matPool.values()) {
      entry.bodyMat.dispose();
      entry.accentMat.dispose();
    }
    this.matPool.clear();
    for (const vis of this.bombVisuals.values()) {
      this.scene.remove(vis.root);
      vis.sphereMat.dispose();
      vis.ringMat.dispose();
    }
    this.bombVisuals.clear();
    this.bodyGeo.dispose();
    this.headGeo.dispose();
    this.wingGeo.dispose();
    this.eyeGeo.dispose();
    this.eyeMat.dispose();
    this.outlineMat.dispose();
    this.shadowGeo.dispose();
    this.shadowMat.dispose();
    this.bombGeo.dispose();
    this.ringGeo.dispose();
  }
}
