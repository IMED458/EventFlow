import { limit, orderBy, where } from 'firebase/firestore';
import { requirePerm } from '../session';
import { fullStats } from '../stats';
import { C, Row, byEvent, countWhere, getMany, listRows } from '../store';
import { assertEventAccess } from './events';
import { inviteStatsForSummary } from './invites';

export async function summary(eventId: string) {
  const u = await requirePerm('event:view');
  await assertEventAccess(u, eventId);
  const ev = where('event_id', '==', eventId);
  const [stats, invites, guestsTotal, vip, lastEntries, codes] = await Promise.all([
    fullStats(eventId),
    inviteStatsForSummary(eventId),
    countWhere(C.guests, ev),
    countWhere(C.guests, ev, where('is_vip', '==', 1)),
    listRows(C.admissions, ev, orderBy('created_at', 'desc'), limit(40)),
    Promise.all(['INVALID', 'ALREADY_USED', 'REVOKED', 'WRONG_ZONE', 'WRONG_GATE', 'WRONG_EVENT', 'EXPIRED'].map(async (code) => [code, await countWhere(C.scanAttempts, ev, where('result_code', '==', code))] as const)),
  ]);
  // guests on the list who came in = list passes (guest_id set) that were used
  const checkedIn = await countWhere(C.passes, ev, where('used', '==', true), where('guest_id', '!=', null));
  return {
    stats,
    invites,
    guests: { total: guestsTotal, checkedIn, vip },
    deniedScans: Object.fromEntries(codes.filter(([, n]) => n > 0)),
    lastEntries: lastEntries
      .filter((a: Row) => a.status === 'committed' && a.action_type === 'admit')
      .slice(0, 15)
      .map((a: Row) => ({ created_at: a.created_at, people_count: a.people_count, method: a.method, guest_name: a.guest_name, category_name: a.category_name, ticket_number: a.ticket_number })),
  };
}

export async function reports(eventId: string) {
  const u = await requirePerm('report:view');
  await assertEventAccess(u, eventId);
  const stats = await fullStats(eventId);
  const unused = await listRows(C.passes, where('event_id', '==', eventId), where('status', '==', 'active'), where('used', '==', false), limit(500));
  const cats = await getMany(C.categories, unused.map((p) => p.category_id));
  const guests = await getMany(C.guests, unused.map((p) => p.guest_id));
  const lists = await byEvent(C.guestLists, eventId);
  const guestListAttendance = await Promise.all(
    lists.map(async (l) => ({
      id: l.id,
      name: l.name,
      total_guests: await countWhere(C.guests, where('guest_list_id', '==', l.id)),
      checked_in_guests: await countWhere(C.passes, where('guest_list_id', '==', l.id), where('used', '==', true)),
    }))
  );
  return {
    stats,
    unusedInvitations: unused.map((p) => ({
      id: p.id,
      ticket_number: p.ticket_number,
      allowed_admissions: p.allowed_admissions,
      issued_at: p.issued_at,
      category_name: cats.get(p.category_id)?.name || '',
      guest_name: guests.get(p.guest_id)?.full_name || p.holder_name || null,
      guest_company: guests.get(p.guest_id)?.company || null,
    })),
    guestListAttendance,
  };
}
