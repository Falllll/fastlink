import type { DailyClicks } from '@fastlink/shared';

const dayLabel = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const fullDay = new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

export function formatDay(day: string, full = false): string {
  const date = new Date(`${day}T00:00:00Z`);
  return (full ? fullDay : dayLabel).format(date);
}

/** A round axis maximum (1, 2, 5 × 10^n) at or above `value`. */
function niceMax(value: number): number {
  if (value <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 5, 10]) if (step * pow >= value) return step * pow;
  return 10 * pow;
}

const H = 160; // chart height in SVG units; width is one unit per bar slot
const SLOT = 10;
const GAP_RATIO = 0.28;

/**
 * Daily clicks as signal-level columns. The SVG stretches horizontally (preserveAspectRatio
 * none) so bars fill any width; labels are HTML so text is never distorted. `liveDay` (today)
 * is drawn hollow: its count is still growing. Each bar has a <title> for the tooltip.
 */
export function BarChart({ days, liveDay }: { days: DailyClicks[]; liveDay?: string | undefined }) {
  const max = niceMax(Math.max(0, ...days.map((d) => d.clicks)));
  const width = days.length * SLOT;
  const gap = SLOT * GAP_RATIO;
  const labelEvery = days.length > 14 ? 7 : days.length > 7 ? 2 : 1;

  return (
    <figure className="flex flex-col gap-2">
      <div className="flex gap-3">
        <div aria-hidden className="flex w-8 flex-col justify-between py-0 text-right font-mono text-[11px] leading-none text-faint tabular-nums">
          <span>{max.toLocaleString()}</span>
          <span>{(max / 2).toLocaleString()}</span>
          <span>0</span>
        </div>
        <svg
          viewBox={`0 0 ${width} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Clicks per day, ${days[0]?.day ?? ''} to ${days.at(-1)?.day ?? ''} (UTC)`}
          className="h-44 flex-1 overflow-visible"
        >
          {[0, 0.5, 1].map((f) => (
            <line
              key={f}
              x1={0}
              x2={width}
              y1={H - f * H}
              y2={H - f * H}
              vectorEffect="non-scaling-stroke"
              className={f === 0 ? 'stroke-wire-strong' : 'stroke-wire'}
              strokeDasharray={f === 0 ? undefined : '2 4'}
            />
          ))}
          {days.map((d, i) => {
            const h = d.clicks === 0 ? 0 : Math.max(2, (d.clicks / max) * H);
            const live = d.day === liveDay;
            const x = i * SLOT + gap / 2;
            const w = SLOT - gap;
            return (
              <g key={d.day} className="group">
                {/* Full-height hit area so thin bars are easy to hover. */}
                <rect x={i * SLOT} y={0} width={SLOT} height={H} className="fill-transparent group-hover:fill-white/[0.03]" />
                {h > 0 ? (
                  <rect
                    x={x}
                    y={H - h}
                    width={w}
                    height={h}
                    vectorEffect="non-scaling-stroke"
                    className={live ? 'fill-signal/15 stroke-signal' : 'fill-signal/80 group-hover:fill-signal'}
                    strokeWidth={live ? 1.5 : 0}
                  />
                ) : null}
                <title>
                  {`${formatDay(d.day, true)} (UTC)${live ? ', so far' : ''}: ${d.clicks.toLocaleString()} ${
                    d.clicks === 1 ? 'click' : 'clicks'
                  }, ${d.uniqueVisitors.toLocaleString()} unique`}
                </title>
              </g>
            );
          })}
        </svg>
      </div>
      <div aria-hidden className="ml-11 flex font-mono text-[11px] text-faint">
        {days.map((d, i) => (
          <span key={d.day} className="flex-1 text-center whitespace-nowrap">
            {/* Count back from the last day so it is always labelled and labels never collide. */}
            {(days.length - 1 - i) % labelEvery === 0 ? formatDay(d.day) : ''}
          </span>
        ))}
      </div>
    </figure>
  );
}
