/** Types of appointments, with their usual duration and colour (T3.13). */
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppointmentTypeInputSchema,
  TYPE_COLOURS,
  type AppointmentTypeInput,
  type AppointmentTypeView,
} from '../../../../shared/appointment-types';
import { ColourSwatch } from '../../components/appointment-type';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Field, FormAlert, Input } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { useLoader } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { DEFAULT_DURATION, durationChoices } from '../appointments/AppointmentForm';
import { controlClass } from '../patients/PatientForm';

const fetchTypes = () => call(window.dcm.appointmentTypes.list());

export function AppointmentTypesSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [loaded, reload] = useLoader(fetchTypes);
  const [editing, setEditing] = useState<AppointmentTypeView | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const types = loaded.kind === 'ready' ? loaded.data : null;
  const edit = (type: AppointmentTypeView | 'new') => {
    setError(null);
    setEditing(type);
  };
  const saved = () => {
    toast.success(t('appointmentTypes.saved'));
    setEditing(null);
    reload();
  };
  const remove = async (type: AppointmentTypeView) => {
    setError(null);
    try {
      await call(window.dcm.appointmentTypes.remove(type.id, type.version));
      toast.success(t('appointmentTypes.removed'));
    } catch (e) {
      setError(errorMessage(t, e));
    }
    reload();
  };
  return (
    <Card data-testid="appointment-types">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('appointmentTypes.title')}</CardTitle>
          <CardDescription>{t('appointmentTypes.description')}</CardDescription>
        </div>
        {!editing && types && (
          <Button size="sm" onClick={() => edit('new')}>
            {t('appointmentTypes.add')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {editing && (
          <TypeForm
            key={editing === 'new' ? 'new' : editing.id}
            type={editing === 'new' ? null : editing}
            onCancel={() => {
              setEditing(null);
              // After a refused change, show the types as they are now.
              reload();
            }}
            onSaved={saved}
          />
        )}
        {error && <FormAlert>{error}</FormAlert>}
        {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
        {loaded.kind === 'loading' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {types?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('appointmentTypes.empty')}</p>
        )}
        {types && types.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {types.map((type) => (
              <TypeRow
                key={type.id}
                type={type}
                locked={editing !== null}
                onEdit={() => edit(type)}
                onRemove={() => remove(type)}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function TypeRow({
  type,
  locked,
  onEdit,
  onRemove,
}: {
  type: AppointmentTypeView;
  /** The form is open. */
  locked: boolean;
  onEdit(): void;
  onRemove(): Promise<void>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  return (
    <li className="flex flex-wrap items-center gap-3 p-3 text-sm">
      <ColourSwatch colour={type.colour} />
      <div className="min-w-0 flex-1 break-words">
        <bdi className="font-medium">{type.name}</bdi>
        <span className="block text-xs text-muted-foreground">
          {t('appointments.minutes', { count: type.durationMinutes })} ·{' '}
          {t(`appointmentTypes.colours.${type.colour}`)}
        </span>
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || locked}
        aria-label={t('appointmentTypes.editNamed', { name: type.name })}
        onClick={onEdit}
      >
        {t('appointmentTypes.edit')}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || locked}
        aria-label={t('appointmentTypes.removeNamed', { name: type.name })}
        onClick={() => {
          setBusy(true);
          void onRemove().finally(() => setBusy(false));
        }}
      >
        {t('appointmentTypes.remove')}
      </Button>
    </li>
  );
}

function TypeForm({
  type,
  onCancel,
  onSaved,
}: {
  /** The type being changed; null for a new one. */
  type: AppointmentTypeView | null;
  onCancel(): void;
  onSaved(): void;
}) {
  const { t } = useTranslation();
  const [values, setValues] = useState<AppointmentTypeInput>({
    name: type?.name ?? '',
    durationMinutes: type?.durationMinutes ?? DEFAULT_DURATION,
    colour: type?.colour ?? TYPE_COLOURS[0],
  });
  const [errors, setErrors] = useState<FieldErrors<keyof AppointmentTypeInput | '_form'>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (part: Partial<AppointmentTypeInput>) => setValues((v) => ({ ...v, ...part }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const checked = validateWith(AppointmentTypeInputSchema, values);
    setErrors(checked.ok ? {} : checked.errors);
    setError(null);
    if (!checked.ok) return;
    setBusy(true);
    try {
      await call(
        type
          ? window.dcm.appointmentTypes.update(type.id, type.version, checked.data)
          : window.dcm.appointmentTypes.add(checked.data),
      );
      onSaved();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border bg-muted/40 p-4"
      noValidate
      aria-label={
        type ? t('appointmentTypes.editNamed', { name: type.name }) : t('appointmentTypes.add')
      }
      onSubmit={(e) => void submit(e)}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={t('appointmentTypes.fields.name')}
          hint={t('appointmentTypes.nameHint')}
          error={fieldMessage(t, errors.name)}
        >
          {(props) => (
            <Input
              {...props}
              dir="auto"
              autoComplete="off"
              autoFocus
              value={values.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          )}
        </Field>
        <Field
          label={t('appointmentTypes.fields.duration')}
          hint={type ? t('appointmentTypes.durationHint') : undefined}
          error={fieldMessage(t, errors.durationMinutes)}
        >
          {(props) => (
            <select
              {...props}
              className={cn(controlClass, 'h-9')}
              value={values.durationMinutes}
              onChange={(e) => set({ durationMinutes: Number(e.target.value) })}
            >
              {durationChoices(values.durationMinutes).map((n) => (
                <option key={n} value={n}>
                  {t('appointments.minutes', { count: n })}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">
          {t('appointmentTypes.fields.colour')}
        </legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {TYPE_COLOURS.map((colour) => (
            <label key={colour} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="type-colour"
                className="size-4 accent-[var(--color-primary)]"
                checked={values.colour === colour}
                onChange={() => set({ colour })}
              />
              <ColourSwatch colour={colour} />
              {t(`appointmentTypes.colours.${colour}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('actions.save')}
        </Button>
      </div>
    </form>
  );
}
