const globalState = globalThis as typeof globalThis & {
  vaultAttempts?: Map<string, { count: number; until: number }>;
};
const attempts = (globalState.vaultAttempts ??= new Map());
export function attemptBudget(key: string) {
  const now = Date.now();
  for (const [id, budget] of attempts)
    if (budget.until < now) attempts.delete(id);
  const budget = attempts.get(key) ?? { count: 0, until: now + 60_000 };
  if (++budget.count > 5)
    throw Object.assign(
      new Error('Too many attempts. Try again in a minute.'),
      { status: 429 },
    );
  attempts.set(key, budget);
}
