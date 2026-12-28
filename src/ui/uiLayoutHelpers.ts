import { ALL_SKILLS } from '../data/registry';
import { getAvailableTalentPoints } from '../simulation/SurvivalSystem';
import type { HudSnapshot, SkillsState } from '../types/entity';

export function getInteractPromptLabel(kind: HudSnapshot['nearbyInteractKind']): string | null {
  switch (kind) {
    case 'core':
      return 'アビサル・コアを調べる';
    case 'chest':
      return 'チェストを開く';
    case 'cooking':
      return '調理鍋を開く';
    case 'station':
      return '作業台で製作';
    case 'lever':
      return 'レバーを切り替える';
    case 'arm':
      return 'ロボットアーム設定';
    case 'trough':
      return 'エサ箱を確認';
    case null:
      return null;
  }
}

export function countTotalUnspentTalentPoints(skills: SkillsState): number {
  let total = 0;
  for (const def of ALL_SKILLS) {
    const prog = skills[def.id];
    if (!prog) continue;
    total += getAvailableTalentPoints(prog);
  }
  return total;
}
