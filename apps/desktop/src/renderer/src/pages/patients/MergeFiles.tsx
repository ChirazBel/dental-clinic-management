/**
 * Two files of the same patient (T3.10): comparing and merging them, and the merged files shown on
 * the file that is kept, from which they can be separated again.
 */
import { formatDate } from '@dcm/i18n';
import { TriangleAlert } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { MergedFile, PatientFields, PatientView } from '../../../../shared/patients';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { FormAlert } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { formatCalendarDate, patientNames } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { PatientPicker } from '../appointments/PatientPicker';
import { DETAILS, useDetail } from './fields';

export function MergePage({
  patient,
  onMerged,
}: {
  patient: PatientView;
  onMerged(kept: PatientView): void;
}) {
  const { t } = useTranslation();
  const [other, setOther] = useState<PatientView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const choose = async (id: string) => {
    if (id === patient.id) return setError(t('patients.merge.sameFile'));
    try {
      setOther(await call(window.dcm.patients.get(id)));
      setError(null);
    } catch (e) {
      setError(errorMessage(t, e));
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('patients.merge.title')}</CardTitle>
        <CardDescription>
          {t(other ? 'patients.merge.compareHint' : 'patients.merge.chooseHint')}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {error && <FormAlert>{error}</FormAlert>}
        {other ? (
          <Comparison files={[patient, other]} onBack={() => setOther(null)} onMerged={onMerged} />
        ) : (
          <>
            <Suggestions patient={patient} onChoose={(id) => void choose(id)} />
            <PatientPicker
              patient={null}
              fixed={false}
              error={null}
              onChange={(p) => p && void choose(p.id)}
            />
            <div className="flex justify-end">
              <Button variant="outline" asChild>
                <Link to={`/patients/${patient.id}`} replace>
                  {t('actions.cancel')}
                </Link>
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Suggestions({ patient, onChoose }: { patient: PatientView; onChoose(id: string): void }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const language = preferences.language;
  const [found] = useLoader(
    useCallback(() => call(window.dcm.patients.duplicates(patient.id)), [patient.id]),
  );
  if (found.kind === 'error') return <FormAlert>{errorMessage(t, found.error)}</FormAlert>;
  if (found.kind === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('status.loading')}
      </p>
    );
  }
  if (found.data.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('patients.merge.noSuggestion')}</p>;
  }
  return (
    <section aria-label={t('patients.merge.suggestions')} className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t('patients.merge.suggestions')}</h3>
      <ul className="divide-y rounded-lg border">
        {found.data.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                <bdi>{patientNames(d, language).primary}</bdi>{' '}
                <span className="ltr-isolate text-muted-foreground">{d.fileNumber}</span>
              </p>
              <p className="text-xs text-muted-foreground">
                {d.birthDate && `${formatCalendarDate(d.birthDate, language)} · `}
                {d.reasons.map((r) => t(`patients.duplicates.reasons.${r}`)).join(' · ')}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              aria-label={t('patients.merge.compareNamed', { number: d.fileNumber })}
              onClick={() => onChoose(d.id)}
            >
              {t('patients.merge.compare')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Details that rarely differ between two files of one person. */
const IDENTITY = ['sex', 'birthDate', 'nationalId'] as const;
const differ = (a: PatientFields, b: PatientFields, detail: (typeof DETAILS)[number]) =>
  Boolean(a[detail] && b[detail] && a[detail] !== b[detail]);

function Comparison({
  files,
  onBack,
  onMerged,
}: {
  files: [PatientView, PatientView];
  onBack(): void;
  onMerged(kept: PatientView): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const toast = useToast();
  const detail = useDetail();
  const [first, second] = files;
  // A file that already has merged files cannot itself be merged into another.
  const [keptId, setKeptId] = useState(
    second.mergedFiles.length > first.mergedFiles.length ? second.id : first.id,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kept, duplicate] = keptId === first.id ? [first, second] : [second, first];

  const merge = async () => {
    setBusy(true);
    try {
      const version = (p: PatientView) => ({ id: p.id, version: p.version });
      const merged = await call(
        window.dcm.patients.merge({ kept: version(kept), duplicate: version(duplicate) }),
      );
      toast.success(t('patients.merge.done', { number: kept.fileNumber }));
      onMerged(merged);
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  const rows = DETAILS.filter((d) => d !== 'fileNumber' && (first[d] || second[d]));
  return (
    <>
      {IDENTITY.some((d) => differ(first, second, d)) && (
        <p
          role="alert"
          className="flex items-start gap-3 rounded-lg border border-warning bg-warning/10 p-3 text-sm font-medium"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t('patients.merge.maybeDifferent')}
        </p>
      )}
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm" data-testid="comparison">
          <thead className="bg-muted/50">
            <tr>
              <td className="px-4 py-2" />
              {files.map((p) => {
                const names = patientNames(p, preferences.language);
                return (
                  <th key={p.id} scope="col" className="px-4 py-2 text-start align-top font-medium">
                    <bdi className="block">{names.primary}</bdi>
                    {names.secondary && (
                      <bdi className="block text-xs font-normal">{names.secondary}</bdi>
                    )}
                    <span className="ltr-isolate font-normal text-muted-foreground">
                      {p.fileNumber}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y">
            <tr>
              <th scope="row" className="px-4 py-2 text-start font-medium">
                {t('patients.merge.keep')}
              </th>
              {files.map((p) => (
                <td key={p.id} className="px-4 py-2">
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="kept"
                      className="size-4 accent-[var(--color-primary)]"
                      checked={p.id === keptId}
                      onChange={() => setKeptId(p.id)}
                    />
                    {t('patients.merge.keepNumber', { number: p.fileNumber })}
                  </label>
                </td>
              ))}
            </tr>
            {rows.map((row) => (
              <tr key={row} className={differ(first, second, row) ? 'bg-warning/10' : undefined}>
                <th scope="row" className="px-4 py-2 text-start font-normal text-muted-foreground">
                  {t(`patients.fields.${row}`)}{' '}
                  {differ(first, second, row) && (
                    <span className="block text-xs font-medium text-foreground">
                      {t('patients.merge.different')}
                    </span>
                  )}
                </th>
                {files.map((p) => (
                  <td key={p.id} className="px-4 py-2 break-words">
                    {detail(p, row) ?? (
                      <span className="text-muted-foreground">{t('patients.notRecorded')}</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex list-disc flex-col gap-1 ps-5 text-sm">
        {(['together', 'details', 'medical', 'undo'] as const).map((effect) => (
          <li key={effect}>
            {t(`patients.merge.effects.${effect}`, {
              kept: kept.fileNumber,
              duplicate: duplicate.fileNumber,
            })}
          </li>
        ))}
      </ul>
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={onBack}>
          {t('patients.merge.chooseOther')}
        </Button>
        <Button disabled={busy} onClick={() => void merge()}>
          {t('patients.merge.confirm', { kept: kept.fileNumber, duplicate: duplicate.fileNumber })}
        </Button>
      </div>
    </>
  );
}

/** What the merged files say that the kept one does not, so that nothing is lost from view. */
export function MergedFilesCard({
  patient,
  onSeparated,
}: {
  patient: PatientView;
  onSeparated(): void;
}) {
  const { t } = useTranslation();
  if (patient.mergedFiles.length === 0) return null;
  return (
    <Card data-testid="merged-files">
      <CardHeader>
        <CardTitle>{t('patients.merge.files')}</CardTitle>
        <CardDescription>{t('patients.merge.filesHint')}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-lg border">
          {patient.mergedFiles.map((file) => (
            <MergedFileItem key={file.id} kept={patient} file={file} onSeparated={onSeparated} />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function MergedFileItem({
  kept,
  file,
  onSeparated,
}: {
  kept: PatientView;
  file: MergedFile;
  onSeparated(): void;
}) {
  const { t } = useTranslation();
  const { can } = useSession();
  const { preferences } = usePreferences();
  const toast = useToast();
  const detail = useDetail();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = patientNames(file, preferences.language);
  const rows = DETAILS.filter((d) => d !== 'fileNumber' && file[d] && file[d] !== kept[d]);

  const separate = async () => {
    setBusy(true);
    try {
      await call(window.dcm.patients.separate(file.id, file.version));
      toast.success(t('patients.merge.separated', { number: file.fileNumber }));
      onSeparated();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-3 p-3 text-sm">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            <bdi>{names.primary}</bdi>
            {names.secondary && (
              <>
                {' · '}
                <bdi>{names.secondary}</bdi>
              </>
            )}{' '}
            <span className="ltr-isolate text-muted-foreground">{file.fileNumber}</span>
          </p>
          <p className="text-xs text-muted-foreground">
            {t('patients.merge.mergedOn', {
              date: formatDate(new Date(file.mergedAt), preferences.language, 'medium'),
            })}
            {file.mergedBy && (
              <>
                {' · '}
                <bdi>{file.mergedBy}</bdi>
              </>
            )}
          </p>
        </div>
        {can('patient.merge') && !asking && (
          <Button
            size="sm"
            variant="outline"
            aria-label={t('patients.merge.separateNamed', { number: file.fileNumber })}
            onClick={() => setAsking(true)}
          >
            {t('patients.merge.separate')}
          </Button>
        )}
      </div>
      {rows.length > 0 && (
        <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
          {rows.map((row) => (
            <div key={row} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t(`patients.fields.${row}`)}</dt>
              <dd className="break-words">{detail(file, row)}</dd>
            </div>
          ))}
        </dl>
      )}
      {error && <FormAlert>{error}</FormAlert>}
      {asking && (
        <div
          role="group"
          aria-label={t('patients.merge.separate')}
          className="flex flex-wrap items-center gap-2"
        >
          <p className="w-full">
            {t('patients.merge.separateQuestion', { kept: kept.fileNumber, file: file.fileNumber })}
          </p>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void separate()}>
            {t('patients.merge.separateConfirm')}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
            {t('actions.cancel')}
          </Button>
        </div>
      )}
    </li>
  );
}
