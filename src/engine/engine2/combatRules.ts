export interface CombatRules {
  tickMs: 50 | 100;
  burnShieldMultiplier: 1 | 2;
  expireStatusesBeforeCooldown: boolean;
  cooldownStepLimit: number | null;
  roundDamage: boolean;
  zeroSandstormClearsShield: boolean;
  deferredEffects: boolean;
  effectRepeatDelayMs: number;
  queuedCharges: boolean;
  allowNegativeHealth: boolean;
  deathOrder: "simultaneous" | "opponent-first";
  strict: boolean;
  sandstorm: {
    baseIntervalMs: number;
    intervalDecrementMs: number;
    minimumIntervalMs: number;
    baseDamage: number;
    damageIncrement: number;
  } | null;
}

export const UPSTREAM_COMBAT_RULES: Readonly<CombatRules> = Object.freeze({
  tickMs: 100,
  burnShieldMultiplier: 2,
  expireStatusesBeforeCooldown: false,
  cooldownStepLimit: null,
  roundDamage: false,
  zeroSandstormClearsShield: false,
  deferredEffects: false,
  effectRepeatDelayMs: 200,
  queuedCharges: false,
  allowNegativeHealth: false,
  deathOrder: "simultaneous",
  strict: false,
  sandstorm: null,
});

export const REFERENCE_COMBAT_RULES: Readonly<CombatRules> = Object.freeze({
  tickMs: 50,
  burnShieldMultiplier: 1,
  expireStatusesBeforeCooldown: true,
  cooldownStepLimit: 20,
  roundDamage: true,
  zeroSandstormClearsShield: true,
  deferredEffects: true,
  effectRepeatDelayMs: 0,
  queuedCharges: false,
  allowNegativeHealth: true,
  deathOrder: "opponent-first",
  strict: true,
  sandstorm: Object.freeze({
    baseIntervalMs: 1000,
    intervalDecrementMs: 0,
    minimumIntervalMs: 1000,
    baseDamage: 20,
    damageIncrement: 5,
  }),
});

export const CONFIRMED_COMBAT_RULES: Readonly<CombatRules> = Object.freeze({
  ...REFERENCE_COMBAT_RULES,
  queuedCharges: true,
  effectRepeatDelayMs: 250,
});

export function resolveCombatRules(rules?: Partial<CombatRules>): CombatRules {
  const resolved = { ...UPSTREAM_COMBAT_RULES, ...rules };
  if (
    ![50, 100].includes(resolved.tickMs) ||
    ![1, 2].includes(resolved.burnShieldMultiplier) ||
    typeof resolved.expireStatusesBeforeCooldown !== "boolean" ||
    typeof resolved.roundDamage !== "boolean" ||
    typeof resolved.zeroSandstormClearsShield !== "boolean" ||
    typeof resolved.deferredEffects !== "boolean" ||
    typeof resolved.queuedCharges !== "boolean" ||
    typeof resolved.allowNegativeHealth !== "boolean" ||
    typeof resolved.strict !== "boolean" ||
    !["simultaneous", "opponent-first"].includes(resolved.deathOrder) ||
    !Number.isSafeInteger(resolved.effectRepeatDelayMs) ||
    resolved.effectRepeatDelayMs < 0 ||
    (resolved.cooldownStepLimit !== null &&
      (!Number.isSafeInteger(resolved.cooldownStepLimit) ||
        resolved.cooldownStepLimit < 1))
  ) {
    throw new RangeError("Invalid combat rules");
  }
  if (resolved.sandstorm !== null) {
    const storm = resolved.sandstorm;
    if (
      !Object.values(storm).every(Number.isFinite) ||
      storm.baseIntervalMs <= 0 ||
      storm.minimumIntervalMs <= 0 ||
      storm.minimumIntervalMs > storm.baseIntervalMs ||
      storm.intervalDecrementMs < 0 ||
      storm.baseDamage < 0 ||
      storm.damageIncrement < 0
    ) {
      throw new RangeError("Invalid sandstorm rules");
    }
    resolved.sandstorm = { ...storm };
  }
  return resolved;
}

export function roundHalfToEven(value: number): number {
  const lower = Math.floor(value);
  const fraction = value - lower;
  return fraction === 0.5
    ? lower % 2 === 0
      ? lower
      : lower + 1
    : Math.round(value);
}

export interface CooldownAdvanceInput {
  cooldown: number;
  haste: number;
  slow: number;
  freeze: number;
  speed?: number;
  ignoreFreeze?: boolean;
}

export function calculateCooldownAdvance(
  input: CooldownAdvanceInput,
  rules: CombatRules = REFERENCE_COMBAT_RULES,
): number {
  const multiplier =
    (input.haste > 0 ? 2 : 1) *
    (input.slow > 0 ? 0.5 : 1) *
    (input.freeze > 0 && !input.ignoreFreeze ? 0 : 1);
  const advance = Math.ceil(
    rules.tickMs * multiplier * (1 + (input.speed ?? 0) / 100),
  );
  return rules.cooldownStepLimit === null
    ? advance
    : Math.min(advance, Math.trunc(input.cooldown / rules.cooldownStepLimit));
}
