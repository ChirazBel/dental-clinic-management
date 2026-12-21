import { LANGUAGES, SUPPORTED_LANGUAGES } from '@dcm/i18n';
import { CheckCircle2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { ClinicProfileInput } from '../../../../shared/ipc';
import { newPasswordReady, NewPasswordFields } from '../../components/PasswordFields';
import { RecoveryCodePanel } from '../../components/RecoveryCodePanel';
import { Button } from '../../components/ui/button';
import { Checkbox, Field, FormAlert, Input } from '../../components/ui/input';
import { SegmentedControl } from '../../components/ui/segmented-control';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { AuthLayout } from './AuthLayout';

const TOTAL_STEPS = 5;

type Step = 'welcome' | 'profile' | 'administrator' | 'recovery' | 'done';

const STEP_NUMBER: Record<Step, number> = {
  welcome: 1,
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
          <WelcomeStep onNext={() => setStep('profile')} />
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
            <p className="text-sm text-muted-foreground">{t('setup.doneBackupNote')}</p>
            <Button onClick={() => void refresh()}>{t('setup.openDashboard')}</Button>
          </div>
        </AuthLayout>
      );
  }
}

function WelcomeStep({ onNext }: { onNext(): void }) {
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
      <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">
        {t('setup.restoreLater')}
      </p>
      <Button onClick={onNext}>{t('setup.startNew')}</Button>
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
  const [busy, setBusy] = useState(false);
  const hasName = form.nameFr.trim() !== '' || form.nameAr.trim() !== '';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!hasName) {
      setError(t('setup.nameRequired'));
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
          <Field key={key} label={t(label)}>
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
