'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AttachmentsSection } from '@/components/attachments-section';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { GuestListManager } from '@/components/guest-list-manager';
import { OfflineStatus } from '@/components/offline-status';
import { deleteShow, exportGuestListCsv, getShow, listGuestListEntries, peekCachedShow } from '@/lib/data-client';
import { useAppContext } from '@/hooks/use-app-context';
import { ConnectionProblemScreen, SlowLoadingNotice } from '@/components/connection-problem';
import { canEditGuests, canViewGuestList, getProjectRole } from '@/lib/roles';
import { KeyValueList, telHref } from '@/components/key-value-list';
import { SectionCard } from '@/components/section-card';
import { parseStoredDate } from '@/lib/date';
import { filterVisibleScheduleItems } from '@/lib/schedule-items';
import { ScheduleItem, Show } from '@/lib/types';
import { MoreIcon } from '@/components/icons';
import { DaySheetSkeleton } from '@/components/skeleton';

function hasAccommodation(show: Show) {
  return Boolean(show.hotel_name || show.hotel_address || show.hotel_notes || show.hotel_maps_url);
}

function hasLocation(show: Show) {
  return Boolean(show.venue_name || show.venue_address || show.venue_maps_url || show.city || show.region || show.country);
}

function joinNonEmpty(parts: Array<string | null | undefined>, separator = ' • ') {
  return parts.map((part) => part?.trim()).filter(Boolean).join(separator);
}

function getCityRegionCountry(show: Show) {
  return joinNonEmpty([show.city, show.region, show.country], ', ');
}

function matchesScheduleLabel(label: string, patterns: RegExp[]) {
  return patterns.some((pattern) => pattern.test(label));
}

const departurePatterns = [/\bdepart\b/i, /\bdeparture\b/i, /\bleave\b/i, /\broll\b/i, /\bwheels\s?up\b/i, /\bout\b/i];
const arrivalPatterns = [/\barrive\b/i, /\barrival\b/i, /\beta\b/i, /\bcheck-?in\b/i, /\bhotel\b/i];
const transportPatterns = [/\bflight\b/i, /\btrain\b/i, /\bvan\b/i, /\bbus\b/i, /\bdrive\b/i, /\bferry\b/i, /\bshuttle\b/i, /\btransport\b/i, /\buber\b/i, /\blyft\b/i];

function splitTravelSchedule(items: ScheduleItem[]) {
  const departureItems = items.filter((item) => matchesScheduleLabel(item.label, departurePatterns));
  const arrivalItems = items.filter((item) => matchesScheduleLabel(item.label, arrivalPatterns) && !departureItems.includes(item));
  const transportItems = items.filter(
    (item) => matchesScheduleLabel(item.label, transportPatterns) && !departureItems.includes(item) && !arrivalItems.includes(item),
  );
  const usedItems = new Set([...departureItems, ...arrivalItems, ...transportItems]);
  const timelineItems = items.filter((item) => !usedItems.has(item));

  return { departureItems, arrivalItems, transportItems, timelineItems };
}

function getDayLocationLabel(show: Show) {
  if (show.day_type === 'travel') return 'Route';
  if (show.day_type === 'off') return 'Location';
  return 'Venue';
}

function getLocationTitle(show: Show) {
  if (show.day_type === 'travel') {
    return show.venue_name || show.label || getCityRegionCountry(show) || 'Routing details';
  }

  if (show.day_type === 'off') {
    return show.label || show.venue_name || getCityRegionCountry(show) || 'Location TBA';
  }

  return show.venue_name || 'Venue TBA';
}

function PencilIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M12 20H21" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M16.5 3.5C17.3284 2.67157 18.6716 2.67157 19.5 3.5C20.3284 4.32843 20.3284 5.67157 19.5 6.5L8 18L4 19L5 15L16.5 3.5Z" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MultilineText({ children }: { children: string }) {
  return <p className="text-sm text-zinc-200 whitespace-pre-wrap break-words">{children}</p>;
}

function viewButtonClassName(active: boolean) {
  return `inline-flex h-11 items-center justify-center rounded-[10px] px-4 text-sm font-medium transition ${active ? 'border border-accent/45 bg-accent-soft text-accent-light' : 'border border-white/10 bg-transparent text-zinc-300 hover:border-white/20 hover:bg-white/[0.05]'}`;
}

function formatHeaderDate(date: string) {
  const parsed = parseStoredDate(date);
  if (!parsed) return 'Date TBD';

  const weekdayMonthDay = new Intl.DateTimeFormat('en-CA', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(parsed);

  return `${weekdayMonthDay} · ${parsed.getFullYear()}`;
}

function getHeaderMetaLine(show: Show) {
  if (show.day_type === 'travel') {
    return joinNonEmpty([
      getCityRegionCountry(show) || null,
      show.venue_name || show.label || null,
    ]);
  }

  if (show.day_type === 'off') {
    return joinNonEmpty([
      getCityRegionCountry(show) || null,
      show.venue_name || show.hotel_name || show.label || 'Off day',
    ]);
  }

  return joinNonEmpty([
    getCityRegionCountry(show) || null,
    show.venue_name || show.label || 'Venue TBA',
  ]);
}

// Just the day type under the venue. Hotel, tour name and schedule details
// already appear in their own sections below, so repeating them here was noise.
function getHeaderSupportMeta(show: Show) {
  return show.day_type === 'travel' ? 'Travel day' : show.day_type === 'off' ? 'Off day' : 'Show day';
}


export function ShowPageClient({ showId, adminMode = false }: { showId: string; adminMode?: boolean }) {
  const { activeWorkspaceId, activeProjectId, memberships, isLoading: contextLoading, connectionProblem } = useAppContext();
  const router = useRouter();
  const searchParams = useSearchParams();
  const viewFromUrl = searchParams.get('view') === 'guest-list' ? 'guest-list' : 'day-sheet';
  const [activeView, setActiveView] = useState<'day-sheet' | 'guest-list'>(viewFromUrl);
  // Keep in step if the link changes another way (e.g. browser back/forward).
  useEffect(() => {
    setActiveView(viewFromUrl);
  }, [viewFromUrl]);
  const requestedView = activeView;
  const returnTab = searchParams.get('tab') === 'past' ? 'past' : 'upcoming';
  const [menuOpen, setMenuOpen] = useState(false);
  const [show, setShow] = useState<Show | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [statusSource, setStatusSource] = useState<'live' | 'cache'>('live');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [showLoadingUI, setShowLoadingUI] = useState(false);
  const [confirmState, setConfirmState] = useState<{ open: boolean; title: string; description: string; confirmLabel?: string; tone?: 'default' | 'danger' }>({ open: false, title: '', description: '' });
  const confirmResolverRef = useRef<((value: boolean) => void) | null>(null);

  // Only show the loading card after 200ms — prevents a brief flash for fast/cached loads.
  useEffect(() => {
    if (loaded) return;
    const timer = setTimeout(() => setShowLoadingUI(true), 200);
    return () => clearTimeout(timer);
  }, [loaded]);

  // Reset scroll to top when navigating to a detail page (fixes mobile Safari part-scrolled issue).
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [showId]);

  useEffect(() => {
    let active = true;
    async function load() {
      if (contextLoading || !activeWorkspaceId) return;
      const cached = peekCachedShow(showId, { workspaceId: activeWorkspaceId });
      if (cached && active) {
        setShow(cached.data);
        setLastSavedAt(cached.savedAt);
        setHasLoadedOnce(true);
        setLoaded(true);
      }
      // No else branch: `loaded` starts false already; only the cache hit or
      // the finally block below should flip it to true.

      try {
        const result = await getShow(showId, { workspaceId: activeWorkspaceId });
        if (!active) return;
        setShow(result.show);
        setStatusSource(result.source);
        setLastSavedAt(result.savedAt);
        setHasLoadedOnce(true);
      } catch {
        if (!active) return;
        if (cached) {
          setStatusSource('cache');
          return;
        }
        setShow(null);
        setStatusSource('live');
        setLastSavedAt(null);
      } finally {
        if (active) setLoaded(true);
      }
    }
    void load();
    window.addEventListener('tourbook:shows-updated', load);
    return () => {
      active = false;
      window.removeEventListener('tourbook:shows-updated', load);
    };
  // NOTE: hasLoadedOnce intentionally excluded from deps — including it caused the
  // effect to re-run after the first successful fetch, triggering a second getShow()
  // call and an extra render cycle that produced the first-load strobe/blip.
  }, [activeWorkspaceId, contextLoading, showId]);

  const visibleScheduleItems = useMemo(() => filterVisibleScheduleItems(show?.schedule_items), [show]);

  // Guest list switched off for this date: Managers/Owners still see it on
  // the admin side, but only if there are names on it to look after.
  const projectRole = getProjectRole(memberships, activeWorkspaceId, activeProjectId);
  const guestListOn = show?.visibility?.show_guest_list !== false;
  const canManageGuests = canEditGuests(projectRole);
  const [hiddenListHasNames, setHiddenListHasNames] = useState(false);
  useEffect(() => {
    if (!show || show.day_type !== 'show' || guestListOn || !adminMode || !canManageGuests || !activeWorkspaceId) {
      setHiddenListHasNames(false);
      return;
    }
    let active = true;
    listGuestListEntries(show.id, { workspaceId: activeWorkspaceId })
      .then((entries) => {
        if (active) setHiddenListHasNames(entries.length > 0);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [show, guestListOn, adminMode, canManageGuests, activeWorkspaceId]);
  const travelSchedule = useMemo(() => splitTravelSchedule(visibleScheduleItems), [visibleScheduleItems]);

  function requestConfirmation(options: { title: string; description: string; confirmLabel?: string; tone?: 'default' | 'danger' }) {
    return new Promise<boolean>((resolve) => {
      confirmResolverRef.current = resolve;
      setConfirmState({ open: true, ...options });
    });
  }

  function closeConfirmation(result: boolean) {
    confirmResolverRef.current?.(result);
    confirmResolverRef.current = null;
    setConfirmState((current) => ({ ...current, open: false }));
  }

  // Switching Day sheet / Guest list happens instantly in the browser: the
  // link still updates (so shared links open the right tab), but there's no
  // round trip to the server and the header stays put.
  function setView(nextView: 'day-sheet' | 'guest-list') {
    setActiveView(nextView);
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.set('view', nextView);
    window.history.replaceState(window.history.state, '', `?${nextParams.toString()}`);
  }

  async function handleDelete() {
    if (!show) return;
    const confirmed = await requestConfirmation({ title: 'Delete date?', description: 'Delete this show and its guest list?', confirmLabel: 'Delete', tone: 'danger' });
    if (!confirmed) return;
    if (!activeWorkspaceId) return;
    await deleteShow(show.id, { workspaceId: activeWorkspaceId });
    window.dispatchEvent(new Event('tourbook:shows-updated'));
    router.push('/admin/dates');
  }

  async function handleExport() {
    if (!show) return;
    if (!activeWorkspaceId) return;
    const csv = await exportGuestListCsv(show.id, { workspaceId: activeWorkspaceId });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${show.id}-guest-list.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setMenuOpen(false);
  }

  const backHref = adminMode ? `/admin/dates?tab=${returnTab}` : `/?tab=${returnTab}`;
  const editHref = `/admin?edit=${showId}&returnTo=${encodeURIComponent(backHref)}`;
  const duplicateHref = `/admin?duplicate=${showId}&returnTo=${encodeURIComponent(backHref)}`;
  const isSoftRefreshing = loaded && hasLoadedOnce && show?.id !== showId;

  useEffect(() => {
    router.prefetch(backHref);
    if (adminMode) {
      router.prefetch(editHref);
      router.prefetch(duplicateHref);
    }
  }, [adminMode, backHref, duplicateHref, editHref, router]);

  // Couldn't reach the sign-in service (e.g. a short outage) and nothing's
  // loaded yet: say so, with Try again, instead of loading boxes forever.
  if (connectionProblem && !contextLoading && !activeWorkspaceId) {
    return <ConnectionProblemScreen />;
  }
  if (contextLoading || !loaded) {
    // Return null until the deferred timer fires (200ms), so fast/cached loads never
    // flash a loading card. Slow first-loads will show the card after the delay.
    if (!showLoadingUI) return null;
    return (
      <>
        <DaySheetSkeleton />
        {contextLoading ? <SlowLoadingNotice /> : null}
      </>
    );
  }
  if (!show) return <div className="rounded-xl border border-white/10 bg-white/5 p-4"><h1 className="text-xl font-semibold">Show not found</h1><p className="mt-2 text-sm text-zinc-300">That show does not exist in the current dataset.</p></div>;

  const headerMetaLine = getHeaderMetaLine(show);
  const headerSupportMeta = getHeaderSupportMeta(show);
  const daySheetTitle = show.day_type === 'show' ? 'Day sheet' : 'Day details';
  // Viewers (e.g. a support band) see day sheets only, never the guest list.
  // Crew view shows exactly what crew see. A switched-off list only shows on
  // the admin side, for Managers/Owners, when it still has names on it.
  const canShowGuestList = show.day_type === 'show'
    && canViewGuestList(projectRole)
    && (guestListOn || (adminMode && canManageGuests && hiddenListHasNames));
  const hasAnyDayDetails = hasLocation(show) || Boolean(show.parking_load_info) || visibleScheduleItems.length > 0 || Boolean(show.dos_name || show.dos_phone) || hasAccommodation(show) || Boolean(show.notes);

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-zinc-950 text-zinc-50">
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        description={confirmState.description}
        confirmLabel={confirmState.confirmLabel}
        tone={confirmState.tone}
        onConfirm={() => closeConfirmation(true)}
        onCancel={() => closeConfirmation(false)}
      />
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 pb-[max(calc(env(safe-area-inset-bottom)+1rem),1rem)] pt-[max(calc(env(safe-area-inset-top)+0.75rem),1rem)] sm:px-6 sm:pt-6">
        <div className="grid min-w-0 grid-cols-[44px,minmax(0,1fr)] items-start gap-x-3 gap-y-3">
          <Link href={backHref} aria-label="Back to itinerary" className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/10 text-lg text-zinc-200 transition hover:border-white/20 hover:bg-white/[0.05]">←</Link>
          <div className="min-w-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-xl font-semibold tabular-nums tracking-tight text-zinc-50 sm:text-2xl">{formatHeaderDate(show.date)}</h1>
                {headerMetaLine ? <p className="mt-1 truncate text-sm text-zinc-200 sm:text-[15px]">{headerMetaLine}</p> : null}
                {headerSupportMeta ? <p className="mt-1 truncate text-[11px] uppercase tracking-[0.16em] text-zinc-500">{headerSupportMeta}</p> : null}
              </div>
              {adminMode ? (
                <div className="relative flex shrink-0 items-center gap-2">
                  <Link href={editHref} className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/10 text-zinc-200 transition hover:border-white/20 hover:bg-white/[0.05]" aria-label="Edit date">
                    <PencilIcon />
                  </Link>
                  <button type="button" onClick={() => setMenuOpen((current) => !current)} className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/10 text-zinc-200 transition hover:border-white/20 hover:bg-white/[0.05]" aria-label="More actions"><MoreIcon /></button>
                  {menuOpen ? (
                    <div className="absolute right-0 top-full z-20 mt-2 min-w-[220px] overflow-hidden rounded-xl border border-white/10 bg-zinc-950 shadow-2xl shadow-black/60 backdrop-blur-none">
                      <Link href={duplicateHref} className="block border-b border-white/5 px-4 py-3 text-sm text-zinc-200">Duplicate date</Link>
                      <button type="button" onClick={handleExport} className="block w-full border-b border-white/5 px-4 py-3 text-left text-sm text-zinc-200">Export guest list</button>
                      <button type="button" onClick={handleDelete} className="block w-full px-4 py-3 text-left text-sm text-red-200">Delete</button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {isSoftRefreshing ? (
          <div className="flex items-center gap-2 px-1 text-xs text-zinc-500">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent/70" aria-hidden="true" />
            Loading latest details…
          </div>
        ) : null}

        {statusSource === 'live' ? null : <OfflineStatus savedAt={lastSavedAt ?? show.updated_at} source={statusSource} emptyOfflineMessage={null} />}

        {/* The switch only appears when there's something to switch to (a
            guest list). Otherwise the page just opens on the sheet. */}
        {canShowGuestList ? (
          <div className="rounded-xl border border-white/10 bg-white/[0.045] p-1">
            <div className="grid grid-cols-2 gap-1">
              <button type="button" onClick={() => setView('day-sheet')} className={viewButtonClassName(requestedView === 'day-sheet')}>{daySheetTitle}</button>
              <button type="button" onClick={() => setView('guest-list')} className={viewButtonClassName(requestedView === 'guest-list')}>Guest list</button>
            </div>
          </div>
        ) : null}

        {/* Both tabs stay on the page (the guest list loads quietly in the
            background), so switching between them is instant. */}
        <div hidden={requestedView !== 'day-sheet' && canShowGuestList} className="contents">
        {show.day_type === 'show' ? (
            <>
              {show.visibility.show_venue && (show.venue_name || show.venue_address || show.day_type === 'show') ? <SectionCard title="Venue"><div className="space-y-3 text-sm text-zinc-200"><p className="font-medium">{show.venue_name || 'Venue TBA'}</p>{show.venue_address ? show.venue_maps_url ? <a href={show.venue_maps_url} target="_blank" rel="noreferrer" className="break-words text-accent-light underline underline-offset-4">{show.venue_address}</a> : <p>{show.venue_address}</p> : null}</div></SectionCard> : null}
              {show.visibility.show_schedule && visibleScheduleItems.length > 0 ? <SectionCard title="Schedule"><KeyValueList allowPartial items={visibleScheduleItems.map((item) => ({ label: item.label, value: item.time }))} /></SectionCard> : null}
              {show.visibility.show_parking_load_info && show.parking_load_info ? <SectionCard title="Load / parking info"><MultilineText>{show.parking_load_info}</MultilineText></SectionCard> : null}
              {show.visibility.show_dos_contact && (show.dos_name || show.dos_phone) ? <SectionCard title="DOS contact"><KeyValueList items={[{ label: 'Name', value: show.dos_name }, { label: 'Phone', value: show.dos_phone, href: telHref(show.dos_phone) }]} /></SectionCard> : null}
              {show.visibility.show_accommodation && hasAccommodation(show) ? <SectionCard title="Accommodation"><div className="space-y-3 text-sm text-zinc-200">{show.hotel_name ? <p className="font-medium">{show.hotel_name}</p> : null}{show.hotel_address ? show.hotel_maps_url ? <a href={show.hotel_maps_url} target="_blank" rel="noreferrer" className="break-words text-accent-light underline underline-offset-4">{show.hotel_address}</a> : <p>{show.hotel_address}</p> : null}{show.hotel_notes ? <MultilineText>{show.hotel_notes}</MultilineText> : null}</div></SectionCard> : null}
              {show.visibility.show_notes && show.notes ? <SectionCard title="Notes"><MultilineText>{show.notes}</MultilineText></SectionCard> : null}
              <AttachmentsSection dateId={show.id} adminMode={adminMode} />
            </>
          ) : (
            <>
              {show.visibility.show_venue && hasLocation(show) ? (
                <SectionCard title={getDayLocationLabel(show)}>
                  <div className="space-y-3 text-sm text-zinc-200">
                    <p className="font-medium">{getLocationTitle(show)}</p>
                    {getCityRegionCountry(show) ? <p className="text-zinc-300">{getCityRegionCountry(show)}</p> : null}
                    {show.venue_address ? show.venue_maps_url ? <a href={show.venue_maps_url} target="_blank" rel="noreferrer" className="break-words text-accent-light underline underline-offset-4">{show.venue_address}</a> : <p>{show.venue_address}</p> : null}
                  </div>
                </SectionCard>
              ) : null}

              {show.day_type === 'travel' && show.visibility.show_schedule && (travelSchedule.departureItems.length > 0 || travelSchedule.arrivalItems.length > 0) ? (
                <SectionCard title="Departure & arrival">
                  <KeyValueList
                    allowPartial
                    items={[
                      ...travelSchedule.departureItems.map((item) => ({ label: item.label, value: item.time })),
                      ...travelSchedule.arrivalItems.map((item) => ({ label: item.label, value: item.time })),
                    ]}
                  />
                </SectionCard>
              ) : null}

              {show.day_type === 'travel' && ((show.visibility.show_parking_load_info && show.parking_load_info) || (show.visibility.show_schedule && travelSchedule.transportItems.length > 0)) ? (
                <SectionCard title="Transport">
                  <div className="space-y-4">
                    {show.visibility.show_schedule && travelSchedule.transportItems.length > 0 ? <KeyValueList allowPartial items={travelSchedule.transportItems.map((item) => ({ label: item.label, value: item.time }))} /> : null}
                    {show.visibility.show_parking_load_info && show.parking_load_info ? <MultilineText>{show.parking_load_info}</MultilineText> : null}
                  </div>
                </SectionCard>
              ) : null}

              {show.day_type === 'travel' && show.visibility.show_schedule && travelSchedule.timelineItems.length > 0 ? (
                <SectionCard title="Travel timeline">
                  <KeyValueList allowPartial items={travelSchedule.timelineItems.map((item) => ({ label: item.label, value: item.time }))} />
                </SectionCard>
              ) : null}

              {show.day_type === 'off' && show.visibility.show_schedule && visibleScheduleItems.length > 0 ? (
                <SectionCard title="Reminders & appointments">
                  <KeyValueList allowPartial items={visibleScheduleItems.map((item) => ({ label: item.label, value: item.time }))} />
                </SectionCard>
              ) : null}

              {show.visibility.show_dos_contact && (show.dos_name || show.dos_phone) ? (
                <SectionCard title={show.day_type === 'travel' ? 'Travel contact' : 'Contact'}>
                  <KeyValueList items={[{ label: 'Name', value: show.dos_name }, { label: 'Phone', value: show.dos_phone, href: telHref(show.dos_phone) }]} />
                </SectionCard>
              ) : null}

              {show.visibility.show_accommodation && hasAccommodation(show) ? (
                <SectionCard title="Accommodation">
                  <div className="space-y-3 text-sm text-zinc-200">
                    {show.hotel_name ? <p className="font-medium">{show.hotel_name}</p> : null}
                    {show.hotel_address ? show.hotel_maps_url ? <a href={show.hotel_maps_url} target="_blank" rel="noreferrer" className="break-words text-accent-light underline underline-offset-4">{show.hotel_address}</a> : <p>{show.hotel_address}</p> : null}
                    {show.hotel_notes ? <MultilineText>{show.hotel_notes}</MultilineText> : null}
                  </div>
                </SectionCard>
              ) : null}

              {show.visibility.show_notes && show.notes ? <SectionCard title="Notes"><MultilineText>{show.notes}</MultilineText></SectionCard> : null}

              {!hasAnyDayDetails ? (
                <SectionCard title="Day details">
                  <div className="space-y-2">
                    <p className="text-sm text-zinc-100">This {show.day_type} day is on the itinerary, but the crew-facing details have not been filled in yet.</p>
                    <p className="text-sm leading-6 text-zinc-400">The date is locked in, but routing, lodging, contacts, or notes have not been added for this screen yet.</p>
                  </div>
                </SectionCard>
              ) : null}
              <AttachmentsSection dateId={show.id} adminMode={adminMode} />
            </>
          )}
        </div>
        {canShowGuestList ? (
          <div hidden={requestedView !== 'guest-list'}>
            <SectionCard title="Guest list"><GuestListManager showId={show.id} note={show.guest_list_notes} showNote={Boolean(show.guest_list_notes?.trim())} hiddenFromCrew={!guestListOn} /></SectionCard>
          </div>
        ) : null}
      </main>
    </div>
  );
}
