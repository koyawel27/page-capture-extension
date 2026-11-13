// Reveal gate for the overview thumbnail. Pure state, no DOM.
//
// Rule: thumbnail pixels may only be shown by a render that was started for the
// CURRENT generation and completes while no hold is active. Anything that
// could make shown pixels outdated (a document change, a privacy gesture)
// invalidates immediately; an obsolete or in-flight render can never reveal.

export function createRevealGate() {
  let generation = 0;
  let held = false;
  let revealedGeneration = -1;

  const gate = {
    /** Pixels shown (if any) are outdated from now on. Returns the new generation. */
    invalidate() {
      generation += 1;
      revealedGeneration = -1;
      return generation;
    },
    /** A privacy-affecting gesture started: invalidate and block reveals until endHold(). */
    beginHold() {
      const wasHeld = held;
      held = true;
      gate.invalidate();
      return !wasHeld;
    },
    /** Idempotent. Returns true when a hold was actually released (a refresh is due). */
    endHold() {
      if (!held) return false;
      held = false;
      return true;
    },
    /** Token for a render that starts now, or null while held. */
    start() {
      return held ? null : generation;
    },
    canReveal(token) {
      return token !== null && token === generation && !held;
    },
    /** Called in the same task as the DOM reveal. */
    reveal(token) {
      if (!gate.canReveal(token)) return false;
      revealedGeneration = token;
      return true;
    },
    get generation() { return generation; },
    get held() { return held; },
    /** True when the pixels currently shown belong to the current generation. */
    get current() { return revealedGeneration === generation && !held; },
  };
  return gate;
}
