// How the guest list is shown on someone's screen: sort order, search,
// "only mine", and the name/people count. Display only — never changes the
// names themselves. Kept free of imports so the node tests can load it.

export type GuestSort = 'added' | 'newest' | 'az';

export const GUEST_SORT_OPTIONS: { value: GuestSort; label: string }[] = [
  { value: 'added', label: 'Order added' },
  { value: 'newest', label: 'Newest first' },
  { value: 'az', label: 'A–Z' },
];

/** Remembered on this phone/computer only (not the account). */
export const GUEST_SORT_STORAGE_KEY = 'tourbook_guest_sort';

/** The search box only appears once a list is longer than this. */
export const GUEST_SEARCH_MIN_NAMES = 10;

export function isGuestSort(value: unknown): value is GuestSort {
  return value === 'added' || value === 'newest' || value === 'az';
}

type GuestLike = { name: string; created_at: string; added_by_me?: boolean };

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/**
 * How many people one guest-list line stands for: the person plus any
 * "+1" / "+ 2" / "plus one" written in it. "John Doe +1" → 2.
 */
export function partySize(name: string) {
  let extra = 0;
  const pattern = /(?:\+\s*|\bplus\s+)(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi;
  for (const match of String(name ?? '').matchAll(pattern)) {
    const raw = match[1].toLowerCase();
    const amount = /^\d+$/.test(raw) ? Number(raw) : WORD_NUMBERS[raw] ?? 0;
    if (amount > 0 && amount <= 20) extra += amount;
  }
  return 1 + extra;
}

/** "12 names · 17 people" */
export function guestCountLabel(entries: GuestLike[]) {
  const names = entries.length;
  const people = entries.reduce((total, entry) => total + partySize(entry.name), 0);
  return `${names} ${names === 1 ? 'name' : 'names'} · ${people} ${people === 1 ? 'person' : 'people'}`;
}

function fold(value: string) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Letters first: "(Sound) Mike" sorts under M, not before A. */
function sortKey(name: string) {
  return fold(name).replace(/^[^a-z0-9]+/, '');
}

export function viewGuestList<T extends GuestLike>(
  entries: T[],
  options: { sort: GuestSort; query?: string; onlyMine?: boolean },
): T[] {
  const query = fold(options.query ?? '');
  let list = entries.filter((entry) => {
    if (options.onlyMine && entry.added_by_me !== true) return false;
    if (query && !fold(entry.name).includes(query)) return false;
    return true;
  });

  const byAdded = (a: T, b: T) => a.created_at.localeCompare(b.created_at);
  if (options.sort === 'newest') {
    list = [...list].sort((a, b) => byAdded(b, a));
  } else if (options.sort === 'az') {
    list = [...list].sort((a, b) => sortKey(a.name).localeCompare(sortKey(b.name), undefined, { numeric: true }) || byAdded(a, b));
  } else {
    list = [...list].sort(byAdded);
  }
  return list;
}
