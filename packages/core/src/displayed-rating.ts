/**
 * The rating a dashboard shows for a member. A member who has no counted game in
 * the mode still carries a rating underneath (normally the start rating of their
 * tier), so their first game is scored from it, but the board shows 0 until they
 * have actually played: an untouched start rating would rank above members who
 * lost a game.
 */
export function displayedRating(rating: number, playedCount: number): number {
  return playedCount === 0 ? 0 : rating;
}
