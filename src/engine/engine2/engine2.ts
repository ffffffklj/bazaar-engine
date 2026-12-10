import {
  Ability,
  Card,
  Aura,
  Tooltip,
  AttributeType,
  Enchantments,
} from "../../types/cardTypes";
import { useOfficialCounterTemplate } from "./combatTemplates";
import {
  EventBus,
  EventHandler,
  GameEventConstructor,
  processBurn,
  processPoisonAndRegen,
  setupEventHandlers,
  checkPlayerDeaths,
} from "./eventBus";
import { GameFightStartedEvent, GameTickEvent } from "./events";
import {
  ApplyAttributeDraftsCommand,
  Command,
  SnapshotAttributesCommand,
} from "./commands";
import { RandomGenerator } from "pure-rand/types/RandomGenerator";
import { Hero, Tier } from "@/types/shared";
import { CombatRules, resolveCombatRules } from "./combatRules";

/**
 * Represents a unique identifier for a card in any location (board or stash)
 */
export type CardLocationID = {
  playerIdx: number;
  location: "board" | "stash";
  cardIdx: number;
};

/**
 * Represents a unique identifier for a card on the board
 */
export type BoardCardID = {
  playerIdx: number;
  cardIdx: number;
};

export function cardLocationIdIsEqual(
  a: CardLocationID,
  b: CardLocationID,
): boolean {
  return (
    a.playerIdx === b.playerIdx &&
    a.location === b.location &&
    a.cardIdx === b.cardIdx
  );
}

/**
 * Command log entry interface
 */
export interface CommandLogEntry {
  commandType: string;
  params: Record<string, unknown>;
  timestamp: number;
  step: number;
  description: string;
}

/**
 * Unified log entry for both commands and events
 */
export interface LogEntry {
  simulationTime?: number;
  type: "command" | "event";
  name: string;
  description: string;
  data?: Record<string, unknown>;
  timestamp: number;
  step: number;
}

export interface CardConfig {
  cardId: string;
  tier?: Tier;
  enchantment?: keyof Enchantments;
  attributeOverrides?: Partial<Record<AttributeType, number>>;
}

/**
 * Type for card attribute snapshots and drafts
 */
export type CardAttributeSnapshot = {
  [key in AttributeType | "tick"]?: number;
} & {
  tags?: string[];
};

export type BoardCard = {
  [key in AttributeType]: number | undefined;
} & {
  officialCounterTemplate?: boolean;
  card: Card;
  uuid: string; // Used to identify similar cards in drag and drop
  tick: number;
  tags: string[]; // visible tags on the card. Dynamic as certain auras can append tags.
  HiddenTags: string[];
  tier: Tier;
  Enchantment?: keyof Enchantments | null;
  isDisabled: boolean;
  Auras: { [key: string]: Aura };
  AbilityIds: string[];
  AuraIds: string[];
  TooltipIds: number[];
  Abilities: { [key: string]: Ability };
  Localization: {
    Title: {
      Text: string;
    };
    Tooltips: Tooltip[];
  };
  internalCommandQueue: Command[];
  internalCommandQueueCooldown: number;
  registeredTriggers: Map<GameEventConstructor, EventHandler[]>;
  // New field for attribute draft
  attributeDraft?: CardAttributeSnapshot;
};

/**
 * Type for player attribute snapshots and drafts
 */
export type PlayerAttributeSnapshot = {
  HealthMax?: number;
  Health?: number;
  HealthRegen?: number;
  Shield?: number;
  Burn?: number;
  Poison?: number;
  Joy?: number;
  Speed?: number;
  Gold?: number;
  Income?: number;
};

export interface Player {
  runCounters?: Partial<Record<RunCounterAttribute, number>>;
  HealthMax: number;
  Health: number;
  HealthRegen: number;
  Shield: number;
  Burn: number;
  Poison: number;
  Joy: number;
  Speed: number;
  Gold: number;
  Income: number;
  Hero: Hero | (string & {});
  board: BoardCard[];
  stash: BoardCard[];
  // New field for attribute draft
  attributeDraft?: PlayerAttributeSnapshot;
}

/**
 * Extended GameState that includes EventBus
 */
export interface GameState {
  disabledReferenceUuids?: ReadonlySet<string>;
  transformChoices?: Record<string, TransformChoice[]>;
  combatRules?: Partial<CombatRules>;
  deathTriggersProcessed?: Set<number>;
  sandstormState?: { damage: number; interval: number; elapsed: number };
  tick: number;
  step: number;
  isPlaying: boolean;
  players: Player[];
  randomGen: RandomGenerator;
  winner?: "Player" | "Enemy" | "Draw";
  sandstormStartTick: number;
  eventBus: EventBus;
  // Attribute snapshots for the current tick
  attributeSnapshots?: {
    players: PlayerAttributeSnapshot[];
    cards: Map<string, CardAttributeSnapshot>; // Keyed by card UUID
  };
  // Flag to indicate if this tick has been snapshotted
  isTickSnapshotted: boolean;
}

export type RunCounterAttribute =
  | "Custom_3"
  | "Custom_4"
  | "Custom_5"
  | "Custom_6"
  | "Custom_7"
  | "Custom_8"
  | "Custom_9";

export interface TransformChoice {
  cardId: string;
  tier?: Tier;
}

/**
 * Game Engine using EventBus and Command pattern
 */
export class Engine2 {
  private gameState: GameState;
  private fightStarted: boolean;

  constructor(initialGameState: GameState) {
    this.fightStarted = initialGameState.tick > 0;
    // Create EventBus with reference to gameState
    const eventBus = new EventBus({} as GameState); // Temporary until gameState is created

    // Create a new GameState with EventBus
    this.gameState = {
      ...initialGameState,
      combatRules: resolveCombatRules(initialGameState.combatRules),
      eventBus,
      step: 0,
      isTickSnapshotted: false,
    };

    // Update the EventBus reference to the real gameState
    eventBus.updateGameState(this.gameState);

    this.gameState.players.forEach((player) => {
      [...player.board, ...player.stash].forEach((card) =>
        useOfficialCounterTemplate(this.gameState, card),
      );
    });

    // Set up event handlers
    setupEventHandlers(this.gameState);
  }

  /**
   * Process a single game tick
   */
  processTick() {
    this.gameState.eventBus.emit(new GameTickEvent());
  }

  private beginFight(): void {
    if (this.fightStarted) return;
    this.fightStarted = true;
    new SnapshotAttributesCommand().execute(this.gameState);
    this.gameState.eventBus.emit(new GameFightStartedEvent());
    if (resolveCombatRules(this.gameState.combatRules).deferredEffects) {
      this.processTick();
      return;
    }
    new ApplyAttributeDraftsCommand().execute(this.gameState);
    processPoisonAndRegen(this.gameState);
    processBurn(this.gameState);
    checkPlayerDeaths(this.gameState);
    new ApplyAttributeDraftsCommand().execute(this.gameState);
  }

  advance(ticks: number = 1): GameState {
    if (!Number.isSafeInteger(ticks) || ticks < 0) {
      throw new RangeError("ticks must be a non-negative safe integer");
    }
    this.beginFight();
    for (let tick = 0; tick < ticks && this.gameState.isPlaying; tick++) {
      this.gameState.step++;
      this.gameState.tick += resolveCombatRules(
        this.gameState.combatRules,
      ).tickMs;
      this.processTick();
    }
    return this.gameState;
  }

  runFinal(maxSteps: number = 10000): GameState {
    return this.advance(maxSteps);
  }

  /**
   * Run the game for a specified number of steps
   */
  run(maxSteps: number = 10000): GameState[] {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) {
      throw new RangeError("maxSteps must be a non-negative safe integer");
    }
    this.beginFight();

    const steps: GameState[] = [this.createGameStateCopy()];

    try {
      for (let i = 0; i < maxSteps && this.gameState.isPlaying; i++) {
        this.advance();

        // Create a step copy with the current step index
        const stepCopy = this.createGameStateCopy();

        steps.push(stepCopy);

        // Check if game is still active
        if (steps.at(-1)?.isPlaying === false) {
          break;
        }
      }
    } catch (error) {
      console.log("Game state on error:", this.gameState);
      console.error("Error:", error);
      throw error;
    }

    return steps;
  }

  /**
   * Create a deep copy of the current game state
   */
  private createGameStateCopy(): GameState {
    // Create a new GameState with the same EventBus
    const copy = {
      ...this.gameState,
      players: this.gameState.players.map((player) => ({
        ...player,
        board: player.board.map((boardCard) => ({ ...boardCard })),
      })),
    };

    return copy;
  }

  /**
   * Get the current game state.
   */
  getGameState(): GameState {
    return this.gameState;
  }
}
export type PlayerAttributeNumber = keyof {
  [K in keyof Player as Player[K] extends number ? K : never]: Player[K];
};
