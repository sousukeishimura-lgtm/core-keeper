import { getItemDef } from '../data/registry';
import { PlayerState } from '../types/entity';
import { ChestEntity, InventorySlot, PlayerPouchesState } from '../types/item';
import {
  addItemToPlayerDetailed,
  consumeItemAcrossSources,
  countAvailableMaterials,
  createInventorySlot,
  transferSlotToSlots,
} from './InventorySystem';

export interface MerchantOffer {
  id: string;
  itemId: string;
  count: number;
  costCoins: number;
  tier: 'starter' | 'barrier' | 'endgame';
  minBossesDefeated?: number;
  requiresBarrier?: boolean;
  note: string;
}

export interface MerchantUnlockContext {
  greatBarrierUnlocked: boolean;
  defeatedBossCount: number;
}

export const MERCHANT_GEM_SELL_PRICE = 80;

export const MERCHANT_CATALOG: readonly MerchantOffer[] = [
  {
    id: 'torch_pack',
    itemId: 'torch',
    count: 15,
    costCoins: 25,
    tier: 'starter',
    note: '探索用の松明セット',
  },
  {
    id: 'bridge_pack',
    itemId: 'wood_bridge',
    count: 20,
    costCoins: 30,
    tier: 'starter',
    note: '水場・裂け目の渡河用',
  },
  {
    id: 'potion_pack',
    itemId: 'slime_potion',
    count: 3,
    costCoins: 45,
    tier: 'starter',
    note: 'HP回復ポーション×3',
  },
  {
    id: 'bomb_pack',
    itemId: 'bomb_basic',
    count: 3,
    costCoins: 60,
    tier: 'starter',
    note: '採掘・戦闘用の爆弾×3',
  },
  {
    id: 'seed_pack',
    itemId: 'cave_berry_seed',
    count: 5,
    costCoins: 40,
    tier: 'starter',
    note: '栽培・種ポーチ向け',
  },
  {
    id: 'bug_pack',
    itemId: 'live_bug',
    count: 5,
    costCoins: 220,
    tier: 'starter',
    note: '牧場の家畜エサ',
  },
  {
    id: 'kelp_pack',
    itemId: 'glow_kelp',
    count: 5,
    costCoins: 55,
    tier: 'starter',
    note: 'ケルピーの好物エサ',
  },
  {
    id: 'mining_ring_offer',
    itemId: 'mining_ring',
    count: 1,
    costCoins: 180,
    tier: 'starter',
    note: '採掘力+10 / 防御+3 の指輪',
  },
  {
    id: 'wool_pack',
    itemId: 'ranch_wool',
    count: 4,
    costCoins: 110,
    tier: 'barrier',
    requiresBarrier: true,
    note: 'ポーチ拡張用の羊毛',
  },
  {
    id: 'golden_berry_pack',
    itemId: 'golden_berry',
    count: 2,
    costCoins: 140,
    tier: 'barrier',
    requiresBarrier: true,
    note: '高級料理の黄金食材',
  },
  {
    id: 'golden_mushroom_pack',
    itemId: 'golden_mushroom',
    count: 2,
    costCoins: 140,
    tier: 'barrier',
    requiresBarrier: true,
    note: '採掘+会心バフの黄金食材',
  },
  {
    id: 'abyssal_fish_pack',
    itemId: 'abyssal_fish',
    count: 2,
    costCoins: 160,
    tier: 'barrier',
    requiresBarrier: true,
    note: '希少な深淵の虹魚',
  },
  {
    id: 'amber_larva_offer',
    itemId: 'amber_larva',
    count: 1,
    costCoins: 320,
    tier: 'barrier',
    requiresBarrier: true,
    note: '初回摂取で最大HP永続+25',
  },
  {
    id: 'ancient_gem_pack',
    itemId: 'ancient_gem',
    count: 2,
    costCoins: 240,
    tier: 'endgame',
    requiresBarrier: true,
    minBossesDefeated: 6,
    note: '上位補強・希少宝石素材',
  },
  {
    id: 'heart_fruit_offer',
    itemId: 'abyssal_heart_fruit',
    count: 1,
    costCoins: 550,
    tier: 'endgame',
    requiresBarrier: true,
    minBossesDefeated: 6,
    note: '初回摂取で最大HP永続+35',
  },
];

export function isMerchantOfferUnlocked(
  offer: MerchantOffer,
  ctx: MerchantUnlockContext,
): boolean {
  if (offer.requiresBarrier && !ctx.greatBarrierUnlocked) return false;
  if (offer.minBossesDefeated !== undefined && ctx.defeatedBossCount < offer.minBossesDefeated) {
    return false;
  }
  return true;
}

/**
 * Dry-run check over hotbar + main inventory without mutating slots.
 * Correctly accounts for non-stackable / durability items requiring empty slots.
 */
export function canFitItemInPlayerSlots(
  player: PlayerState,
  itemId: string,
  count: number,
): boolean {
  const safeCount = Math.max(0, Math.floor(count));
  if (safeCount <= 0) return true;
  const def = getItemDef(itemId);
  if (!def) return false;

  const isIndividual = def.maxStack <= 1 || def.maxDurability !== undefined;
  let remaining = safeCount;

  const scan = (slots: (InventorySlot | null)[]) => {
    if (!isIndividual) {
      for (const s of slots) {
        if (remaining <= 0) return;
        if (
          s &&
          s.itemId === itemId &&
          !s.cookedData &&
          s.durability === undefined &&
          !s.reinforced &&
          s.count < def.maxStack
        ) {
          remaining -= def.maxStack - s.count;
        }
      }
    }
    for (const s of slots) {
      if (remaining <= 0) return;
      if (!s) {
        remaining -= isIndividual ? 1 : def.maxStack;
      }
    }
  };

  scan(player.hotbar);
  if (remaining > 0) scan(player.inventory);
  return remaining <= 0;
}

export function executeMerchantPurchase(
  offerId: string,
  player: PlayerState,
  nearbyChests: ChestEntity[],
  pouches: PlayerPouchesState | undefined,
  ctx: MerchantUnlockContext,
): { ok: boolean; reason?: string; itemName?: string; count?: number; cost?: number } {
  const offer = MERCHANT_CATALOG.find((o) => o.id === offerId);
  if (!offer) return { ok: false, reason: '該当する交易品が見つかりません' };
  if (!isMerchantOfferUnlocked(offer, ctx)) {
    return { ok: false, reason: 'まだ解放されていない交易品です' };
  }
  const def = getItemDef(offer.itemId);
  if (!def) return { ok: false, reason: 'アイテム定義が見つかりません' };

  const available = countAvailableMaterials(player.hotbar, player.inventory, nearbyChests, pouches);
  const coins = available.get('ancient_coin') ?? 0;
  if (coins < offer.costCoins) {
    return { ok: false, reason: `古代コインが不足しています (${coins}/${offer.costCoins})` };
  }

  if (!canFitItemInPlayerSlots(player, offer.itemId, offer.count)) {
    return { ok: false, reason: 'インベントリに空き枠がありません' };
  }

  const paid = consumeItemAcrossSources(
    'ancient_coin',
    offer.costCoins,
    player.hotbar,
    player.inventory,
    nearbyChests,
    pouches,
  );
  if (!paid) {
    return { ok: false, reason: '古代コインの支払いに失敗しました' };
  }

  if (def.maxDurability !== undefined || def.maxStack <= 1) {
    for (let i = 0; i < offer.count; i++) {
      const slot = createInventorySlot(offer.itemId, 1);
      const remHotbar = transferSlotToSlots(player.hotbar, slot);
      if (remHotbar > 0) {
        transferSlotToSlots(player.inventory, slot);
      }
    }
  } else {
    addItemToPlayerDetailed(player, offer.itemId, offer.count);
  }

  return {
    ok: true,
    itemName: def.name,
    count: offer.count,
    cost: offer.costCoins,
  };
}

export function executeMerchantSellGem(
  player: PlayerState,
  nearbyChests: ChestEntity[],
  pouches: PlayerPouchesState | undefined,
): { ok: boolean; reason?: string; coinsGained?: number } {
  const available = countAvailableMaterials(player.hotbar, player.inventory, nearbyChests, pouches);
  const gems = available.get('ancient_gem') ?? 0;
  if (gems < 1) {
    return { ok: false, reason: '売却できる古代ジェムがありません' };
  }
  if (!canFitItemInPlayerSlots(player, 'ancient_coin', MERCHANT_GEM_SELL_PRICE)) {
    return { ok: false, reason: '古代コインを受け取る空き枠がありません' };
  }
  const sold = consumeItemAcrossSources(
    'ancient_gem',
    1,
    player.hotbar,
    player.inventory,
    nearbyChests,
    pouches,
  );
  if (!sold) {
    return { ok: false, reason: '古代ジェムの消費に失敗しました' };
  }
  addItemToPlayerDetailed(player, 'ancient_coin', MERCHANT_GEM_SELL_PRICE);
  return { ok: true, coinsGained: MERCHANT_GEM_SELL_PRICE };
}
