/** Test-only fake of the preload bridge. Synthetic data only. */
import { ROLE_PERMISSIONS, type Role } from '@dcm/shared';
import { vi } from 'vitest';
import type {
  DataProtectionStatus,
  DcmBridge,
  IpcResult,
  SessionView,
  SystemStatus,
  UiPreferences,
  UserPreferences,
} from '../../shared/ipc';

export const STATUS: SystemStatus = {
  appVersion: '0.1.0',
  database: { ok: true, schemaVersion: '0021_form_draft', keyProtection: 'os' },
  deviceId: '01900000-0000-7000-8000-000000000001',
  sync: { configured: false, pendingOutbox: 0 },
};

export const ok = <T>(value: T): Promise<IpcResult<T>> => Promise.resolve({ ok: true, value });
export const fail = (code: string, issues?: string[]): Promise<IpcResult<never>> =>
  Promise.resolve({ ok: false, error: issues ? { code, issues } : { code } });

export function activeView(roles: Role[], preferences: Partial<UserPreferences> = {}): SessionView {
  return {
    status: 'active',
    setupStep: 'complete',
    workstation: { language: 'fr', theme: 'system' },
    user: {
      id: '01900000-0000-7000-8000-0000000000aa',
      username: 'test.user',
      displayName: 'Utilisateur Test',
      roles,
      permissions: [...new Set(roles.flatMap((r) => ROLE_PERMISSIONS[r]))],
      mustChangePassword: false,
      preferences: { language: 'fr', theme: 'system', toothNotation: 'fdi', ...preferences },
    },
  };
}

export const DATA_PROTECTION: DataProtectionStatus = {
  recovery: {
    configured: true,
    acknowledged: true,
    createdAt: '2026-12-21T09:00:00Z',
    rotatedAt: null,
  },
  backup: {
    available: true,
    state: 'critical',
    reason: 'no_destination',
    configured: false,
    lastSuccessAt: null,
    destinations: 0,
    availableDestinations: 0,
    schedule: { enabled: true, time: '13:00' },
  },
};

/** Installs a fake bridge on window.dcm; every method is a vi.fn that can be overridden. */
export function installBridge(view: SessionView): DcmBridge & { emitChanged(): void } {
  let listener: (() => void) | null = null;
  const unexpected = () => fail('forbidden');
  const bridge = {
    system: { status: vi.fn(() => ok(STATUS)) },
    preferences: {
      get: vi.fn(() => ok(view.workstation)),
      set: vi.fn((patch: Partial<UiPreferences>) => ok({ ...view.workstation, ...patch })),
    },
    session: {
      state: vi.fn(() => ok(view)),
      login: vi.fn(unexpected),
      logout: vi.fn(() => ok(null)),
      lock: vi.fn(() => ok(null)),
      unlock: vi.fn(unexpected),
      reauth: vi.fn(unexpected),
      changePassword: vi.fn(unexpected),
      setPreferences: vi.fn((patch: Partial<UserPreferences>) =>
        ok({ ...view.user!.preferences, ...patch }),
      ),
      onChanged: vi.fn((l: () => void) => {
        listener = l;
        return () => {
          listener = null;
        };
      }),
    },
    setup: {
      saveProfile: vi.fn(() => ok(null)),
      createAdministrator: vi.fn(() => ok(null)),
      complete: vi.fn(() => ok(null)),
    },
    recovery: {
      resetAdministrator: vi.fn(unexpected),
      issue: vi.fn(unexpected),
      acknowledge: vi.fn(() => ok(null)),
    },
    dataProtection: { status: vi.fn(() => ok(DATA_PROTECTION)) },
    clinic: { profile: vi.fn(() => ok(null)), saveProfile: vi.fn(unexpected) },
    plans: {
      procedures: vi.fn(() => ok([])),
      list: vi.fn(() => ok([])),
      create: vi.fn(unexpected),
      update: vi.fn(unexpected),
      setStatus: vi.fn(unexpected),
    },
    exams: {
      list: vi.fn(() => ok([])),
      record: vi.fn(unexpected),
      correct: vi.fn(unexpected),
      withdraw: vi.fn(unexpected),
    },
    treatments: {
      procedures: vi.fn(() => ok([])),
      list: vi.fn(() => ok([])),
      record: vi.fn(unexpected),
      withdraw: vi.fn(unexpected),
    },
    procedures: {
      list: vi.fn(() => ok([])),
      add: vi.fn(unexpected),
      update: vi.fn(unexpected),
      remove: vi.fn(unexpected),
    },
    appointmentTypes: {
      list: vi.fn(() => ok([])),
      add: vi.fn(unexpected),
      update: vi.fn(unexpected),
      remove: vi.fn(unexpected),
    },
    opening: {
      get: vi.fn(() => ok({ hours: null, hoursVersion: null, seasons: [], closures: [] })),
      saveHours: vi.fn(unexpected),
      seasons: vi.fn(() => ok([])),
      addSeason: vi.fn(unexpected),
      updateSeason: vi.fn(unexpected),
      removeSeason: vi.fn(unexpected),
      closures: vi.fn(() => ok([])),
      addClosures: vi.fn(unexpected),
      removeClosure: vi.fn(unexpected),
    },
    users: {
      list: vi.fn(() => ok([])),
      create: vi.fn(unexpected),
      setRoles: vi.fn(unexpected),
      setStatus: vi.fn(unexpected),
      resetPassword: vi.fn(unexpected),
      rename: vi.fn(unexpected),
      unlock: vi.fn(unexpected),
    },
    roleOptions: { list: vi.fn(() => ok([])), set: vi.fn(unexpected) },
    audit: {
      list: vi.fn(() => ok({ entries: [], nextBefore: null })),
      filters: vi.fn(() => ok({ users: [], devices: [], currentDeviceId: STATUS.deviceId })),
      verify: vi.fn(unexpected),
    },
    security: { status: vi.fn(unexpected) },
    documents: {
      list: vi.fn(() => ok([])),
      choose: vi.fn(() => ok(null)),
      add: vi.fn(unexpected),
      correct: vi.fn(unexpected),
      withdraw: vi.fn(unexpected),
      content: vi.fn(unexpected),
      recover: vi.fn(unexpected),
    },
    chart: { get: vi.fn(() => ok([])), record: vi.fn(unexpected), end: vi.fn(unexpected) },
    drafts: {
      list: vi.fn(() => ok([])),
      save: vi.fn(() => ok(null)),
      discard: vi.fn(() => ok(null)),
    },
    notes: { list: vi.fn(() => ok([])), add: vi.fn(unexpected), amend: vi.fn(unexpected) },
    medical: {
      get: vi.fn(() => ok({ allergyStatus: 'not_recorded', allergies: [], profile: null })),
      versions: vi.fn(() => ok([])),
      save: vi.fn(unexpected),
      addAllergy: vi.fn(unexpected),
      endAllergy: vi.fn(unexpected),
    },
    waiting: {
      list: vi.fn(() => ok([])),
      match: vi.fn(() => ok([])),
      add: vi.fn(unexpected),
      update: vi.fn(unexpected),
      remove: vi.fn(unexpected),
      book: vi.fn(unexpected),
    },
    reminders: {
      list: vi.fn(() => ok({ date: '2026-12-22', reminders: [] })),
      recordCall: vi.fn(unexpected),
    },
    appointments: {
      list: vi.fn(() => ok([])),
      get: vi.fn(unexpected),
      ofPatient: vi.fn(() => ok({ upcoming: [], history: [] })),
      practitioners: vi.fn(() => ok([])),
      create: vi.fn(unexpected),
      update: vi.fn(unexpected),
      setStatus: vi.fn(unexpected),
    },
    patients: {
      search: vi.fn(() => ok({ patients: [], hasMore: false })),
      get: vi.fn(unexpected),
      create: vi.fn(unexpected),
      update: vi.fn(unexpected),
      duplicates: vi.fn(() => ok([])),
      merge: vi.fn(unexpected),
      separate: vi.fn(unexpected),
    },
    app: {
      mode: vi.fn(() => ok({ mode: 'normal', restore: null })),
      restart: vi.fn(() => ok(null)),
    },
    backup: {
      destinations: vi.fn(() => ok([])),
      addDestination: vi.fn(() => ok(null)),
      removeDestination: vi.fn(() => ok(null)),
      runNow: vi.fn(() => ok([])),
      history: vi.fn(() => ok([])),
      verify: vi.fn(() => ok('verified')),
      schedule: vi.fn(() => ok({ enabled: true, time: '13:00' })),
      setSchedule: vi.fn((s: unknown) => ok(s)),
      recoverDocuments: vi.fn(unexpected),
      recoverDocumentsFromFile: vi.fn(() => ok(null)),
    },
    restore: {
      chooseFile: vi.fn(() => ok(null)),
      inspect: vi.fn(unexpected),
      start: vi.fn(unexpected),
    },
    emitChanged: () => listener?.(),
  };
  window.dcm = bridge as unknown as DcmBridge;
  return bridge as unknown as DcmBridge & { emitChanged(): void };
}
