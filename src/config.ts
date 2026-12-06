import type { GameConfig } from './types.ts';

export const DEFAULT_CONFIG: GameConfig = {
  size: 17,
  maxHp: 100,
  bonkDamage: 20,
  shootDamage: 15,
  shootCost: 1,
  shootRange: 5,
  shootBaseChance: 100,
  shootFalloff: 12,
  bushCover: 30,
  highGroundCover: 20,
  highGroundRange: 1,
  fireworkDamage: 35,
  fireworkRange: 3,
  fireworkCost: 2,
  fenceCost: 1,
  bridgeCost: 1,
  petalCap: 6,
  mochiCap: 2,
  mochiHeal: 40,
  mochiRange: 4,
  mochiFalloff: 15,
  mochiEvery: 12,
  strandedDamage: 15,
  visionRadius: 5,
  petalSpawnEvery: 5,
  basePetalEvery: 5,
  startPetals: 2,
  runnerSpeed: 2,
  runnerBonusPetals: 1,

  capturesToWin: 2,
  baseHp: 200,
  baseHeal: 10,
  respawnBase: 4,
  respawnStep: 2,
  flagPassRange: 3,
  flagFuse: 16,
  flagIdleReturn: 12,
  gateCooldown: 3,
  overtimeStart: 60,
  overtimeBaseDamage: 5,
  maxTicks: 110,

  chatMaxLen: 200,
  notesMaxLen: 400,
  briefingMaxLen: 600,
  chatWindow: 2,
  layout: 'corners',
  matchLog: true,
  logMaxChars: 80_000,
};

/** Which API a model is called through. */
export type ApiName = 'openrouter' | 'openrouter_deepseek' | 'agnes';

export interface TeamRoster {
  /** Stable key used to pick teams for a match, e.g. "claude". */
  key: string;
  name: string;
  provider: string;
  /** One letter for agent and base ids: "C" gives C1, C2, C-base. Unique per roster. */
  tag: string;
  /** Colour key the viewer uses for this team. */
  color: string;
  api: ApiName;
  /** The leader's model; also the partner's if the leader drafts a twin. */
  flagship: string;
  /** The partner's model if the leader drafts a runner. */
  small: string;
  /** Viewer characters for [leader, partner]. */
  characters: [string, string];
  /** How much hidden reasoning to ask for (OpenRouter models only). Default 'low'; 'off' switches it off where the model allows. */
  reasoning?: 'off' | 'minimal' | 'low' | 'medium' | 'high';
  /** Reply token limit, hidden reasoning included. Raise it for models that reason at length. Default 2500. */
  maxTokens?: number;
  /** Ask for the notes before the action in each reply. A model with no hidden reasoning otherwise commits
   *  to a move before it has thought at all (it walked into ponds its own notes had just warned about). */
  planFirst?: boolean;
}

export interface Preset {
  description: string;
  teams: TeamRoster[];
  /** Roster keys that play when a match does not name its teams. */
  defaultTeams: string[];
}

const claude = (flagship: string, small: string): TeamRoster =>
  ({ key: 'claude', name: 'Claude', provider: 'Anthropic', tag: 'C', color: 'orange', api: 'openrouter', flagship, small, characters: ['fable', 'opus'] });
const gpt = (flagship: string, small: string): TeamRoster =>
  ({ key: 'gpt', name: 'GPT', provider: 'OpenAI', tag: 'G', color: 'green', api: 'openrouter', flagship, small, characters: ['astra', 'sol'] });
const gemini = (flagship: string, small: string): TeamRoster =>
  // Gemini spends several times more hidden reasoning than the others at the same setting, which made it slow and costly.
  ({ key: 'gemini', name: 'Gemini', provider: 'Google', tag: 'M', color: 'blue', api: 'openrouter', flagship, small, characters: ['gemini', 'gemini_s'], reasoning: 'minimal' });
// DeepSeek is on OpenRouter but is reached with a second OpenRouter key (see OPENROUTER_KEYS).
// With reasoning on it thinks for 2,000 to 4,000 hidden tokens a move whatever effort is asked for:
// 25 seconds a tick, and replies cut off at the token limit. With reasoning off it answers in 1 to 3 seconds.
const deepseek = (flagship: string, small: string): TeamRoster =>
  ({ key: 'deepseek', name: 'DeepSeek', provider: 'DeepSeek', tag: 'D', color: 'indigo', api: 'openrouter_deepseek', flagship, small, characters: ['deepseek', 'deepseek_s'], reasoning: 'off', planFirst: true });
// Agnes is not on OpenRouter; it is called through its own OpenAI-compatible endpoint.
const agnes: TeamRoster =
  { key: 'agnes', name: 'Agnes', provider: 'Agnes AI', tag: 'A', color: 'purple', api: 'agnes', flagship: 'agnes-3.0-flash', small: 'agnes-3.0-flash', characters: ['agnes', 'agnes_s'] };

/** OpenRouter can be reached with more than one key: each entry is an API name and the key it uses.
 *  A key comes from the named environment variable, from the file named by <name>_FILE, or from the Keychain. */
export const OPENROUTER_KEYS: Record<Extract<ApiName, `openrouter${string}`>, string> = {
  openrouter: 'OPENROUTER_API_KEY',
  openrouter_deepseek: 'OPENROUTER_DEEPSEEK_API_KEY',
};

/** Endpoints for APIs other than OpenRouter. The key comes from the named
 *  environment variable, or the macOS login Keychain item of the same name. */
export const OPENAI_COMPATIBLE: Record<'agnes', { baseUrl: string; keyName: string; pricePerMTok: [number, number] }> = {
  agnes: { baseUrl: 'https://apihub.agnes-ai.com/v1', keyName: 'AGNES_API_KEY', pricePerMTok: [0.05, 0.15] },
};

// OpenRouter model ids checked against https://openrouter.ai/api/v1/models on 2026-12-06.
const DEFAULT_TEAMS = ['claude', 'gpt', 'gemini'];
const FOUR_TEAMS = ['claude', 'gpt', 'gemini', 'deepseek'];
export const PRESETS: Record<string, Preset> = {
  premier: {
    description: 'Top flagships lead; a runner is the model one tier beneath its leader. Expensive: with four teams, up to 20 cents a tick.',
    teams: [
      claude('anthropic/claude-fable-5.2', 'anthropic/claude-opus-5.5'),
      gpt('openai/gpt-6.2-astra', 'openai/gpt-6.2-sol'),
      gemini('google/gemini-4-carbon', 'google/gemini-4-neon'),
      deepseek('~deepseek/deepseek-pro-latest', '~deepseek/deepseek-flash-latest'),
      agnes,
    ],
    defaultTeams: FOUR_TEAMS,
  },
  standard: {
    description: 'Mid-tier leaders with small-model runners. A few dollars for a long three-team match.',
    teams: [
      claude('anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5'),
      gpt('openai/gpt-6.2-sol', 'openai/gpt-6-luna'),
      gemini('google/gemini-4-hydrogen', 'google/gemini-3.5-flash-lite'),
      deepseek('~deepseek/deepseek-pro-latest', '~deepseek/deepseek-flash-latest'),
      agnes,
    ],
    defaultTeams: DEFAULT_TEAMS,
  },
  quick: {
    description: 'Fast responders, one model per team: Claude Sonnet, GPT Luna, Gemini Hydrogen and Agnes. Roughly 3 to 4 cents a tick with four teams.',
    teams: [
      claude('anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-5.5'),
      gpt('openai/gpt-6-luna', 'openai/gpt-6-luna'),
      gemini('google/gemini-4-hydrogen', 'google/gemini-4-hydrogen'),
      deepseek('~deepseek/deepseek-flash-latest', '~deepseek/deepseek-flash-latest'),
      agnes,
    ],
    defaultTeams: ['claude', 'gpt', 'gemini', 'agnes'],
  },
  budget: {
    description: 'Small models everywhere. Cents per match; good for trying rule changes.',
    teams: [
      claude('anthropic/claude-haiku-5.5', 'anthropic/claude-haiku-5.5'),
      gpt('openai/gpt-6-luna', 'openai/gpt-6-luna'),
      gemini('google/gemini-3.5-flash-lite', 'google/gemini-3.5-flash-lite'),
      deepseek('~deepseek/deepseek-flash-latest', '~deepseek/deepseek-flash-latest'),
      agnes,
    ],
    defaultTeams: DEFAULT_TEAMS,
  },
};

export const DEFAULT_PRESET = 'budget';
