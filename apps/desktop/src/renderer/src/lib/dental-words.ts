import { describeTooth, formatTooth, type FdiCode } from '@dcm/shared';
import { useTranslation } from 'react-i18next';
import type { Finding, Surface } from '../../../shared/chart';
import { usePreferences } from './preferences';

/** Words for teeth, faces and findings in the language of the user, and tooth numbers as they want. */
export function useDentalWords() {
  const { t } = useTranslation();
  const { toothNotation } = usePreferences().preferences;
  const toothNumber = (tooth: FdiCode) => formatTooth(tooth, toothNotation);
  const separator = t('chart.separator');
  const toothName = (tooth: FdiCode) => {
    const { position, dentition, arch, side } = describeTooth(tooth);
    return t(`chart.toothName.${dentition}`, {
      kind: t(`chart.kinds.${dentition}.${position}`),
      place: t(`chart.places.${arch}_${side}`),
    });
  };
  const surfaceName = (tooth: FdiCode, surface: Surface) =>
    t(
      surface === 'L' && describeTooth(tooth).arch === 'upper'
        ? 'chart.surfaces.P'
        : `chart.surfaces.${surface}`,
    );
  const findingName = (tooth: FdiCode, { condition, surfaces }: Finding) => {
    const name = t(`chart.conditions.${condition}`);
    if (surfaces.length === 0) return name;
    return `${name} (${surfaces.map((s) => surfaceName(tooth, s)).join(separator)})`;
  };
  const describe = (tooth: FdiCode, findings: readonly Finding[]) =>
    t('chart.toothState', {
      tooth: toothNumber(tooth),
      name: toothName(tooth),
      state:
        findings.map((f) => findingName(tooth, f)).join(separator) || t('chart.nothingRecorded'),
    });
  return { toothNumber, toothName, surfaceName, findingName, describe };
}
