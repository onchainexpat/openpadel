// Charts for Reports and Usage: plain SVG drawn here (no chart library), coloured from the theme's tokens so light and
// dark both read (styles.css .chart-*). Each is a picture of numbers the page also says in words (its summary, as the
// picture's label) and shows in its Tables view: nothing is only in a picture. Only Reports and Usage load this.
/** The colour step (0 to 4) of a share, for the heatmap and its legend: under 20, 20 to 40, 40 to 60, 60 to 80, 80 up. */
export const heatStep = (percent: number) => Math.min(4, Math.max(0, Math.floor(percent / 20)));

/** A weekday-by-hour grid of shares: one row a day, one cell an hour; an hour with no open court is left blank. */
export function Heatmap(p: { rows: { label: string; cells: { value: number | null; title: string }[] }[]; hours: string[]; label: string }) {
  const cw = 34, ch = 26, lw = 40, th = 18, cols = p.hours.length, w = lw + cols * cw, h = th + p.rows.length * ch;
  return (
    <svg class="chart chart-heat" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={p.label} preserveAspectRatio="xMinYMin meet">
      {p.hours.map((x, i) => x && <text class="chart-axis" x={lw + i * cw + 2} y={12}>{x}</text>)}
      {p.rows.map((r, j) => <g key={r.label}>
        <text class="chart-axis" x={0} y={th + j * ch + ch / 2 + 4}>{r.label}</text>
        {r.cells.map((c, i) => <rect x={lw + i * cw + 1} y={th + j * ch + 1} width={cw - 2} height={ch - 2} rx={3}
          class={c.value === null ? "chart-closed" : `chart-heat-${heatStep(c.value)}`}><title>{c.title}</title></rect>)}
      </g>)}
    </svg>
  );
}

/** The heatmap's key: each colour step and its words. */
export function HeatLegend(p: { steps: string[]; closed: string }) {
  return <ul class="chart-legend">{p.steps.map((s, i) => <li key={s}><span class={`chart-swatch chart-heat-${i}`} />{s}</li>)}<li><span class="chart-swatch chart-closed" />{p.closed}</li></ul>;
}

/** Horizontal bars, one a line: its name, its bar against the largest, and its amount. */
export function HBars(p: { items: { label: string; value: number; shown: string; title: string }[]; label: string }) {
  const max = Math.max(1, ...p.items.map((x) => x.value));
  return (
    <div class="chart-hbars" role="img" aria-label={p.label}>
      {p.items.map((x) => <div class="chart-hbar" key={x.label} title={x.title}>
        <span class="chart-hbar-name">{x.label}</span>
        <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="chart-bar" x={0} y={1} height={8} rx={2} width={Math.max(0, x.value) / max * 100} /></svg>
        <span class="chart-hbar-value">{x.shown}</span>
      </div>)}
    </div>
  );
}

/** A line over weeks (or days): its dots, the lowest and highest values on the side, and the first and last labels. */
export function LineChart(p: { values: number[]; labels: string[]; label: string; titles: string[] }) {
  const w = 320, h = 140, l = 36, r = 8, t = 10, b = 22;
  const lo = Math.min(...p.values), hi = Math.max(...p.values), pad = Math.max(1, Math.ceil((hi - lo) * 0.15)), y0 = Math.max(0, lo - pad), y1 = hi + pad;
  const x = (i: number) => l + (p.values.length === 1 ? (w - l - r) / 2 : i / (p.values.length - 1) * (w - l - r));
  const y = (v: number) => t + (1 - (v - y0) / Math.max(1, y1 - y0)) * (h - t - b);
  return (
    <svg class="chart chart-line" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={p.label}>
      {[y0, (y0 + y1) / 2, y1].map((v) => <g key={v}><line class="chart-grid" x1={l} x2={w - r} y1={y(v)} y2={y(v)} /><text class="chart-axis" x={0} y={y(v) + 4}>{Math.round(v)}</text></g>)}
      <polyline class="chart-stroke" points={p.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
      {p.values.map((v, i) => <circle class="chart-dot" cx={x(i)} cy={y(v)} r={3}><title>{p.titles[i]}</title></circle>)}
      <text class="chart-axis" x={l} y={h - 4}>{p.labels[0]}</text>
      <text class="chart-axis" x={w - r} y={h - 4} text-anchor="end">{p.labels.at(-1)}</text>
    </svg>
  );
}

/** A month's days as bars, with the pace as a dashed line: a recorded day can be picked; a day not recorded is a
 *  faint stub; days still to come are drawn at the pace, hatched. */
export function DayBars(p: { days: { value: number | null; label: string; title: string; future?: boolean; tick?: string }[]; pace: number; picked: number | null;
  onPick: (i: number) => void; label: string; axis: (v: number) => string }) {
  const w = 620, h = 170, l = 34, t = 12, b = 22, n = p.days.length, bw = (w - l) / Math.max(1, n);
  const max = Math.max(p.pace * 1.6, ...p.days.map((d) => d.value ?? 0), 1), y = (v: number) => t + (1 - v / max) * (h - t - b);
  return (
    <svg class="chart chart-days" viewBox={`0 0 ${w} ${h}`} role="group" aria-label={p.label}>
      <defs><pattern id="chart-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" class="chart-hatch-bg" /><line x1="0" y1="0" x2="0" y2="6" class="chart-hatch-line" /></pattern></defs>
      {[0, max / 2, max].map((v) => <g key={v}><line class="chart-grid" x1={l} x2={w} y1={y(v)} y2={y(v)} /><text class="chart-axis" x={0} y={y(v) + 4}>{p.axis(v)}</text></g>)}
      {p.days.map((d, i) => {
        const v = d.future ? p.pace : d.value, x = l + i * bw + 1.5, hh = v === null ? 3 : Math.max(1.5, (h - t - b) - (y(v) - t));
        const pick = d.value !== null && !d.future;
        return <g key={i}>
          <rect x={x} y={v === null ? h - b - 3 : y(v)} width={Math.max(2, bw - 3)} height={hh} rx={2}
            class={d.future ? "chart-future" : v === null ? "chart-closed" : i === p.picked ? "chart-bar chart-picked" : "chart-bar"}
            {...(pick ? { role: "button", tabIndex: 0, "aria-pressed": i === p.picked, "aria-label": d.title, onClick: () => p.onPick(i),
              onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); p.onPick(i); } } } : { "aria-hidden": "true" })}>
            <title>{d.title}</title></rect>
          {d.tick && <text class="chart-axis" x={x} y={h - 6}>{d.tick}</text>}
        </g>;
      })}
      {p.pace > 0 && <line class="chart-pace" x1={l} x2={w} y1={y(p.pace)} y2={y(p.pace)} />}
    </svg>
  );
}

/** The month's meter: spent, the rest of the month at this pace (lighter), the cap at the end, and the alert's mark. */
export function Meter(p: { spent: number; projected: number; cap: number; alert: number; label: string; alertLabel: string }) {
  const end = Math.max(p.cap, 1), s = Math.min(100, p.spent / end * 100), f = Math.min(100, p.projected / end * 100), a = Math.min(100, p.alert / end * 100);
  return (
    <div class="chart-meter">
      <svg viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label={p.label}>
        <rect class="chart-meter-track" x={0} y={2} width={100} height={8} rx={4} />
        {f > s && <rect class="chart-future" x={s} y={2} width={f - s} height={8} />}
        <rect class={p.spent >= p.cap ? "chart-bar chart-over" : "chart-bar"} x={0} y={2} width={s} height={8} rx={4} />
        <line class="chart-alert" x1={a} x2={a} y1={0} y2={12} vector-effect="non-scaling-stroke" />
      </svg>
      <span class="chart-alert-label" style={{ left: `${a}%` }}>{p.alertLabel}</span>
    </div>
  );
}
