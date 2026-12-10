import { GameState, CardLocationID, LogEntry, BoardCard } from "./engine2";
import * as Commands from "./commands";
import { AttributeType, Priority } from "../../types/cardTypes";
import {
  GameEndedEvent,
  GameEvent,
  GameTickEvent,
  PlayerDiedEvent,
} from "./events";
import { getCardAttribute, getPlayerAttribute } from "./getAttribute";
import {
  ModifyCardAttributeCommand,
  FireCardCommand,
  SnapshotAttributesCommand,
  ApplyAttributeDraftsCommand,
} from "./commands";
import { getBoardCardByID } from "./targeting";
import { CARD_INTERNAL_TICK_RATE } from "./constants";
import {
  calculateCooldownAdvance,
  resolveCombatRules,
  roundHalfToEven,
} from "./combatRules";

// Priority order mapping for sorting
const priorityOrder = {
  [Priority.Immediate]: 0,
  [Priority.Highest]: 1,
  [Priority.High]: 2,
  [Priority.Medium]: 3,
  [Priority.Low]: 4,
  [Priority.Lowest]: 5,
};

/**
 * Type-safe EventBus for game events
 */

export type EventHandler<T extends GameEvent = GameEvent> = (
  gameState: GameState,
  event: T,
) => void;

export type EventTester<T extends GameEvent = GameEvent> = (
  gameState: GameState,
  event: T,
) => boolean;

// Type that represents any GameEvent constructor
export type GameEventConstructor<T extends GameEvent = GameEvent> = {
  new (...args: never[]): T;
};

interface PrioritizedEventHandler<T extends GameEvent = GameEvent> {
  handler: EventHandler<T>;
  tester: EventTester<T> | null;
  priority: Priority;
}

export interface EventLogEntry {
  eventName: string;
  data: GameEvent;
  timestamp: number;
  step: number;
}

interface TimedEffect {
  execute: () => void;
  targetUuid?: string;
  owners: string[];
  notBefore: number;
}

export class EventBus {
  // Store listeners by event class constructor
  private listeners: Map<
    GameEventConstructor,
    Array<PrioritizedEventHandler<GameEvent>>
  > = new Map();
  private gameState: GameState;
  private unifiedLog: Array<LogEntry> = [];
  private loggingEnabled = true;
  private maxLogEntries = Infinity;
  private droppedLogEntries = 0;
  private eventCounts: Record<string, number> = {};
  private commandCounts: Record<string, number> = {};
  private pendingEffects: Array<{
    key: string;
    priority: Priority;
    execute: () => void;
  }> = [];
  private effectGroups = new Map<
    string,
    {
      priority: Priority;
      readyAt: number;
      actions: Array<() => void>;
    }
  >();
  private timedEffects = new Map<
    string,
    {
      priority: Priority;
      readyAt: number;
      actions: TimedEffect[];
    }
  >();
  private pendingCharges = new Map<string, number>();

  getPendingChargeCount(targetUuid: string): number {
    return this.pendingCharges.get(targetUuid) ?? 0;
  }

  enqueueTimedEffect(
    key: string,
    priority: Priority,
    execute: () => void,
    targetUuid?: string,
    options: { owners?: string[]; notBefore?: number } = {},
  ): boolean {
    this.processTimedEffects();
    if (targetUuid && this.getPendingChargeCount(targetUuid) >= 8) return false;
    let group = this.timedEffects.get(key);
    if (!group) {
      group = { priority, readyAt: -Infinity, actions: [] };
      this.timedEffects.set(key, group);
    }
    group.actions.push({
      execute,
      targetUuid,
      owners: options.owners ?? [],
      notBefore: options.notBefore ?? -Infinity,
    });
    if (targetUuid) {
      this.pendingCharges.set(
        targetUuid,
        this.getPendingChargeCount(targetUuid) + 1,
      );
    }
    this.consumeTimedEffect(group);
    return true;
  }

  private consumeTimedEffect(group: {
    readyAt: number;
    actions: TimedEffect[];
  }): void {
    if (
      group.readyAt > this.gameState.tick ||
      group.actions.length === 0 ||
      group.actions[0].notBefore > this.gameState.tick
    )
      return;
    const effect = group.actions.shift()!;
    group.readyAt =
      this.gameState.tick +
      resolveCombatRules(this.gameState.combatRules).effectRepeatDelayMs;
    if (effect.targetUuid) {
      this.pendingCharges.set(
        effect.targetUuid,
        this.getPendingChargeCount(effect.targetUuid) - 1,
      );
    }
    effect.execute();
  }

  processTimedEffects(): void {
    const groups = [...this.timedEffects.values()].sort(
      (first, second) =>
        priorityOrder[first.priority] - priorityOrder[second.priority],
    );
    for (const group of groups) this.consumeTimedEffect(group);
  }

  cancelCardEffects(uuid: string): void {
    for (const group of this.timedEffects.values()) {
      group.actions = group.actions.filter((effect) => {
        if (effect.targetUuid !== uuid && !effect.owners.includes(uuid))
          return true;
        if (effect.targetUuid)
          this.pendingCharges.set(
            effect.targetUuid,
            this.getPendingChargeCount(effect.targetUuid) - 1,
          );
        return false;
      });
    }
  }

  enqueueEffect(
    key: string,
    priority: Priority,
    execute: () => void,
    owners: string[] = [],
  ): void {
    if (resolveCombatRules(this.gameState.combatRules).queuedCharges) {
      this.enqueueTimedEffect(`effect:${key}`, priority, execute, undefined, {
        owners,
      });
      return;
    }
    this.pendingEffects.push({ key, priority, execute });
  }

  processEffects(): void {
    const rules = resolveCombatRules(this.gameState.combatRules);
    const groups = [...this.effectGroups.values()].sort(
      (first, second) =>
        priorityOrder[first.priority] - priorityOrder[second.priority],
    );
    for (const group of groups) {
      if (group.readyAt <= this.gameState.tick && group.actions.length > 0) {
        group.actions.shift()!();
        group.readyAt = this.gameState.tick + rules.effectRepeatDelayMs;
      }
    }
    const pending = this.pendingEffects;
    this.pendingEffects = [];
    for (const effect of pending) {
      let group = this.effectGroups.get(effect.key);
      if (!group) {
        group = {
          priority: effect.priority,
          readyAt: this.gameState.tick + rules.tickMs,
          actions: [],
        };
        this.effectGroups.set(effect.key, group);
      }
      group.actions.push(effect.execute);
    }
  }

  configureLogging(enabled: boolean, maxEntries: number = Infinity): void {
    if (maxEntries < 0 || Number.isNaN(maxEntries)) {
      throw new RangeError("maxEntries must be non-negative");
    }
    this.loggingEnabled = enabled;
    this.maxLogEntries = maxEntries;
    this.unifiedLog = [];
    this.droppedLogEntries = 0;
  }

  getStats() {
    return {
      events: { ...this.eventCounts },
      commands: { ...this.commandCounts },
      droppedLogEntries: this.droppedLogEntries,
    };
  }

  private canLog(): boolean {
    if (!this.loggingEnabled) return false;
    if (this.unifiedLog.length < this.maxLogEntries) return true;
    this.droppedLogEntries++;
    return false;
  }

  constructor(gameState: GameState) {
    this.gameState = gameState;
    this.listeners = new Map();
    this.unifiedLog = [];
  }

  /**
   * Register a listener for a specific event with priority and test function
   */
  on<T extends GameEvent>(
    eventClass: GameEventConstructor<T>,
    callback: EventHandler<T>,
    priority: Priority = Priority.Medium,
    tester: EventTester<T> | null = null,
  ): void {
    if (!this.listeners.has(eventClass)) {
      this.listeners.set(eventClass, []);
    }

    // Create prioritized event handler
    const prioritizedHandler: PrioritizedEventHandler<T> = {
      handler: callback,
      tester,
      priority,
    };

    // Add to listeners array
    const eventListeners = this.listeners.get(eventClass);
    if (eventListeners) {
      eventListeners.push(
        prioritizedHandler as PrioritizedEventHandler<GameEvent>,
      );

      // Sort the listeners by priority (lower priority value = higher precedence)
      eventListeners.sort(
        (a, b) => priorityOrder[a.priority] - priorityOrder[b.priority],
      );
    }
  }

  /**
   * Emit an event instance
   */
  emit<T extends GameEvent>(event: T): void {
    // Find the matching constructor for this event instance
    const eventClass = Object.getPrototypeOf(event)
      .constructor as GameEventConstructor<T>;
    const eventListeners = this.listeners.get(eventClass);

    // Get the step from the gameState
    const step = this.gameState.step;

    // Add to unified log
    this.eventCounts[event.type] = (this.eventCounts[event.type] ?? 0) + 1;
    if (this.canLog())
      this.unifiedLog.push({
        type: "event",
        name: event.type,
        description: event.getDescription(),
        data: event as unknown as Record<string, unknown>,
        timestamp: Date.now(),
        simulationTime: this.gameState.tick,
        step: step,
      });

    if (eventListeners) {
      const eligibleListeners = [...eventListeners].filter(
        (listener) =>
          !listener.tester || listener.tester(this.gameState, event),
      );
      // Execute handlers in priority order (already sorted)
      for (const listener of eligibleListeners) {
        if (!this.listeners.get(eventClass)?.includes(listener)) continue;
        (listener.handler as EventHandler<T>)(this.gameState, event);
      }
    }
  }

  /**
   * Type-safe method to create and emit an event in one step
   *
   * @example
   * eventBus.emitEvent(GameTickEvent, 100); // Creates and emits a GameTickEvent with tick 100
   */
  emitEvent<T extends GameEvent, Args extends unknown[]>(
    eventClass: { new (...args: Args): T },
    ...args: Args
  ): T {
    const event = new eventClass(...args);
    this.emit(event);
    return event;
  }

  /**
   * Remove a listener for a specific event
   */
  off<T extends GameEvent>(
    eventClass: GameEventConstructor<T>,
    callback: EventHandler<T>,
  ): void {
    const eventListeners = this.listeners.get(eventClass);
    if (eventListeners) {
      const index = eventListeners.findIndex(
        (item) => item.handler === callback,
      );
      if (index !== -1) {
        eventListeners.splice(index, 1);
      }
    }
  }

  /**
   * Clear all listeners
   */
  clear(): void {
    this.listeners.clear();
  }

  /**
   * Add a command entry to the unified log
   */
  addCommandToLog(command: Commands.Command): void {
    const name = command.constructor.name;
    this.commandCounts[name] = (this.commandCounts[name] ?? 0) + 1;
    if (this.canLog())
      this.unifiedLog.push({
        type: "command",
        name: command.constructor.name,
        description:
          command.toLogString?.() || `${command.constructor.name} executed`,
        data: this.getCommandParams(command),
        timestamp: Date.now(),
        step: this.gameState.step,
        simulationTime: this.gameState.tick,
      });
  }

  /**
   * Extract parameters from a command instance
   */
  private getCommandParams(command: Commands.Command): Record<string, unknown> {
    // Extract command parameters by filtering out methods and converting to plain object
    const params: Record<string, unknown> = {};
    Object.entries(command).forEach(([key, value]) => {
      if (typeof value !== "function" && key.startsWith("_") === false) {
        params[key] = value;
      }
    });
    return params;
  }

  /**
   * Returns a copy of the unified log for a specific step.
   */
  getUnifiedLog(step?: number): Array<LogEntry> {
    if (step !== undefined) {
      return JSON.parse(
        JSON.stringify(this.unifiedLog.filter((entry) => entry.step === step)),
      );
    }
    return JSON.parse(JSON.stringify(this.unifiedLog));
  }

  /**
   * Update the gameState reference
   * This should be called whenever a new gameState is created
   */
  updateGameState(gameState: GameState): void {
    this.gameState = gameState;
  }

  /**
   * Check if there are any listeners registered for a specific event type
   */
  hasListenersFor<T extends GameEvent>(
    eventClass: GameEventConstructor<T>,
  ): boolean {
    const listeners = this.listeners.get(eventClass);
    return !!listeners && listeners.length > 0;
  }

  /**
   * Get all event types that have registered listeners
   */
  getRegisteredEventTypes(): GameEventConstructor[] {
    return Array.from(this.listeners.keys());
  }

  /**
   * Clear all listeners for a specific event type
   */
  clearEventType<T extends GameEvent>(
    eventClass: GameEventConstructor<T>,
  ): void {
    this.listeners.delete(eventClass);
  }
}

/**
 * Setup event handlers for the game engine
 *
 * Event handlers are mostly used for ability triggers
 */
export function setupEventHandlers(gameState: GameState): void {
  const eventBus = gameState.eventBus;

  // For each card, register the cards abilities to the event bus
  gameState.players.forEach((player, playerID) => {
    player.board.forEach((card, cardID) => {
      new Commands.RegisterCardEventsCommand({
        playerIdx: playerID,
        cardIdx: cardID,
        location: "board",
      }).execute(gameState);
    });
  });

  // Handle game tick events with Highest priority
  eventBus.on(
    GameTickEvent,
    (gameState, _event) => {
      handleGameTick(gameState);
    },
    Priority.Highest,
  );
}

/**
 * Handle game tick event
 *
 * This is effectively the main game loop
 */
function handleGameTick(gameState: GameState): void {
  // Take a snapshot of the current attributes at the start of the tick
  new SnapshotAttributesCommand().execute(gameState);
  const rules = resolveCombatRules(gameState.combatRules);
  if (rules.queuedCharges) gameState.eventBus.processTimedEffects();
  if (rules.deferredEffects) processCardCooldowns(gameState);

  // Process poison and regen on 1000 tick intervals
  if (gameState.tick % 1000 === 0) {
    // Log operation
    gameState.eventBus.addCommandToLog(
      new Commands.SystemCommand("Process poison and regeneration"),
    );
    processPoisonAndRegen(gameState);
  }

  // Process burn on 500 tick intervals
  if (gameState.tick % 500 === 0) {
    // Log operation
    gameState.eventBus.addCommandToLog(
      new Commands.SystemCommand("Process burn damage"),
    );
    processBurn(gameState);
  }

  // Process card cooldowns
  gameState.eventBus.addCommandToLog(
    new Commands.SystemCommand("Process card cooldowns"),
  );
  if (!rules.deferredEffects) processCardCooldowns(gameState);

  // Process sandstorm damage
  const sandstormTick = gameState.tick - gameState.sandstormStartTick;
  if (sandstormTick >= 0) {
    gameState.eventBus.addCommandToLog(
      new Commands.SystemCommand("Process sandstorm damage"),
    );
    processSandstorm(gameState);
  }

  gameState.eventBus.processEffects();

  // Check for player deaths
  checkPlayerDeaths(gameState);

  // Apply drafted attribute changes at the end of the tick
  new ApplyAttributeDraftsCommand().execute(gameState);
}

/**
 * Process poison and health regeneration
 */
export function processPoisonAndRegen(gameState: GameState): void {
  gameState.players.forEach((player, playerID) => {
    // Process poison damage
    const poison = getPlayerAttribute(gameState, playerID, "Poison");
    if (poison > 0) {
      // Log specific player poison damage
      gameState.eventBus.addCommandToLog(
        new Commands.SystemCommand(
          `Player ${playerID} takes ${poison} poison damage`,
        ),
      );

      Commands.applyPlayerDamage(gameState, playerID, poison, "poison");
    }
  });
  gameState.players.forEach((player, playerID) => {
    // Process health regen
    const healthRegen = getPlayerAttribute(gameState, playerID, "HealthRegen");
    if (healthRegen > 0) {
      const health = getPlayerAttribute(gameState, playerID, "Health");
      const healthMax = getPlayerAttribute(gameState, playerID, "HealthMax");
      const nextHealth = Math.min(healthMax, health + healthRegen);

      if (health !== nextHealth) {
        // Log specific player regen
        gameState.eventBus.addCommandToLog(
          new Commands.SystemCommand(
            `Player ${playerID} regenerates ${healthRegen} health`,
          ),
        );

        new Commands.ModifyPlayerAttributeCommand(
          playerID,
          "Health",
          "set",
          nextHealth,
        ).execute(gameState);
      }
    }
  });
}

/**
 * Process burn effects
 */
export function processBurn(gameState: GameState): void {
  gameState.players.forEach((player, playerID) => {
    const burn = getPlayerAttribute(gameState, playerID, "Burn");
    if (burn > 0) {
      Commands.applyPlayerDamage(gameState, playerID, burn, "burn");
      // Log burn damage
      gameState.eventBus.addCommandToLog(
        new Commands.SystemCommand(`Player ${playerID} burned for ${burn}`),
      );

      new Commands.ModifyPlayerAttributeCommand(
        playerID,
        "Burn",
        "subtract",
        1,
      ).execute(gameState);
    }
  });
}

/**
 * Process card cooldowns and triggers
 */
function processCardCooldowns(gameState: GameState): void {
  // Set to track processed card UUIDs
  const processedCardUUIDs = new Set<string>();

  // Process all cards currently on the board
  gameState.players.forEach((player, playerID) => {
    // Create a copy of the board to iterate over as it might change during processing
    const boardCards = [...player.board];

    boardCards.forEach((card, cardID) => {
      const currentIndex = player.board.findIndex(
        (candidate) => candidate.uuid === card.uuid,
      );
      if (currentIndex >= 0)
        processCard(
          gameState,
          playerID,
          currentIndex,
          card,
          processedCardUUIDs,
        );
    });
  });

  // Process any newly added cards that weren't processed in the first pass
  let newCardsProcessed = true;

  // Continue until no new cards are processed
  while (newCardsProcessed) {
    newCardsProcessed = false;

    gameState.players.forEach((player, playerID) => {
      player.board.forEach((card, cardID) => {
        // If we process a new card, flag to keep the loop going
        if (
          processCard(gameState, playerID, cardID, card, processedCardUUIDs)
        ) {
          newCardsProcessed = true;
        }
      });
    });
  }
}

/**
 * Helper function to process a single card
 * @returns true if a new card was processed, false otherwise
 */
function processCard(
  gameState: GameState,
  playerID: number,
  cardID: number,
  card: BoardCard,
  processedCardUUIDs: Set<string>,
): boolean {
  // Skip if already processed, disabled, or a skill card
  if (
    processedCardUUIDs.has(card.uuid) ||
    card.isDisabled ||
    card.card.$type === "TCardSkill"
  ) {
    return false;
  }

  // Add to processed set
  processedCardUUIDs.add(card.uuid);

  const locationID: CardLocationID = {
    playerIdx: playerID,
    cardIdx: cardID,
    location: "board",
  };

  // Check if card still exists (might have been removed)
  if (cardID >= gameState.players[playerID].board.length) {
    return false;
  }

  // Process status effects (freeze, slow, haste)
  const rules = resolveCombatRules(gameState.combatRules);
  let tickRate = rules.tickMs as number;
  if (rules.expireStatusesBeforeCooldown) {
    for (const attribute of [
      AttributeType.Haste,
      AttributeType.Slow,
      AttributeType.Freeze,
    ]) {
      const duration = getCardAttribute(gameState, locationID, attribute) ?? 0;
      if (duration > 0)
        new ModifyCardAttributeCommand(
          locationID,
          attribute,
          Math.min(duration, rules.tickMs),
          "subtract",
        ).execute(gameState);
    }
  }
  if (card.CooldownMax === undefined || card.CooldownMax === 0) return true;

  // Check if card is frozen
  const freeze = getCardAttribute(gameState, locationID, AttributeType.Freeze);
  if (freeze && freeze > 0) {
    if (rules.expireStatusesBeforeCooldown) return true;
    new ModifyCardAttributeCommand(
      locationID,
      AttributeType.Freeze,
      Math.min(freeze, rules.tickMs),
      "subtract",
    ).execute(gameState);
    return true; // Card was processed, but skip tick increment if frozen
  }

  // Process slow effect
  const slow = getCardAttribute(gameState, locationID, AttributeType.Slow);
  if (slow && slow > 0) {
    // Reduce slow counter - use subtract instead of set
    if (!rules.expireStatusesBeforeCooldown)
      new ModifyCardAttributeCommand(
        locationID,
        AttributeType.Slow,
        Math.min(slow, rules.tickMs),
        "subtract",
      ).execute(gameState);
    tickRate /= 2;
  }

  // Process haste effect
  const haste = getCardAttribute(gameState, locationID, AttributeType.Haste);
  if (haste && haste > 0) {
    // Reduce haste counter - use subtract instead of set
    if (!rules.expireStatusesBeforeCooldown)
      new ModifyCardAttributeCommand(
        locationID,
        AttributeType.Haste,
        Math.min(haste, rules.tickMs),
        "subtract",
      ).execute(gameState);
    tickRate *= 2;
  }

  // Increment card tick
  const cooldownMax = getCardAttribute(
    gameState,
    locationID,
    AttributeType.CooldownMax,
  );

  if (cooldownMax === undefined || cooldownMax === null) {
    throw new Error(
      "getCardAttribtue CooldownMax returned undefined when base card CooldownMax was defined",
    );
  }
  if (cooldownMax === 0) {
    throw new Error("getCardAttribtue CooldownMax returned 0");
  }
  if (rules.cooldownStepLimit !== null) {
    tickRate = calculateCooldownAdvance(
      {
        cooldown: cooldownMax,
        haste: haste ?? 0,
        slow: slow ?? 0,
        freeze: freeze ?? 0,
        speed:
          getPlayerAttribute(gameState, playerID, "Speed") +
          (getCardAttribute(gameState, locationID, AttributeType.Speed) ?? 0) -
          (getCardAttribute(
            gameState,
            locationID,
            AttributeType.OppositeSpeed,
          ) ?? 0),
      },
      rules,
    );
  }

  // For non-AttributeType values, access directly or from draft/snapshot
  let currentTick = 0;
  if (card.attributeDraft?.tick !== undefined) {
    currentTick = card.attributeDraft.tick;
  } else if (gameState.attributeSnapshots?.cards.has(card.uuid)) {
    const snapshot = gameState.attributeSnapshots.cards.get(card.uuid);
    currentTick = snapshot?.tick ?? 0;
  } else {
    currentTick = card.tick;
  }

  let tickToAdd = tickRate;

  // Stop gaining tick if card has no ammo
  const ammo = getCardAttribute(gameState, locationID, AttributeType.Ammo);
  const ammoMax = getCardAttribute(
    gameState,
    locationID,
    AttributeType.AmmoMax,
  );
  if (
    rules.deferredEffects &&
    !rules.queuedCharges &&
    ammoMax &&
    (ammo ?? 0) <= 0
  ) {
    new ModifyCardAttributeCommand(locationID, "tick", 0).execute(gameState);
    return true;
  }
  if (ammo !== undefined && ammo <= 0) {
    // Cap at cooldownMax if no ammo
    const tickToReachMax = Math.max(0, cooldownMax - currentTick);
    tickToAdd = Math.min(tickRate, tickToReachMax);
  }

  // Use add operation for incrementing tick
  new ModifyCardAttributeCommand(locationID, "tick", tickToAdd, "add").execute(
    gameState,
  );

  // Recompute the new tick value for checking cooldown trigger
  const updatedTick = currentTick + tickToAdd;

  // Check if card should trigger
  if (rules.queuedCharges) {
    triggerReadyCard(gameState, locationID);
    return true;
  }
  if (updatedTick >= cooldownMax) {
    const ammoMax = getCardAttribute(
      gameState,
      locationID,
      AttributeType.AmmoMax,
    );

    if (!ammoMax || (ammoMax && ammo === undefined) || (ammo && ammo > 0)) {
      const multicast = getCardAttribute(
        gameState,
        locationID,
        AttributeType.Multicast,
      );
      if (multicast && !rules.deferredEffects) {
        const card = getBoardCardByID(gameState, {
          playerIdx: playerID,
          cardIdx: cardID,
          location: "board",
        });
        for (let i = 0; i < multicast - 1; i++) {
          card.internalCommandQueue.push(
            new FireCardCommand(locationID, card.uuid),
          );
        }
      }

      // Reduce ammo if needed
      if (ammoMax && !rules.deferredEffects) {
        // Use subtract instead of set
        new ModifyCardAttributeCommand(
          locationID,
          AttributeType.Ammo,
          1, // Reduce by 1
          "subtract",
        ).execute(gameState);
      }

      card.internalCommandQueue.push(
        new FireCardCommand(locationID, card.uuid),
      );

      if ("CooldownMax" in card) {
        // Reset the card's tick if it has a cooldown
        // To allow for overcharging an item, we remove the cooldown max instead of setting the tick to 0
        new Commands.ModifyCardAttributeCommand(
          locationID,
          "tick",
          rules.deferredEffects ? 0 : cooldownMax,
          rules.deferredEffects ? "set" : "subtract",
        ).execute(gameState);
      }
    }
  }

  // Pop a command from the queue given the internalTick is >= than
  if (card.internalCommandQueueCooldown > 0) {
    card.internalCommandQueueCooldown -= rules.tickMs;
  }
  if (card.internalCommandQueueCooldown <= 0) {
    const command = card.internalCommandQueue.shift();
    if (command) {
      command.execute(gameState);
      card.internalCommandQueueCooldown = CARD_INTERNAL_TICK_RATE;
    }
  }

  return true; // Card was processed
}

export function triggerReadyCard(
  gameState: GameState,
  locationID: CardLocationID,
): void {
  const card = getBoardCardByID(gameState, locationID);
  if (
    card.isDisabled ||
    (getCardAttribute(gameState, locationID, AttributeType.Freeze) ?? 0) > 0
  )
    return;
  const cooldown = getCardAttribute(
    gameState,
    locationID,
    AttributeType.CooldownMax,
  );
  const progress = card.attributeDraft?.tick ?? card.tick;
  if (!cooldown || progress < cooldown) return;
  const ammoMax = getCardAttribute(
    gameState,
    locationID,
    AttributeType.AmmoMax,
  );
  if (
    ammoMax &&
    (getCardAttribute(gameState, locationID, AttributeType.Ammo) ?? 0) <= 0
  )
    return;
  new ModifyCardAttributeCommand(locationID, "tick", 0).execute(gameState);
  new FireCardCommand(locationID, card.uuid).execute(gameState);
}

/**
 * Process sandstorm damage
 */
function processSandstorm(gameState: GameState): void {
  // Sandstorm implementation
  const sandstormTick = gameState.tick - gameState.sandstormStartTick;
  if (sandstormTick < 0) return;
  const rules = resolveCombatRules(gameState.combatRules);
  if (rules.sandstorm) {
    const stormRules = rules.sandstorm;
    const strike = (damage: number) => {
      gameState.players.forEach((_player, playerID) => {
        new Commands.DamagePlayerCommand(
          [playerID],
          roundHalfToEven(damage),
          null,
          "sandstorm",
        ).execute(gameState);
      });
    };
    if (!gameState.sandstormState) {
      gameState.sandstormState = {
        damage: stormRules.baseDamage,
        interval: stormRules.baseIntervalMs - stormRules.intervalDecrementMs,
        elapsed: 0,
      };
      strike(stormRules.baseDamage);
    }
    const storm = gameState.sandstormState;
    storm.elapsed += rules.tickMs;
    if (storm.elapsed >= storm.interval) {
      strike(storm.damage);
      if (storm.interval > stormRules.minimumIntervalMs) {
        storm.interval -= stormRules.intervalDecrementMs;
      }
      if (storm.interval <= stormRules.minimumIntervalMs) {
        storm.damage += stormRules.damageIncrement;
      }
      storm.elapsed = 0;
    }
    return;
  }

  // Calculate sandstorm damage based on ticks
  // Start at 1 damage
  let sandstormDamage = 1;

  // Increase by 2 every tick after the first 10 ticks (1000 ms)
  // This matches the original implementation where damage increases after 9 ticks
  const ticksAfterStart = Math.floor(sandstormTick / 100); // Convert to 0.1 second ticks
  if (ticksAfterStart > 9) {
    sandstormDamage += (ticksAfterStart - 9) * 2;
  }

  if (sandstormDamage > 0) {
    // Log sandstorm damage amount
    gameState.eventBus.addCommandToLog(
      new Commands.SystemCommand(
        `Sandstorm damage: ${sandstormDamage} (tick ${ticksAfterStart})`,
      ),
    );

    gameState.players.forEach((player, playerID) => {
      // Log specific player sandstorm damage
      gameState.eventBus.addCommandToLog(
        new Commands.SystemCommand(
          `Player ${playerID} takes ${sandstormDamage} sandstorm damage`,
        ),
      );

      new Commands.DamagePlayerCommand(
        [playerID],
        sandstormDamage,
        null, // System-caused damage
        "sandstorm",
      ).execute(gameState);
    });
  }
}

/**
 * Check for player deaths
 */
export function checkPlayerDeaths(gameState: GameState): void {
  if (!gameState.isPlaying) return;
  const eventBus = gameState.eventBus;
  const rules = resolveCombatRules(gameState.combatRules);
  const processed = (gameState.deathTriggersProcessed ??= new Set());
  const order = rules.deathOrder === "opponent-first" ? [1, 0] : [0, 1];
  const dead = (playerID: number) =>
    getPlayerAttribute(gameState, playerID, "Health") <= 0;
  for (const playerID of order) {
    if (dead(playerID) && !processed.has(playerID)) {
      processed.add(playerID);
      new Commands.ModifyPlayerAttributeCommand(
        playerID,
        "Health",
        "set",
        0,
      ).execute(gameState);
      eventBus.emit(new PlayerDiedEvent(playerID));
    }
    if (rules.deathOrder === "opponent-first" && dead(playerID)) {
      gameState.winner = playerID === 0 ? "Player" : "Enemy";
      break;
    }
  }
  if (!gameState.winner) {
    if (dead(0) && dead(1)) gameState.winner = "Draw";
    else if (dead(0)) gameState.winner = "Player";
    else if (dead(1)) gameState.winner = "Enemy";
  }
  if (!gameState.winner) return;
  gameState.isPlaying = false;
  eventBus.addCommandToLog(
    new Commands.SystemCommand(`Game ended - ${gameState.winner}`),
  );
  eventBus.emit(new GameEndedEvent(gameState.winner));
}
