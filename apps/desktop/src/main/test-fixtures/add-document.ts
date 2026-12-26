import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LocalDatabase } from '../db/connection';
import { addDocument } from '../services/documents';
import type { DeviceContext } from '../services/device';
import { createPatient } from '../services/patients';
import { syntheticPng } from './synthetic-documents';
import { patientData } from './synthetic-patients';

/** Adds an invented patient with one document to an installation, through the real services. */
export async function addSyntheticDocument(
  inst: { local: LocalDatabase; device: DeviceContext; dataDir: string },
  sourceDir: string,
  content = syntheticPng(),
): Promise<{ patientId: string; documentId: string }> {
  const now = new Date();
  const created = await inst.local.db
    .transaction()
    .execute((trx) =>
      createPatient({ trx, device: inst.device, userId: null, now }, patientData({}), true),
    );
  if (created.status !== 'created') throw new Error('patient not created');
  const path = join(sourceDir, 'synthetic-document');
  writeFileSync(path, content);
  const user = await inst.local.db
    .selectFrom('user_account')
    .select('id')
    .executeTakeFirstOrThrow();
  const document = await addDocument(
    {
      db: inst.local.db,
      device: inst.device,
      dir: join(inst.dataDir, 'documents'),
      userId: user.id,
      now,
    },
    created.patient.id,
    path,
    { category: 'xray_panoramic', title: 'Image inventée', capturedOn: null },
  );
  return { patientId: created.patient.id, documentId: document.id };
}
