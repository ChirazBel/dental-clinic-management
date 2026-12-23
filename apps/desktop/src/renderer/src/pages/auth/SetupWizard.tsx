import { LANGUAGES, SUPPORTED_LANGUAGES } from '@dcm/i18n';
import { ArchiveRestore, CheckCircle2, FolderPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ClinicProfileSchema,
  type BackupRunResultView,
  type ClinicProfileInput,
} from '../../../../shared/ipc';
import { newPasswordReady, NewPasswordFields } from '../../components/PasswordFields';
import { RecoveryCodePanel } from '../../components/RecoveryCodePanel';
import { RestoreWizard } from '../../components/RestoreWizard';
import { Button } from '../../components/ui/button';
import { Checkbox, Field, FormAlert, Input } from '../../components/ui/input';
import { SegmentedControl } from '../../components/ui/segmented-control';
import { call } from '../../lib/bridge';
import { codeMessage, errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { AuthLayout } from './AuthLayout';

const TOTAL_STEPS = 5;

type Step = 'welcome' | 'restore' | 'profile' | 'administrator' | 'recovery' | 'done';

const STEP_NUMBER: Record<Step, number> = {
  welcome: 1,
  restore: 1,
  profile: 2,
  administrator: 3,
  recovery: 4,
  done: 5,
};

function initialStep(serverStep: string, loggedIn: boolean): Step {
  if (loggedIn) return 'recovery';
  return serverStep === 'administrator' ? 'administrator' : 'welcome';
}

/**
 * First-run setup (docs/PHASE2_PLAN.md §7): language → clinic profile → first administrator
 * → recovery code. The anonymous steps are refused by the main process as soon as an account
 * exists; the recovery step runs as the new administrator.
 */
export function SetupWizard() {
  const { t } = useTranslation();
  const { view, refresh } = useSession();
  const [step, setStep] = useState<Step>(() =>
    initialStep(view.setupStep, view.status === 'active'),
  );
  const stepLabel = t('setup.stepOf', { n: STEP_NUMBER[step], total: TOTAL_STEPS });

  switch (step) {
    case 'welcome':
      return (
        <AuthLayout title={t('setup.welcomeTitle')} step={stepLabel} showLanguage={false}>
          <WelcomeStep onNext={() => setStep('profile')} onRestore={() => setStep('restore')} />
        </AuthLayout>
      );
    case 'restore':
      // Anonymous restore before any account exists: the recovery code is the authorization
      // (checked in the main process, which refuses this once setup has progressed).
      return (
        <AuthLayout
          title={t('setup.restoreTitle')}
          description={t('setup.restoreDescription')}
          wide
        >
          <RestoreWizard context="setup" onCancel={() => setStep('welcome')} />
        </AuthLayout>
      );
    case 'profile':
      return (
        <AuthLayout
          title={t('setup.profileTitle')}
          description={t('setup.profileDescription')}
          step={stepLabel}
          wide
        >
          <ProfileStep onBack={() => setStep('welcome')} onNext={() => setStep('administrator')} />
        </AuthLayout>
      );
    case 'administrator':
      return (
        <AuthLayout
          title={t('setup.adminTitle')}
          description={t('setup.adminDescription')}
          step={stepLabel}
        >
          <AdministratorStep
            onBack={() => setStep('profile')}
            onCreated={async () => {
              setStep('recovery');
              await refresh();
            }}
          />
        </AuthLayout>
      );
    case 'recovery':
      return (
        <AuthLayout title={t('recovery.title')} step={stepLabel} wide>
          <RecoveryCodePanel
            issue={() => call(window.dcm.recovery.issue())}
            onAcknowledged={async () => {
              await call(window.dcm.setup.complete());
              setStep('done');
            }}
          />
        </AuthLayout>
      );
    case 'done':
      return (
        <AuthLayout title={t('setup.doneTitle')} step={stepLabel}>
          <div className="flex flex-col gap-4">
            <p className="flex items-start gap-2 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              {t('setup.doneBody')}
            </p>
            <BackupFolderChoice />
            <Button onClick={() => void refresh()}>{t('setup.openDashboard')}</Button>
          </div>
        </AuthLayout>
      );
  }
}

/**
 * Done step (T2.26): choose the first backup folder and make the first verified backup right
 * away. Optional here (the dashboard keeps flagging it), but offered before the clinic is used.
 */
function BackupFolderChoice() {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<string | null>(null);
  const [result, setResult] = useState<BackupRunResultView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choose = async () => {
    setBusy(true);
    setError(null);
    try {
      const destination = await call(window.dcm.backup.addDestination(null));
      if (!destination) return;
      setChosen(destination.label);
      const results = await call(window.dcm.backup.runNow());
      setResult(results.find((r) => r.destinationId === destination.id) ?? null);
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-muted p-3">
      <p className="text-sm">{t('setup.doneBackupNote')}</p>
      {chosen ? (
        <p
          className="flex items-start gap-2 text-sm text-success"
          data-testid="setup-backup-folder"
        >
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t('setup.backupFolderChosen', { label: chosen })}
        </p>
      ) : (
        <Button
          variant="outline"
          className="self-start"
          disabled={busy}
          onClick={() => void choose()}
          data-testid="setup-choose-backup-folder"
        >
          <FolderPlus aria-hidden="true" />
          {t('setup.chooseBackupFolder')}
        </Button>
      )}
      {busy && chosen && <p className="text-sm text-muted-foreground">{t('backups.running')}</p>}
      {chosen && result && (
        <p
          data-testid="setup-backup-result"
          data-status={result.status}
          className={
            result.status === 'verified' ? 'text-sm text-success' : 'text-sm text-destructive'
          }
        >
          {result.status === 'verified'
            ? t('backups.runSucceeded', { label: chosen })
            : t('backups.runFailed', { label: chosen, reason: codeMessage(t, result.errorCode) })}
        </p>
      )}
      {error && <FormAlert>{error}</FormAlert>}
    </div>
  );
}

function WelcomeStep({ onNext, onRestore }: { onNext(): void; onRestore(): void }) {
  const { t } = useTranslation();
  const { preferences, setLanguage } = usePreferences();
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm">{t('setup.welcomeBody')}</p>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">{t('settings.language')}</p>
        <SegmentedControl
          label={t('settings.language')}
          value={preferences.language}
          onChange={(language) => void setLanguage(language)}
          options={SUPPORTED_LANGUAGES.map((lang) => ({
            value: lang,
            lang,
            label: LANGUAGES[lang].nativeName,
          }))}
        />
      </div>
      <Button onClick={onNext} data-testid="setup-start-new">
        {t('setup.startNew')}
      </Button>
      <div className="flex flex-col gap-2 rounded-lg bg-muted p-3">
        <p className="text-xs text-muted-foreground">{t('setup.restoreExisting')}</p>
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={onRestore}
          data-testid="setup-restore"
        >
          <ArchiveRestore aria-hidden="true" />
          {t('setup.restoreButton')}
        </Button>
      </div>
    </div>
  );
}

const PROFILE_FIELDS = [
  ['nameFr', 'setup.fields.nameFr', 'ltr'],
  ['nameAr', 'setup.fields.nameAr', 'rtl'],
  ['addressFr', 'setup.fields.addressFr', 'ltr'],
  ['addressAr', 'setup.fields.addressAr', 'rtl'],
  ['city', 'setup.fields.city', 'auto'],
  ['phone', 'setup.fields.phone', 'ltr'],
  ['email', 'setup.fields.email', 'ltr'],
  ['taxId', 'setup.fields.taxId', 'ltr'],
  ['cnamConventionNumber', 'setup.fields.cnam', 'ltr'],
] as const;

type ProfileForm = Record<(typeof PROFILE_FIELDS)[number][0], string>;

export function ClinicProfileForm({
  initial,
  submitLabel,
  onSubmit,
  onBack,
}: {
  initial?: Partial<ProfileForm>;
  submitLabel: string;
  onSubmit(profile: ClinicProfileInput): Promise<void>;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState<ProfileForm>(() => ({
    nameFr: '',
    nameAr: '',
    addressFr: '',
    addressAr: '',
    city: '',
    phone: '',
    email: '',
    taxId: '',
    cnamConventionNumber: '',
    ...initial,
  }));
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<keyof ProfileForm | '_form'>>({});
  const [busy, setBusy] = useState(false);
  const hasName = form.nameFr.trim() !== '' || form.nameAr.trim() !== '';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // A name in either language: concerns two fields, so it is a form-level message.
    if (!hasName) {
      setFieldErrors({});
      setError(t('setup.nameRequired'));
      return;
    }
    // The schema the main process applies, with translated messages per field.
    const checked = validateWith(ClinicProfileSchema, form, { phone: 'validation.phone' });
    setFieldErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) {
      setError(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(form);
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        {PROFILE_FIELDS.map(([key, label, dir]) => (
          <Field key={key} label={t(label)} error={fieldMessage(t, fieldErrors[key])}>
            {(props) => (
              <Input
                {...props}
                dir={dir}
                type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'}
                value={form[key]}
                onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
              />
            )}
          </Field>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t('setup.profileHint')}</p>
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-between gap-2">
        {onBack ? (
          <Button type="button" variant="outline" onClick={onBack}>
            {t('actions.back')}
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" disabled={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function ProfileStep({ onBack, onNext }: { onBack(): void; onNext(): void }) {
  const { t } = useTranslation();
  return (
    <ClinicProfileForm
      submitLabel={t('actions.continue')}
      onBack={onBack}
      onSubmit={async (profile) => {
        await call(window.dcm.setup.saveProfile(profile));
        onNext();
      }}
    />
  );
}

function AdministratorStep({ onBack, onCreated }: { onBack(): void; onCreated(): Promise<void> }) {
  const { t } = useTranslation();
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [alsoDentist, setAlsoDentist] = useState(true);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!displayName.trim() || !username.trim() || !newPasswordReady(password, confirm)) return;
    setBusy(true);
    setError(null);
    try {
      await call(
        window.dcm.setup.createAdministrator({ displayName, username, password, alsoDentist }),
      );
      await onCreated();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
      <Field label={t('users.displayName')}>
        {(props) => (
          <Input
            {...props}
            autoComplete="name"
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
            autoComplete="username"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        )}
      </Field>
      <NewPasswordFields
        password={password}
        confirm={confirm}
        onPassword={setPassword}
        onConfirm={setConfirm}
        label={t('password.label')}
        showMismatch={submitted}
      />
      <Checkbox
        label={t('setup.alsoDentist')}
        checked={alsoDentist}
        onChange={(e) => setAlsoDentist(e.target.checked)}
      />
      <p className="text-xs text-muted-foreground">{t('setup.adminRolesNote')}</p>
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-between gap-2">
        <Button type="button" variant="outline" onClick={onBack} disabled={busy}>
          {t('actions.back')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('setup.createAdmin')}
        </Button>
      </div>
    </form>
  );
}
