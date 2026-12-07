import { Sparkles } from 'lucide-preact';
import { useState } from 'preact/hooks';
import type { FreeModelsUsage } from '../../../shared/api.ts';
import { useResource } from '../hooks/useResource.ts';

const nf = new Intl.NumberFormat('ru-RU');
const short = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)} млн`
    : n >= 10_000
      ? `${Math.round(n / 1000)} тыс.`
      : nf.format(n);
const dayLabel = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });

/**
 * Bars by day for the last two weeks. One axis, a light grid, rounded tops on the baseline, a tooltip on hover or tap,
 * and a table with the same numbers under «Показать таблицей».
 */
function DayBars(props: {
  days: FreeModelsUsage['days'];
  series: Array<{
    key: string;
    label: string;
    value: (d: FreeModelsUsage['days'][number]) => number;
    cls: string;
  }>;
  unit: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640;
  const H = 180;
  const pad = { top: 12, right: 8, bottom: 26, left: 44 };
  const total = (d: FreeModelsUsage['days'][number]) => props.series.reduce((sum, s) => sum + s.value(d), 0);
  const max = Math.max(1, ...props.days.map(total));
  const step = 10 ** Math.floor(Math.log10(max));
  const top = Math.ceil(max / step) * step;
  const slot = (W - pad.left - pad.right) / Math.max(1, props.days.length);
  const bar = Math.max(6, Math.min(28, slot - 6));
  const y = (v: number) => pad.top + (H - pad.top - pad.bottom) * (1 - v / top);
  const shown = hover === null ? null : props.days[hover];
  return (
    <div class="chart">
      <svg
        class="chart__svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${props.series.map((s) => s.label).join(' и ')} по дням`}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line class="chart__grid" x1={pad.left} x2={W - pad.right} y1={y(top * f)} y2={y(top * f)} />
            <text class="chart__tick" x={pad.left - 6} y={y(top * f) + 4} text-anchor="end">
              {short(top * f)}
            </text>
          </g>
        ))}
        {props.days.map((d, i) => {
          const x = pad.left + slot * i + (slot - bar) / 2;
          let base = 0;
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: the tooltip repeats what the table below shows
            <g
              key={d.day}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
              onClick={() => setHover(hover === i ? null : i)}
            >
              <rect
                class="chart__hit"
                x={pad.left + slot * i}
                y={pad.top}
                width={slot}
                height={H - pad.top - pad.bottom}
              />
              {props.series.map((s, k) => {
                const v = s.value(d);
                const from = base;
                base += v;
                if (v <= 0) return null;
                const h = Math.max(1, y(from) - y(from + v) - (k > 0 ? 2 : 0));
                return (
                  <rect
                    key={s.key}
                    class={`chart__bar ${s.cls}${hover === i ? ' chart__bar--on' : ''}`}
                    x={x}
                    y={y(from + v)}
                    width={bar}
                    height={h}
                    rx={k === props.series.length - 1 || props.series.length === 1 ? 4 : 0}
                  />
                );
              })}
              {i % Math.ceil(props.days.length / 7) === 0 || i === props.days.length - 1 ? (
                <text class="chart__tick" x={x + bar / 2} y={H - 8} text-anchor="middle">
                  {dayLabel(d.day)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      {shown ? (
        <p class="chart__tip" role="status">
          <strong>{dayLabel(shown.day)}</strong>
          {props.series.map((s) => (
            <span key={s.key}>
              <i class={`chart__swatch ${s.cls}`} aria-hidden="true" />
              {s.label}: {nf.format(s.value(shown))} {props.unit}
            </span>
          ))}
        </p>
      ) : props.series.length > 1 ? (
        <p class="chart__legend">
          {props.series.map((s) => (
            <span key={s.key}>
              <i class={`chart__swatch ${s.cls}`} aria-hidden="true" />
              {s.label}
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/** «Бесплатные модели»: how much was used, which providers answer, the limits they reported. */
export function FreeModels() {
  const data = useResource<FreeModelsUsage>('/api/admin/free-models');
  const d = data.data;
  if (data.error && !d) {
    return (
      <section class="page-section" aria-labelledby="free-title">
        <h2 id="free-title" class="section-title">
          <Sparkles class="section-title__icon" size={20} aria-hidden="true" />
          Бесплатные модели
        </h2>
        <p class="section-lead">{data.error.message}</p>
      </section>
    );
  }
  if (!d) return null;
  const okShare = d.today.requests > 0 ? Math.round((d.today.ok / d.today.requests) * 100) : null;
  return (
    <section class="page-section" aria-labelledby="free-title">
      <h2 id="free-title" class="section-title">
        <Sparkles class="section-title__icon" size={20} aria-hidden="true" />
        Бесплатные модели
      </h2>
      <dl class="stats">
        <div class="stats__item">
          <dt>Запросов сегодня</dt>
          <dd>{nf.format(d.today.requests)}</dd>
        </div>
        <div class="stats__item">
          <dt>Ответили с первого раза</dt>
          <dd>{okShare === null ? '—' : `${okShare} %`}</dd>
        </div>
        <div class="stats__item">
          <dt>Токенов сегодня</dt>
          <dd>{short(d.today.tokens)}</dd>
        </div>
        <div class="stats__item">
          <dt>Ключи провайдеров</dt>
          <dd>
            {d.keys.healthy} из {d.keys.total} работают
          </dd>
        </div>
      </dl>
      {d.days.length > 0 ? (
        <>
          <h3 class="subsection-title">Запросы за две недели</h3>
          <DayBars
            days={d.days}
            unit=""
            series={[
              { key: 'ok', label: 'Ответили', value: (x) => x.ok, cls: 'chart__s1' },
              {
                key: 'fail',
                label: 'Отказ, ответила другая модель',
                value: (x) => x.requests - x.ok,
                cls: 'chart__s0',
              },
            ]}
          />
          <h3 class="subsection-title">Токены за две недели</h3>
          <DayBars
            days={d.days}
            unit="ток."
            series={[
              { key: 'in', label: 'Вопросы', value: (x) => x.inputTokens, cls: 'chart__s0' },
              { key: 'out', label: 'Ответы', value: (x) => x.outputTokens, cls: 'chart__s1' },
            ]}
          />
        </>
      ) : (
        <p class="section-lead">Запросов к бесплатным моделям пока не было.</p>
      )}
      {d.limits.length > 0 ? (
        <>
          <h3 class="subsection-title">Остаток по лимитам провайдеров</h3>
          <ul class="limits">
            {d.limits.map((l) => {
              const left =
                l.remaining === null ? null : Math.max(0, Math.min(100, (l.remaining / l.limit) * 100));
              return (
                <li key={`${l.provider}-${l.metric}`} class="limits__item">
                  <span class="limits__name">
                    {l.provider} ·{' '}
                    {l.metric === 'credits' ? 'кредиты' : l.metric === 'requests' ? 'запросы' : l.metric}
                  </span>
                  <span class="limits__bar" aria-hidden="true">
                    <span style={{ width: `${left ?? 0}%` }} />
                  </span>
                  <span class="limits__value">
                    {l.remaining === null
                      ? 'не сообщает'
                      : `${nf.format(l.remaining)} из ${nf.format(l.limit)} (${Math.round(left ?? 0)} %)`}
                  </span>
                </li>
              );
            })}
          </ul>
          <p class="meta">
            Остальные провайдеры не сообщают свой лимит: если он кончится, роутер сам возьмёт другую модель.
          </p>
        </>
      ) : null}
      {d.providers.length > 0 ? (
        <details class="disclosure">
          <summary class="disclosure__summary">Провайдеры за неделю ({d.providers.length})</summary>
          <table class="table">
            <thead>
              <tr>
                <th scope="col">Провайдер</th>
                <th scope="col">Запросов</th>
                <th scope="col">Ответили</th>
                <th scope="col">Токенов</th>
                <th scope="col">Последний отказ</th>
              </tr>
            </thead>
            <tbody>
              {d.providers.map((p) => (
                <tr key={p.name}>
                  <td>{p.name}</td>
                  <td>{nf.format(p.requests)}</td>
                  <td>{p.requests > 0 ? `${Math.round((p.ok / p.requests) * 100)} %` : '—'}</td>
                  <td>{short(p.tokens)}</td>
                  <td class="meta">{p.lastError ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
      <details class="disclosure">
        <summary class="disclosure__summary">Показать таблицей по дням</summary>
        <table class="table">
          <thead>
            <tr>
              <th scope="col">День</th>
              <th scope="col">Запросов</th>
              <th scope="col">Ответили</th>
              <th scope="col">Токенов</th>
            </tr>
          </thead>
          <tbody>
            {[...d.days].reverse().map((x) => (
              <tr key={x.day}>
                <td>{dayLabel(x.day)}</td>
                <td>{nf.format(x.requests)}</td>
                <td>{nf.format(x.ok)}</td>
                <td>{nf.format(x.inputTokens + x.outputTokens)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
