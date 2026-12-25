import { AdministrativeBodyType, BodyTier, Role, Party } from '@prisma/client';
import { getSpeakerDisplayInfo, getSpeakerLabels, isIndependentCouncilMember, getRoleKind, getRoleTitle, getPartyFromRoles, isRoleActiveAt, isSecretaryRoleAt, secretaryAt, sortRolesByPriority, getPrimaryRole, simplifyRoleName, getRoleText, getRoleLabelAt, isPartyRole, isActivePartyRole, isActivePartyMember, getCouncilTitle, mayorIsMemberOf, lastMembershipEndOf } from '../roles';
import { RoleWithRelations } from '@/lib/db/types';
import { roleTitlesFor } from '../../../../tests/helpers/catalog';

type TestRole = Role & { party?: Party | null; cityId?: string | null; administrativeBody: { type: AdministrativeBodyType; tier: BodyTier } | null };

function makeRole(overrides: Partial<TestRole> = {}): TestRole {
  return {
    id: 'role-1',
    personId: 'person-1',
    cityId: null,
    partyId: null,
    administrativeBodyId: null,
    isHead: false,
    name: null,
    name_en: null,
    electedOrder: null,
    startDate: null,
    endDate: null,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
    administrativeBody: overrides.administrativeBodyId ? { type: 'committee', tier: 'primary' } : null,
    ...overrides,
  };
}

function makeParty(overrides: Partial<Party> = {}): Party {
  return {
    id: 'party-1',
    cityId: 'city-1',
    name: 'Test Party',
    name_en: 'Test Party',
    name_short: 'TP',
    name_short_en: 'TP',
    colorHex: '#FF0000',
    logo: null,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
    ...overrides,
  };
}

const meetingDate = new Date('2025-06-15');

describe('getSpeakerDisplayInfo', () => {
  it('returns city role for a mayor who also has a party role', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'city-role', cityId: 'city-1', name: 'Δήμαρχος' }),
      makeRole({ id: 'party-role', partyId: party.id, party }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).not.toBeNull();
    expect(result.role!.name).toBe('Δήμαρχος');
    expect(result.party).not.toBeNull();
    expect(result.party!.name_short).toBe('TP');
    expect(result.isPartyHead).toBe(false);
    expect(result.isIndependent).toBe(false);
  });

  it('returns party for a regular party member without city role', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'party-role', partyId: party.id, party }),
      makeRole({ id: 'admin-role', administrativeBodyId: 'ab-1', name: 'Δημοτικός Σύμβουλος' }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).toBeNull();
    expect(result.party).not.toBeNull();
    expect(result.party!.name_short).toBe('TP');
    expect(result.isIndependent).toBe(false);
  });

  it('returns admin body role for a member with no party', () => {
    const roles = [
      makeRole({ id: 'admin-role', administrativeBodyId: 'ab-1', name: 'Δημοτικός Σύμβουλος' }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).not.toBeNull();
    expect(result.role!.name).toBe('Δημοτικός Σύμβουλος');
    expect(result.party).toBeNull();
    expect(result.isIndependent).toBe(false);
  });

  it('does not call a person with no roles independent', () => {
    const result = getSpeakerDisplayInfo([], meetingDate);

    expect(result.role).toBeNull();
    expect(result.party).toBeNull();
    expect(result.isIndependent).toBe(false);
  });

  // The chair of a secondary body ranks as a member (#829): a person who also
  // presides over the council is titled by the council.
  it('titles the council president over the chair of a secondary body', () => {
    const youthChair = makeRole({ id: 'youth-chair', isHead: true, administrativeBodyId: 'youth-1', administrativeBody: { type: 'youthCouncil', tier: 'secondary' } });
    const president = makeRole({ id: 'president', isHead: true, administrativeBodyId: 'council-1', administrativeBody: { type: 'council', tier: 'primary' } });

    expect(getSpeakerDisplayInfo([youthChair, president], meetingDate).role?.id).toBe('president');
  });

  it('returns independent for a council member with no party', () => {
    const roles = [
      makeRole({ id: 'council-role', administrativeBodyId: 'council-1', administrativeBody: { type: 'council', tier: 'primary' } }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.party).toBeNull();
    expect(result.isIndependent).toBe(true);
  });

  it('ignores expired roles at the meeting date', () => {
    const party = makeParty();
    const roles = [
      makeRole({
        id: 'expired-city-role',
        cityId: 'city-1',
        name: 'Δήμαρχος',
        startDate: new Date('2020-01-01'),
        endDate: new Date('2023-12-31'),
      }),
      makeRole({
        id: 'expired-party-role',
        partyId: party.id,
        party,
        startDate: new Date('2020-01-01'),
        endDate: new Date('2023-12-31'),
      }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).toBeNull();
    expect(result.party).toBeNull();
    expect(result.isIndependent).toBe(false);
  });

  it('returns admin body role as role when it is the primary non-party role', () => {
    const roles = [
      makeRole({ id: 'admin-role', administrativeBodyId: 'ab-1', cityId: 'city-1', name: 'Δημοτικός Σύμβουλος' }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).not.toBeNull();
    expect(result.role!.name).toBe('Δημοτικός Σύμβουλος');
    expect(result.isIndependent).toBe(false);
  });

  it('returns city role for deputy mayor without party', () => {
    const roles = [
      makeRole({ id: 'city-role', cityId: 'city-1', name: 'Αντιδήμαρχος' }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).not.toBeNull();
    expect(result.role!.name).toBe('Αντιδήμαρχος');
    expect(result.party).toBeNull();
    expect(result.isIndependent).toBe(false);
  });

  it('returns council president role with party', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'council-president', administrativeBodyId: 'ab-1', isHead: true, name: 'Πρόεδρος' }),
      makeRole({ id: 'party-role', partyId: party.id, party }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).not.toBeNull();
    expect(result.role!.name).toBe('Πρόεδρος');
    expect(result.party).not.toBeNull();
    expect(result.party!.name_short).toBe('TP');
    expect(result.isPartyHead).toBe(false);
    expect(result.isIndependent).toBe(false);
  });

  it('returns council president role without party', () => {
    const roles = [
      makeRole({ id: 'council-president', administrativeBodyId: 'ab-1', isHead: true, name: 'Πρόεδρος' }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).not.toBeNull();
    expect(result.role!.name).toBe('Πρόεδρος');
    expect(result.party).toBeNull();
    expect(result.isIndependent).toBe(false);
  });

  it('returns mayor over council president when both present', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'council-president', administrativeBodyId: 'ab-1', isHead: true, name: 'Πρόεδρος' }),
      makeRole({ id: 'mayor', cityId: 'city-1', isHead: true, name: 'Δήμαρχος' }),
      makeRole({ id: 'party-role', partyId: party.id, party }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).not.toBeNull();
    expect(result.role!.name).toBe('Δήμαρχος');
  });

  it('returns deputy mayor over council president', () => {
    const roles = [
      makeRole({ id: 'council-president', administrativeBodyId: 'ab-1', isHead: true, name: 'Πρόεδρος' }),
      makeRole({ id: 'deputy', cityId: 'city-1', name: 'Αντιδήμαρχος' }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).not.toBeNull();
    expect(result.role!.name).toBe('Αντιδήμαρχος');
  });

  it('returns party without role for party head only', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'party-head', partyId: party.id, party, isHead: true }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).toBeNull();
    expect(result.party).not.toBeNull();
    expect(result.party!.name_short).toBe('TP');
    expect(result.isPartyHead).toBe(true);
    expect(result.isIndependent).toBe(false);
  });

  it('returns party without role for regular admin body member with party', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'party-role', partyId: party.id, party }),
      makeRole({ id: 'admin-role', administrativeBodyId: 'ab-1', name: 'Δημοτικός Σύμβουλος' }),
    ];

    const result = getSpeakerDisplayInfo(roles, meetingDate);

    expect(result.role).toBeNull();
    expect(result.party).not.toBeNull();
    expect(result.party!.name_short).toBe('TP');
    expect(result.isPartyHead).toBe(false);
    expect(result.isIndependent).toBe(false);
  });

  describe('isPartyHead', () => {
    it('suppresses isPartyHead for the mayor (city head is always party head)', () => {
      const party = makeParty();
      const roles = [
        makeRole({ id: 'mayor', cityId: 'city-1', isHead: true, name: 'Δήμαρχος' }),
        makeRole({ id: 'party-head', partyId: party.id, party, isHead: true }),
      ];

      const result = getSpeakerDisplayInfo(roles, meetingDate);

      expect(result.role!.name).toBe('Δήμαρχος');
      expect(result.party).not.toBeNull();
      expect(result.isPartyHead).toBe(false);
    });

    it('shows isPartyHead for council president who leads party', () => {
      const party = makeParty();
      const roles = [
        makeRole({ id: 'council-president', administrativeBodyId: 'ab-1', isHead: true, name: 'Πρόεδρος' }),
        makeRole({ id: 'party-head', partyId: party.id, party, isHead: true }),
      ];

      const result = getSpeakerDisplayInfo(roles, meetingDate);

      expect(result.role!.name).toBe('Πρόεδρος');
      expect(result.party).not.toBeNull();
      expect(result.isPartyHead).toBe(true);
    });

    it('shows isPartyHead for party head with no other prominent role', () => {
      const party = makeParty();
      const roles = [
        makeRole({ id: 'party-head', partyId: party.id, party, isHead: true }),
        makeRole({ id: 'admin-role', administrativeBodyId: 'ab-1', name: 'Δημοτικός Σύμβουλος' }),
      ];

      const result = getSpeakerDisplayInfo(roles, meetingDate);

      expect(result.role).toBeNull();
      expect(result.isPartyHead).toBe(true);
    });

    it('returns false for regular party member (not head)', () => {
      const party = makeParty();
      const roles = [
        makeRole({ id: 'party-role', partyId: party.id, party, isHead: false }),
      ];

      const result = getSpeakerDisplayInfo(roles, meetingDate);

      expect(result.isPartyHead).toBe(false);
    });

    it('suppresses isPartyHead for mayor + committee chair + party head', () => {
      const party = makeParty();
      const roles = [
        makeRole({ id: 'mayor', cityId: 'city-1', isHead: true, name: 'Δήμαρχος' }),
        makeRole({ id: 'committee-chair', administrativeBodyId: 'ab-1', isHead: true, name: 'Πρόεδρος' }),
        makeRole({ id: 'party-head', partyId: party.id, party, isHead: true }),
      ];

      const result = getSpeakerDisplayInfo(roles, meetingDate);

      expect(result.role!.name).toBe('Δήμαρχος');
      expect(result.isPartyHead).toBe(false);
    });

    it('does not suppress isPartyHead for deputy mayor (not city head)', () => {
      const party = makeParty();
      const roles = [
        makeRole({ id: 'deputy', cityId: 'city-1', isHead: false, name: 'Αντιδήμαρχος' }),
        makeRole({ id: 'party-head', partyId: party.id, party, isHead: true }),
      ];

      const result = getSpeakerDisplayInfo(roles, meetingDate);

      expect(result.role!.name).toBe('Αντιδήμαρχος');
      expect(result.isPartyHead).toBe(true);
    });
  });
});

describe('getPartyFromRoles', () => {
  // Mirrors issue #309: a councilor who became independent (party role ended).
  // The timeline color must reflect affiliation as of the meeting date — old
  // meetings keep the party color, later meetings fall back to independent.
  const party = makeParty({ id: 'old-party', colorHex: '#123456' });
  const affiliationEnd = new Date('2025-11-01');
  const rolesAfterLeaving = [
    makeRole({ partyId: 'old-party', party, startDate: null, endDate: affiliationEnd }),
  ];

  it('returns the old party for a meeting before the affiliation ended', () => {
    const result = getPartyFromRoles(rolesAfterLeaving, new Date('2025-10-15'));
    expect(result?.id).toBe('old-party');
    expect(result?.colorHex).toBe('#123456');
  });

  it('returns null (independent) for a meeting after the affiliation ended', () => {
    const result = getPartyFromRoles(rolesAfterLeaving, new Date('2025-11-15'));
    expect(result).toBeNull();
  });

  it('treats the end date as exclusive (independent on the day it ends)', () => {
    const result = getPartyFromRoles(rolesAfterLeaving, affiliationEnd);
    expect(result).toBeNull();
  });

  // Guards against the Server -> Client serialization bug: meeting.dateTime
  // arrives as an ISO string, which must still compare correctly against the
  // role's dates (Date vs string comparisons would otherwise yield NaN/false).
  it('resolves correctly when the date is an ISO string (serialized)', () => {
    const before = getPartyFromRoles(rolesAfterLeaving, '2025-10-15T10:00:00.000Z' as unknown as Date);
    expect(before?.id).toBe('old-party');

    const after = getPartyFromRoles(rolesAfterLeaving, '2025-11-15T10:00:00.000Z' as unknown as Date);
    expect(after).toBeNull();
  });
});

describe('isSecretaryRoleAt', () => {
  const date = new Date('2026-11-02');
  const role = (o: { name?: string | null; administrativeBodyId?: string | null; startDate?: Date | null; endDate?: Date | null }) =>
    ({ name: 'Γραμματέας', administrativeBodyId: 'council', startDate: null, endDate: null, ...o });

  it('accepts the office of the secretary of the body, active on the date', () => {
    expect(isSecretaryRoleAt(role({}), 'council', date)).toBe(true);
    expect(isSecretaryRoleAt(role({ startDate: new Date('2026-01-01'), endDate: new Date('2026-12-31') }), 'council', date)).toBe(true);
  });

  it('refuses the office of another body, and a role of no body', () => {
    expect(isSecretaryRoleAt(role({ administrativeBodyId: 'committee' }), 'council', date)).toBe(false);
    expect(isSecretaryRoleAt(role({ administrativeBodyId: null }), 'council', date)).toBe(false);
  });

  // A party can have a «Γραμματέας» too. A meeting with no body has no secretary.
  it('refuses a role of no body for a meeting with no body', () => {
    expect(isSecretaryRoleAt(role({ administrativeBodyId: null }), null, date)).toBe(false);
  });

  it('refuses an office that ended before the date or starts after it', () => {
    expect(isSecretaryRoleAt(role({ endDate: new Date('2026-06-30') }), 'council', date)).toBe(false);
    expect(isSecretaryRoleAt(role({ startDate: new Date('2027-01-01') }), 'council', date)).toBe(false);
  });

  // The name is exact: the attendance derivation reads the office with the same rule.
  it.each([null, 'Μέλος', 'Αντιπρόεδρος', 'Γραμματέας Δημοτικού Συμβουλίου', 'Γενικός Γραμματέας'])('refuses the role name %p', (name) => {
    expect(isSecretaryRoleAt(role({ name }), 'council', date)).toBe(false);
  });
});

describe('secretaryAt', () => {
  const date = new Date('2026-11-02');
  const office = (o: { administrativeBodyId?: string | null; startDate?: Date | null; endDate?: Date | null } = {}) =>
    ({ name: 'Γραμματέας', administrativeBodyId: 'council', startDate: null, endDate: null, ...o });
  const member = { id: 'member', roles: [{ name: null, administrativeBodyId: 'council', startDate: null, endDate: null }] };

  it('finds the person with the office on the body on the date, and no person when nobody holds it', () => {
    const holder = { id: 'holder', roles: [office()] };
    expect(secretaryAt([member, holder], 'council', date)).toBe(holder);
    expect(secretaryAt([member, holder], 'committee', date)).toBeUndefined();
    expect(secretaryAt([member, holder], null, date)).toBeUndefined();
  });

  it('prefers the office that started last, whatever the order of the list is', () => {
    const noStart = { id: 'a', roles: [office()] };
    const early = { id: 'b', roles: [office({ startDate: new Date('2026-01-01') })] };
    const late = { id: 'c', roles: [office({ startDate: new Date('2026-09-01') })] };
    expect(secretaryAt([noStart, early, late], 'council', date)).toBe(late);
    expect(secretaryAt([late, early, noStart], 'council', date)).toBe(late);
    expect(secretaryAt([noStart, early], 'council', date)).toBe(early);
  });

  it('prefers the lower id when two offices started on the same day', () => {
    const start = new Date('2026-01-01');
    const first = { id: 'a', roles: [office({ startDate: start })] };
    const second = { id: 'b', roles: [office({ startDate: start })] };
    expect(secretaryAt([second, first], 'council', date)).toBe(first);
    expect(secretaryAt([first, second], 'council', date)).toBe(first);
  });

  // An office of the past does not count as the start of the office of today.
  it('reads the start of the office that is active on the date only', () => {
    const returned = { id: 'a', roles: [office({ startDate: new Date('2026-10-01'), endDate: new Date('2026-10-15') }), office({ startDate: new Date('2025-01-01'), endDate: new Date('2025-12-31') })] };
    const current = { id: 'b', roles: [office({ startDate: new Date('2026-10-16') })] };
    expect(secretaryAt([returned, current], 'council', date)).toBe(current);
  });
});

describe('isRoleActiveAt', () => {
  const checkDate = new Date('2025-06-15');

  // These tests simulate what happens when role data passes through unstable_cache
  // (JSON serialization). TypeScript types say Date, but runtime values are ISO strings.
  // The `as unknown as Date` cast replicates this real-world type/runtime mismatch.

  it('handles startDate as ISO string (from JSON serialization)', () => {
    const role = { startDate: '2025-01-01T00:00:00.000Z' as unknown as Date, endDate: null };
    expect(isRoleActiveAt(role, checkDate)).toBe(true);
  });

  it('handles endDate as ISO string (from JSON serialization)', () => {
    const role = { startDate: null, endDate: '2025-12-31T00:00:00.000Z' as unknown as Date };
    expect(isRoleActiveAt(role, checkDate)).toBe(true);
  });

  it('handles both dates as ISO strings within range', () => {
    const role = {
      startDate: '2025-01-01T00:00:00.000Z' as unknown as Date,
      endDate: '2025-12-31T00:00:00.000Z' as unknown as Date,
    };
    expect(isRoleActiveAt(role, checkDate)).toBe(true);
  });

  it('handles both dates as ISO strings outside range', () => {
    const role = {
      startDate: '2020-01-01T00:00:00.000Z' as unknown as Date,
      endDate: '2023-12-31T00:00:00.000Z' as unknown as Date,
    };
    expect(isRoleActiveAt(role, checkDate)).toBe(false);
  });

  it('handles startDate as ISO string in the future', () => {
    const role = { startDate: '2026-01-01T00:00:00.000Z' as unknown as Date, endDate: null };
    expect(isRoleActiveAt(role, checkDate)).toBe(false);
  });

  it('returns true when both dates are null', () => {
    const role = { startDate: null, endDate: null };
    expect(isRoleActiveAt(role, checkDate)).toBe(true);
  });

  it('works with proper Date objects (no regression)', () => {
    const role = { startDate: new Date('2025-01-01'), endDate: new Date('2025-12-31') };
    expect(isRoleActiveAt(role, checkDate)).toBe(true);
  });
});

describe('sortRolesByPriority', () => {
  it('sorts city-level head (mayor) first', () => {
    const roles = [
      makeRole({ id: 'party', partyId: 'p1' }),
      makeRole({ id: 'mayor', cityId: 'c1', isHead: true }),
      makeRole({ id: 'admin', administrativeBodyId: 'ab1' }),
    ];

    const sorted = sortRolesByPriority(roles);
    expect(sorted.map(r => r.id)).toEqual(['mayor', 'party', 'admin']);
  });

  it('sorts city-level non-head (deputy mayor) before party roles', () => {
    const roles = [
      makeRole({ id: 'party', partyId: 'p1' }),
      makeRole({ id: 'deputy', cityId: 'c1', name: 'Αντιδήμαρχος' }),
    ];

    const sorted = sortRolesByPriority(roles);
    expect(sorted.map(r => r.id)).toEqual(['deputy', 'party']);
  });

  it('sorts admin body head (council president) before party roles', () => {
    const roles = [
      makeRole({ id: 'party', partyId: 'p1' }),
      makeRole({ id: 'council-president', administrativeBodyId: 'ab1', isHead: true, name: 'Πρόεδρος' }),
    ];

    const sorted = sortRolesByPriority(roles);
    expect(sorted.map(r => r.id)).toEqual(['council-president', 'party']);
  });

  it('sorts party head before regular party role', () => {
    const roles = [
      makeRole({ id: 'regular', partyId: 'p1' }),
      makeRole({ id: 'head', partyId: 'p1', isHead: true }),
    ];

    const sorted = sortRolesByPriority(roles);
    expect(sorted.map(r => r.id)).toEqual(['head', 'regular']);
  });

  it('sorts party roles before regular admin body members', () => {
    const roles = [
      makeRole({ id: 'admin', administrativeBodyId: 'ab1' }),
      makeRole({ id: 'party', partyId: 'p1' }),
    ];

    const sorted = sortRolesByPriority(roles);
    expect(sorted.map(r => r.id)).toEqual(['party', 'admin']);
  });

  it('applies full priority order correctly', () => {
    const roles = [
      makeRole({ id: 'admin', administrativeBodyId: 'ab1' }),
      makeRole({ id: 'party', partyId: 'p1' }),
      makeRole({ id: 'admin-head', administrativeBodyId: 'ab1', isHead: true }),
      makeRole({ id: 'deputy', cityId: 'c1', name: 'Αντιδήμαρχος' }),
      makeRole({ id: 'mayor', cityId: 'c1', isHead: true }),
      makeRole({ id: 'party-head', partyId: 'p1', isHead: true }),
    ];

    const sorted = sortRolesByPriority(roles);
    expect(sorted.map(r => r.id)).toEqual([
      'mayor',       // city-level + isHead
      'deputy',      // city-level
      'admin-head',  // admin body + isHead (council president/chair)
      'party-head',  // party + isHead
      'party',       // party member
      'admin',       // regular admin body member
    ]);
  });

  it('does not mutate the input array', () => {
    const roles = [
      makeRole({ id: 'party', partyId: 'p1' }),
      makeRole({ id: 'mayor', cityId: 'c1', isHead: true }),
    ];

    const sorted = sortRolesByPriority(roles);
    expect(roles[0].id).toBe('party');
    expect(sorted[0].id).toBe('mayor');
  });
});

describe('getPrimaryRole', () => {
  it('returns the highest-priority role', () => {
    const roles = [
      makeRole({ id: 'party', partyId: 'p1' }),
      makeRole({ id: 'mayor', cityId: 'c1', isHead: true }),
    ];

    const primary = getPrimaryRole(roles);
    expect(primary).not.toBeNull();
    expect(primary!.id).toBe('mayor');
  });

  it('returns null for an empty array', () => {
    expect(getPrimaryRole([])).toBeNull();
  });

  it('returns the only role when there is one', () => {
    const roles = [makeRole({ id: 'solo', administrativeBodyId: 'ab1' })];
    const primary = getPrimaryRole(roles);
    expect(primary).not.toBeNull();
    expect(primary!.id).toBe('solo');
  });

  it('preserves the concrete type of the input', () => {
    const roles = [
      makeRole({ id: 'admin', administrativeBodyId: 'ab1', name: 'Σύμβουλος' }),
    ];

    // getPrimaryRole should return the same object reference
    const primary = getPrimaryRole(roles);
    expect(primary).toBe(roles[0]);
  });
});

describe('simplifyRoleName', () => {
  it('returns null for null input', () => {
    expect(simplifyRoleName(null)).toBeNull();
  });

  it('simplifies standard deputy mayor title', () => {
    expect(simplifyRoleName('Αντιδήμαρχος Παιδείας, Νεολαίας και Επικοινωνίας'))
      .toBe('Αντιδήμαρχος');
  });

  it('recognises the title written with a micro sign for μ', () => {
    expect(simplifyRoleName('Αντιδήµαρχος Καθαριότητας και Ανακύκλωσης')).toBe('Αντιδήµαρχος');
  });

  it('preserves prefix before Αντιδήμαρχος', () => {
    expect(simplifyRoleName('Αναπληρωτής Δήμαρχος και Αντιδήμαρχος Οικονομικών Υπηρεσιών'))
      .toBe('Αναπληρωτής Δήμαρχος και Αντιδήμαρχος');
  });

  it('preserves prefix with dash separator', () => {
    expect(simplifyRoleName('Αναπληρωτής Δήμαρχος - Αντιδήμαρχος Οικονομικών Υπηρεσιών'))
      .toBe('Αναπληρωτής Δήμαρχος - Αντιδήμαρχος');
  });

  it('simplifies the title of the deputy of a regional governor (#993)', () => {
    expect(simplifyRoleName('Αντιπεριφερειάρχης Τουρισμού και Πολιτισμού')).toBe('Αντιπεριφερειάρχης');
  });

  it('cuts after the title that comes first in the text', () => {
    expect(simplifyRoleName('Αντιπεριφερειάρχης Λάρισας, πρώην Αντιδήμαρχος Τεχνικών Έργων')).toBe('Αντιπεριφερειάρχης');
    expect(simplifyRoleName('Αντιδήμαρχος Έργων, πρώην Αντιπεριφερειάρχης Υγείας')).toBe('Αντιδήμαρχος');
  });

  it('returns exact match when name is just Αντιδήμαρχος', () => {
    expect(simplifyRoleName('Αντιδήμαρχος')).toBe('Αντιδήμαρχος');
  });

  it('passes through unrelated role names unchanged', () => {
    expect(simplifyRoleName('Δήμαρχος')).toBe('Δήμαρχος');
    expect(simplifyRoleName('Πρόεδρος')).toBe('Πρόεδρος');
  });

  it('keeps the whole title when the name writes an accent as a separate mark', () => {
    expect(simplifyRoleName('Αντιπεριφερειάρχης Τουρισμού'.normalize('NFD'))).toBe('Αντιπεριφερειάρχης'.normalize('NFD'));
    expect(simplifyRoleName('Αντιδήμαρχος Παιδείας'.normalize('NFD'))).toBe('Αντιδήμαρχος'.normalize('NFD'));
  });
});

// --- getRoleText / getRoleLabelAt (the label MCP and the badges share) ---

// The real catalogs: a renamed or missing key fails these tests.
const roleT = roleTitlesFor('el');
const roleTEn = roleTitlesFor('en');
// A region (#993): the city head is the regional governor.
const regionT = roleTitlesFor('el', 'region');
const regionTEn = roleTitlesFor('en', 'region');
const roleTSr = roleTitlesFor('sr');

function makeAdminBody(name: string) {
  return {
    id: 'body-1',
    cityId: 'city-1',
    name,
    name_en: name,
    type: 'community' as const,
    tier: 'primary' as const,
    notificationBehavior: 'NOTIFICATIONS_DISABLED' as const,
    showUnreviewedTranscript: false,
    youtubeChannelUrl: null,
    diavgeiaUnitIds: [],
    decisionConventions: null,
    place: null,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
  };
}

function makeFullRole(overrides: Partial<RoleWithRelations> = {}): RoleWithRelations {
  return { ...makeRole(), party: null, administrativeBody: null, city: null, ...overrides } as RoleWithRelations;
}

describe('getRoleText', () => {
  it('labels a city head as mayor', () => {
    const role = makeFullRole({ cityId: 'city-1', isHead: true });
    expect(getRoleText(role, roleT)).toBe('Δήμαρχος');
  });

  it('never labels a non-city head as mayor (admin-body chair with null name)', () => {
    const role = makeFullRole({
      administrativeBodyId: 'body-1',
      administrativeBody: makeAdminBody('6η Δημοτική Κοινότητα'),
      isHead: true,
    });
    expect(getRoleText(role, roleT)).toBe('Πρόεδρος - 6η Δημοτική Κοινότητα');
  });

  it('labels a party head with the party name and leader suffix', () => {
    const party = makeParty({ name: 'Αθήνα Ψηλά' });
    const role = makeFullRole({ partyId: party.id, party, isHead: true });
    expect(getRoleText(role, roleT)).toBe('Αθήνα Ψηλά (Επικεφαλής)');
  });

  it('labels a plain party member with the party name', () => {
    const party = makeParty({ name: 'Αθήνα Τώρα' });
    const role = makeFullRole({ partyId: party.id, party });
    expect(getRoleText(role, roleT)).toBe('Αθήνα Τώρα');
  });

  it('prefers the stored role name on a named admin-body role', () => {
    const role = makeFullRole({
      name: 'Αντιπρόεδρος',
      administrativeBodyId: 'body-1',
      administrativeBody: makeAdminBody('Δημοτική Επιτροπή'),
      isHead: true,
    });
    expect(getRoleText(role, roleT)).toBe('Αντιπρόεδρος - Δημοτική Επιτροπή');
  });
});

describe('getRoleText on an English page', () => {
  it('shows the translated title of a head over its stored name', () => {
    const party = makeParty({ name: 'Αθήνα Ψηλά' });
    expect(getRoleText(makeFullRole({ cityId: 'city-1', isHead: true, name: 'Δήμαρχος' }), roleTEn)).toBe('Mayor');
    expect(getRoleText(makeFullRole({ partyId: party.id, party, isHead: true, name: 'Επικεφαλής' }), roleTEn)).toBe('Αθήνα Ψηλά (Party Leader)');
    expect(getRoleText(makeFullRole({
      name: 'Πρόεδρος', isHead: true, administrativeBodyId: 'body-1', administrativeBody: makeAdminBody('Δημοτικό Συμβούλιο'),
    }), roleTEn)).toBe('President - Δημοτικό Συμβούλιο');
  });
});

describe('getRoleText in Serbian', () => {
  it('shows a party head\'s stored name over the catalog title, in the script of the page', () => {
    const party = makeParty({ name: 'ДР ДРАГАН МИЛИЋ' });
    const role = makeFullRole({ partyId: party.id, party, isHead: true, name: 'Шеф' });
    expect(getRoleText(role, roleTSr)).toBe('ДР ДРАГАН МИЛИЋ (Шеф)');
    expect(getRoleText(role, roleTitlesFor('sr-Latn'))).toBe('ДР ДРАГАН МИЛИЋ (Šef)');
  });
});

describe('getRoleLabelAt', () => {
  it('picks the most prominent role active at the date', () => {
    const party = makeParty({ name: 'Αθήνα Ψηλά' });
    const roles = [
      makeFullRole({ id: 'party-role', partyId: party.id, party, isHead: true }),
      makeFullRole({ id: 'chair', administrativeBodyId: 'body-1', administrativeBody: makeAdminBody('6η Δημοτική Κοινότητα'), isHead: true }),
    ];
    // admin-body head (priority 2) outranks party head (priority 3)
    expect(getRoleLabelAt(roles, roleT, meetingDate)).toBe('Πρόεδρος - 6η Δημοτική Κοινότητα');
  });

  it('ignores roles that ended before the meeting date', () => {
    const party = makeParty({ name: 'Αθήνα Τώρα' });
    const roles = [
      makeFullRole({ id: 'old-mayor', cityId: 'city-1', isHead: true, endDate: new Date('2023-12-31') }),
      makeFullRole({ id: 'party-role', partyId: party.id, party }),
    ];
    expect(getRoleLabelAt(roles, roleT, meetingDate)).toBe('Αθήνα Τώρα');
  });

  it('returns null when no role is active', () => {
    expect(getRoleLabelAt(undefined, roleT, meetingDate)).toBeNull();
    expect(getRoleLabelAt([makeFullRole({ endDate: new Date('2020-06-01') })], roleT, meetingDate)).toBeNull();
  });
});

describe('party membership predicates', () => {
  const PARTY = 'party-1';
  const ended = { startDate: null, endDate: new Date('2024-01-01') };

  /**
   * A defector: the party role ended, the council seat did not. Real roles are one
   * or the other — validateRoles forbids a role carrying both a partyId and an
   * administrativeBodyId — so leaving a παράταξη lapses only the party role, and
   * getPartiesForCity still returns the person under the party.
   */
  const defector = {
    roles: [
      makeRole({ id: 'left-party', partyId: PARTY, ...ended }),
      makeRole({ id: 'seat', administrativeBodyId: 'council' }),
    ],
  };
  const sittingMember = { roles: [makeRole({ id: 'member', partyId: PARTY })] };

  describe('isPartyRole', () => {
    it('matches a role in the party whether or not it has ended', () => {
      expect(isPartyRole(makeRole({ partyId: PARTY }), PARTY)).toBe(true);
      expect(isPartyRole(makeRole({ partyId: PARTY, ...ended }), PARTY)).toBe(true);
    });

    it('rejects a role in another party and a role in none', () => {
      expect(isPartyRole(makeRole({ partyId: 'party-2' }), PARTY)).toBe(false);
      expect(isPartyRole(makeRole({ administrativeBodyId: 'council' }), PARTY)).toBe(false);
    });
  });

  describe('isActivePartyRole', () => {
    it('rejects a party role that has ended', () => {
      expect(isActivePartyRole(makeRole({ partyId: PARTY, ...ended }), PARTY)).toBe(false);
    });

    it('rejects an active role that belongs to another party', () => {
      expect(isActivePartyRole(makeRole({ partyId: 'party-2' }), PARTY)).toBe(false);
    });

    it('accepts a party role with no end date', () => {
      expect(isActivePartyRole(makeRole({ partyId: PARTY }), PARTY)).toBe(true);
    });
  });

  describe('isActivePartyMember', () => {
    it('counts a sitting member', () => {
      expect(isActivePartyMember(sittingMember, PARTY)).toBe(true);
    });

    it('does not count a councillor who has left the party', () => {
      expect(isActivePartyMember(defector, PARTY)).toBe(false);
    });

    it('counts someone whose ended term is followed by a current one', () => {
      const reelected = {
        roles: [
          makeRole({ id: 'last-term', partyId: PARTY, ...ended }),
          makeRole({ id: 'this-term', partyId: PARTY, startDate: new Date('2024-01-01') }),
        ],
      };
      expect(isActivePartyMember(reelected, PARTY)).toBe(true);
    });
  });
});

describe('getCouncilTitle', () => {
  const council = { name: 'Δημοτικό Συμβούλιο', type: 'council' as const };
  const community = { name: '3η Δημοτική Κοινότητα', type: 'community' as const };
  it('prefers the city-level role, then the council role, and is null for a plain member', () => {
    expect(getCouncilTitle([
      { name: 'Πρόεδρος', isHead: true, administrativeBodyId: 'b', administrativeBody: council },
      { name: 'Αντιδήμαρχος Πολιτισμού', isHead: false, cityId: 'c' },
    ], roleT)).toBe('Αντιδήμαρχος Πολιτισμού');
    expect(getCouncilTitle([{ name: 'Πρόεδρος', isHead: true, administrativeBodyId: 'b', administrativeBody: council }], roleT)).toBe('Πρόεδρος');
    expect(getCouncilTitle([{ name: null, isHead: false, administrativeBodyId: 'b', administrativeBody: council }], roleT)).toBeNull();
    expect(getCouncilTitle([{ name: 'Μέλος', isHead: false, partyId: 'p', cityId: 'c' }], roleT)).toBeNull();
  });

  it('titles a head that has no stored name', () => {
    expect(getCouncilTitle([{ name: null, isHead: true, cityId: 'c' }], roleT)).toBe('Δήμαρχος');
    expect(getCouncilTitle([{ name: null, isHead: true, administrativeBodyId: 'b', administrativeBody: council }], roleT)).toBe('Πρόεδρος');
  });

  // Community roles carry no name: the president is the head row. The title
  // names the community, because which one is what the reader needs.
  it('falls back to the community role, naming the community', () => {
    expect(getCouncilTitle([{ name: null, isHead: true, administrativeBodyId: 'k', administrativeBody: community }], roleT))
      .toBe('Πρόεδρος - 3η Δημοτική Κοινότητα');
    expect(getCouncilTitle([{ name: null, isHead: false, administrativeBodyId: 'k', administrativeBody: community }], roleT))
      .toBe('3η Δημοτική Κοινότητα');
  });

  it('keeps a council title ahead of a community one', () => {
    expect(getCouncilTitle([
      { name: null, isHead: true, administrativeBodyId: 'k', administrativeBody: community },
      { name: 'Πρόεδρος', isHead: true, administrativeBodyId: 'b', administrativeBody: council },
    ], roleT)).toBe('Πρόεδρος');
  });
});

describe('mayorIsMemberOf', () => {
  const date = new Date('2026-08-26');
  const mayor = (bodyId: string | null) => ({ roles: [{ administrativeBodyId: bodyId, startDate: null, endDate: null }] });

  it('is never true on a council or a community, whatever the roster holds', () => {
    expect(mayorIsMemberOf(mayor('council-1'), { id: 'council-1', type: 'council' }, date)).toBe(false);
    expect(mayorIsMemberOf(mayor('community-1'), { id: 'community-1', type: 'community' }, date)).toBe(false);
  });

  it('is true on a committee only when the roster gives the mayor an active role on it', () => {
    expect(mayorIsMemberOf(mayor('committee-1'), { id: 'committee-1', type: 'committee' }, date)).toBe(true);
    expect(mayorIsMemberOf(mayor(null), { id: 'committee-1', type: 'committee' }, date)).toBe(false);
    expect(mayorIsMemberOf({ roles: [{ administrativeBodyId: 'committee-1', startDate: null, endDate: new Date('2025-01-01') }] }, { id: 'committee-1', type: 'committee' }, date)).toBe(false);
  });
});

describe('isIndependentCouncilMember', () => {
  it('is true for a council member with no active party role', () => {
    const roles = [makeRole({ administrativeBodyId: 'council-1', administrativeBody: { type: 'council', tier: 'primary' } })];
    expect(isIndependentCouncilMember(roles, meetingDate)).toBe(true);
  });

  it('is false for a council member with an active party role', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'council-role', administrativeBodyId: 'council-1', administrativeBody: { type: 'council', tier: 'primary' } }),
      makeRole({ id: 'party-role', partyId: party.id, party }),
    ];
    expect(isIndependentCouncilMember(roles, meetingDate)).toBe(false);
  });

  it('is true when the party role ended before the date', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'council-role', administrativeBodyId: 'council-1', administrativeBody: { type: 'council', tier: 'primary' } }),
      makeRole({ id: 'party-role', partyId: party.id, party, endDate: new Date('2024-01-01') }),
    ];
    expect(isIndependentCouncilMember(roles, meetingDate)).toBe(true);
  });

  it('is false for a member of a community only', () => {
    const roles = [makeRole({ administrativeBodyId: 'community-1', administrativeBody: { type: 'community', tier: 'primary' } })];
    expect(isIndependentCouncilMember(roles, meetingDate)).toBe(false);
  });
});

describe('getSpeakerLabels', () => {
  it('labels an independent council member whose role has no name', () => {
    const roles = [makeRole({ administrativeBodyId: 'council-1', administrativeBody: { type: 'council', tier: 'primary' } })];

    expect(getSpeakerLabels(roles, roleT, meetingDate)).toEqual({
      party: null,
      partyLabel: null,
      role: 'Ανεξάρτητος Δημοτικός Σύμβουλος',
    });
  });

  it('prefers a named role over the independent label', () => {
    const roles = [makeRole({
      administrativeBodyId: 'council-1',
      administrativeBody: { type: 'council', tier: 'primary' },
      isHead: true,
      name: 'Πρόεδρος Δημοτικού Συμβουλίου',
    })];

    expect(getSpeakerLabels(roles, roleT, meetingDate).role).toBe('Πρόεδρος Δημοτικού Συμβουλίου');
  });

  it('returns the short party name and no role for a party member', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'council-role', administrativeBodyId: 'council-1', administrativeBody: { type: 'council', tier: 'primary' } }),
      makeRole({ id: 'party-role', partyId: party.id, party, isHead: true }),
    ];

    expect(getSpeakerLabels(roles, roleT, meetingDate)).toEqual({ party: 'TP', partyLabel: 'TP, Επικεφαλής', role: null });
  });

  it('simplifies a deputy mayor title', () => {
    const roles = [makeRole({ cityId: 'city-1', name: 'Αντιδήμαρχος Οικονομικών' })];

    expect(getSpeakerLabels(roles, roleT, meetingDate).role).toBe('Αντιδήμαρχος');
  });

  it('returns no labels for a person with no roles', () => {
    expect(getSpeakerLabels([], roleT, meetingDate)).toEqual({ party: null, partyLabel: null, role: null });
  });

  it('titles a president whose head role has no name', () => {
    const party = makeParty();
    const roles = [
      makeRole({ id: 'chair', administrativeBodyId: 'council-1', administrativeBody: { type: 'council', tier: 'primary' }, isHead: true }),
      makeRole({ id: 'party-role', partyId: party.id, party }),
    ];
    expect(getSpeakerLabels(roles, roleT, meetingDate)).toEqual({ party: 'TP', partyLabel: 'TP', role: 'Πρόεδρος' });
  });

  it('takes the party head word from the catalog it is given', () => {
    const party = makeParty({ name_short: 'TP' });
    const roles = [makeRole({ id: 'party-role', partyId: party.id, party, isHead: true })];
    expect(getSpeakerLabels(roles, roleTSr, meetingDate).partyLabel).toBe('TP, Шеф одборничке групе');
    expect(getSpeakerLabels(roles, roleT, meetingDate).partyLabel).toBe('TP, Επικεφαλής');
  });

  it('titles a mayor whose city role has no name', () => {
    expect(getSpeakerLabels([makeRole({ cityId: 'city-1', isHead: true })], roleT, meetingDate).role).toBe('Δήμαρχος');
  });

  it('names the head and the independent member of a region after the region (#993)', () => {
    expect(getSpeakerLabels([makeRole({ cityId: 'region-1', isHead: true })], regionT, meetingDate).role).toBe('Περιφερειάρχης');
    const councillor = [makeRole({ administrativeBodyId: 'council-1', administrativeBody: { type: 'council', tier: 'primary' } })];
    expect(getSpeakerLabels(councillor, regionT, meetingDate).role).toBe('Ανεξάρτητος Περιφερειακός Σύμβουλος');
    expect(getSpeakerLabels(councillor, regionTEn, meetingDate).role).toBe('Independent Regional Council Member');
  });

  it('shortens the title of a deputy regional governor', () => {
    const roles = [makeRole({ cityId: 'region-1', name: 'Αντιπεριφερειάρχης Τουρισμού' })];
    expect(getSpeakerLabels(roles, regionT, meetingDate).role).toBe('Αντιπεριφερειάρχης');
  });
});

describe('getSpeakerLabels in the minutes of a committee (#1153)', () => {
  const COMMITTEE = { id: 'committee-1', type: 'committee' as const };
  const COUNCIL = { id: 'council-1', type: 'council' as const };
  const party = makeParty();
  const partyRole = (isHead: boolean) => makeRole({ id: 'party-role', partyId: party.id, party, isHead });
  const councilSeat = makeRole({ id: 'council-seat', administrativeBodyId: COUNCIL.id, administrativeBody: { type: 'council', tier: 'primary' } });
  const committeeSeat = (overrides: Partial<TestRole> = {}) => makeRole({ id: 'committee-seat', administrativeBodyId: COMMITTEE.id, ...overrides });
  const vicePresident = committeeSeat({ name: 'Αντιπρόεδρος' });
  const inCommittee = (roles: TestRole[]) => getSpeakerLabels(roles, roleT, meetingDate, COMMITTEE);

  it('prints the party name only for a member who leads a party', () => {
    expect(inCommittee([councilSeat, committeeSeat(), partyRole(true)])).toEqual({ party: 'TP', partyLabel: 'TP', role: null });
  });

  it('prints the stored title of the vice-president after the party, whether or not the member leads a party', () => {
    expect(inCommittee([councilSeat, vicePresident, partyRole(true)])).toEqual({ party: 'TP', partyLabel: 'TP', role: 'Αντιπρόεδρος' });
    expect(inCommittee([councilSeat, vicePresident, partyRole(false)])).toEqual({ party: 'TP', partyLabel: 'TP', role: 'Αντιπρόεδρος' });
  });

  it('keeps the title of the president of the committee', () => {
    expect(inCommittee([councilSeat, committeeSeat({ isHead: true }), partyRole(true)])).toEqual({ party: 'TP', partyLabel: 'TP', role: 'Πρόεδρος' });
  });

  it('keeps the city office of a deputy mayor who is the vice-president', () => {
    const deputyMayor = makeRole({ id: 'city-role', cityId: 'city-1', name: 'Αντιδήμαρχος Οικονομικών' });
    expect(inCommittee([vicePresident, deputyMayor, partyRole(false)])).toEqual({ party: 'TP', partyLabel: 'TP', role: 'Αντιδήμαρχος' });
  });

  it('does not print «Αναπληρωματικό Μέλος» as an office', () => {
    const substitute = committeeSeat({ name: 'Αναπληρωματικό Μέλος' });
    expect(inCommittee([substitute, councilSeat, partyRole(true)])).toEqual({ party: 'TP', partyLabel: 'TP', role: null });
    // Without a party the seat came first and its title printed.
    expect(inCommittee([substitute, councilSeat]).role).toBe('Ανεξάρτητος Δημοτικός Σύμβουλος');
    // One roster writes the title with a small letter.
    expect(inCommittee([committeeSeat({ name: 'Αναπληρωματικό μέλος' }), partyRole(false)]).role).toBeNull();
  });

  it('prints a title only in the minutes of the committee that the title belongs to, and only while the seat is active', () => {
    const otherCommittee = makeRole({ id: 'other-seat', administrativeBodyId: 'committee-2', name: 'Αντιπρόεδρος' });
    expect(inCommittee([otherCommittee, committeeSeat(), partyRole(false)]).role).toBeNull();
    const ended = committeeSeat({ name: 'Αντιπρόεδρος', endDate: new Date('2025-01-01') });
    expect(inCommittee([ended, partyRole(false)]).role).toBeNull();
  });

  it('keeps «Επικεφαλής», and prints no committee title, in the minutes of every other body and in a document with no body', () => {
    const roles = [councilSeat, vicePresident, partyRole(true)];
    const unchanged = { party: 'TP', partyLabel: 'TP, Επικεφαλής', role: null };
    expect(getSpeakerLabels(roles, roleT, meetingDate, COUNCIL)).toEqual(unchanged);
    expect(getSpeakerLabels(roles, roleT, meetingDate, { id: 'community-1', type: 'community' })).toEqual(unchanged);
    expect(getSpeakerLabels(roles, roleT, meetingDate, null)).toEqual(unchanged);
    expect(getSpeakerLabels(roles, roleT, meetingDate)).toEqual(unchanged);
  });
});

describe('getRoleKind', () => {
  it('names what a role is attached to', () => {
    expect(getRoleKind({ partyId: 'p', cityId: 'c' })).toBe('party');
    expect(getRoleKind({ administrativeBodyId: 'b', cityId: 'c' })).toBe('body');
    expect(getRoleKind({ cityId: 'c' })).toBe('city');
    expect(getRoleKind({})).toBeNull();
  });
});

describe('getRoleTitle', () => {
  it('preserves native English head titles and falls back when no title is saved', () => {
    const titles = { ...roleTEn, contentLanguage: 'en' };
    expect(getRoleTitle({ cityId: 'c', isHead: true, name: 'Council Leader' }, titles)).toBe('Council Leader');
    expect(getRoleTitle({ administrativeBodyId: 'b', isHead: true, name: 'Committee Chair' }, titles)).toBe('Committee Chair');
    expect(getRoleTitle({ cityId: 'c', isHead: true, name: null }, titles)).toBe('Mayor');
  });

  it('translates head titles when an English page displays another content language', () => {
    const titles = { ...roleTEn, contentLanguage: 'el' };
    expect(getRoleTitle({ cityId: 'c', isHead: true, name: 'Δήμαρχος' }, titles)).toBe('Mayor');
  });

  it('gives a head with no stored name the title of what it heads', () => {
    expect(getRoleTitle({ cityId: 'c', isHead: true, name: null }, roleT)).toBe('Δήμαρχος');
    expect(getRoleTitle({ administrativeBodyId: 'b', isHead: true, name: null }, roleT)).toBe('Πρόεδρος');
    expect(getRoleTitle({ partyId: 'p', isHead: true, name: null }, roleT)).toBe('Επικεφαλής');
  });

  it('lets a stored name override the title of a head', () => {
    expect(getRoleTitle({ administrativeBodyId: 'b', isHead: true, name: 'Πρόεδρος Δημοτικού Συμβουλίου' }, roleT)).toBe('Πρόεδρος Δημοτικού Συμβουλίου');
  });

  it('returns the stored name of a role that is not a head, and null when it has none', () => {
    expect(getRoleTitle({ cityId: 'c', isHead: false, name: 'Αντιδήμαρχος Πολιτισμού' }, roleT)).toBe('Αντιδήμαρχος Πολιτισμού');
    expect(getRoleTitle({ administrativeBodyId: 'b', isHead: false, name: null }, roleT)).toBeNull();
  });

  it('gives the head of a region the title of a regional governor (#993)', () => {
    expect(getRoleTitle({ cityId: 'c', isHead: true, name: null }, regionT)).toBe('Περιφερειάρχης');
    expect(getRoleTitle({ cityId: 'c', isHead: true, name: null }, regionTEn)).toBe('Regional Governor');
    // The English page of Greek content translates the head title, as for a mayor.
    expect(getRoleTitle({ cityId: 'c', isHead: true, name: 'Περιφερειάρχης' }, { ...regionTEn, contentLanguage: 'el' })).toBe('Regional Governor');
    // A body and a party of a region keep the titles they have in a municipality.
    expect(getRoleTitle({ administrativeBodyId: 'b', isHead: true, name: null }, regionT)).toBe('Πρόεδρος');
    expect(getRoleTitle({ partyId: 'p', isHead: true, name: null }, regionT)).toBe('Επικεφαλής');
  });

  it('prefers the translated head title on an English page', () => {
    expect(getRoleTitle({ administrativeBodyId: 'b', isHead: true, name: 'Πρόεδρος' }, roleTEn)).toBe('President');
    expect(getRoleTitle({ cityId: 'c', isHead: false, name: 'Αντιδήμαρχος Πολιτισμού' }, roleTEn)).toBe('Αντιδήμαρχος Πολιτισμού');
  });
});

describe('lastMembershipEndOf', () => {
    const now = new Date('2026-10-22T12:00:00Z');
    const role = (administrativeBodyId: string | null, endDate: string | null) =>
        ({ administrativeBodyId, endDate: endDate ? new Date(endDate) : null });

    it('is the latest past end of a role on the body', () => {
        const people = [
            { roles: [role('youth', '2024-12-31T00:00:00Z'), role('council', '2026-01-01T00:00:00Z')] },
            { roles: [role('youth', '2025-06-30T00:00:00Z'), role('youth', null)] },
        ];
        expect(lastMembershipEndOf(people, 'youth', now)).toEqual(new Date('2025-06-30T00:00:00Z'));
    });

    it('is null when no membership of the body has ended, or an end lies ahead', () => {
        expect(lastMembershipEndOf([{ roles: [role('youth', null)] }], 'youth', now)).toBeNull();
        expect(lastMembershipEndOf([{ roles: [role('youth', '2027-01-01T00:00:00Z')] }], 'youth', now)).toBeNull();
        expect(lastMembershipEndOf([], 'youth', now)).toBeNull();
    });
});
