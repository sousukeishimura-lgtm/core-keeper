export const CHUNK_SIZE = 64;
export const CHUNK_TILE_COUNT = CHUNK_SIZE * CHUNK_SIZE;
export const MOB_CELL_SIZE = 16;

export enum GroundId {
  Void = 0,
  Dirt = 1,
  Water = 2,
  Clay = 3,
  Stone = 4,
  Forest = 5,
  SunkenSand = 6,
  DesertSand = 7,
  Crystal = 8,
  Fossil = 9,
  VoidRift = 10,
  Sanctuary = 11,
  Lava = 12,
}

export enum WallId {
  None = 0,
  Dirt = 1,
  Clay = 2,
  Stone = 3,
  GreatBarrier = 4,
  Forest = 5,
  Sunken = 6,
  Desert = 7,
  Crystal = 8,
  Fossil = 9,
  Obsidian = 10,
  Wood = 11,
}

export enum OverlayId {
  None = 0,
  WoodBridge = 1,
  Torch = 2,
  GlowMushroom = 3,
  OreCopper = 10,
  OreTin = 11,
  OreIron = 12,
  OreGold = 13,
  OreCrimson = 14,
  OreAzure = 15,
  OreStardust = 16,
  OreSolar = 17,
  OreVoid = 18,
  CorePedestal = 20,
  // Phase 2 placeable stations & chests
  WoodenChest = 30,
  Furnace = 31,
  ReinforceBench = 32,
  WorkbenchBasic = 33,
  WorkbenchCopper = 34,
  WorkbenchTin = 35,
  WorkbenchIron = 36,
  WorkbenchCrimson = 37,
  WorkbenchAzure = 38,
  WorkbenchStardust = 39,
  WorkbenchSolar = 40,
  // Phase 3 cooking pot station
  CookingPot = 41,
  // Phase 4 electrical automation, logic circuits, logistics & ore boulders
  Wire = 50,
  Generator = 51,
  Lever = 52,
  PressurePlate = 53,
  KineticDynamo = 54,
  LogicCircuit = 55,
  CrossCircuit = 56,
  DelayCircuit = 57,
  ElectricLamp = 58,
  ElectricDoor = 59,
  Conveyor = 60,
  Drill = 61,
  RobotArm = 62,
  FishTrap = 63,
  OreBoulderCopper = 64,
  OreBoulderTin = 65,
  OreBoulderIron = 66,
  OreBoulderGold = 67,
  OreBoulderCrimson = 68,
  // Phase 5 ranching & live-bug sap overlays
  FeedingTrough = 70,
  HardenedSap = 71,
}

export type Direction = 0 | 1 | 2 | 3; // 0: North (-Y), 1: East (+X), 2: South (+Y), 3: West (-X)

export type BiomeId =
  | 'primordial_dirt'
  | 'inner_chasm'
  | 'red_clay'
  | 'ancient_stone'
  | 'great_barrier'
  | 'jade_forest'
  | 'sunken_sea'
  | 'scorching_desert'
  | 'starlight_frontier'
  | 'fossil_passage'
  | 'void_reach';

export interface TileWallDef {
  id: WallId;
  key: string;
  name: string;
  maxHp: number;
  miningResistance: number;
  dropItemId: string | null;
  placeGroundId: GroundId;
  atlasTop: number;
  atlasFront: number;
  baseHex: string;
  accentHex: string;
  blocksLight: boolean;
  indestructible?: boolean;
  soundPitch: number;
}

export interface TileGroundDef {
  id: GroundId;
  key: string;
  name: string;
  walkable: boolean;
  isWater?: boolean;
  isChasm?: boolean;
  isLava?: boolean;
  lightEmission?: number;
  lightColor?: [number, number, number];
  atlasTile: number;
  baseHex: string;
  accentHex: string;
}

export interface TileOverlayDef {
  id: OverlayId;
  key: string;
  name: string;
  dropItemId: string | null;
  isBridge?: boolean;
  isOre?: boolean;
  isProp?: boolean;
  isStation?: boolean;
  isChest?: boolean;
  isAutomation?: boolean;
  isBoulder?: boolean;
  directional?: boolean;
  stationKind?: 'workbench' | 'furnace' | 'reinforce' | 'cooking';
  workbenchTier?: number;
  blocksMovement?: boolean;
  lightEmission: number;
  lightColor: [number, number, number];
  atlasTile: number;
  baseHex: string;
}

export interface BiomeDef {
  id: BiomeId;
  name: string;
  englishName: string;
  minRadius: number;
  maxRadius: number;
  groundId: GroundId;
  wallId: WallId;
  primaryOreId: OverlayId;
  secondaryOreId: OverlayId;
  oreChance: number;
  ambientLight: [number, number, number];
  mapColor: string;
  wallDensity: number;
}

export interface WorldConfig {
  seed: number;
  biomeChaos: number;
  oreDensity: number;
  cavernDensity: number;
  hardMode?: boolean;
}

export interface ChunkData {
  cx: number;
  cy: number;
  key: string;
  cells: Uint32Array;
  dirtyMesh: boolean;
  dirtySectorMask?: number;
  dirtySave: boolean;
  dirtyTerrain?: boolean;
  awaitingPersistedLoad?: boolean;
  pendingEditIndices?: Set<number>;
  generatedAt: number;
}

export interface LightSource {
  x: number;
  y: number;
  radius: number;
  intensity: number;
  color: [number, number, number];
  flicker?: number;
}

export interface ActiveWallDamage {
  tx: number;
  ty: number;
  currentHp: number;
  maxHp: number;
  lastHitTime: number;
}

export function packCell(
  groundId: number,
  wallId: number,
  overlayId: number = 0,
  damageStage: number = 0,
  flags: number = 0,
): number {
  return (
    (groundId & 0xff) |
    ((wallId & 0xff) << 8) |
    ((overlayId & 0xff) << 16) |
    ((damageStage & 0x0f) << 24) |
    ((flags & 0x0f) << 28)
  ) >>> 0;
}

export function getGroundId(cell: number): GroundId {
  return (cell & 0xff) as GroundId;
}

export function getWallId(cell: number): WallId {
  return ((cell >>> 8) & 0xff) as WallId;
}

export function getOverlayId(cell: number): OverlayId {
  return ((cell >>> 16) & 0xff) as OverlayId;
}

export function getDamageStage(cell: number): number {
  return (cell >>> 24) & 0x0f;
}

export function getCellFlags(cell: number): number {
  return (cell >>> 28) & 0x0f;
}

export function setCellDamageStage(cell: number, stage: number): number {
  return ((cell & ~(0x0f << 24)) | ((stage & 0x0f) << 24)) >>> 0;
}

export function setCellExplored(cell: number): number {
  return (cell | (1 << 28)) >>> 0;
}

export function isCellExplored(cell: number): boolean {
  return ((cell >>> 28) & 1) === 1;
}

export const CELL_FLAG_EXPLORED = 1 << 0; // bit 28
export const CELL_FLAG_PLAYER_PLACED = 1 << 1; // bit 29 (verified unused)

export function setCellPlayerPlaced(cell: number, placed = true): number {
  return (placed ? cell | (1 << 29) : cell & ~(1 << 29)) >>> 0;
}

export function isCellPlayerPlaced(cell: number): boolean {
  return ((cell >>> 29) & 1) === 1;
}

export function chunkKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

export function worldToChunkCoord(t: number): number {
  return Math.floor(t / CHUNK_SIZE);
}

export function worldToLocalCoord(t: number): number {
  return ((t % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
}

export function localIndex(lx: number, ly: number): number {
  return ly * CHUNK_SIZE + lx;
}
