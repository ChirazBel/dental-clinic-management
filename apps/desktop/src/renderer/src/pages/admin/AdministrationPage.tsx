import { formatTime } from '@dcm/i18n';
import { ROLES, type Role } from '@dcm/shared';
import { UserPlus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { ClinicProfile, RoleOptionView, UserView } from '../../../../shared/ipc';
import { newPasswordReady, NewPasswordFields } from '../../components/PasswordFields';
import { RecoveryCodePanel } from '../../components/RecoveryCodePanel';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Checkbox, Field, FormAlert, Input } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useReauth } from '../../lib/reauth';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { ClinicProfileForm } from '../auth/SetupWizard';
import { AppointmentTypesSection } from './AppointmentTypesSection';
import { ClosuresSection } from './ClosuresSection';
import { OpeningHoursSection } from './OpeningHoursSection';
import { ProceduresSection } from './ProceduresSection';
import { SeasonsSection } from './SeasonsSection';

export const permissionKey = (permission: string) =>
  `permissions.${permission.replaceAll('.', '_')}`;

export function AdministrationPage() {
  const { can } = useSession();
  return (
    <div className="flex flex-col gap-6">
      {can('admin.users') && <UsersSection />}
      {can('admin.users') && <AssistantOptionsSection />}
      {can('admin.settings') && <ClinicProfileSection />}
      {can('admin.settings') && <OpeningHoursSection />}
      {can('admin.settings') && <SeasonsSection />}
      {can('admin.settings') && <ClosuresSection />}
      {can('admin.settings') && <AppointmentTypesSection />}
      {can('admin.settings') && <ProceduresSection />}
      {can('admin.recovery') && <RecoveryCodeSection />}
    </div>
  );
}

function RoleCheckboxes({ value, onChange }: { value: Role[]; onChange(roles: Role[]): void }) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{t('users.roles')}</legend>
      {ROLES.map((role) => (
        <Checkbox
          key={role}
          label={
            <>
              <span className="font-medium">{t(`roles.${role}`)}</span>
              <span className="block text-xs text-muted-foreground">
                {t(`roles.${role}Description`)}
              </span>
            </>
          }
          checked={value.includes(role)}
          onChange={(e) =>
            onChange(e.target.checked ? [...value, role] : value.filter((r) => r !== role))
          }
        />
      ))}
    </fieldset>
  );
}

const fetchUsers = () => call(window.dcm.users.list());
const fetchRoleOptions = () => call(window.dcm.roleOptions.list());

function UsersSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [loaded, reload] = useLoader(fetchUsers);
  const [creating, setCreating] = useState(false);
  const users = loaded.kind === 'ready' ? loaded.data : null;
  const error = loaded.kind === 'error' ? errorMessage(t, loaded.error) : null;

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('users.title')}</CardTitle>
          <CardDescription>{t('users.description')}</CardDescription>
        </div>
        {!creating && (
          <Button size="sm" onClick={() => setCreating(true)}>
            <UserPlus aria-hidden="true" />
            {t('users.add')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && <FormAlert>{error}</FormAlert>}
        {creating && (
          <NewUserForm
            onCancel={() => setCreating(false)}
            onCreated={() => {
              setCreating(false);
              toast.success(t('users.created'));
              reload();
            }}
          />
        )}
        {users === null && !error && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {users && (
          <ul className="divide-y rounded-lg border" data-testid="user-list">
            {users.map((user) => (
              <UserRow key={user.id} user={user} onChanged={reload} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function NewUserForm({ onCancel, onCreated }: { onCancel(): void; onCreated(): void }) {
  const { t } = useTranslation();
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [roles, setRoles] = useState<Role[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!displayName.trim() || !username.trim() || !newPasswordReady(password, confirm)) return;
    if (roles.length === 0) {
      setError(t('errors.codes.no_roles'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await call(window.dcm.users.create({ displayName, username, password, roles }));
      onCreated();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4 rounded-lg border bg-muted/40 p-4"
      onSubmit={(e) => void submit(e)}
      noValidate
      aria-label={t('users.add')}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('users.displayName')}>
          {(props) => (
            <Input
              {...props}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
            />
          )}
        </Field>
        <Field label={t('users.username')} hint={t('users.usernameHint')}>
          {(props) => (
            <Input
              {...props}
              dir="ltr"
              spellCheck={false}
              autoComplete="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          )}
        </Field>
      </div>
      <NewPasswordFields
        password={password}
        confirm={confirm}
        onPassword={setPassword}
        onConfirm={setConfirm}
        label={t('users.temporaryPassword')}
        showMismatch={submitted}
      />
      <p className="text-xs text-muted-foreground">{t('users.temporaryPasswordHint')}</p>
      <RoleCheckboxes value={roles} onChange={setRoles} />
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('users.create')}
        </Button>
      </div>
    </form>
  );
}

function UserRow({ user, onChanged }: { user: UserView; onChanged(): void }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { view } = useSession();
  const withReauth = useReauth();
  const toast = useToast();
  const [mode, setMode] = useState<'view' | 'edit' | 'reset'>('view');
  const [roles, setRoles] = useState<Role[]>(user.roles);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isSelf = view.user?.id === user.id;

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await withReauth(action);
      if (result !== undefined) {
        setMode('view');
        toast.success(t('users.updated'));
        onChanged();
      }
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (displayName.trim() !== user.displayName) {
        await call(window.dcm.users.rename(user.id, displayName));
      }
      const changed =
        roles.length !== user.roles.length || roles.some((r) => !user.roles.includes(r));
      if (changed) await call(window.dcm.users.setRoles(user.id, roles));
      return true;
    });
  };

  const saveReset = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!newPasswordReady(password, confirm)) return;
    void run(async () => {
      await call(window.dcm.users.resetPassword(user.id, password));
      setPassword('');
      setConfirm('');
      return true;
    });
  };

  return (
    <li className="flex flex-col gap-3 p-4" data-testid={`user-${user.username}`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{user.displayName}</p>
          <p className="truncate text-xs text-muted-foreground" dir="ltr">
            <span className="ltr-isolate">{user.username}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {user.roles.map((role) => (
            <Badge key={role} tone="info">
              {t(`roles.${role}`)}
            </Badge>
          ))}
          {user.status === 'disabled' && <Badge tone="danger">{t('users.disabled')}</Badge>}
          {user.mustChangePassword && <Badge tone="warning">{t('users.mustChange')}</Badge>}
          {user.lockedUntil && (
            <Badge tone="warning">
              {t('users.lockedUntil', {
                time: formatTime(new Date(user.lockedUntil), preferences.language),
              })}
            </Badge>
          )}
        </div>
        {mode === 'view' && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setMode('edit')}>
              {t('actions.edit')}
            </Button>
            {user.lockedUntil && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void run(() => call(window.dcm.users.unlock(user.id)))}
              >
                {t('users.unlock')}
              </Button>
            )}
            {!isSelf && (
              <Button size="sm" variant="outline" onClick={() => setMode('reset')}>
                {t('users.resetPassword')}
              </Button>
            )}
            {!isSelf && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    call(
                      window.dcm.users.setStatus(
                        user.id,
                        user.status === 'active' ? 'disabled' : 'active',
                      ),
                    ),
                  )
                }
              >
                {user.status === 'active' ? t('users.disable') : t('users.enable')}
              </Button>
            )}
          </div>
        )}
      </div>
      {mode === 'edit' && (
        <form className="flex flex-col gap-4" onSubmit={saveEdit}>
          <Field label={t('users.displayName')}>
            {(props) => (
              <Input
                {...props}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />
            )}
          </Field>
          <RoleCheckboxes value={roles} onChange={setRoles} />
          {isSelf && <p className="text-xs text-muted-foreground">{t('users.selfAdminNote')}</p>}
          {error && <FormAlert>{error}</FormAlert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setMode('view')}>
              {t('actions.cancel')}
            </Button>
            <Button type="submit" disabled={busy || roles.length === 0}>
              {t('actions.save')}
            </Button>
          </div>
        </form>
      )}
      {mode === 'reset' && (
        <form className="flex flex-col gap-4" onSubmit={saveReset} noValidate>
          <NewPasswordFields
            password={password}
            confirm={confirm}
            onPassword={setPassword}
            onConfirm={setConfirm}
            label={t('users.temporaryPassword')}
            showMismatch={submitted}
          />
          <p className="text-xs text-muted-foreground">{t('users.temporaryPasswordHint')}</p>
          {error && <FormAlert>{error}</FormAlert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setMode('view')}>
              {t('actions.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('users.resetPassword')}
            </Button>
          </div>
        </form>
      )}
      {mode === 'view' && error && <FormAlert>{error}</FormAlert>}
    </li>
  );
}

function AssistantOptionsSection() {
  const { t } = useTranslation();
  const withReauth = useReauth();
  const [loaded, reload] = useLoader(fetchRoleOptions);
  const [toggleError, setError] = useState<string | null>(null);
  const options = loaded.kind === 'ready' ? loaded.data : null;
  const error = toggleError ?? (loaded.kind === 'error' ? errorMessage(t, loaded.error) : null);

  const toggle = async (option: RoleOptionView, enabled: boolean) => {
    setError(null);
    try {
      await withReauth(() =>
        call(window.dcm.roleOptions.set(option.role, option.permission, enabled)),
      );
    } catch (e) {
      setError(errorMessage(t, e));
    }
    reload();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('roleOptions.title')}</CardTitle>
        <CardDescription>{t('roleOptions.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {options
          ?.filter((o) => o.role === 'assistant')
          .map((option) => (
            <Checkbox
              key={option.permission}
              label={t(permissionKey(option.permission))}
              checked={option.enabled}
              onChange={(e) => void toggle(option, e.target.checked)}
            />
          ))}
        <p className="text-xs text-muted-foreground">{t('roleOptions.never')}</p>
        {error && <FormAlert>{error}</FormAlert>}
      </CardContent>
    </Card>
  );
}

function ClinicProfileSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [profile, setProfile] = useState<ClinicProfile | null | undefined>(undefined);
  useEffect(() => {
    call(window.dcm.clinic.profile()).then(setProfile, () => setProfile(null));
  }, []);
  if (profile === undefined) return null;
  const initial = Object.fromEntries(
    Object.entries(profile ?? {}).map(([k, v]) => [k, v ?? '']),
  ) as Record<string, string>;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('admin.clinicProfile')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ClinicProfileForm
          initial={initial}
          submitLabel={t('actions.save')}
          onSubmit={async (p) => {
            setProfile(await call(window.dcm.clinic.saveProfile(p)));
            toast.success(t('admin.profileSaved'));
          }}
        />
      </CardContent>
    </Card>
  );
}

function RecoveryCodeSection() {
  const { t } = useTranslation();
  const withReauth = useReauth();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('recovery.title')}</CardTitle>
        <CardDescription>{t('recovery.adminDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {open ? (
          <RecoveryCodePanel
            rotation
            issue={() => withReauth(() => call(window.dcm.recovery.issue()))}
            onAcknowledged={() => {
              setOpen(false);
              toast.success(t('recovery.rotated'));
            }}
          />
        ) : (
          <div>
            <Button variant="outline" onClick={() => setOpen(true)}>
              {t('recovery.generateNew')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
