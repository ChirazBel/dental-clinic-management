/** Keeps what is typed in a clinical form, so that a lock or another page does not lose it (T4.9). */
import { useCallback, useEffect, useState } from 'react';
import type {
  DraftForm,
  DraftInput,
  DraftOf,
  DraftTarget,
  DraftView,
} from '../../../shared/drafts';
import { call } from './bridge';
import { useSession } from './session';
import { useLoader, type Loaded } from './use-loader';

/** Longest time between typing and keeping. Leaving a field keeps it at once. */
const KEEP_AFTER_MS = 1000;

const NONE: DraftView[] = [];

/** The drafts of this user about a patient; none for those who cannot write. */
export function useDrafts(patientId: string): Loaded<DraftView[]> {
  const write = useSession().can('clinical.notes.write');
  const [loaded] = useLoader(
    useCallback(
      () => (write ? call(window.dcm.drafts.list(patientId)) : Promise.resolve(NONE)),
      [patientId, write],
    ),
  );
  return loaded;
}

export const findDraft = <F extends DraftForm>(
  drafts: readonly DraftView[],
  form: F,
  targetId: string,
) => drafts.find((d): d is DraftOf<F> => d.form === form && d.targetId === targetId);

/** Sends the changes of one form in order, one at a time. Drafts are compared as JSON; '' is none. */
class DraftKeeper {
  private current: string;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    private readonly target: DraftTarget,
    /** What the main process has; null if the last attempt failed. */
    private kept: string | null,
    private readonly onFailed: (failed: boolean) => void,
  ) {
    this.current = kept ?? '';
  }

  change(json: string): void {
    this.current = json;
    if (this.stopped || json === this.kept) return;
    this.timer ??= setTimeout(() => void this.flush(), KEEP_AFTER_MS);
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const json = this.current;
    if (this.stopped || json === this.kept) return this.pending;
    this.kept = json;
    this.pending = this.pending
      .then(() =>
        call(
          json
            ? window.dcm.drafts.save(JSON.parse(json) as DraftInput)
            : window.dcm.drafts.discard(this.target),
        ),
      )
      .then(
        () => this.onFailed(false),
        () => {
          this.kept = null;
          this.onFailed(true);
        },
      );
    return this.pending;
  }

  /** Before the form is saved, so that no draft arrives after the record. */
  stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    return this.pending;
  }

  /** The form could not be saved: its text is a draft again. */
  resume(): void {
    this.stopped = false;
    this.change(this.current);
  }

  async discard(): Promise<void> {
    await this.stop();
    if (this.kept === '') return;
    // Were it to fail, the draft would only be offered again.
    await window.dcm.drafts.discard(this.target).catch(() => undefined);
  }
}

/** `draft`: what the form holds now; null while there is nothing worth keeping. */
export function useDraftKeeper(target: DraftTarget, draft: DraftInput | null) {
  const json = draft ? JSON.stringify(draft) : '';
  const [failed, setFailed] = useState(false);
  const [keeper] = useState(() => new DraftKeeper(target, json, setFailed));
  useEffect(() => keeper.change(json), [keeper, json]);
  useEffect(() => () => void keeper.flush(), [keeper]);
  return { keeper, failed };
}
