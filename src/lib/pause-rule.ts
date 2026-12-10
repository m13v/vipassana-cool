/**
 * Pause rule for the Practice Buddy auto-matcher.
 *
 * A person is paused (removed from the matching pool) after ignoring
 * IGNORE_PAUSE_THRESHOLD offer rounds in a row. "Ignoring" means a confirmation
 * offer expired without the person clicking yes OR no. Any click resets the
 * streak to zero, so people who respond can never be paused, however many
 * offers they have received.
 *
 * This replaces the old `contact_count >= 10` cap, which counted every offer
 * sent, including offers the person said yes to.
 */

export const IGNORE_PAUSE_THRESHOLD = 2;

/** Offers created within this window count as one round (twice-a-day sitters
 *  can receive two offers from the same matcher run). */
export const OFFER_ROUND_WINDOW_MS = 60 * 60 * 1000;

export function shouldPause(ignoredStreak: number): boolean {
  return ignoredStreak >= IGNORE_PAUSE_THRESHOLD;
}

export type OfferOutcome = {
  /** ISO timestamp (or anything Date can parse) of when the offer was created. */
  createdAt: string;
  /** True if the person clicked yes or no on this offer. */
  clicked: boolean;
};

/**
 * Count the ignored offer rounds since the person's most recent click.
 * Only pass offers that have reached a terminal state: an offer still awaiting
 * a response is neither a click nor an ignore.
 */
export function trailingIgnoredRounds(offers: OfferOutcome[]): number {
  const sorted = [...offers].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );

  // Collapse offers from the same matcher run into one round. A round counts
  // as clicked if the person responded to any offer in it.
  const rounds: { start: number; clicked: boolean }[] = [];
  for (const offer of sorted) {
    const t = new Date(offer.createdAt).getTime();
    const last = rounds[rounds.length - 1];
    if (last && t - last.start <= OFFER_ROUND_WINDOW_MS) {
      last.clicked = last.clicked || offer.clicked;
    } else {
      rounds.push({ start: t, clicked: offer.clicked });
    }
  }

  let streak = 0;
  for (let i = rounds.length - 1; i >= 0; i--) {
    if (rounds[i].clicked) break;
    streak++;
  }
  return streak;
}
