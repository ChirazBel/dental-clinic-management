import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  AUDIT_DETAIL_FIELDS,
  AUDIT_INTERNAL_DETAIL_FIELDS,
} from '../../shared/audit-actions';
import { AuditListQuerySchema, type AuditListQuery } from '../../shared/ipc';
import type { LocalDatabase } from '../db/connection';
import { useTestDatabase } from '../test-utils';
import { DeviceContext } from './device';
import { createUser } from './accounts';
import { appendAudit, type AuditInput } from './audit';
import {
  dayRangeUtc,
  listAuditEntries,
  sanitizeAuditDetails,
  WITHHELD_ACTION,
} from './audit-review';

const DEVICE_A = '01900000-0000-7000-8000-00000000000a';
const DEVICE_B = '01900000-0000-7000-8000-00000000000b';
const USER = '01900000-0000-7000-8000-0000000000aa';

async function add(
  local: LocalDatabase,
  input: {
    action: string;
    at: string;
    deviceId?: string;
    userId?: string | null;
    entityType?: string;
    details?: AuditInput['details'];
  },
) {
  await local.db.transaction().execute((trx) =>
    appendAudit(
      trx,
      {
        deviceId: input.deviceId ?? DEVICE_A,
        hlc: `${Date.parse(input.at)}-0000-${input.deviceId ?? DEVICE_A}`,
        now: new Date(input.at),
      },
      {
        action: input.action,
        userId: input.userId ?? null,
        ...(input.entityType ? { entityType: input.entityType, entityId: USER } : {}),
        details: input.details ?? {},
      },
    ),
  );
}

const q = (input: Record<string, unknown> = {}): AuditListQuery =>
  AuditListQuerySchema.parse(input);

describe('audit review (T2.10)', () => {
  const openDb = useTestDatabase();

  describe('sanitizeAuditDetails', () => {
    it('keeps allow-listed fields whose value has the expected shape', () => {
      const raw = JSON.stringify({
        channel: 'users:set-roles',
        code: 'forbidden',
        permission: 'admin.users',
        destination_id: '01900000-0000-7000-8000-0000000000CC',
        size: 4096,
        enabled: true,
        time: '13:00',
        fields: ['display_name', 'status'],
      });
      expect(sanitizeAuditDetails(raw)).toEqual({
        details: {
          channel: 'users:set-roles',
          code: 'forbidden',
          permission: 'admin.users',
          destination_id: '01900000-0000-7000-8000-0000000000cc',
          size: 4096,
          enabled: true,
          time: '13:00',
          fields: ['display_name', 'status'],
        },
        withheld: 0,
      });
    });

    it('withholds unknown fields and values of an unexpected shape', () => {
      const raw = JSON.stringify({
        password: 'Correct-Horse-9',
        password_hash: '$argon2id$v=19$m=65536,t=3,p=1$abc$def',
        recovery_code: 'K7Q2M-9XH4T-AAAAA-BBBBB-CCCCC',
        bmk: 'ab'.repeat(32),
        hash: 'cd'.repeat(32),
        code: 'Mohamed Ben Ali', // a name where a code was expected
        reason: 'x'.repeat(65),
        size: -1,
        enabled: 'yes',
        time: '25:00',
        destination_id: 'not-an-id',
        fields: ['ok', 'Not A Field Name'],
        channel: 'javascript:alert(1)',
        n: 7,
      });
      const { details, withheld } = sanitizeAuditDetails(raw);
      expect(details).toEqual({});
      expect(withheld).toBe(14);
    });

    it('hides internal check fields without counting them, and survives malformed JSON', () => {
      expect(
        sanitizeAuditDetails(JSON.stringify({ anchors_sha256: 'ab'.repeat(32), kind: 'manual' })),
      ).toEqual({
        details: { kind: 'manual' },
        withheld: 0,
      });
      expect(sanitizeAuditDetails('{not json')).toEqual({ details: {}, withheld: 1 });
      expect(sanitizeAuditDetails('[1,2]')).toEqual({ details: {}, withheld: 1 });
      expect(sanitizeAuditDetails('null')).toEqual({ details: {}, withheld: 1 });
      expect(sanitizeAuditDetails(JSON.stringify({ __proto__: { code: 'x' } }))).toEqual({
        details: {},
        withheld: 0,
      });
    });

    it('allows no field whose name suggests a secret', () => {
      const secretish = /pass|hash|secret|key$|bmk|kek|dek|token|code$|recovery/i;
      const allowed = Object.keys(AUDIT_DETAIL_FIELDS).filter(
        (k) => secretish.test(k) && !['code', 'error_code', 'key_id'].includes(k),
      );
      expect(allowed).toEqual([]);
      expect(AUDIT_INTERNAL_DETAIL_FIELDS).toEqual(['anchors_sha256']);
    });
  });

  describe('listAuditEntries', () => {
    it('pages newest first and never returns hashes, links or raw details', async () => {
      const local = await openDb();
      for (let i = 0; i < 7; i++) {
        await add(local, {
          action: 'auth.login',
          at: `2026-12-21T08:0${i}:00.000Z`,
          details: { n: i, code: 'ok' },
        });
      }
      const first = await listAuditEntries(local.db, q({ limit: 3 }));
      expect(first.entries.map((e) => e.seq)).toEqual([7, 6, 5]);
      expect(first.nextBefore).toBe(5);
      const second = await listAuditEntries(local.db, q({ limit: 3, before: 5 }));
      expect(second.entries.map((e) => e.seq)).toEqual([4, 3, 2]);
      const last = await listAuditEntries(local.db, q({ limit: 3, before: 2 }));
      expect(last.entries.map((e) => e.seq)).toEqual([1]);
      expect(last.nextBefore).toBeNull();

      const entry = first.entries[0]!;
      expect(Object.keys(entry).sort()).toEqual(
        [
          'action',
          'details',
          'deviceId',
          'entityId',
          'entityType',
          'occurredAt',
          'seq',
          'user',
          'withheld',
        ].sort(),
      );
      expect(entry.details).toEqual({ code: 'ok' });
      expect(entry.withheld).toBe(1);
      const hashes = local.raw
        .prepare('select hash, prev_hash, hlc from audit_log')
        .all() as Record<string, string>[];
      const text = JSON.stringify([first, second, last]);
      for (const row of hashes) {
        expect(text).not.toContain(row['hash']);
        expect(text).not.toContain(row['hlc']);
      }
    });

    it('withholds an action, entity type or entity id of an unexpected shape (L4)', async () => {
      const local = await openDb();
      await add(local, {
        action: 'auth.login',
        at: '2026-12-21T08:00:00.000Z',
        entityType: 'auth_session',
      });
      // Rows of a shape the application never writes (a patient name in an id column, say).
      local.raw.exec('drop trigger audit_log_no_update;');
      local.raw
        .prepare(`update audit_log set action = ?, entity_type = ?, entity_id = ? where seq = 1`)
        .run('Patient Synthetique', 'Nom Synthetique', 'Nom Synthetique Test');
      const [entry] = (await listAuditEntries(local.db, q())).entries;
      expect(entry).toMatchObject({
        action: WITHHELD_ACTION,
        entityType: null,
        entityId: null,
        withheld: 3,
      });
      expect(JSON.stringify(entry)).not.toMatch(/Synthetique/);
      await local.close();
    });

    it('filters by group, user, system, device and entity type', async () => {
      const local = await openDb();
      const device = await DeviceContext.load(local.db);
      const USER = await local.db.transaction().execute((trx) =>
        createUser(
          { trx, device, userId: null, now: new Date('2026-12-21T07:00:00Z') },
          {
            username: 'synthetic.user',
            displayName: 'Utilisateur Synthétique',
            password: 'corail-velo-lampe-29',
            roles: ['receptionist'],
            mustChangePassword: false,
          },
        ),
      );
      const userCreation = (await listAuditEntries(local.db, q({}))).entries.length;
      await add(local, { action: 'auth.login', at: '2026-12-21T08:00:00Z', userId: USER });
      await add(local, { action: 'backup.created', at: '2026-12-21T08:01:00Z' });
      await add(local, {
        action: 'clinic_profile.update',
        at: '2026-12-21T08:02:00Z',
        userId: USER,
        entityType: 'clinic_profile',
        details: { fields: ['city'] },
      });
      await add(local, {
        action: 'audit.verified',
        at: '2026-12-21T08:03:00Z',
        deviceId: DEVICE_B,
      });
      await add(local, { action: 'something.unknown', at: '2026-12-21T08:04:00Z' });
      const actions = async (input: Record<string, unknown>) =>
        (await listAuditEntries(local.db, q(input))).entries.map((e) => e.action);
      expect(await actions({ group: 'auth' })).toEqual(['auth.login']);
      expect(await actions({ group: 'backup' })).toEqual(['backup.created']);
      expect(await actions({ group: 'audit' })).toEqual(['audit.verified']);
      expect((await actions({ group: 'data' }))[0]).toBe('clinic_profile.update');
      expect(await actions({ group: 'data' })).not.toContain('something.unknown');
      expect(await actions({ userId: USER })).toEqual(['clinic_profile.update', 'auth.login']);
      expect((await actions({ userId: 'system' })).slice(0, 3)).toEqual([
        'something.unknown',
        'audit.verified',
        'backup.created',
      ]);
      expect(await actions({ userId: 'system' })).toHaveLength(3 + userCreation);
      expect(await actions({ deviceId: DEVICE_B })).toEqual(['audit.verified']);
      expect(await actions({ entityType: 'clinic_profile' })).toEqual(['clinic_profile.update']);
      const withUser = (await listAuditEntries(local.db, q({ userId: USER }))).entries[0]!;
      expect(withUser.user).toEqual({
        id: USER,
        username: 'synthetic.user',
        displayName: 'Utilisateur Synthétique',
      });
      expect(withUser.details).toEqual({ fields: ['city'] });
    });

    it('filters by calendar days in Africa/Tunis (UTC+1), inclusive', async () => {
      const local = await openDb();
      // 22:59Z on the 20th is 23:59 in Tunis (the 20th); 23:00Z is already the 21st there.
      await add(local, { action: 'auth.login', at: '2026-12-20T22:59:00Z' });
      await add(local, { action: 'auth.logout', at: '2026-12-20T23:00:00Z' });
      await add(local, { action: 'auth.locked', at: '2026-12-21T22:59:59Z' });
      await add(local, { action: 'auth.unlocked', at: '2026-12-21T23:00:00Z' });
      const day = await listAuditEntries(local.db, q({ from: '2026-12-21', to: '2026-12-21' }));
      expect(day.entries.map((e) => e.action)).toEqual(['auth.locked', 'auth.logout']);
      expect(dayRangeUtc('2026-12-21', '2026-12-21')).toEqual({
        start: '2026-12-20T23:00:00.000Z',
        end: '2026-12-21T23:00:00.000Z',
      });
      // Summer (Tunisia has no daylight saving time: still UTC+1).
      expect(dayRangeUtc('2026-07-01', undefined).start).toBe('2026-06-30T23:00:00.000Z');
      expect(dayRangeUtc('2026-12-31', '2026-12-31').end).toBe('2026-12-31T23:00:00.000Z');
    });
  });

  describe('query validation', () => {
    it.each([
      [{ limit: 0 }],
      [{ limit: 101 }],
      [{ before: -1 }],
      [{ from: '2026-13-01' }],
      [{ from: '2026-12-22', to: '2026-12-21' }],
      [{ userId: 'admin' }],
      [{ group: 'users' }],
      [{ entityType: 'Patient; drop table' }],
      [{ extra: true }],
    ])('refuses %j', (input) => {
      expect(AuditListQuerySchema.safeParse(input).success).toBe(false);
    });
  });

  it('labels every action the application writes (catalogue coverage)', () => {
    const root = join(__dirname, '..');
    const written = new Set<string>();
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== 'test-fixtures') walk(path);
        } else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) {
          const text = readFileSync(path, 'utf8');
          for (const m of text.matchAll(/action:\s*'([a-z_]+\.[a-z_]+)'/g)) written.add(m[1]!);
          for (const m of text.matchAll(/'(backup\.[a-z_]+)'\s*:\s*'(backup\.[a-z_]+)'/g)) {
            written.add(m[1]!);
            written.add(m[2]!);
          }
          for (const m of text.matchAll(/\?\s*'([a-z]+\.[a-z_]+)'\s*:\s*'([a-z]+\.[a-z_]+)'/g)) {
            written.add(m[1]!);
            written.add(m[2]!);
          }
        }
      }
    };
    walk(root);
    expect(written.size).toBeGreaterThan(20);
    const missing = [...written].filter((a) => !(AUDIT_ACTIONS as readonly string[]).includes(a));
    expect(missing).toEqual([]);
  });
});
