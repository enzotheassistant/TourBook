import type { SupabaseClient } from '@supabase/supabase-js';
import { GUEST_LIST_ADD_ROLES, canMutateGuestList } from '@/lib/data/server/authorization';
import { ApiError, isMissingRelationError, requireProjectRole, requireScopedDataClient, requireWorkspaceAccess, roleForAccessProject } from '@/lib/data/server/shared';
import { getDateScoped } from '@/lib/data/server/dates';
import { toCsvCell } from '@/lib/data/server/csv-utils';
import type { ScopedGuestListEntry } from '@/lib/types/date-record';
import type { WorkspaceRole } from '@/lib/types/tenant';

// Who added a name stays on the server: the app only learns whether the
// signed-in person added it (so Crew can fix their own names).
const GUEST_COLUMNS = 'id, workspace_id, project_id, date_id, name, created_at, added_by_user_id';

function normalizeGuestListEntry(row: any, userId: string): ScopedGuestListEntry {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    project_id: String(row.project_id),
    date_id: String(row.date_id),
    name: String(row.name ?? ''),
    created_at: String(row.created_at ?? ''),
    added_by_me: !!row.added_by_user_id && String(row.added_by_user_id) === userId,
  };
}

const GUEST_LIST_OFF_MESSAGE = 'The guest list is turned off for this date.';

/** Guest list switched on for this date? (On unless a manager turned it off.) */
function isGuestListOn(dateRecord: { visibility?: { show_guest_list?: boolean } | null }) {
  return dateRecord?.visibility?.show_guest_list !== false;
}

/**
 * Managers and Owners can change any name. Crew can change only the names
 * they added themselves. Viewers can't change anything.
 */
async function requireOwnOrManagedGuestEntry(supabase: SupabaseClient, userId: string, workspaceId: string, entryId: string) {
  const access = await requireWorkspaceAccess(supabase, userId, workspaceId);
  const entry = await getGuestListEntryScoped(supabase, userId, workspaceId, entryId);
  // Levels are per band: use the level on this name's band.
  const role = roleForAccessProject(access, entry.project_id);
  if (!role || !GUEST_LIST_ADD_ROLES.includes(role)) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }
  if (!canMutateGuestList(role) && !entry.added_by_me) {
    throw new ApiError(403, 'You can only change names you added.');
  }
  // Guest list switched off: only Managers/Owners can still tidy names.
  if (!canMutateGuestList(role)) {
    const dateRecord = await getDateScoped(supabase, userId, workspaceId, entry.date_id);
    if (!isGuestListOn(dateRecord)) throw new ApiError(403, GUEST_LIST_OFF_MESSAGE);
  }
  return entry;
}

/**
 * Crew and above on the date's band can see the guest list and add names.
 * When the guest list is switched off for the date, only Managers/Owners can
 * still see it (to check, tidy or export names). Returns the date and level.
 */
async function requireGuestListAccess(supabase: SupabaseClient, userId: string, workspaceId: string, dateId: string) {
  const access = await requireWorkspaceAccess(supabase, userId, workspaceId);
  const dateRecord = await getDateScoped(supabase, userId, workspaceId, dateId);
  const role = requireProjectRole(access, String(dateRecord.project_id), GUEST_LIST_ADD_ROLES);
  const isOn = isGuestListOn(dateRecord);
  if (!isOn && !canMutateGuestList(role)) {
    throw new ApiError(403, GUEST_LIST_OFF_MESSAGE);
  }
  return { dateRecord, isOn };
}

async function resolveWorkspaceForDate(
  supabase: SupabaseClient,
  userId: string,
  dateId: string,
  allowedRoles?: readonly WorkspaceRole[],
) {
  const { data, error } = await supabase
    .from('dates')
    .select('workspace_id')
    .eq('id', dateId)
    .maybeSingle();

  if (error) {
    if (isMissingRelationError(error)) {
      throw new ApiError(409, 'Dates schema is not ready yet.');
    }
    throw new ApiError(500, error.message);
  }

  if (!data?.workspace_id) {
    throw new ApiError(404, 'Date not found.');
  }

  const workspaceId = String(data.workspace_id);
  await requireWorkspaceAccess(supabase, userId, workspaceId, allowedRoles ? [...allowedRoles] : undefined);
  return workspaceId;
}

async function resolveWorkspaceForEntry(
  supabase: SupabaseClient,
  userId: string,
  entryId: string,
  allowedRoles?: readonly WorkspaceRole[],
) {
  const { data, error } = await supabase
    .from('guest_list_entries')
    .select('workspace_id')
    .eq('id', entryId)
    .maybeSingle();

  if (error) {
    if (isMissingRelationError(error)) {
      throw new ApiError(409, 'Guest list schema is not ready yet.');
    }
    throw new ApiError(500, error.message);
  }

  if (!data?.workspace_id) {
    throw new ApiError(404, 'Guest list entry not found.');
  }

  const workspaceId = String(data.workspace_id);
  await requireWorkspaceAccess(supabase, userId, workspaceId, allowedRoles ? [...allowedRoles] : undefined);
  return workspaceId;
}

export async function listGuestListEntriesScoped(
  supabaseInput: SupabaseClient,
  userId: string,
  workspaceId: string | null | undefined,
  dateId: string,
): Promise<ScopedGuestListEntry[]> {
  const supabase = requireScopedDataClient(supabaseInput);
  const resolvedWorkspaceId = workspaceId?.trim()
    ? workspaceId
    : await resolveWorkspaceForDate(supabase, userId, dateId, GUEST_LIST_ADD_ROLES);
  // Viewers don't get the guest list at all (nor Crew while it's switched off).
  await requireGuestListAccess(supabase, userId, resolvedWorkspaceId, dateId);
  const { data, error } = await supabase
    .from('guest_list_entries')
    .select(GUEST_COLUMNS)
    .eq('workspace_id', resolvedWorkspaceId)
    .eq('date_id', dateId)
    .order('created_at', { ascending: true })
    .limit(500);

  if (error) {
    if (isMissingRelationError(error)) return [];
    throw new ApiError(500, error.message);
  }

  return (data ?? []).map((row: any) => normalizeGuestListEntry(row, userId));
}

export async function addGuestListEntriesScoped(
  supabaseInput: SupabaseClient,
  userId: string,
  workspaceId: string | null | undefined,
  dateId: string,
  names: string[],
) {
  const supabase = requireScopedDataClient(supabaseInput);
  const resolvedWorkspaceId = workspaceId?.trim()
    ? workspaceId
    : await resolveWorkspaceForDate(supabase, userId, dateId, GUEST_LIST_ADD_ROLES);
  const { dateRecord, isOn } = await requireGuestListAccess(supabase, userId, resolvedWorkspaceId, dateId);
  // Nobody adds names while it's switched off — turn it back on first.
  if (!isOn) throw new ApiError(403, `${GUEST_LIST_OFF_MESSAGE} Turn it back on to add names.`);
  const cleanedNames = names.map((name) => name.trim()).filter(Boolean);

  if (!cleanedNames.length) {
    throw new ApiError(400, 'At least one guest name is required.');
  }

  const payload = cleanedNames.map((name) => ({
    workspace_id: resolvedWorkspaceId,
    project_id: dateRecord.project_id,
    date_id: dateId,
    name,
    added_by_user_id: userId,
  }));

  const { data, error } = await supabase
    .from('guest_list_entries')
    .insert(payload)
    .select(GUEST_COLUMNS);

  if (error) {
    if (isMissingRelationError(error)) {
      throw new ApiError(409, 'Guest list schema is not ready yet.');
    }
    throw new ApiError(500, error.message);
  }

  return (data ?? []).map((row: any) => normalizeGuestListEntry(row, userId));
}

async function getGuestListEntryScoped(
  supabase: SupabaseClient,
  userId: string,
  workspaceId: string | null | undefined,
  entryId: string,
) {
  const resolvedWorkspaceId = workspaceId?.trim() ? workspaceId : await resolveWorkspaceForEntry(supabase, userId, entryId);
  await requireWorkspaceAccess(supabase, userId, resolvedWorkspaceId);
  const { data, error } = await supabase
    .from('guest_list_entries')
    .select(GUEST_COLUMNS)
    .eq('id', entryId)
    .eq('workspace_id', resolvedWorkspaceId)
    .maybeSingle();

  if (error) {
    if (isMissingRelationError(error)) {
      throw new ApiError(409, 'Guest list schema is not ready yet.');
    }
    throw new ApiError(500, error.message);
  }

  if (!data) {
    throw new ApiError(404, 'Guest list entry not found.');
  }

  await getDateScoped(supabase, userId, resolvedWorkspaceId, String(data.date_id));
  return normalizeGuestListEntry(data, userId);
}

export async function updateGuestListEntryScoped(
  supabaseInput: SupabaseClient,
  userId: string,
  workspaceId: string | null | undefined,
  entryId: string,
  name: string,
) {
  const supabase = requireScopedDataClient(supabaseInput);
  const resolvedWorkspaceId = workspaceId?.trim()
    ? workspaceId
    : await resolveWorkspaceForEntry(supabase, userId, entryId, GUEST_LIST_ADD_ROLES);
  await requireOwnOrManagedGuestEntry(supabase, userId, resolvedWorkspaceId, entryId);
  const nextName = name.trim();
  if (!nextName) {
    throw new ApiError(400, 'Guest name is required.');
  }

  const { data, error } = await supabase
    .from('guest_list_entries')
    .update({ name: nextName })
    .eq('id', entryId)
    .eq('workspace_id', resolvedWorkspaceId)
    .select(GUEST_COLUMNS)
    .single();

  if (error || !data) {
    if (isMissingRelationError(error)) {
      throw new ApiError(409, 'Guest list schema is not ready yet.');
    }
    throw new ApiError(500, error?.message ?? 'Unable to update guest list entry.');
  }

  return normalizeGuestListEntry(data, userId);
}

export async function deleteGuestListEntryScoped(
  supabaseInput: SupabaseClient,
  userId: string,
  workspaceId: string | null | undefined,
  entryId: string,
) {
  const supabase = requireScopedDataClient(supabaseInput);
  const resolvedWorkspaceId = workspaceId?.trim()
    ? workspaceId
    : await resolveWorkspaceForEntry(supabase, userId, entryId, GUEST_LIST_ADD_ROLES);
  await requireOwnOrManagedGuestEntry(supabase, userId, resolvedWorkspaceId, entryId);
  const { error } = await supabase.from('guest_list_entries').delete().eq('id', entryId).eq('workspace_id', resolvedWorkspaceId);

  if (error) {
    if (isMissingRelationError(error)) {
      throw new ApiError(409, 'Guest list schema is not ready yet.');
    }
    throw new ApiError(500, error.message);
  }
}

export async function exportGuestListCsvScoped(supabaseInput: SupabaseClient, userId: string, workspaceId: string, dateId: string) {
  const entries = await listGuestListEntriesScoped(supabaseInput, userId, workspaceId, dateId);
  const lines = ['Name'];
  for (const entry of entries) {
    lines.push(toCsvCell(entry.name));
  }
  return lines.join('\n');
}
