import { Construction } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '../components/ui/badge';
import { Card, CardContent } from '../components/ui/card';

/**
 * Honest placeholder for a module that is not built yet. It states the planned phase and
 * offers no inputs, so nothing can be mistaken for working functionality.
 */
export function PlannedModulePage({ labelKey, phase }: { labelKey: string; phase: number }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-4 py-16 text-center">
        <div className="flex size-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <Construction className="size-7" aria-hidden="true" />
        </div>
        <Badge tone="warning">{t('module.plannedBadge')}</Badge>
        <h2 className="text-xl font-semibold">{t('module.plannedTitle')}</h2>
        <p className="max-w-lg text-sm text-muted-foreground">
          {t('module.plannedBody', { module: t(`nav.${labelKey}`), phase })}
        </p>
        <p className="text-xs text-muted-foreground">{t('module.roadmapHint')}</p>
      </CardContent>
    </Card>
  );
}
