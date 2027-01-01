/**
 * The dental chart (T4.1): one button per tooth, drawn in SVG as the dentist sees the patient, so
 * the patient's right is on the left of the screen in every language. Shapes tell findings apart,
 * not only colours, and each button says its tooth and findings in words.
 */
import { describeTooth, type FdiCode } from '@dcm/shared';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Finding, Surface } from '../../../shared/chart';
import { chartRows, columnOf, neighbour, type ShownDentition } from '../lib/chart';
import { cn } from '../lib/utils';

const FACES = {
  top: '4,20 36,20 27,29 13,29',
  bottom: '4,52 36,52 27,43 13,43',
  left: '4,20 13,29 13,43 4,52',
  right: '36,20 27,29 27,43 36,52',
  centre: '13,29 27,29 27,43 13,43',
};
type Face = keyof typeof FACES;

/** Where a face of the tooth is drawn: vestibular outside the arch, mesial towards the midline. */
function faceOf(tooth: FdiCode, surface: Surface): Face {
  const { arch, side } = describeTooth(tooth);
  switch (surface) {
    case 'O':
    case 'I':
      return 'centre';
    case 'B':
      return arch === 'upper' ? 'top' : 'bottom';
    case 'L':
      return arch === 'upper' ? 'bottom' : 'top';
    case 'M':
      return side === 'right' ? 'right' : 'left';
    case 'D':
      return side === 'right' ? 'left' : 'right';
  }
}

/** One tooth. The drawing is that of an upper tooth; a lower one has its root below. */
export function ToothDrawing({
  tooth,
  findings,
  className,
}: {
  tooth: FdiCode;
  findings: readonly Finding[];
  className?: string;
}) {
  const hatch = useId();
  const has = (condition: Finding['condition']) => findings.some((f) => f.condition === condition);
  const lower = describeTooth(tooth).arch === 'lower';
  const absent = has('missing') || has('implant') || has('bridge_pontic');
  const faces = (condition: Finding['condition']) =>
    findings
      .filter((f) => f.condition === condition)
      .flatMap((f) => f.surfaces)
      .map((s) => FACES[faceOf(tooth, s)]);
  return (
    <svg viewBox="0 0 40 56" aria-hidden="true" className={cn('h-auto w-full', className)}>
      <defs>
        <pattern
          id={hatch}
          width="4"
          height="4"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="4" height="4" className="fill-card" />
          <rect width="2.4" height="4" className="fill-primary" />
        </pattern>
      </defs>
      {/* The root: above the crown for upper teeth, below it for lower ones. */}
      <g transform={lower ? 'translate(0 56) scale(1 -1)' : undefined}>
        {!absent && (
          <path
            d="M11 18 L18 3 Q20 1 22 3 L29 18 Z"
            strokeWidth="1"
            className={cn(
              'stroke-muted-foreground',
              has('root_remnant') ? 'fill-warning' : 'fill-muted',
            )}
          />
        )}
        {has('implant') && (
          <path
            d="M20 2 V18 M14 5 H26 M14 9 H26 M14 13 H26"
            fill="none"
            strokeWidth="2.5"
            className="stroke-primary"
          />
        )}
        {has('root_canal') && (
          <path d="M20 4 V18" fill="none" strokeWidth="3" className="stroke-primary" />
        )}
        {has('periapical_lesion') && <circle cx="20" cy="4" r="3.5" className="fill-destructive" />}
      </g>
      <g transform={lower ? 'translate(0 -16)' : undefined}>
        <g
          strokeWidth="1"
          strokeLinejoin="round"
          className={cn(
            'fill-card stroke-muted-foreground',
            (absent || has('root_remnant')) && 'opacity-40',
          )}
        >
          {Object.entries(FACES).map(([face, points]) => (
            <polygon key={face} points={points} />
          ))}
        </g>
        <g strokeWidth="1" className="stroke-foreground">
          {faces('sealant').map((points) => (
            <polygon
              key={points}
              points={points}
              strokeWidth="3"
              className="fill-card stroke-success"
            />
          ))}
          {faces('restoration').map((points) => (
            <polygon key={points} points={points} fill={`url(#${hatch})`} />
          ))}
          {faces('caries').map((points) => (
            <polygon key={points} points={points} className="fill-destructive" />
          ))}
        </g>
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          {has('crown') && (
            <rect
              x="3"
              y="19"
              width="34"
              height="34"
              rx="8"
              strokeWidth="3.5"
              className="stroke-primary"
            />
          )}
          {has('bridge_pontic') && (
            <path d="M0 32 H40 M0 40 H40" strokeWidth="3" className="stroke-primary" />
          )}
          {has('impacted') && (
            <circle
              cx="20"
              cy="36"
              r="17"
              strokeWidth="2.5"
              strokeDasharray="4 4"
              className="stroke-warning"
            />
          )}
          {has('fracture') && (
            <path d="M8 24 L18 33 L15 38 L32 49" strokeWidth="3" className="stroke-destructive" />
          )}
          {has('missing') && (
            <path d="M6 22 L34 50 M34 22 L6 50" strokeWidth="3" className="stroke-foreground" />
          )}
        </g>
      </g>
    </svg>
  );
}

const MOBILITY = { mobility_1: 'M1', mobility_2: 'M2', mobility_3: 'M3' } as const;
export const mobilityMark = (findings: readonly Finding[]) =>
  findings.map((f) => MOBILITY[f.condition as keyof typeof MOBILITY]).find(Boolean);

export function Odontogram({
  shown,
  findings,
  selected,
  onSelect,
  number,
  describe,
}: {
  shown: ShownDentition;
  findings: ReadonlyMap<FdiCode, readonly Finding[]>;
  selected: FdiCode | null;
  onSelect(tooth: FdiCode): void;
  /** The tooth as the user numbers it. */
  number(tooth: FdiCode): string;
  /** The tooth and its findings in words. */
  describe(tooth: FdiCode): string;
}) {
  const { t } = useTranslation();
  const rows = chartRows(shown);
  const buttons = useRef(new Map<FdiCode, HTMLButtonElement>());
  const [last, setLast] = useState<FdiCode | null>(null);
  const visible = (tooth: FdiCode | null) =>
    tooth !== null && rows.some((row) => row.includes(tooth)) ? tooth : null;
  // One stop for the Tab key; the arrows move inside the chart.
  const stop = visible(last) ?? visible(selected) ?? rows[0]![0]!;

  const onKeyDown = (event: KeyboardEvent, tooth: FdiCode) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = neighbour(rows, tooth, event.key);
    if (next === tooth && !/^(Arrow|Home|End)/.test(event.key)) return;
    event.preventDefault();
    buttons.current.get(next)?.focus();
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <div
          role="group"
          aria-label={t('chart.title')}
          aria-describedby="chart-keys"
          data-testid="odontogram"
          dir="ltr"
          className="flex min-w-[44rem] flex-col gap-1 p-1"
        >
          <div aria-hidden="true" className="flex justify-between text-xs text-muted-foreground">
            <bdi>{t('chart.patientRight')}</bdi>
            <bdi>{t('chart.patientLeft')}</bdi>
          </div>
          {rows.map((row) => (
            <div
              key={row[0]}
              style={{ gridTemplateColumns: 'repeat(8, 1fr) 0.75rem repeat(8, 1fr)' }}
              className="grid gap-0.5"
            >
              {row.map((tooth) => {
                const found = findings.get(tooth) ?? [];
                const upper = describeTooth(tooth).arch === 'upper';
                const column = columnOf(tooth);
                return (
                  <button
                    key={tooth}
                    ref={(element) => {
                      if (element) buttons.current.set(tooth, element);
                      else buttons.current.delete(tooth);
                    }}
                    type="button"
                    data-tooth={tooth}
                    aria-label={describe(tooth)}
                    aria-pressed={tooth === selected}
                    tabIndex={tooth === stop ? 0 : -1}
                    // Column 9 of the grid is the gap at the midline.
                    style={{ gridColumn: column > 8 ? column + 1 : column }}
                    onFocus={() => setLast(tooth)}
                    onKeyDown={(event) => onKeyDown(event, tooth)}
                    onClick={() => onSelect(tooth)}
                    className={cn(
                      'flex scroll-my-44 flex-col items-center gap-0.5 rounded-md border border-transparent p-0.5 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring',
                      !upper && 'flex-col-reverse',
                      tooth === selected && 'border-primary bg-accent',
                    )}
                  >
                    <ToothDrawing tooth={tooth} findings={found} />
                    <span className="text-xs font-medium tabular-nums">
                      {number(tooth)}
                      {mobilityMark(found) && (
                        <span className="text-destructive"> {mobilityMark(found)}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <p id="chart-keys" className="text-xs text-muted-foreground">
        {t('chart.keys')}
      </p>
    </div>
  );
}
