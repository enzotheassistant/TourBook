"use client";

import { FormEvent, useEffect, useMemo, useState } from 'react';
import { addGuestListEntries, deleteGuestListEntry, listGuestListEntries, peekCachedGuestList, updateGuestListEntry } from '@/lib/data-client';
import { useAppContext } from '@/hooks/use-app-context';
import { canAddGuests, canEditGuests, getProjectRole } from '@/lib/roles';
import { GuestListEntry } from '@/lib/types';
import { MoreIcon } from '@/components/icons';
import { FlatSelect } from '@/components/flat-select';
import {
  GUEST_SEARCH_MIN_NAMES,
  GUEST_SORT_OPTIONS,
  GUEST_SORT_STORAGE_KEY,
  guestCountLabel,
  isGuestSort,
  viewGuestList,
  type GuestSort,
} from '@/lib/ui/guest-list-view';

function readSavedSort(): GuestSort {
  try {
    const saved = window.localStorage.getItem(GUEST_SORT_STORAGE_KEY);
    return isGuestSort(saved) ? saved : 'added';
  } catch {
    return 'added';
  }
}

function parseBulkInput(value: string) {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function DotsIcon() {
  return <MoreIcon />;
}

export function GuestListManager({
  showId,
  note,
  showNote,
  hiddenFromCrew = false,
}: {
  showId: string;
  note: string;
  showNote: boolean;
  /** Guest list switched off for this date (only Managers/Owners see it then). */
  hiddenFromCrew?: boolean;
}) {
  const { activeWorkspaceId, activeProjectId, isLoading, memberships } = useAppContext();
  const [value, setValue] = useState('');
  const [entries, setEntries] = useState<GuestListEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [error, setError] = useState('');
  // How this person views the list (their screen only). The sort is
  // remembered on this device; search and "Only mine" reset each visit.
  const [sort, setSort] = useState<GuestSort>('added');
  const [query, setQuery] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);

  useEffect(() => {
    setSort(readSavedSort());
  }, []);

  function changeSort(next: GuestSort) {
    setSort(next);
    try {
      window.localStorage.setItem(GUEST_SORT_STORAGE_KEY, next);
    } catch {
      // storage unavailable — fine, it just won't be remembered
    }
  }

  useEffect(() => {
    let active = true;

    async function load() {
      if (isLoading || !activeWorkspaceId) return;
      const cached = peekCachedGuestList(showId, { workspaceId: activeWorkspaceId });
      if (cached && active) {
        setEntries(cached.data);
      }

      try {
        const nextEntries = await listGuestListEntries(showId, { workspaceId: activeWorkspaceId });
        if (!active) return;
        setEntries(nextEntries);
        setError('');
      } catch (err) {
        if (!active || cached) return;
        setError(err instanceof Error ? err.message : 'Unable to load guest list.');
      }
    }

    void load();

    return () => {
      active = false;
    };
  }, [showId, activeWorkspaceId, isLoading]);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-guest-menu-root="true"]')) return;
      setOpenMenuId(null);
    }

    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, []);

  const showSearch = entries.length > GUEST_SEARCH_MIN_NAMES;
  const activeQuery = showSearch ? query : '';
  // "Only mine" shows your names in the order you added them.
  const visibleEntries = useMemo(
    () => viewGuestList(entries, { sort: onlyMine ? 'added' : sort, query: activeQuery, onlyMine }),
    [entries, sort, activeQuery, onlyMine],
  );
  const countLabel = useMemo(() => guestCountLabel(entries), [entries]);
  const isFiltered = Boolean(activeQuery.trim()) || onlyMine;
  // Level on this band (levels can differ by band).
  const workspaceRole = useMemo(() => getProjectRole(memberships, activeWorkspaceId, activeProjectId), [memberships, activeWorkspaceId, activeProjectId]);
  // Crew can add names and fix/remove the ones they added. Managers and
  // Owners can change any name. (Who added a name is never shown.)
  // Nobody adds names while the guest list is switched off.
  const canAddToGuestList = canAddGuests(workspaceRole) && !hiddenFromCrew;
  const canManageGuestList = canEditGuests(workspaceRole);
  const canChangeEntry = (entry: { added_by_me?: boolean }) => canManageGuestList || (canAddToGuestList && entry.added_by_me === true);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lines = parseBulkInput(value);
    if (!canAddToGuestList) {
      setError('You can\'t add names to this guest list. Ask your tour manager.');
      return;
    }
    if (!lines.length || saving) return;
    setSaving(true);
    setError('');
    try {
      const createdEntries = await addGuestListEntries(showId, lines, { workspaceId: activeWorkspaceId });
      setEntries((current) => [...current, ...createdEntries]);
      setValue('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add guest list entry.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(entryId: string) {
    const target = entries.find((entry) => entry.id === entryId);
    if (!target || !canChangeEntry(target)) {
      setError('You can only change names you added.');
      return;
    }
    setError('');
    try {
      await deleteGuestListEntry(entryId, { workspaceId: activeWorkspaceId, showId });
      setEntries((current) => current.filter((entry) => entry.id !== entryId));
      setOpenMenuId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove guest list entry.');
    }
  }

  async function handleSaveEdit(entryId: string) {
    const target = entries.find((entry) => entry.id === entryId);
    if (!target || !canChangeEntry(target)) {
      setError('You can only change names you added.');
      return;
    }
    const trimmed = editingValue.trim();
    if (!trimmed) return;
    setError('');
    try {
      const updated = await updateGuestListEntry(entryId, trimmed, { workspaceId: activeWorkspaceId });
      setEntries((current) => current.map((entry) => (entry.id === entryId ? updated : entry)));
      setEditingId(null);
      setEditingValue('');
      setOpenMenuId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update guest list entry.');
    }
  }

  return (
    <div className="space-y-5">
      {showNote && note ? <p className="text-sm text-zinc-400">{note}</p> : null}

      {hiddenFromCrew ? (
        <div className="rounded-xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-zinc-300">
          <span className="font-medium text-zinc-100">Hidden from crew.</span> The guest list is turned off for this date, so crew can&apos;t see it or add names. Turn it back on in Edit to add names.
        </div>
      ) : canAddToGuestList ? (
        <form onSubmit={handleSubmit} className="space-y-3">
          <textarea
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="John Doe +1"
            rows={3}
            className="min-h-[104px] w-full rounded-[10px] border border-white/10 bg-black/20 px-4 py-3 text-sm outline-none placeholder:text-zinc-500 focus:border-accent/40"
          />
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-zinc-500">Paste multiple names on separate lines to add them all at once.</p>
            <button type="submit" disabled={saving} className="inline-flex h-11 items-center justify-center rounded-[10px] bg-accent px-5 text-sm font-medium text-zinc-950 disabled:opacity-60">
              {saving ? 'Adding...' : 'Add'}
            </button>
          </div>
        </form>
      ) : (
        <div className="rounded-xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-zinc-300">
          You have view-only access in this workspace. Ask an editor, admin, or owner to update the guest list.
        </div>
      )}

      {error ? <p className="text-sm text-red-300">{error}</p> : null}

      <div className="space-y-3">
      {entries.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-sm text-zinc-400">
              {isFiltered ? `Showing ${visibleEntries.length} of ${entries.length}` : countLabel}
            </p>
            <FlatSelect
              compact
              wrapperClassName="w-[9.25rem] shrink-0"
              value={onlyMine ? 'mine' : sort}
              onChange={(event) => {
                const next = event.target.value;
                // "Only mine" isn't remembered, so nobody comes back later to
                // what looks like a list missing everyone else's names.
                if (next === 'mine') {
                  setOnlyMine(true);
                  return;
                }
                setOnlyMine(false);
                if (isGuestSort(next)) changeSort(next);
              }}
              aria-label="Sort or filter guest list"
            >
              {GUEST_SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
              {canAddToGuestList ? <option value="mine">Only mine</option> : null}
            </FlatSelect>
          </div>
          {showSearch ? (
                <div className="relative">
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search names"
                    aria-label="Search guest list"
                    autoComplete="off"
                    className="h-10 w-full rounded-[10px] border border-white/10 bg-black/20 pl-4 pr-10 text-sm text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-accent/40 [&::-webkit-search-cancel-button]:hidden"
                  />
                  {query ? (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                      className="absolute inset-y-0 right-1 flex w-9 items-center justify-center text-zinc-400 transition hover:text-zinc-100"
                    >
                      <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-4 w-4"><path d="M5 5L15 15M15 5L5 15" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" /></svg>
                    </button>
                  ) : null}
                </div>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2">
        {entries.length === 0 ? (
          <p className="text-sm text-zinc-400">No guest list entries yet.</p>
        ) : visibleEntries.length === 0 ? (
          <p className="text-sm text-zinc-400">
            {onlyMine && !activeQuery.trim()
              ? "You haven't added any names to this list."
              : `No names match "${activeQuery.trim()}"${onlyMine ? ' in yours' : ''}.`}
          </p>
        ) : (
          visibleEntries.map((entry) => {
            const editing = editingId === entry.id;
            const menuOpen = openMenuId === entry.id;
            return (
              <div key={entry.id} className="rounded-xl bg-black/20 px-4 py-3 text-sm">
                {editing ? (
                  <div className="space-y-2">
                    <input
                      value={editingValue}
                      onChange={(event) => setEditingValue(event.target.value)}
                      className="h-11 w-full rounded-[10px] border border-white/10 bg-black/20 px-4 text-sm outline-none focus:border-accent/40"
                    />
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => { setEditingId(null); setEditingValue(''); }} className="inline-flex h-10 items-center rounded-[10px] border border-white/10 px-4 text-sm text-zinc-300">
                        Cancel
                      </button>
                      <button type="button" onClick={() => handleSaveEdit(entry.id)} className="inline-flex h-10 items-center rounded-[10px] bg-accent px-4 text-sm font-medium text-zinc-950">
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium text-zinc-100">{entry.name}</span>
                    {canChangeEntry(entry) ? (
                      <div data-guest-menu-root="true" className="relative">
                        <button type="button" onClick={() => setOpenMenuId(menuOpen ? null : entry.id)} className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/10 text-zinc-300 transition hover:border-white/20 hover:bg-white/[0.05]">
                          <DotsIcon />
                        </button>
                        {menuOpen ? (
                          <div className="absolute right-0 top-full z-10 mt-2 min-w-[170px] overflow-hidden rounded-xl border border-white/10 bg-zinc-950 shadow-2xl">
                            <button type="button" onClick={() => { setEditingId(entry.id); setEditingValue(entry.name); setOpenMenuId(null); }} className="block w-full border-b border-white/5 px-4 py-3 text-left text-sm text-zinc-200">
                              Edit
                            </button>
                            <button type="button" onClick={() => handleDelete(entry.id)} className="block w-full px-4 py-3 text-left text-sm text-red-200">
                              Remove
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
      </div>
    </div>
  );
}
