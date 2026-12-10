import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_SKILLS } from '../data/registry';
import {
  addSkillXp,
  allocateTalentPoint,
  applyPermanentHpSources,
  computeHungerStatus,
  computeSkillBonuses,
  createInitialSkillsState,
  getAvailableTalentPoints,
  getSkillXpToNextLevel,
  getTotalTalentPoints,
  recordCookingCodex,
  resetSkillTalents,
  stepWalkingHungerDrain,
  synthesizeCookedDish,
} from './SurvivalSystem';

test('All 12 skills initialize at Lv 1, award 1 talent point per 5 levels (max 20), and Cooking hits Lv 100 at exactly 5,000 XP', () => {
  assert.equal(ALL_SKILLS.length, 12);
  const skills = createInitialSkillsState();
  assert.equal(Object.keys(skills).length, 12);

  // Verify Cooking cumulative XP from Lv 1 to Lv 100 is strictly 5,000 XP
  let sumCookingXp = 0;
  for (let lv = 1; lv < 100; lv++) {
    sumCookingXp += getSkillXpToNextLevel('cooking', lv);
  }
  assert.equal(sumCookingXp, 5000);

  // Grant 4,999 XP -> Lv 99, then +1 XP -> Lv 100 with 20 talent points
  const r1 = addSkillXp(skills, 'cooking', 4999);
  assert.equal(r1.newLevel, 99);
  assert.equal(getTotalTalentPoints(r1.newLevel), 19);

  const r2 = addSkillXp(skills, 'cooking', 1);
  assert.equal(r2.newLevel, 100);
  assert.equal(getTotalTalentPoints(r2.newLevel), 20);
  assert.equal(getAvailableTalentPoints(skills.cooking), 20);
});

test('Skill talent allocation applies bonuses and 200 Ancient Coin reset refunds all spent points', () => {
  const skills = createInitialSkillsState();
  addSkillXp(skills, 'cooking', 200); // Level >= 15 -> >= 3 talent points
  const ptsBefore = getAvailableTalentPoints(skills.cooking);
  assert.ok(ptsBefore >= 3);

  assert.equal(allocateTalentPoint(skills, 'cooking', 'cooking_well_fed_threshold').ok, true);
  assert.equal(allocateTalentPoint(skills, 'cooking', 'cooking_well_fed_threshold').ok, true);
  assert.equal(getAvailableTalentPoints(skills.cooking), ptsBefore - 2);

  const bonuses = computeSkillBonuses(skills);
  assert.equal(bonuses.wellFedThresholdReduction, 10);

  // Insufficient coins (< 200) must fail
  const failReset = resetSkillTalents(skills, 'cooking', 199);
  assert.equal(failReset.ok, false);
  assert.equal(skills.cooking.talents['cooking_well_fed_threshold'], 2);

  // Exactly 200 coins succeeds and refunds points
  const okReset = resetSkillTalents(skills, 'cooking', 200);
  assert.equal(okReset.ok, true);
  assert.equal(okReset.coinsSpent, 200);
  assert.equal(okReset.refundedPoints, 2);
  assert.equal(getAvailableTalentPoints(skills.cooking), ptsBefore);
});

test('Hunger rules: 20-tile drain (40 casual, 0 mounted), Well-Fed threshold 75 -> 50 (+5%), Starving <25 (-25% at 0)', () => {
  // Normal walking drain: 20 tiles per point
  const walk1 = stepWalkingHungerDrain(0, 45, { casualMode: false });
  assert.equal(walk1.hungerLost, 2);
  assert.equal(walk1.nextWalkAccum, 5);

  // Casual mode: 40 tiles per point
  const walkCasual = stepWalkingHungerDrain(0, 45, { casualMode: true });
  assert.equal(walkCasual.hungerLost, 1);
  assert.equal(walkCasual.nextWalkAccum, 5);

  // Mounted: 0 drain
  const walkMounted = stepWalkingHungerDrain(10, 100, { isMounted: true });
  assert.equal(walkMounted.hungerLost, 0);
  assert.equal(walkMounted.nextWalkAccum, 10);

  // Well-Fed default threshold 75 -> +5%
  assert.equal(computeHungerStatus(74, 0).state, 'normal');
  const wellFed = computeHungerStatus(75, 0);
  assert.equal(wellFed.state, 'well_fed');
  assert.equal(wellFed.damageMultiplier, 1.05);
  assert.equal(wellFed.maxHpMultiplier, 1.05);

  // Cooking talent 5 points (-25 reduction) lowers Well-Fed threshold to 50
  const wellFedTalent = computeHungerStatus(50, 25);
  assert.equal(wellFedTalent.state, 'well_fed');
  assert.equal(wellFedTalent.wellFedThreshold, 50);

  // Starving: hunger 15 -> -10%, hunger 0 -> -25%
  const starve15 = computeHungerStatus(15, 0);
  assert.equal(starve15.state, 'starving');
  assert.equal(starve15.damageMultiplier, 0.9);

  const starve0 = computeHungerStatus(0, 0);
  assert.equal(starve0.state, 'starving');
  assert.equal(starve0.damageMultiplier, 0.75);
  assert.equal(starve0.maxHpMultiplier, 0.75);
});

test('2-Slot Cooking synthesis: order-independent, max(I1, I2) same buffs, Rare/Epic pre-round, dual Golden x1.15, permanent HP unmultiplied', () => {
  // Order independence
  const dishAB = synthesizeCookedDish('cave_berry', 'glow_mushroom', 'normal');
  const dishBA = synthesizeCookedDish('glow_mushroom', 'cave_berry', 'normal');
  assert.ok(dishAB && dishBA);
  assert.equal(dishAB.pairKey, dishBA.pairKey);
  assert.equal(dishAB.dishName, dishBA.dishName);
  assert.equal(dishAB.hungerRestore, dishBA.hungerRestore);
  // Distinct buffs preserved (moveSpeed from berry, mining from mushroom)
  assert.equal(dishAB.buffs.moveSpeedPct, 0.08);
  assert.equal(dishAB.buffs.miningPct, 0.1);

  // Identical buff type takes Math.max(I1, I2) only:
  // glow_mushroom (miningPct 0.10) + golden_mushroom (miningPct 0.16) -> max is 0.16, not 0.26
  const sameBuffDish = synthesizeCookedDish('glow_mushroom', 'golden_mushroom', 'normal');
  assert.ok(sameBuffDish);
  assert.equal(sameBuffDish.dualGoldenBonus, false);
  assert.equal(sameBuffDish.buffs.miningPct, 0.16);

  // Rare (x1.25) and Epic (x1.50) + Dual Golden/Legendary (extra x1.15) applied before rounding
  // golden_berry (move 0.12, dmg 0.08, hunger 22) + golden_mushroom (mining 0.16, crit 0.06, hunger 20)
  const dualEpic = synthesizeCookedDish('golden_berry', 'golden_mushroom', 'epic');
  assert.ok(dualEpic);
  assert.equal(dualEpic.dualGoldenBonus, true);
  // Total multiplier = 1.50 * 1.15 = 1.725
  assert.equal(dualEpic.hungerRestore, Math.round((22 + 20) * 1.5 * 1.15)); // round(72.45) = 72
  assert.equal(dualEpic.buffs.miningPct, Math.round(0.16 * 1.5 * 1.15 * 1000) / 1000); // 0.276
  assert.equal(dualEpic.buffs.damagePct, Math.round(0.08 * 1.5 * 1.15 * 1000) / 1000); // 0.138

  // Permanent Max HP once-per-character ingredients:
  // amber_larva (+25) + abyssal_heart_fruit (+35, Legendary) -> summed to 60, NOT multiplied by Epic 1.50x!
  const permDish = synthesizeCookedDish('amber_larva', 'abyssal_heart_fruit', 'epic');
  assert.ok(permDish);
  assert.equal(permDish.permanentMaxHpBonus, 60);
  assert.deepEqual(permDish.permanentHpSourceIds.sort(), ['abyssal_heart_fruit', 'amber_larva']);

  // Consuming permanent HP sources grants +60 once and 0 on repeat consumption
  const consumed: string[] = [];
  assert.equal(applyPermanentHpSources(consumed, permDish.permanentHpSourceIds), 60);
  assert.equal(applyPermanentHpSources(consumed, permDish.permanentHpSourceIds), 0);

  // Codex tracks best quality & cook count
  const codex = recordCookingCodex([], dishAB);
  assert.equal(codex.length, 1);
  assert.equal(codex[0].bestQuality, 'normal');
  const dishRare = synthesizeCookedDish('cave_berry', 'glow_mushroom', 'rare')!;
  recordCookingCodex(codex, dishRare);
  assert.equal(codex[0].timesCooked, 2);
  assert.equal(codex[0].bestQuality, 'rare');
});
