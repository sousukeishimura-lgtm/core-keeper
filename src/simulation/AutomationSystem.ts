import { AUTOMATION_CONFIG, getItemDef, getWallDef } from '../data/registry';
import {
  AutoFurnaceState,
  AutomationArmHud,
  AutomationBoulderHud,
  AutomationDevice,
  AutomationDeviceKind,
  AutomationFurnaceHud,
  AutomationHudSummary,
  DroppedItem,
  OreBoulderEntity,
  SavedAutomationData,
} from '../types/entity';
import { ChestEntity } from '../types/item';
import { Direction, OverlayId, WallId } from '../types/world';

export const DIR_DX: readonly [number, number, number, number] = [0, 1, 0, -1];
export const DIR_DY: readonly [number, number, number, number] = [-1, 0, 1, 0];
export const DIR_LABELS: readonly [string, string, string, string] = ['北 (↑)', '東 (→)', '南 (↓)', '西 (←)'];

const VALID_DEVICE_KINDS = new Set<AutomationDeviceKind>([
  'wire',
  'generator',
  'lever',
  'pressure_plate',
  'kinetic_dynamo',
  'logic_circuit',
  'cross_circuit',
  'delay_circuit',
  'electric_lamp',
  'electric_door',
  'conveyor',
  'drill',
  'robot_arm',
  'fish_trap',
]);

export function tileKey(tx: number, ty: number): string {
  return `${tx},${ty}`;
}

export function oppositeDir(dir: Direction): Direction {
  return ((dir + 2) & 3) as Direction;
}

export function rotateDirCW(dir: Direction): Direction {
  return ((dir + 1) & 3) as Direction;
}

export function overlayToDeviceKind(overlayId: OverlayId): AutomationDeviceKind | null {
  switch (overlayId) {
    case OverlayId.Wire:
      return 'wire';
    case OverlayId.Generator:
      return 'generator';
    case OverlayId.Lever:
      return 'lever';
    case OverlayId.PressurePlate:
      return 'pressure_plate';
    case OverlayId.KineticDynamo:
      return 'kinetic_dynamo';
    case OverlayId.LogicCircuit:
      return 'logic_circuit';
    case OverlayId.CrossCircuit:
      return 'cross_circuit';
    case OverlayId.DelayCircuit:
      return 'delay_circuit';
    case OverlayId.ElectricLamp:
      return 'electric_lamp';
    case OverlayId.ElectricDoor:
      return 'electric_door';
    case OverlayId.Conveyor:
      return 'conveyor';
    case OverlayId.Drill:
      return 'drill';
    case OverlayId.RobotArm:
      return 'robot_arm';
    case OverlayId.FishTrap:
      return 'fish_trap';
    default:
      return null;
  }
}

export function deviceKindToOverlay(kind: AutomationDeviceKind): OverlayId {
  switch (kind) {
    case 'wire':
      return OverlayId.Wire;
    case 'generator':
      return OverlayId.Generator;
    case 'lever':
      return OverlayId.Lever;
    case 'pressure_plate':
      return OverlayId.PressurePlate;
    case 'kinetic_dynamo':
      return OverlayId.KineticDynamo;
    case 'logic_circuit':
      return OverlayId.LogicCircuit;
    case 'cross_circuit':
      return OverlayId.CrossCircuit;
    case 'delay_circuit':
      return OverlayId.DelayCircuit;
    case 'electric_lamp':
      return OverlayId.ElectricLamp;
    case 'electric_door':
      return OverlayId.ElectricDoor;
    case 'conveyor':
      return OverlayId.Conveyor;
    case 'drill':
      return OverlayId.Drill;
    case 'robot_arm':
      return OverlayId.RobotArm;
    case 'fish_trap':
      return OverlayId.FishTrap;
  }
}

export function boulderOverlayToOre(overlayId: OverlayId): string | null {
  const map = AUTOMATION_CONFIG.boulderOreMap as Record<string, string>;
  return map[String(overlayId)] ?? null;
}

export function oreToBoulderOverlay(oreItemId: string): OverlayId {
  switch (oreItemId) {
    case 'tin_ore':
      return OverlayId.OreBoulderTin;
    case 'iron_ore':
      return OverlayId.OreBoulderIron;
    case 'gold_ore':
      return OverlayId.OreBoulderGold;
    case 'crimson_ore':
      return OverlayId.OreBoulderCrimson;
    default:
      return OverlayId.OreBoulderCopper;
  }
}

export function getSmeltedIngotId(oreItemId: string): string | null {
  const map = AUTOMATION_CONFIG.oreToIngot as Record<string, string>;
  return map[oreItemId] ?? null;
}

/**
 * Exact Drill diminishing returns formula:
 * 1 drill = 27/h, 4 drills = 21.85/h each (total 87.4/h -> 1,800 reserve depleted in ~20.6h).
 */
export function getDrillHourlyRate(drillCount: number): number {
  const maxN = AUTOMATION_CONFIG.boulder.maxDrillsPerBoulder;
  const r1 = AUTOMATION_CONFIG.boulder.drillSingleRatePerHour;
  const rMax = AUTOMATION_CONFIG.boulder.drillMaxRatePerHour;
  const n = Math.max(1, Math.min(maxN, Math.floor(drillCount)));
  if (maxN <= 1) return r1;
  return r1 - ((r1 - rMax) / (maxN - 1)) * (n - 1);
}

/**
 * Electric lamp intensity multiplier (0..1):
 * power === 0 -> 0
 * power 1..5 (weak signal) -> linearly dimmed (1/6 .. 5/6)
 * power >= 6 -> 1.0 (full brightness)
 */
export function getLampLightFactor(power: number): number {
  if (power <= 0) return 0;
  const weakMax = AUTOMATION_CONFIG.power.weakSignalThreshold;
  if (power <= weakMax) {
    return power / (weakMax + 1);
  }
  return 1.0;
}

export function hasItemMetadata(item: {
  durability?: number;
  maxDurability?: number;
  reinforced?: boolean;
  cookedData?: unknown;
}): boolean {
  return (
    item.durability !== undefined ||
    item.maxDurability !== undefined ||
    Boolean(item.reinforced) ||
    Boolean(item.cookedData)
  );
}

export function extractPlainItemFromChest(
  chest: ChestEntity,
  filterItemId: string | null,
): string | null {
  for (let i = 0; i < chest.slots.length; i++) {
    const s = chest.slots[i];
    if (!s || s.count <= 0) continue;
    if (hasItemMetadata(s)) continue;
    if (filterItemId && s.itemId !== filterItemId) continue;
    const id = s.itemId;
    s.count--;
    if (s.count <= 0) chest.slots[i] = null;
    return id;
  }
  return null;
}

export interface AutomationTickContext {
  droppedItems: DroppedItem[];
  chests: Map<string, ChestEntity>;
  actors: { x: number; y: number }[];
  spawnDrop: (itemId: string, count: number, x: number, y: number) => void;
  insertIntoChest: (chest: ChestEntity, itemId: string, count: number) => number;
  extractFromChest?: (chest: ChestEntity, filterItemId: string | null) => string | null;
  getWallAt?: (tx: number, ty: number) => WallId;
  breakWallAt?: (tx: number, ty: number) => void;
  greatBarrierUnlocked?: boolean;
  onBoulderDepleted?: (tx: number, ty: number) => void;
}

function isPassiveConductor(kind: AutomationDeviceKind): boolean {
  return (
    kind === 'wire' ||
    kind === 'generator' ||
    kind === 'lever' ||
    kind === 'pressure_plate' ||
    kind === 'kinetic_dynamo' ||
    kind === 'electric_lamp' ||
    kind === 'electric_door' ||
    kind === 'drill' ||
    kind === 'robot_arm'
  );
}

function isPowerConsumerOrWire(kind: AutomationDeviceKind): boolean {
  return isPassiveConductor(kind) || kind === 'cross_circuit';
}

const DIRS_ALL: readonly Direction[] = [0, 1, 2, 3];
const DIRS_NS: readonly Direction[] = [0, 2];
const DIRS_EW: readonly Direction[] = [1, 3];

export class AutomationSystem {
  public devices = new Map<string, AutomationDevice>();
  public boulders = new Map<string, OreBoulderEntity>();
  public furnaces = new Map<string, AutoFurnaceState>();
  public lightingDirtyVersion = 0;

  private doorLampState = new Map<string, number>();
  private trapRollCounter = 0;
  private readonly bfsDevQueue: AutomationDevice[] = [];
  private readonly bfsAxisQueue: number[] = [];
  private readonly bfsStrengthQueue: number[] = [];
  private readonly logicOutputsScratch = new Map<string, number>();
  private readonly logicDevicesScratch: AutomationDevice[] = [];

  public clear(): void {
    this.devices.clear();
    this.boulders.clear();
    this.furnaces.clear();
    if (this.doorLampState.size > 0) {
      this.doorLampState.clear();
      this.lightingDirtyVersion += 1;
    }
  }

  public addDevice(
    tx: number,
    ty: number,
    kind: AutomationDeviceKind,
    dir: Direction = 1,
    deferEval = false,
  ): AutomationDevice {
    const key = tileKey(tx, ty);
    const device: AutomationDevice = {
      key,
      tx,
      ty,
      kind,
      dir,
      power: 0,
      powerNS: kind === 'cross_circuit' ? 0 : undefined,
      powerEW: kind === 'cross_circuit' ? 0 : undefined,
      leverOn: kind === 'lever' ? false : undefined,
      platePressed: kind === 'pressure_plate' ? false : undefined,
      pulseTimer: kind === 'kinetic_dynamo' ? 0 : undefined,
      delaySec: kind === 'delay_circuit' ? AUTOMATION_CONFIG.power.defaultDelaySec : undefined,
      delayQueue: kind === 'delay_circuit' ? [] : undefined,
      delayOutput: kind === 'delay_circuit' ? 0 : undefined,
      workAccum: 0,
      swingAnim: 0,
      holdingItemId: null,
      filterItemId: null,
      trapStorage: kind === 'fish_trap' ? {} : undefined,
      wallProgress: 0,
    };
    this.devices.set(key, device);
    if (!deferEval) {
      this.evaluatePowerNetwork();
    }
    return device;
  }

  public removeDevice(tx: number, ty: number, deferEval = false): AutomationDevice | null {
    const key = tileKey(tx, ty);
    const existing = this.devices.get(key) ?? null;
    if (existing) {
      this.devices.delete(key);
      if (!deferEval) {
        this.evaluatePowerNetwork();
      }
    }
    return existing;
  }

  public getDevice(tx: number, ty: number): AutomationDevice | undefined {
    return this.devices.get(tileKey(tx, ty));
  }

  public addBoulder(tx: number, ty: number, oreItemId: string, remaining?: number): OreBoulderEntity {
    const key = tileKey(tx, ty);
    const maxReserve = AUTOMATION_CONFIG.boulder.maxReserve;
    const boulder: OreBoulderEntity = {
      key,
      tx,
      ty,
      oreItemId,
      remaining: remaining ?? maxReserve,
      maxReserve,
    };
    this.boulders.set(key, boulder);
    return boulder;
  }

  public getBoulder(tx: number, ty: number): OreBoulderEntity | undefined {
    return this.boulders.get(tileKey(tx, ty));
  }

  public registerFurnace(tx: number, ty: number): AutoFurnaceState {
    const key = tileKey(tx, ty);
    let f = this.furnaces.get(key);
    if (!f) {
      f = {
        key,
        tx,
        ty,
        inputOreId: null,
        inputCount: 0,
        progressSec: 0,
        outputIngotId: null,
        outputCount: 0,
      };
      this.furnaces.set(key, f);
    }
    return f;
  }

  public unregisterFurnace(tx: number, ty: number): AutoFurnaceState | null {
    const key = tileKey(tx, ty);
    const existing = this.furnaces.get(key) ?? null;
    this.furnaces.delete(key);
    return existing;
  }

  public toggleLever(tx: number, ty: number): boolean | null {
    const d = this.devices.get(tileKey(tx, ty));
    if (!d || d.kind !== 'lever') return null;
    d.leverOn = !d.leverOn;
    this.evaluatePowerNetwork();
    return d.leverOn;
  }

  public triggerKineticDynamo(tx: number, ty: number): boolean {
    const d = this.devices.get(tileKey(tx, ty));
    if (!d || d.kind !== 'kinetic_dynamo') return false;
    d.pulseTimer = AUTOMATION_CONFIG.power.kineticDynamoPulseSec;
    this.evaluatePowerNetwork();
    return true;
  }

  public setArmFilter(key: string, filterItemId: string | null): boolean {
    const d = this.devices.get(key);
    if (!d || d.kind !== 'robot_arm') return false;
    d.filterItemId = filterItemId || null;
    return true;
  }

  public rotateDevice(tx: number, ty: number): Direction | null {
    const d = this.devices.get(tileKey(tx, ty));
    if (!d) return null;
    d.dir = rotateDirCW(d.dir);
    this.evaluatePowerNetwork();
    return d.dir;
  }

  public isDoorBlocking(tx: number, ty: number): boolean {
    const d = this.devices.get(tileKey(tx, ty));
    if (!d || d.kind !== 'electric_door') return false;
    return d.power <= 0;
  }

  /**
   * Computes signal strength exported from neighbor at (nx, ny) entering (tx, ty)
   * along travel direction `intoDir` (i.e., neighbor is at oppositeDir(intoDir) from (tx, ty)).
   */
  private getExportedSignalFrom(
    neighbor: AutomationDevice | undefined,
    travelDir: Direction,
  ): number {
    if (!neighbor) return 0;
    if (neighbor.kind === 'cross_circuit') {
      return travelDir === 0 || travelDir === 2 ? neighbor.powerNS ?? 0 : neighbor.powerEW ?? 0;
    }
    if (neighbor.kind === 'logic_circuit') {
      return neighbor.dir === travelDir ? neighbor.power : 0;
    }
    if (neighbor.kind === 'delay_circuit') {
      return neighbor.dir === travelDir ? neighbor.delayOutput ?? 0 : 0;
    }
    if (isPassiveConductor(neighbor.kind)) {
      return neighbor.power;
    }
    return 0;
  }

  /**
   * Full BFS / max-strength power propagation with:
   * - Generator (S0=23), Lever (11), PressurePlate (11), KineticDynamo (15 pulse)
   * - Wire & passive devices (-1 per tile)
   * - CrossCircuit (isolated NS & EW axes, -1 per tile)
   * - LogicCircuit (3 orthogonal inputs != dir; outputs max(inputs)-1 IFF exactly 2 inputs > 0)
   * - DelayCircuit (buffered output emitted in facing dir)
   */
  public evaluatePowerNetwork(): void {
    // Keep track of logic circuit outputs across relaxation passes
    const logicOutputs = this.logicOutputsScratch;
    const logicDevices = this.logicDevicesScratch;
    logicOutputs.clear();
    logicDevices.length = 0;

    const qDev = this.bfsDevQueue;
    const qAxis = this.bfsAxisQueue;
    const qStrength = this.bfsStrengthQueue;

    const enqueue = (dev: AutomationDevice, axis: 0 | 1 | 2, strength: number) => {
      if (strength <= 0) return;
      if (dev.kind === 'cross_circuit') {
        if (axis === 1) {
          if (strength <= (dev.powerNS ?? 0)) return;
          dev.powerNS = strength;
          dev.power = Math.max(dev.powerNS, dev.powerEW ?? 0);
          qDev.push(dev);
          qAxis.push(1);
          qStrength.push(strength);
        } else if (axis === 2) {
          if (strength <= (dev.powerEW ?? 0)) return;
          dev.powerEW = strength;
          dev.power = Math.max(dev.powerNS ?? 0, dev.powerEW);
          qDev.push(dev);
          qAxis.push(2);
          qStrength.push(strength);
        }
        return;
      }
      if (isPassiveConductor(dev.kind)) {
        if (strength <= dev.power) return;
        dev.power = strength;
        qDev.push(dev);
        qAxis.push(0);
        qStrength.push(strength);
      }
    };

    const maxPasses = 8;
    for (let pass = 0; pass < maxPasses; pass++) {
      // Reset passive & cross strengths
      for (const dev of this.devices.values()) {
        if (dev.kind === 'cross_circuit') {
          dev.power = 0;
          dev.powerNS = 0;
          dev.powerEW = 0;
        } else if (dev.kind === 'logic_circuit') {
          if (pass === 0) logicDevices.push(dev);
          dev.power = logicOutputs.get(dev.key) ?? 0;
        } else if (dev.kind === 'delay_circuit') {
          dev.power = dev.delayOutput ?? 0;
        } else {
          dev.power = 0;
        }
      }

      qDev.length = 0;
      qAxis.length = 0;
      qStrength.length = 0;

      // Seed direct power sources & active gate outputs
      for (const dev of this.devices.values()) {
        if (dev.kind === 'generator') {
          enqueue(dev, 0, AUTOMATION_CONFIG.power.generatorStrength);
        } else if (dev.kind === 'lever' && dev.leverOn) {
          enqueue(dev, 0, AUTOMATION_CONFIG.power.leverStrength);
        } else if (dev.kind === 'pressure_plate' && dev.platePressed) {
          enqueue(dev, 0, AUTOMATION_CONFIG.power.pressurePlateStrength);
        } else if (dev.kind === 'kinetic_dynamo' && (dev.pulseTimer ?? 0) > 0) {
          enqueue(dev, 0, AUTOMATION_CONFIG.power.kineticDynamoStrength);
        } else if (dev.kind === 'logic_circuit' && dev.power > 0) {
          // Emit into front tile in direction dev.dir (already attenuated by -1 at gate output)
          const nx = dev.tx + DIR_DX[dev.dir];
          const ny = dev.ty + DIR_DY[dev.dir];
          const target = this.devices.get(tileKey(nx, ny));
          if (target && isPowerConsumerOrWire(target.kind)) {
            const targetAxis: 0 | 1 | 2 =
              target.kind === 'cross_circuit'
                ? dev.dir === 0 || dev.dir === 2
                  ? 1
                  : 2
                : 0;
            enqueue(target, targetAxis, dev.power);
          }
        } else if (dev.kind === 'delay_circuit' && (dev.delayOutput ?? 0) > 0) {
          const outVal = dev.delayOutput ?? 0;
          const nx = dev.tx + DIR_DX[dev.dir];
          const ny = dev.ty + DIR_DY[dev.dir];
          const target = this.devices.get(tileKey(nx, ny));
          if (target && isPowerConsumerOrWire(target.kind)) {
            const targetAxis: 0 | 1 | 2 =
              target.kind === 'cross_circuit'
                ? dev.dir === 0 || dev.dir === 2
                  ? 1
                  : 2
                : 0;
            enqueue(target, targetAxis, outVal);
          }
        }
      }

      // Max-strength BFS propagation
      let head = 0;
      while (head < qDev.length) {
        const dev = qDev[head];
        const axis = qAxis[head];
        const strength = qStrength[head];
        head++;
        // Skip stale queue entries
        if (dev.kind === 'cross_circuit') {
          const currentAxisStrength = axis === 1 ? (dev.powerNS ?? 0) : (dev.powerEW ?? 0);
          if (strength < currentAxisStrength) continue;
        } else if (strength < dev.power) {
          continue;
        }

        const nextStrength = strength - 1;
        if (nextStrength <= 0) continue;

        const dirs =
          dev.kind === 'cross_circuit'
            ? axis === 1
              ? DIRS_NS
              : DIRS_EW
            : DIRS_ALL;

        for (let di = 0; di < dirs.length; di++) {
          const d = dirs[di];
          const nx = dev.tx + DIR_DX[d];
          const ny = dev.ty + DIR_DY[d];
          const neighbor = this.devices.get(tileKey(nx, ny));
          if (!neighbor || !isPowerConsumerOrWire(neighbor.kind)) continue;
          const targetAxis: 0 | 1 | 2 =
            neighbor.kind === 'cross_circuit'
              ? d === 0 || d === 2
                ? 1
                : 2
              : 0;
          enqueue(neighbor, targetAxis, nextStrength);
        }
      }

      if (logicDevices.length === 0) break;

      // Evaluate all logic circuits from current settled passive field
      let anyLogicChanged = false;
      const required = AUTOMATION_CONFIG.power.logicRequiredPoweredInputs;
      for (let li = 0; li < logicDevices.length; li++) {
        const dev = logicDevices[li];
        let poweredCount = 0;
        let maxInput = 0;
        for (let d = 0; d < 4; d++) {
          if (d === dev.dir) continue; // output side is excluded from inputs
          const nx = dev.tx + DIR_DX[d];
          const ny = dev.ty + DIR_DY[d];
          const neighbor = this.devices.get(tileKey(nx, ny));
          // Signal travels from neighbor into (dev.tx, dev.ty), which is oppositeDir(d)
          const travelDir = oppositeDir(d as Direction);
          const sig = this.getExportedSignalFrom(neighbor, travelDir);
          if (sig > 0) {
            poweredCount++;
            if (sig > maxInput) maxInput = sig;
          }
        }
        const newOut = poweredCount === required ? Math.max(0, maxInput - 1) : 0;
        const prevOut = logicOutputs.get(dev.key) ?? 0;
        if (newOut !== prevOut) {
          logicOutputs.set(dev.key, newOut);
          anyLogicChanged = true;
        }
        dev.power = newOut;
      }

      if (!anyLogicChanged) break;
    }

    // Release temporary device references kept in scratch queues
    qDev.length = 0;
    qAxis.length = 0;
    qStrength.length = 0;
    logicDevices.length = 0;
    logicOutputs.clear();

    // Track whether any electric_door open/closed state or electric_lamp power changed
    let lightingChanged = false;
    let activeDoorLampCount = 0;
    for (const dev of this.devices.values()) {
      if (dev.kind === 'electric_door') {
        activeDoorLampCount++;
        const stateVal = dev.power > 0 ? 1 : 0;
        if (this.doorLampState.get(dev.key) !== stateVal) {
          this.doorLampState.set(dev.key, stateVal);
          lightingChanged = true;
        }
      } else if (dev.kind === 'electric_lamp') {
        activeDoorLampCount++;
        const stateVal = dev.power;
        if (this.doorLampState.get(dev.key) !== stateVal) {
          this.doorLampState.set(dev.key, stateVal);
          lightingChanged = true;
        }
      }
    }
    if (activeDoorLampCount !== this.doorLampState.size) {
      for (const key of this.doorLampState.keys()) {
        const dev = this.devices.get(key);
        if (!dev || (dev.kind !== 'electric_door' && dev.kind !== 'electric_lamp')) {
          this.doorLampState.delete(key);
          lightingChanged = true;
        }
      }
    }
    if (lightingChanged) {
      this.lightingDirtyVersion += 1;
    }
  }

  /**
   * Real-time tick (20Hz or variable dt).
   */
  public tick(dtSec: number, ctx: AutomationTickContext): void {
    if (dtSec <= 0) return;
    this.stepInternal(dtSec, ctx, false);
  }

  private hasActiveDynamicCircuit(): boolean {
    for (const dev of this.devices.values()) {
      if (dev.kind === 'kinetic_dynamo' && (dev.pulseTimer ?? 0) > 0) {
        return true;
      }
      if (dev.kind === 'delay_circuit') {
        if ((dev.delayQueue?.length ?? 0) > 0) return true;
        const rearDir = oppositeDir(dev.dir);
        const rx = dev.tx + DIR_DX[rearDir];
        const ry = dev.ty + DIR_DY[rearDir];
        const rearNeighbor = this.devices.get(tileKey(rx, ry));
        const rawIn = this.getExportedSignalFrom(rearNeighbor, dev.dir);
        const targetOut = Math.max(0, rawIn - 1);
        if (targetOut !== (dev.delayOutput ?? 0)) return true;
      }
    }
    return false;
  }

  /**
   * Offscreen / unloaded chunk & fast-forward bulk settlement.
   * Uses <=0.25s precision steps when totalDtSec <= 120 or dynamic pulse/delay circuits are active,
   * and coarse steady-state steps (up to 10.0s) for long durations (> 120s) so 1-hour settlement completes in milliseconds.
   */
  public settleElapsedTime(totalDtSec: number, ctx: AutomationTickContext): void {
    if (totalDtSec <= 0) return;
    if (totalDtSec <= 0.5) {
      this.stepInternal(totalDtSec, ctx, false);
      return;
    }

    let remaining = totalDtSec;
    while (remaining > 1e-6) {
      const dynamicActive = this.hasActiveDynamicCircuit();
      const useCoarse = totalDtSec > 120 && !dynamicActive && remaining > 0.5;
      const stepDt = useCoarse ? Math.min(10.0, remaining) : Math.min(0.25, remaining);
      this.stepInternal(stepDt, ctx, stepDt >= 1.0);
      remaining -= stepDt;
    }
  }

  private stepInternal(dtSec: number, ctx: AutomationTickContext, isMacroStep: boolean): void {
    let networkDirty = false;

    // 1. Update pressure plates & kinetic dynamo pulse timers
    for (const dev of this.devices.values()) {
      if (dev.kind === 'pressure_plate') {
        let pressed = false;
        for (const a of ctx.actors) {
          if (Math.floor(a.x) === dev.tx && Math.floor(a.y) === dev.ty) {
            pressed = true;
            break;
          }
        }
        if (pressed !== !!dev.platePressed) {
          dev.platePressed = pressed;
          networkDirty = true;
        }
      } else if (dev.kind === 'kinetic_dynamo' && (dev.pulseTimer ?? 0) > 0) {
        dev.pulseTimer = Math.max(0, (dev.pulseTimer ?? 0) - dtSec);
        if (dev.pulseTimer === 0) {
          networkDirty = true;
        }
      } else if (dev.kind === 'robot_arm' && (dev.swingAnim ?? 0) > 0) {
        dev.swingAnim = Math.max(0, (dev.swingAnim ?? 0) - dtSec * 2.2);
        if (dev.swingAnim === 0) {
          dev.holdingItemId = null;
        }
      }
    }

    // 2. Update delay circuits (sample rear input and advance delay queues)
    for (const dev of this.devices.values()) {
      if (dev.kind !== 'delay_circuit') continue;
      const rearDir = oppositeDir(dev.dir);
      const rx = dev.tx + DIR_DX[rearDir];
      const ry = dev.ty + DIR_DY[rearDir];
      const rearNeighbor = this.devices.get(tileKey(rx, ry));
      const rawIn = this.getExportedSignalFrom(rearNeighbor, dev.dir);
      const targetOut = Math.max(0, rawIn - 1);

      const queue = dev.delayQueue ?? (dev.delayQueue = []);
      const lastScheduled = queue.length > 0 ? queue[queue.length - 1].value : (dev.delayOutput ?? 0);
      if (targetOut !== lastScheduled) {
        queue.push({
          remainingSec: dev.delaySec ?? AUTOMATION_CONFIG.power.defaultDelaySec,
          value: targetOut,
        });
      }

      for (const entry of queue) {
        entry.remainingSec -= dtSec;
      }
      while (queue.length > 0 && queue[0].remainingSec <= 0) {
        const ready = queue.shift()!;
        if (ready.value !== (dev.delayOutput ?? 0)) {
          dev.delayOutput = ready.value;
          networkDirty = true;
        }
      }
    }

    if (networkDirty) {
      this.evaluatePowerNetwork();
    }

    // 3. Map powered drills to adjacent ore boulders (max 8 powered drills per boulder)
    const boulderDrills = new Map<string, AutomationDevice[]>();
    for (const dev of this.devices.values()) {
      if (dev.kind !== 'drill' || dev.power <= 0) continue;
      const fx = dev.tx + DIR_DX[dev.dir];
      const fy = dev.ty + DIR_DY[dev.dir];
      const bKey = tileKey(fx, fy);
      if (this.boulders.has(bKey)) {
        let list = boulderDrills.get(bKey);
        if (!list) {
          list = [];
          boulderDrills.set(bKey, list);
        }
        list.push(dev);
      }
    }

    // 4. Execute powered drills (ore boulders OR wall mining ignoring resistance except Obsidian)
    for (const dev of this.devices.values()) {
      if (dev.kind !== 'drill' || dev.power <= 0) continue;
      const fx = dev.tx + DIR_DX[dev.dir];
      const fy = dev.ty + DIR_DY[dev.dir];
      const bKey = tileKey(fx, fy);
      const boulder = this.boulders.get(bKey);

      if (boulder && boulder.remaining > 0) {
        const attached = boulderDrills.get(bKey) ?? [dev];
        const myIndex = attached.indexOf(dev);
        const maxDrills = AUTOMATION_CONFIG.boulder.maxDrillsPerBoulder;
        if (myIndex >= 0 && myIndex < maxDrills) {
          const activeCount = Math.min(attached.length, maxDrills);
          const ratePerHour = getDrillHourlyRate(activeCount);
          const orePerSec = ratePerHour / 3600;
          dev.workAccum = (dev.workAccum ?? 0) + orePerSec * dtSec;
          if (dev.workAccum >= 1.0 - 1e-9) {
            const produced = Math.min(Math.floor(dev.workAccum + 1e-9), boulder.remaining);
            dev.workAccum = Math.max(0, dev.workAccum - produced);
            boulder.remaining -= produced;
            // Eject ore to rear 1 tile
            const rearDir = oppositeDir(dev.dir);
            const ex = dev.tx + DIR_DX[rearDir] + 0.5;
            const ey = dev.ty + DIR_DY[rearDir] + 0.5;
            if (produced > 0) {
              ctx.spawnDrop(boulder.oreItemId, produced, ex, ey);
            }
            if (boulder.remaining <= 0) {
              this.boulders.delete(bKey);
              ctx.onBoulderDepleted?.(boulder.tx, boulder.ty);
            }
          }
        }
        continue;
      }

      // Wall mining (ignores mining resistance except indestructible Obsidian & sealed Great Barrier)
      if (ctx.getWallAt && ctx.breakWallAt) {
        const wallId = ctx.getWallAt(fx, fy);
        if (wallId !== WallId.None) {
          const wallDef = getWallDef(wallId);
          const isBarrierSealed = wallId === WallId.GreatBarrier && !ctx.greatBarrierUnlocked;
          if (wallDef && !wallDef.indestructible && !isBarrierSealed && wallDef.miningResistance < 9999999) {
            const effectiveMaxHp =
              wallId === WallId.GreatBarrier && ctx.greatBarrierUnlocked ? 60 : wallDef.maxHp;
            dev.wallProgress = (dev.wallProgress ?? 0) + AUTOMATION_CONFIG.boulder.drillWallDamagePerSec * dtSec;
            if (dev.wallProgress >= effectiveMaxHp) {
              dev.wallProgress = 0;
              ctx.breakWallAt(fx, fy);
            }
          } else {
            dev.wallProgress = 0;
          }
        } else {
          dev.wallProgress = 0;
        }
      }
    }

    // 5. Fish / Bug Traps (no power required)
    const trapInterval = AUTOMATION_CONFIG.logistics.fishTrapCatchIntervalSec;
    const trapMax = AUTOMATION_CONFIG.logistics.fishTrapMaxStorage;
    const trapPool = AUTOMATION_CONFIG.logistics.fishTrapPool;
    const totalWeight = trapPool.reduce((s, p) => s + p.weight, 0);

    for (const dev of this.devices.values()) {
      if (dev.kind !== 'fish_trap') continue;
      if (!dev.trapStorage) dev.trapStorage = {};
      let currentTotal = 0;
      for (const itemKey in dev.trapStorage) {
        currentTotal += dev.trapStorage[itemKey];
      }
      if (currentTotal >= trapMax) continue;

      dev.workAccum = (dev.workAccum ?? 0) + dtSec;
      while (dev.workAccum >= trapInterval) {
        dev.workAccum -= trapInterval;
        if (currentTotal >= trapMax) break;
        // Deterministic weighted selection
        this.trapRollCounter = (this.trapRollCounter + 1) % 10000;
        const roll = ((this.trapRollCounter * 37 + dev.tx * 13 + dev.ty * 29) % totalWeight + totalWeight) % totalWeight;
        let acc = 0;
        let picked = trapPool[0].itemId;
        for (const p of trapPool) {
          acc += p.weight;
          if (roll < acc) {
            picked = p.itemId;
            break;
          }
        }
        dev.trapStorage[picked] = (dev.trapStorage[picked] ?? 0) + 1;
        currentTotal++;
      }
    }

    // 6. Conveyor Belts (power-free item movement)
    this.stepConveyors(dtSec, ctx.droppedItems, isMacroStep, ctx.getWallAt);

    // Check if any powered robot_arm exists before allocating tile lookup maps
    const armCycle = AUTOMATION_CONFIG.logistics.robotArmCycleSec;
    let hasPoweredArm = false;
    for (const dev of this.devices.values()) {
      if (dev.kind === 'robot_arm' && dev.power > 0) {
        hasPoweredArm = true;
        break;
      }
    }

    let chestByTile: Map<string, ChestEntity> | null = null;
    const ensureChestByTile = (): Map<string, ChestEntity> => {
      if (!chestByTile) {
        chestByTile = new Map<string, ChestEntity>();
        for (const ch of ctx.chests.values()) {
          chestByTile.set(tileKey(ch.tx, ch.ty), ch);
        }
      }
      return chestByTile;
    };

    const runRobotArmsBatch = (addDt: boolean) => {
      if (!hasPoweredArm) return;
      const chestsMap = ensureChestByTile();
      const dropsByTile = new Map<string, DroppedItem[]>();
      for (let i = 0; i < ctx.droppedItems.length; i++) {
        const drop = ctx.droppedItems[i];
        const key = tileKey(Math.floor(drop.x), Math.floor(drop.y));
        const bucket = dropsByTile.get(key);
        if (bucket) {
          bucket.push(drop);
        } else {
          dropsByTile.set(key, [drop]);
        }
      }

      for (const dev of this.devices.values()) {
        if (dev.kind !== 'robot_arm' || dev.power <= 0) continue;
        if (addDt) {
          dev.workAccum = (dev.workAccum ?? 0) + dtSec;
        }
        const maxCycles = Math.floor((dev.workAccum ?? 0) / armCycle);
        let movedCount = 0;
        for (let c = 0; c < maxCycles; c++) {
          if (this.tryRobotArmTransfer(dev, ctx, chestsMap, dropsByTile)) {
            movedCount++;
          } else {
            break;
          }
        }
        if (movedCount > 0) {
          dev.workAccum = Math.max(0, (dev.workAccum ?? 0) - movedCount * armCycle);
        }
        if (movedCount < maxCycles && !isMacroStep) {
          dev.workAccum = Math.min(dev.workAccum ?? 0, armCycle);
        }
      }
    };

    // In macro steps, feed furnaces BEFORE smelting so ores mined on this step can smelt & be extracted cleanly
    if (isMacroStep && hasPoweredArm) {
      runRobotArmsBatch(true);
    }

    // 7. Auto-Smelting Furnaces
    const smeltSec = AUTOMATION_CONFIG.logistics.autoFurnaceSmeltSec;
    for (const furnace of this.furnaces.values()) {
      if (!furnace.inputOreId || furnace.inputCount <= 0) {
        furnace.progressSec = 0;
        continue;
      }
      const ingotId = getSmeltedIngotId(furnace.inputOreId);
      if (!ingotId) continue;
      if (furnace.outputIngotId && furnace.outputIngotId !== ingotId && furnace.outputCount > 0) {
        continue; // wait for output to be cleared
      }
      furnace.progressSec += dtSec;
      const smeltPossible = Math.min(furnace.inputCount, Math.floor((furnace.progressSec + 1e-9) / smeltSec));
      if (smeltPossible > 0) {
        furnace.progressSec = Math.max(0, furnace.progressSec - smeltPossible * smeltSec);
        furnace.inputCount -= smeltPossible;
        furnace.outputIngotId = ingotId;
        furnace.outputCount += smeltPossible;
        if (furnace.inputCount === 0) {
          furnace.inputOreId = null;
          furnace.progressSec = 0;
        }
      }
    }

    // 8. Robot Arms (strict 1-tile gap pickup behind arm, dropoff 1 tile ahead)
    if (isMacroStep) {
      if (hasPoweredArm) {
        // Finish any remaining arm transfer budget for newly smelted ingots
        runRobotArmsBatch(false);
        for (const dev of this.devices.values()) {
          if (dev.kind === 'robot_arm' && dev.power > 0) {
            dev.workAccum = Math.min(dev.workAccum ?? 0, armCycle);
          }
        }
      }
    } else if (hasPoweredArm) {
      runRobotArmsBatch(true);
    }
  }

  private stepConveyors(
    dtSec: number,
    droppedItems: DroppedItem[],
    isMacroStep: boolean,
    getWallAt?: (tx: number, ty: number) => WallId,
  ): void {
    const speed = AUTOMATION_CONFIG.logistics.conveyorSpeedTilesPerSec;
    const maxTravel = speed * dtSec;

    for (const drop of droppedItems) {
      let curTx = Math.floor(drop.x);
      let curTy = Math.floor(drop.y);
      const belt = this.devices.get(tileKey(curTx, curTy));
      if (!belt || belt.kind !== 'conveyor') continue;

      if (isMacroStep || maxTravel >= 0.5) {
        // Trace tile-by-tile along conveyor chain without overshooting walls, cycles, or first non-conveyor tile
        let remainingTravel = maxTravel;
        let steps = 0;
        const visited = new Set<string>([tileKey(curTx, curTy)]);
        while (remainingTravel >= 0.5 && steps < 64) {
          const curBelt = this.devices.get(tileKey(curTx, curTy));
          if (!curBelt || curBelt.kind !== 'conveyor') break;
          const nx = curTx + DIR_DX[curBelt.dir];
          const ny = curTy + DIR_DY[curBelt.dir];
          if (getWallAt && getWallAt(nx, ny) !== WallId.None) break;
          const nextKey = tileKey(nx, ny);
          if (visited.has(nextKey)) break;
          visited.add(nextKey);
          curTx = nx;
          curTy = ny;
          drop.x = curTx + 0.5;
          drop.y = curTy + 0.5;
          remainingTravel -= 1.0;
          steps++;
        }
      } else {
        const dx = DIR_DX[belt.dir];
        const dy = DIR_DY[belt.dir];
        // Smoothly pull item to center line of the conveyor + advance along belt direction
        let nextX = drop.x;
        let nextY = drop.y;
        if (dx !== 0) {
          const targetY = curTy + 0.5;
          nextY = drop.y + (targetY - drop.y) * Math.min(1, dtSec * 10);
          nextX = drop.x + dx * maxTravel;
        } else {
          const targetX = curTx + 0.5;
          nextX = drop.x + (targetX - drop.x) * Math.min(1, dtSec * 10);
          nextY = drop.y + dy * maxTravel;
        }

        const nextTx = Math.floor(nextX);
        const nextTy = Math.floor(nextY);
        const blockedByWall =
          Boolean(getWallAt) &&
          (nextTx !== curTx || nextTy !== curTy) &&
          getWallAt!(nextTx, nextTy) !== WallId.None;

        if (blockedByWall) {
          // Stop cleanly near the leading edge of the belt tile instead of entering a solid wall
          if (dx > 0) nextX = Math.min(drop.x, curTx + 0.82);
          else if (dx < 0) nextX = Math.max(drop.x, curTx + 0.18);
          if (dy > 0) nextY = Math.min(drop.y, curTy + 0.82);
          else if (dy < 0) nextY = Math.max(drop.y, curTy + 0.18);
        }

        drop.x = nextX;
        drop.y = nextY;
        // Damp any residual throw velocity while on belt
        drop.vx = 0;
        drop.vy = 0;
      }
    }
  }

  private tryRobotArmTransfer(
    arm: AutomationDevice,
    ctx: AutomationTickContext,
    chestByTile: Map<string, ChestEntity>,
    dropsByTile: Map<string, DroppedItem[]>,
  ): boolean {
    const rearDir = oppositeDir(arm.dir);
    const px = arm.tx + DIR_DX[rearDir];
    const py = arm.ty + DIR_DY[rearDir];
    const qx = arm.tx + DIR_DX[arm.dir];
    const qy = arm.ty + DIR_DY[arm.dir];

    const pKey = tileKey(px, py);
    const qKey = tileKey(qx, qy);
    const filter = arm.filterItemId ?? null;

    const targetFurnace = this.furnaces.get(qKey);
    const targetChest = chestByTile.get(qKey);

    const canAcceptAtDest = (itemId: string): boolean => {
      if (!getItemDef(itemId)) return false;
      if (targetFurnace) {
        const ingotId = getSmeltedIngotId(itemId);
        if (!ingotId) return false;
        if (targetFurnace.inputOreId && targetFurnace.inputOreId !== itemId && targetFurnace.inputCount > 0) {
          return false;
        }
        return targetFurnace.inputCount < AUTOMATION_CONFIG.logistics.autoFurnaceMaxQueue;
      }
      if (targetChest) {
        const def = getItemDef(itemId);
        const maxStack = def?.maxStack ?? 999;
        return targetChest.slots.some(
          (s) =>
            !s ||
            (s.itemId === itemId &&
              maxStack > 1 &&
              !hasItemMetadata(s) &&
              s.count < maxStack),
        );
      }
      return true;
    };

    const deliverToDest = (itemId: string): boolean => {
      if (targetFurnace) {
        targetFurnace.inputOreId = itemId;
        targetFurnace.inputCount++;
        return true;
      }
      if (targetChest) {
        const leftover = ctx.insertIntoChest(targetChest, itemId, 1);
        return leftover === 0;
      }
      const prevLen = ctx.droppedItems.length;
      ctx.spawnDrop(itemId, 1, qx + 0.5, qy + 0.5);
      for (let k = prevLen; k < ctx.droppedItems.length; k++) {
        const spawned = ctx.droppedItems[k];
        const sKey = tileKey(Math.floor(spawned.x), Math.floor(spawned.y));
        const bucket = dropsByTile.get(sKey);
        if (bucket) {
          bucket.push(spawned);
        } else {
          dropsByTile.set(sKey, [spawned]);
        }
      }
      return true;
    };

    // Source 1: Dropped item strictly on pickup tile (px, py) — NEVER on arm's own tile (arm.tx, arm.ty)!
    const pickupDrops = dropsByTile.get(pKey);
    if (pickupDrops && pickupDrops.length > 0) {
      for (let i = 0; i < pickupDrops.length; i++) {
        const drop = pickupDrops[i];
        if (drop.count <= 0) continue;
        if (hasItemMetadata(drop)) continue;
        if (filter && drop.itemId !== filter) continue;
        if (!canAcceptAtDest(drop.itemId)) continue;

        const movedId = drop.itemId;
        if (deliverToDest(movedId)) {
          drop.count--;
          if (drop.count <= 0) {
            pickupDrops.splice(i, 1);
            const globalIdx = ctx.droppedItems.indexOf(drop);
            if (globalIdx >= 0) {
              ctx.droppedItems.splice(globalIdx, 1);
            }
          }
          arm.swingAnim = 1.0;
          arm.holdingItemId = movedId;
          return true;
        }
      }
    }

    // Source 2: Auto-Furnace output on pickup tile (px, py)
    const srcFurnace = this.furnaces.get(pKey);
    if (srcFurnace && srcFurnace.outputIngotId && srcFurnace.outputCount > 0) {
      const outId = srcFurnace.outputIngotId;
      if ((!filter || filter === outId) && canAcceptAtDest(outId)) {
        if (deliverToDest(outId)) {
          srcFurnace.outputCount--;
          if (srcFurnace.outputCount <= 0) {
            srcFurnace.outputCount = 0;
            srcFurnace.outputIngotId = null;
          }
          arm.swingAnim = 1.0;
          arm.holdingItemId = outId;
          return true;
        }
      }
    }

    // Source 3: Fish / Bug Trap on pickup tile (px, py)
    const srcDevice = this.devices.get(pKey);
    if (srcDevice && srcDevice.kind === 'fish_trap' && srcDevice.trapStorage) {
      const keys = Object.keys(srcDevice.trapStorage);
      for (const itemId of keys) {
        const qty = srcDevice.trapStorage[itemId] ?? 0;
        if (qty <= 0) continue;
        if (filter && itemId !== filter) continue;
        if (!canAcceptAtDest(itemId)) continue;
        if (deliverToDest(itemId)) {
          srcDevice.trapStorage[itemId] = qty - 1;
          if (srcDevice.trapStorage[itemId] <= 0) {
            delete srcDevice.trapStorage[itemId];
          }
          arm.swingAnim = 1.0;
          arm.holdingItemId = itemId;
          return true;
        }
      }
    }

    // Source 4: Chest on pickup tile (px, py)
    const srcChest = chestByTile.get(pKey);
    if (srcChest && srcChest !== targetChest && ctx.extractFromChest) {
      for (const slot of srcChest.slots) {
        if (!slot || slot.count <= 0) continue;
        if (hasItemMetadata(slot)) continue;
        if (filter && slot.itemId !== filter) continue;
        if (!canAcceptAtDest(slot.itemId)) continue;
        const extracted = ctx.extractFromChest(srcChest, slot.itemId);
        if (extracted) {
          if (deliverToDest(extracted)) {
            arm.swingAnim = 1.0;
            arm.holdingItemId = extracted;
            return true;
          }
          // Rollback if destination unexpectedly rejected the item so nothing disappears
          ctx.insertIntoChest(srcChest, extracted, 1);
        }
      }
    }

    return false;
  }

  public getHudSummary(): AutomationHudSummary {
    let generatorCount = 0;
    let poweredDeviceCount = 0;
    let activeDrillCount = 0;
    const arms: AutomationArmHud[] = [];
    const drillsByBoulder = new Map<string, { attached: number; powered: number }>();

    for (const dev of this.devices.values()) {
      if (dev.kind === 'generator') generatorCount++;
      if (dev.power > 0) poweredDeviceCount++;
      if (dev.kind === 'drill') {
        if (dev.power > 0) activeDrillCount++;
        const fx = dev.tx + DIR_DX[dev.dir];
        const fy = dev.ty + DIR_DY[dev.dir];
        const bKey = tileKey(fx, fy);
        if (this.boulders.has(bKey)) {
          const stat = drillsByBoulder.get(bKey) ?? { attached: 0, powered: 0 };
          stat.attached++;
          if (dev.power > 0) stat.powered++;
          drillsByBoulder.set(bKey, stat);
        }
      } else if (dev.kind === 'robot_arm') {
        arms.push({
          key: dev.key,
          tx: dev.tx,
          ty: dev.ty,
          dir: dev.dir,
          power: dev.power,
          filterItemId: dev.filterItemId ?? null,
          holdingItemId: dev.holdingItemId ?? null,
        });
      }
    }

    let totalOrePerHour = 0;
    const boulders: AutomationBoulderHud[] = [];
    const maxDrills = AUTOMATION_CONFIG.boulder.maxDrillsPerBoulder;
    for (const b of this.boulders.values()) {
      const stat = drillsByBoulder.get(b.key) ?? { attached: 0, powered: 0 };
      const effectivePowered = Math.min(stat.powered, maxDrills);
      const ratePerHour =
        effectivePowered > 0
          ? Math.round(getDrillHourlyRate(effectivePowered) * effectivePowered * 10) / 10
          : 0;
      totalOrePerHour += ratePerHour;
      boulders.push({
        key: b.key,
        tx: b.tx,
        ty: b.ty,
        oreItemId: b.oreItemId,
        oreName: getItemDef(b.oreItemId)?.name ?? b.oreItemId,
        remaining: b.remaining,
        maxReserve: b.maxReserve,
        attachedDrills: stat.attached,
        poweredDrills: stat.powered,
        ratePerHour,
      });
    }

    const smeltSec = AUTOMATION_CONFIG.logistics.autoFurnaceSmeltSec;
    const furnaces: AutomationFurnaceHud[] = [];
    for (const f of this.furnaces.values()) {
      if (f.inputCount > 0 || f.outputCount > 0) {
        furnaces.push({
          key: f.key,
          tx: f.tx,
          ty: f.ty,
          inputOreId: f.inputOreId,
          inputCount: f.inputCount,
          outputIngotId: f.outputIngotId,
          outputCount: f.outputCount,
          progressPct: f.inputCount > 0 ? Math.min(100, Math.round((f.progressSec / smeltSec) * 100)) : 0,
        });
      }
    }

    return {
      totalDevices: this.devices.size,
      generatorCount,
      poweredDeviceCount,
      activeDrillCount,
      totalOrePerHour: Math.round(totalOrePerHour * 10) / 10,
      boulders,
      arms,
      furnaces,
    };
  }

  public serialize(): SavedAutomationData {
    return {
      devices: Array.from(this.devices.values()).map((d) => ({
        ...d,
        delayQueue: d.delayQueue ? d.delayQueue.map((q) => ({ ...q })) : undefined,
        trapStorage: d.trapStorage ? { ...d.trapStorage } : undefined,
      })),
      boulders: Array.from(this.boulders.values()).map((b) => ({ ...b })),
      furnaces: Array.from(this.furnaces.values()).map((f) => ({ ...f })),
    };
  }

  public deserialize(data?: SavedAutomationData): void {
    this.clear();
    if (!data || typeof data !== 'object') return;
    const rawDevices = Array.isArray(data.devices) ? data.devices : [];
    for (const d of rawDevices) {
      if (!d || typeof d !== 'object') continue;
      if (!VALID_DEVICE_KINDS.has(d.kind)) continue;
      if (typeof d.tx !== 'number' || !Number.isFinite(d.tx)) continue;
      if (typeof d.ty !== 'number' || !Number.isFinite(d.ty)) continue;
      const tx = Math.trunc(d.tx);
      const ty = Math.trunc(d.ty);
      const key = tileKey(tx, ty);
      const rawDir = typeof d.dir === 'number' && Number.isFinite(d.dir) ? Math.trunc(d.dir) : 0;
      const dir = (((rawDir % 4) + 4) % 4) as Direction;
      const power =
        typeof d.power === 'number' && Number.isFinite(d.power)
          ? Math.max(0, Math.min(100, d.power))
          : 0;
      const delayQueue =
        d.kind === 'delay_circuit'
          ? Array.isArray(d.delayQueue)
            ? d.delayQueue
                .filter(
                  (q) =>
                    q &&
                    typeof q === 'object' &&
                    typeof q.remainingSec === 'number' &&
                    Number.isFinite(q.remainingSec) &&
                    q.remainingSec >= 0 &&
                    typeof q.value === 'number' &&
                    Number.isFinite(q.value),
                )
                .map((q) => ({
                  remainingSec: q.remainingSec,
                  value: Math.max(0, Math.min(100, q.value)),
                }))
            : []
          : undefined;
      let trapStorage: Record<string, number> | undefined;
      if (d.kind === 'fish_trap') {
        trapStorage = {};
        if (d.trapStorage && typeof d.trapStorage === 'object' && !Array.isArray(d.trapStorage)) {
          for (const [itemId, qty] of Object.entries(d.trapStorage)) {
            if (typeof itemId === 'string' && itemId.length > 0 && typeof qty === 'number' && Number.isFinite(qty) && qty > 0) {
              trapStorage[itemId] = Math.trunc(qty);
            }
          }
        }
      }

      const sanitized: AutomationDevice = {
        key,
        kind: d.kind,
        tx,
        ty,
        dir,
        power,
        powerNS:
          typeof d.powerNS === 'number' && Number.isFinite(d.powerNS)
            ? Math.max(0, Math.min(100, d.powerNS))
            : undefined,
        powerEW:
          typeof d.powerEW === 'number' && Number.isFinite(d.powerEW)
            ? Math.max(0, Math.min(100, d.powerEW))
            : undefined,
        leverOn: typeof d.leverOn === 'boolean' ? d.leverOn : undefined,
        platePressed: typeof d.platePressed === 'boolean' ? d.platePressed : undefined,
        pulseTimer:
          typeof d.pulseTimer === 'number' && Number.isFinite(d.pulseTimer) && d.pulseTimer >= 0
            ? d.pulseTimer
            : undefined,
        delaySec:
          typeof d.delaySec === 'number' && Number.isFinite(d.delaySec) && d.delaySec > 0
            ? d.delaySec
            : undefined,
        delayQueue,
        delayOutput:
          typeof d.delayOutput === 'number' && Number.isFinite(d.delayOutput)
            ? Math.max(0, Math.min(100, d.delayOutput))
            : undefined,
        workAccum:
          typeof d.workAccum === 'number' && Number.isFinite(d.workAccum) && d.workAccum >= 0
            ? d.workAccum
            : undefined,
        wallProgress:
          typeof d.wallProgress === 'number' && Number.isFinite(d.wallProgress) && d.wallProgress >= 0
            ? d.wallProgress
            : undefined,
        filterItemId:
          typeof d.filterItemId === 'string' && d.filterItemId.length > 0 ? d.filterItemId : null,
        holdingItemId:
          typeof d.holdingItemId === 'string' && d.holdingItemId.length > 0 ? d.holdingItemId : null,
        swingAnim:
          typeof d.swingAnim === 'number' && Number.isFinite(d.swingAnim)
            ? Math.max(0, Math.min(1, d.swingAnim))
            : undefined,
        trapStorage,
      };
      this.devices.set(key, sanitized);
    }

    const rawBoulders = Array.isArray(data.boulders) ? data.boulders : [];
    for (const b of rawBoulders) {
      if (!b || typeof b !== 'object') continue;
      if (typeof b.tx !== 'number' || !Number.isFinite(b.tx)) continue;
      if (typeof b.ty !== 'number' || !Number.isFinite(b.ty)) continue;
      if (typeof b.oreItemId !== 'string' || b.oreItemId.length === 0) continue;
      const tx = Math.trunc(b.tx);
      const ty = Math.trunc(b.ty);
      const key = tileKey(tx, ty);
      const maxReserve =
        typeof b.maxReserve === 'number' && Number.isFinite(b.maxReserve) && b.maxReserve > 0
          ? Math.trunc(b.maxReserve)
          : AUTOMATION_CONFIG.boulder.maxReserve;
      const remaining =
        typeof b.remaining === 'number' && Number.isFinite(b.remaining)
          ? Math.max(0, Math.min(maxReserve, Math.trunc(b.remaining)))
          : maxReserve;
      this.boulders.set(key, {
        key,
        tx,
        ty,
        oreItemId: b.oreItemId,
        remaining,
        maxReserve,
      });
    }

    const rawFurnaces = Array.isArray(data.furnaces) ? data.furnaces : [];
    for (const f of rawFurnaces) {
      if (!f || typeof f !== 'object') continue;
      if (typeof f.tx !== 'number' || !Number.isFinite(f.tx)) continue;
      if (typeof f.ty !== 'number' || !Number.isFinite(f.ty)) continue;
      const tx = Math.trunc(f.tx);
      const ty = Math.trunc(f.ty);
      const key = tileKey(tx, ty);
      const inputCount =
        typeof f.inputCount === 'number' && Number.isFinite(f.inputCount) && f.inputCount > 0
          ? Math.trunc(f.inputCount)
          : 0;
      const outputCount =
        typeof f.outputCount === 'number' && Number.isFinite(f.outputCount) && f.outputCount > 0
          ? Math.trunc(f.outputCount)
          : 0;
      const progressSec =
        typeof f.progressSec === 'number' && Number.isFinite(f.progressSec) && f.progressSec >= 0
          ? f.progressSec
          : 0;
      this.furnaces.set(key, {
        key,
        tx,
        ty,
        inputOreId:
          inputCount > 0 && typeof f.inputOreId === 'string' && f.inputOreId.length > 0
            ? f.inputOreId
            : null,
        inputCount: inputCount > 0 && typeof f.inputOreId === 'string' && f.inputOreId.length > 0 ? inputCount : 0,
        outputIngotId:
          outputCount > 0 && typeof f.outputIngotId === 'string' && f.outputIngotId.length > 0
            ? f.outputIngotId
            : null,
        outputCount:
          outputCount > 0 && typeof f.outputIngotId === 'string' && f.outputIngotId.length > 0 ? outputCount : 0,
        progressSec,
      });
    }
    this.evaluatePowerNetwork();
  }
}
