import { CalendarPlus, Hourglass, Merge, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router';
import type { PatientSummary, PatientView } from '../../../../shared/patients';
import { TestDataNotice } from '../../components/TestDataNotice';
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
import { patientNames } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { ChartCard, ChartPage } from './Chart';
import { DocumentsCard, DocumentViewer } from './Documents';
import { ExamsCard } from './Exams';
import { BirthDate, DETAILS, useDetail } from './fields';
import {
  AllergyBanner,
  MedicalProfileForm,
  MedicalRecord,
  useMedicalRecord,
} from './MedicalRecord';
import { MergedFilesCard, MergePage } from './MergeFiles';
import { NotesCard } from './Notes';
import { PatientForm } from './PatientForm';
import { PlansCard, PlansPage } from './Plans';
import { TreatmentsCard } from './Treatments';
import { VisitsCard } from './Visits';

/** Patient register: list and search, registration, administrative file, editing. */
export function PatientsPage() {
  const { can } = useSession();
  // Kept here so the search is still there when coming back from a file. Never put in the URL.
  const [search, setSearch] = useState('');
  const write = can('patient.admin.write');
  const clinical = can('clinical.history.read') && can('clinical.history.write');
  return (
    <div className="flex flex-col gap-4">
      <TestDataNotice />
      <Routes>
        <Route index element={<PatientList search={search} onSearch={setSearch} />} />
        <Route path="new" element={write ? <NewPatient /> : <Navigate to="/patients" replace />} />
        <Route path=":id" element={<PatientFile />} />
        <Route
          path=":id/edit"
          element={write ? <PatientFile view="edit" /> : <Navigate to="/patients" replace />}
        />
        <Route
          path=":id/merge"
          element={
            can('patient.merge') ? (
              <PatientFile view="merge" />
            ) : (
              <Navigate to="/patients" replace />
            )
          }
        />
        <Route
          path=":id/medical"
          element={clinical ? <PatientFile view="medical" /> : <Navigate to="/patients" replace />}
        />
        <Route
          path=":id/chart"
          element={
            can('clinical.chart.read') ? (
              <PatientFile view="chart" />
            ) : (
              <Navigate to="/patients" replace />
            )
          }
        />
        <Route
          path=":id/plans"
          element={
            can('clinical.plan.read') ? (
              <PatientFile view="plans" />
            ) : (
              <Navigate to="/patients" replace />
            )
          }
        />
        <Route
          path=":id/documents/:documentId"
          element={
            can('clinical.documents.read') ? (
              <PatientFile view="document" />
            ) : (
              <Navigate to="/patients" replace />
            )
          }
        />
        <Route path="*" element={<Navigate to="/patients" replace />} />
      </Routes>
    </div>
  );
}

const SEARCH_DELAY_MS = 150;

function PatientList({ search, onSearch }: { search: string; onSearch(text: string): void }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const [patients, setPatients] = useState<PatientSummary[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Only the answer to the latest request is shown: answers may arrive out of order. */
  const latest = useRef(0);

  const load = useCallback(
    async (text: string, previous: PatientSummary[]) => {
      const request = ++latest.current;
      try {
        const result = await call(window.dcm.patients.search({ text, offset: previous.length }));
        if (request !== latest.current) return;
        setPatients([...previous, ...result.patients]);
        setHasMore(result.hasMore);
        setError(null);
      } catch (e) {
        if (request !== latest.current) return;
        setPatients([]);
        setHasMore(false);
        setError(errorMessage(t, e));
      }
    },
    [t],
  );

  useEffect(() => {
    const timer = setTimeout(() => void load(search, []), SEARCH_DELAY_MS);
    const requests = latest;
    return () => {
      clearTimeout(timer);
      requests.current++;
    };
  }, [search, load]);

  const searching = search.trim() !== '';
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('patients.title')}</CardTitle>
          <CardDescription>{t('patients.description')}</CardDescription>
        </div>
        {can('patient.admin.write') && (
          <Button size="sm" asChild>
            <Link to="/patients/new">
              <UserPlus aria-hidden="true" />
              {t('patients.new')}
            </Link>
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Field label={t('patients.search')} hint={t('patients.searchHint')}>
          {(props) => (
            <Input
              {...props}
              type="search"
              dir="auto"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              maxLength={100}
              value={search}
              onChange={(e) => onSearch(e.target.value)}
            />
          )}
        </Field>
        {error && <FormAlert>{error}</FormAlert>}
        <p role="status" className="text-sm text-muted-foreground">
          {patients === null
            ? t('status.loading')
            : patients.length === 0
              ? !error && t(searching ? 'patients.noMatch' : 'patients.empty')
              : t(searching ? 'patients.matches' : 'patients.recent')}
        </p>
        {patients && patients.length > 0 && <PatientTable patients={patients} />}
        {patients && hasMore && (
          <Button variant="outline" onClick={() => void load(search, patients)}>
            {t('patients.more')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function PatientTable({ patients }: { patients: PatientSummary[] }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const language = preferences.language;
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm" data-testid="patient-list">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            {['name', 'fileNumber', 'birthDate', 'phonePrimary'].map((column) => (
              <th key={column} scope="col" className="px-4 py-2 text-start font-medium">
                {t(`patients.fields.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {patients.map((p) => {
            const names = patientNames(p, language);
            return (
              <tr key={p.id} className="hover:bg-accent/50">
                <th scope="row" className="px-4 py-2 text-start font-medium">
                  <Link
                    to={`/patients/${p.id}`}
                    className="rounded text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    <bdi>{names.primary}</bdi>
                  </Link>
                  {names.secondary && (
                    <span className="block text-xs font-normal text-muted-foreground">
                      <bdi>{names.secondary}</bdi>
                    </span>
                  )}
                </th>
                <td className="px-4 py-2">
                  <span className="ltr-isolate">{p.fileNumber}</span>
                </td>
                <td className="px-4 py-2">{p.birthDate && <BirthDate date={p.birthDate} />}</td>
                <td className="px-4 py-2">
                  <span className="ltr-isolate">{p.phonePrimary}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function NewPatient() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('patients.new')}</CardTitle>
      </CardHeader>
      <CardContent>
        <PatientForm
          patient={null}
          onCancel={() => void navigate('/patients')}
          onSaved={(patient) => {
            toast.success(t('patients.created', { number: patient.fileNumber }));
            void navigate(`/patients/${patient.id}`, { replace: true });
          }}
        />
      </CardContent>
    </Card>
  );
}

type FileView = 'file' | 'edit' | 'merge' | 'medical' | 'chart' | 'plans' | 'document';

function PatientFile({ view = 'file' }: { view?: FileView }) {
  const { id } = useParams();
  // Keyed: opening another file never shows data of the previous one.
  return <LoadedPatient key={id} id={id ?? ''} view={view} />;
}

function LoadedPatient({ id, view }: { id: string; view: FileView }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const fetchPatient = useCallback(() => call(window.dcm.patients.get(id)), [id]);
  const [loaded, reload] = useLoader(fetchPatient);

  if (loaded.kind === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('status.loading')}
      </p>
    );
  }
  if (loaded.kind === 'error') {
    return (
      <div className="flex flex-col items-start gap-4">
        <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>
        <Button variant="outline" asChild>
          <Link to="/patients">{t('patients.backToList')}</Link>
        </Button>
      </div>
    );
  }
  const patient = loaded.data;
  if (view === 'merge') {
    return (
      <MergePage
        patient={patient}
        onMerged={(kept) => {
          reload();
          void navigate(`/patients/${kept.id}`, { replace: true });
        }}
      />
    );
  }
  if (can('clinical.history.read')) {
    return <ClinicalPatientFile patient={patient} view={view} onChanged={reload} />;
  }
  return view === 'edit' ? (
    <EditPatient patient={patient} onLeave={reload} />
  ) : (
    <>
      <PatientDetails patient={patient} />
      <MergedFilesCard patient={patient} onSeparated={reload} />
      {can('appointment.read') && <VisitsCard patientId={patient.id} />}
    </>
  );
}

/** The file for clinical roles: the allergy banner stays above every view of it. */
function ClinicalPatientFile({
  patient,
  view,
  onChanged,
}: {
  patient: PatientView;
  view: FileView;
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { can } = useSession();
  const { documentId } = useParams();
  const { preferences } = usePreferences();
  const [record, reloadRecord] = useMedicalRecord(patient.id);
  // The router keeps this component between the views of a file: without reloading, the banner
  // would go on showing the answers from before the questionnaire was opened.
  const back = () => {
    reloadRecord();
    void navigate(`/patients/${patient.id}`, { replace: true });
  };
  return (
    <>
      <AllergyBanner record={record} />
      {view === 'edit' && <EditPatient patient={patient} onLeave={onChanged} />}
      {view === 'file' && (
        <>
          <PatientDetails patient={patient} />
          <MergedFilesCard
            patient={patient}
            onSeparated={() => {
              onChanged();
              reloadRecord();
            }}
          />
        </>
      )}
      {record.kind === 'error' && <FormAlert>{errorMessage(t, record.error)}</FormAlert>}
      {view === 'file' && record.kind === 'ready' && (
        <MedicalRecord patient={patient} record={record.data} onChanged={reloadRecord} />
      )}
      {view === 'file' && can('clinical.notes.read') && <ExamsCard patientId={patient.id} />}
      {view === 'file' && can('clinical.chart.read') && <ChartCard patientId={patient.id} />}
      {view === 'file' && can('clinical.plan.read') && <PlansCard patientId={patient.id} />}
      {view === 'file' && can('clinical.chart.read') && <TreatmentsCard patientId={patient.id} />}
      {view === 'file' && can('clinical.notes.read') && <NotesCard patientId={patient.id} />}
      {view === 'chart' && <ChartPage patient={patient} />}
      {view === 'plans' && <PlansPage patient={patient} />}
      {view === 'file' && can('clinical.documents.read') && (
        <DocumentsCard patientId={patient.id} />
      )}
      {view === 'file' && can('appointment.read') && <VisitsCard patientId={patient.id} />}
      {view === 'document' && documentId && (
        <>
          <p className="text-sm">
            <bdi className="font-medium">{patientNames(patient, preferences.language).primary}</bdi>{' '}
            <span className="ltr-isolate text-muted-foreground">{patient.fileNumber}</span>
          </p>
          <DocumentViewer key={documentId} patientId={patient.id} documentId={documentId} />
        </>
      )}
      {view === 'medical' && record.kind === 'ready' && (
        <Card>
          <CardHeader>
            <CardTitle>{t('medical.history.title')}</CardTitle>
            <CardDescription>
              <bdi>{patientNames(patient, preferences.language).primary}</bdi>{' '}
              <span className="ltr-isolate">{patient.fileNumber}</span>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <MedicalProfileForm
              patient={patient}
              record={record.data}
              onCancel={back}
              onSaved={() => {
                toast.success(t('medical.history.saved'));
                back();
              }}
            />
          </CardContent>
        </Card>
      )}
    </>
  );
}

function EditPatient({ patient, onLeave }: { patient: PatientView; onLeave(): void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const leave = () => {
    onLeave();
    void navigate(`/patients/${patient.id}`, { replace: true });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('patients.edit')}</CardTitle>
      </CardHeader>
      <CardContent>
        <PatientForm
          patient={patient}
          onCancel={leave}
          onSaved={() => {
            toast.success(t('patients.saved'));
            leave();
          }}
        />
      </CardContent>
    </Card>
  );
}

function PatientDetails({ patient: p }: { patient: PatientView }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const { preferences } = usePreferences();
  const names = patientNames(p, preferences.language);
  const detail = useDetail();
  return (
    <Card data-testid="patient-file">
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <CardTitle className="text-xl">
            <bdi>{names.primary}</bdi>
          </CardTitle>
          {names.secondary && (
            <CardDescription>
              <bdi>{names.secondary}</bdi>
            </CardDescription>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="outline" asChild>
            <Link to="/patients">{t('patients.backToList')}</Link>
          </Button>
          {can('appointment.write') && (
            <Button size="sm" variant="outline" asChild>
              <Link to="/appointments/new" state={{ patientId: p.id }}>
                <CalendarPlus aria-hidden="true" />
                {t('appointments.new')}
              </Link>
            </Button>
          )}
          {can('appointment.write') && (
            <Button size="sm" variant="outline" asChild>
              <Link
                to="/appointments/waiting/new"
                state={{ patientId: p.id, backTo: `/patients/${p.id}` }}
              >
                <Hourglass aria-hidden="true" />
                {t('waiting.title')}
              </Link>
            </Button>
          )}
          {can('patient.merge') && (
            <Button size="sm" variant="outline" asChild>
              <Link to={`/patients/${p.id}/merge`}>
                <Merge aria-hidden="true" />
                {t('patients.merge.open')}
              </Link>
            </Button>
          )}
          {can('patient.admin.write') && (
            <Button size="sm" asChild>
              <Link to={`/patients/${p.id}/edit`}>{t('actions.edit')}</Link>
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {DETAILS.map((field) => (
            <div key={field} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t(`patients.fields.${field}`)}</dt>
              <dd className="text-sm break-words">
                {detail(p, field) ?? (
                  <span className="text-muted-foreground">{t('patients.notRecorded')}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
