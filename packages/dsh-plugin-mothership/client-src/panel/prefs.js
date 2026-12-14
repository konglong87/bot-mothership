// The member page's choices (list or cards, how to group, which groups are folded) are kept in this machine's localStorage,
// one set for the left page and one for the right sidebar (the place is in the key). A browser that cannot read or write it
// (private mode, blocked storage) simply gets the defaults; nothing here throws.
const key = (name, place) => `mothership-members-${name}-${place}`;

export const VIEW_MODES = ['list', 'cards'];
export const GROUP_MODES = ['none', 'owner', 'state'];
/** The left page is the big one, so it starts with cards; the narrow right sidebar starts with the compact list. */
export const defaultViewMode = (place) => (place === 'left' ? 'cards' : 'list');

/** One stored choice, or `fallback` when nothing valid is stored (or the storage cannot be read). */
export function readChoice(name, place, allowed, fallback) {
  try {
    const value = window.localStorage.getItem(key(name, place));
    return allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

export function writeChoice(name, place, value) {
  try { window.localStorage.setItem(key(name, place), value); } catch { /* the choice then only lasts while the page is open */ }
}

/** Folded / unfolded groups the person chose: { groupKey: true (folded) | false (unfolded) }. A group without an entry keeps its default. */
export function readFold(place) {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key('fold', place)) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'boolean') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

export function writeFold(place, fold) {
  try { window.localStorage.setItem(key('fold', place), JSON.stringify(fold)); } catch { /* only for this page load */ }
}
