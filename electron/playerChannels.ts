/**
 * Channel cycling order for the standalone IPTV player.
 *
 * Right/Left on the remote (and gamepad bumpers) walk favorites
 * first — in the same `order` the favorites row shows — then the
 * rest of the channel list in its existing order, wrapping around.
 * Catalog order is country-grouped, so plain order cycling jumped
 * across countries; favorites-first matches how the user actually
 * surfs. With no favorites the walk is the plain list order.
 */

export interface CyclableChannel {
  streamUrl?: unknown;
  order?: unknown;
  favorite?: unknown;
}

function channelOrder(channel: CyclableChannel): number {
  return typeof channel.order === 'number' ? channel.order : 0;
}

/** Favorites first (by order), then the rest (by order). Stable. */
export function orderChannelsForCycling<T extends CyclableChannel>(
  channels: T[]
): T[] {
  const byOrder = (a: T, b: T) => channelOrder(a) - channelOrder(b);
  const favorites = channels.filter((c) => c.favorite === true).sort(byOrder);
  const rest = channels.filter((c) => c.favorite !== true).sort(byOrder);
  return [...favorites, ...rest];
}

/**
 * The channel one step from `currentStreamUrl` in the cycling
 * order. A current channel missing from the list starts the walk
 * at the first favorite (or first channel when none are favorited).
 */
export function nextCycledChannel<T extends CyclableChannel>(
  channels: T[],
  currentStreamUrl: string | undefined,
  delta: -1 | 1
): T | null {
  const ordered = orderChannelsForCycling(channels);
  if (ordered.length === 0) return null;
  const currentIndex = ordered.findIndex(
    (channel) => channel.streamUrl === currentStreamUrl
  );
  if (currentIndex < 0) return ordered[0];
  return ordered[(currentIndex + delta + ordered.length) % ordered.length];
}
