import { useTranslation } from 'react-i18next';
import type { ClosureView, Period } from '../../../shared/opening';

/** The name given to a closure, or its reason. */
export function ClosureName({ closure: c }: { closure: Pick<ClosureView, 'label' | 'reason'> }) {
  const { t } = useTranslation();
  return c.label ? <bdi>{c.label}</bdi> : <>{t(`opening.reasons.${c.reason}`)}</>;
}

/** Times always read from left to right, one period after the other in the reading direction. */
export function Periods({ periods }: { periods: Period[] }) {
  return periods.map((p, i) => (
    <span key={p.from}>
      {i > 0 && ' · '}
      <span className="ltr-isolate">{`${p.from}–${p.to}`}</span>
    </span>
  ));
}
