import type { SaveData } from './SaveSlotStore';

export const CAMPAIGN_LEVEL_COUNT = 10;
export const KEYS_PER_LEVEL_UNLOCK = 3;

export interface CampaignCardInfo {
  number: number;
  name: string;
  image: string;
  implemented: boolean;
  saveId?: string;
}

/** Presentation metadata only; objective tracking stays in GameProgress. */
export const CAMPAIGN_CARDS: CampaignCardInfo[] = [
  { number: 1, name: 'Nivel Introductorio', image: 'assets/ui/level_1_card.png', implemented: true, saveId: 'magic-academy-3d' },
  { number: 2, name: 'Paso del Viento Amarillo', image: 'assets/ui/level_2_card.png', implemented: false },
  { number: 3, name: 'Aldea de los Mil Faroles', image: 'assets/ui/level_3_card.png', implemented: false },
  { number: 4, name: 'Montaña de Hueso Blanco', image: 'assets/ui/level_4_card.png', implemented: false },
  { number: 5, name: 'Cueva de la Nube de Fuego', image: 'assets/ui/level_5_card.png', implemented: false },
  { number: 6, name: 'Montañas Llameantes', image: 'assets/ui/level_6_card.png', implemented: false },
  { number: 7, name: 'Río de las Arenas Fluyentes', image: 'assets/ui/level_7_card.png', implemented: false },
  { number: 8, name: 'Caverna de las Siete Arañas', image: 'assets/ui/level_8_card.png', implemented: false },
  { number: 9, name: 'Puertas del Palacio de Jade', image: 'assets/ui/level_9_card.png', implemented: false },
  { number: 10, name: 'Trono de los Sellos', image: 'assets/ui/level_10_card.png', implemented: false },
];

/** Level 1 is the starting level; each following card costs three more keys. */
export function keysRequiredForLevel(level: number): number {
  return level <= 1 ? 0 : (level - 1) * KEYS_PER_LEVEL_UNLOCK;
}

export function highestUnlockedLevel(keyCount: number): number {
  return Math.max(1, Math.min(CAMPAIGN_LEVEL_COUNT, Math.floor(Math.max(0, keyCount) / KEYS_PER_LEVEL_UNLOCK) + 1));
}

export function progressionKeyCount(save: SaveData | null): number {
  if (!save) return 0;
  if (Array.isArray(save.progressionKeyIds)) return new Set(save.progressionKeyIds.filter((id): id is string => typeof id === 'string')).size;
  return Object.entries(save.collectedKeys ?? {}).filter(([id, collected]) => collected && id !== 'key5_pots').length;
}

/**
 * The campaign reward is earned only when every authored campaign level is
 * playable and has a completion record. Future cards and fabricated/unknown
 * save IDs must never unlock the reward early.
 */
export function isCampaignRewardComplete(
  completedLevelIds: readonly string[] | null | undefined,
  cards: readonly CampaignCardInfo[] = CAMPAIGN_CARDS,
): boolean {
  if (!Array.isArray(completedLevelIds) || cards.length !== CAMPAIGN_LEVEL_COUNT) return false;
  const playableLevels = cards.filter((card) => card.implemented && typeof card.saveId === 'string');
  if (playableLevels.length !== CAMPAIGN_LEVEL_COUNT) return false;
  const completed = new Set(completedLevelIds);
  return playableLevels.every((card) => completed.has(card.saveId!));
}
