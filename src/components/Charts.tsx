import React, { useState } from 'react';
import type { CategoryBreakdownItem, MonthlySeriesPoint } from '../lib/metrics.ts';
import { formatBRL } from '../../shared/utils.ts';

interface ChartProps {
  series: MonthlySeriesPoint[];
}

export const RevenueVsExpensesChart: React.FC<ChartProps> = ({ series }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const recent = series.slice(-12);

  if (recent.length === 0) {
    return (
      <div className="h-56 flex items-center justify-center text-sm text-[#687783] dark:text-[#8698A6]">
        Sem dados mensais suficientes para exibir.
      </div>
    );
  }

  const maxVal = Math.max(...recent.map((d) => Math.max(d.receitas, d.despesas)), 100);
  const width = 640;
  const height = 224;
  const padL = 56;
  const padR = 16;
  const padT = 16;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const slotW = plotW / recent.length;
  const barW = Math.min(18, Math.max(6, slotW * 0.34));

  const hovered = hoveredIdx !== null ? recent[hoveredIdx] : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 min-h-[20px]">
        <div className="flex items-center gap-4 text-xs text-[#435666] dark:text-[#B7C4CE]">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-[#27836B] inline-block" />
            Receitas
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-[#C65C55] inline-block" />
            Despesas
          </span>
        </div>
        {hovered ? (
          <div className="text-xs font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF]">
            <span className="text-[#687783] dark:text-[#8698A6] mr-1.5">{hovered.label}</span>
            <span className="text-[#27836B] dark:text-[#45B698]">+{formatBRL(hovered.receitas)}</span>
            <span className="mx-1.5 text-[#CBD1C9] dark:text-[#324C61]">|</span>
            <span className="text-[#C65C55] dark:text-[#E27D76]">-{formatBRL(hovered.despesas)}</span>
          </div>
        ) : (
          <span className="text-[11px] text-[#687783] dark:text-[#8698A6]">
            Passe o cursor sobre uma competência
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Gráfico de receitas versus despesas dos últimos 12 meses"
        className="w-full h-56 overflow-visible"
      >
        {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
          const y = padT + plotH * (1 - tick);
          const val = maxVal * tick;
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                className="stroke-[#E2E5DF] dark:stroke-[#233748]"
                strokeDasharray={tick === 0 ? undefined : '2 3'}
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-[#687783] dark:fill-[#8698A6] text-[10px] font-mono tabular-nums"
              >
                {val >= 1000 ? `${(val / 1000).toFixed(1)}k` : val.toFixed(0)}
              </text>
            </g>
          );
        })}

        {recent.map((item, idx) => {
          const cx = padL + slotW * idx + slotW / 2;
          const recH = (item.receitas / maxVal) * plotH;
          const despH = (item.despesas / maxVal) * plotH;
          const active = hoveredIdx === null || hoveredIdx === idx;
          return (
            <g
              key={item.monthKey}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={padL + slotW * idx}
                y={padT}
                width={slotW}
                height={plotH}
                fill="transparent"
              />
              <rect
                x={cx - barW - 1.5}
                y={padT + plotH - recH}
                width={barW}
                height={Math.max(recH, 2)}
                rx={2}
                className="fill-[#27836B] dark:fill-[#45B698]"
                opacity={active ? 1 : 0.35}
              />
              <rect
                x={cx + 1.5}
                y={padT + plotH - despH}
                width={barW}
                height={Math.max(despH, 2)}
                rx={2}
                className="fill-[#C65C55] dark:fill-[#E27D76]"
                opacity={active ? 1 : 0.35}
              />
              <text
                x={cx}
                y={height - 10}
                textAnchor="middle"
                className="fill-[#687783] dark:fill-[#8698A6] text-[10px] font-mono"
              >
                {item.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const MonthlyResultChart: React.FC<ChartProps> = ({ series }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const recent = series.slice(-12);

  if (recent.length === 0) {
    return (
      <div className="h-56 flex items-center justify-center text-sm text-[#687783] dark:text-[#8698A6]">
        Sem resultados mensais disponíveis.
      </div>
    );
  }

  const maxAbs = Math.max(...recent.map((d) => Math.abs(d.resultado)), 100);
  const hasNeg = recent.some((d) => d.resultado < 0);
  const width = 640;
  const height = 224;
  const padL = 56;
  const padR = 16;
  const padT = 16;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const zeroY = hasNeg ? padT + plotH * 0.65 : padT + plotH;
  const posScale = hasNeg ? (plotH * 0.65) / maxAbs : plotH / maxAbs;
  const slotW = plotW / recent.length;
  const barW = Math.min(26, Math.max(10, slotW * 0.52));

  const hovered = hoveredIdx !== null ? recent[hoveredIdx] : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 min-h-[20px]">
        <span className="text-xs text-[#687783] dark:text-[#8698A6]">
          Receitas + Multas − Despesas
        </span>
        {hovered && (
          <span
            className={`text-xs font-mono tabular-nums font-semibold ${
              hovered.resultado >= 0
                ? 'text-[#27836B] dark:text-[#45B698]'
                : 'text-[#C65C55] dark:text-[#E27D76]'
            }`}
          >
            {hovered.label}: {formatBRL(hovered.resultado)}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Gráfico de resultado mensal líquido"
        className="w-full h-56 overflow-visible"
      >
        <line
          x1={padL}
          y1={zeroY}
          x2={width - padR}
          y2={zeroY}
          className="stroke-[#CBD1C9] dark:stroke-[#324C61]"
        />
        {[0.5, 1].map((tick) => {
          const y = zeroY - tick * (hasNeg ? plotH * 0.65 : plotH);
          const val = maxAbs * tick;
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                className="stroke-[#E2E5DF] dark:stroke-[#233748]"
                strokeDasharray="2 3"
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-[#687783] dark:fill-[#8698A6] text-[10px] font-mono tabular-nums"
              >
                {val >= 1000 ? `${(val / 1000).toFixed(1)}k` : val.toFixed(0)}
              </text>
            </g>
          );
        })}

        {recent.map((item, idx) => {
          const cx = padL + slotW * idx + slotW / 2;
          const barH = Math.abs(item.resultado) * posScale;
          const isPos = item.resultado >= 0;
          const y = isPos ? zeroY - barH : zeroY;
          const active = hoveredIdx === null || hoveredIdx === idx;
          return (
            <g
              key={item.monthKey}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={padL + slotW * idx}
                y={padT}
                width={slotW}
                height={plotH}
                fill="transparent"
              />
              <rect
                x={cx - barW / 2}
                y={y}
                width={barW}
                height={Math.max(barH, 2)}
                rx={2}
                className={
                  isPos
                    ? 'fill-[#172A3A] dark:fill-[#45B698]'
                    : 'fill-[#C65C55] dark:fill-[#E27D76]'
                }
                opacity={active ? 1 : 0.35}
              />
              <text
                x={cx}
                y={height - 10}
                textAnchor="middle"
                className="fill-[#687783] dark:fill-[#8698A6] text-[10px] font-mono"
              >
                {item.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const RevenueEvolutionChart: React.FC<ChartProps> = ({ series }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const recent = series.slice(-14);

  if (recent.length === 0) {
    return (
      <div className="h-52 flex items-center justify-center text-sm text-[#687783] dark:text-[#8698A6]">
        Sem histórico suficiente.
      </div>
    );
  }

  let running = 0;
  const cumulative = recent.map((pt) => {
    running += pt.receitas;
    return { ...pt, acumulado: running };
  });

  const maxAcc = Math.max(...cumulative.map((d) => d.acumulado), 100);
  const width = 640;
  const height = 204;
  const padL = 56;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const coords = cumulative.map((d, idx) => {
    const x =
      cumulative.length === 1
        ? padL + plotW / 2
        : padL + (idx / (cumulative.length - 1)) * plotW;
    const y = padT + plotH - (d.acumulado / maxAcc) * plotH;
    return { x, y, ...d };
  });

  const linePath = coords
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(
    padT + plotH
  ).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

  const hovered = hoveredIdx !== null ? coords[hoveredIdx] : coords[coords.length - 1];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs min-h-[20px]">
        <span className="text-[#687783] dark:text-[#8698A6]">
          Acumulado nos últimos {recent.length} meses
        </span>
        {hovered && (
          <span className="font-mono tabular-nums font-semibold text-[#27836B] dark:text-[#45B698]">
            {hovered.label}: {formatBRL(hovered.acumulado)}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Evolução acumulada da receita"
        className="w-full h-52 overflow-visible"
      >
        <defs>
          <linearGradient id="revAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#27836B" stopOpacity="0.20" />
            <stop offset="100%" stopColor="#27836B" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((tick) => {
          const y = padT + plotH * (1 - tick);
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                className="stroke-[#E2E5DF] dark:stroke-[#233748]"
                strokeDasharray={tick === 0 ? undefined : '2 3'}
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-[#687783] dark:fill-[#8698A6] text-[10px] font-mono tabular-nums"
              >
                {((maxAcc * tick) / 1000).toFixed(1)}k
              </text>
            </g>
          );
        })}
        <path d={areaPath} fill="url(#revAreaGrad)" />
        <path
          d={linePath}
          fill="none"
          className="stroke-[#27836B] dark:stroke-[#45B698]"
          strokeWidth={2.25}
        />
        {coords.map((pt, idx) => {
          const isHovered = hoveredIdx === idx;
          return (
            <g
              key={pt.monthKey}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              <circle cx={pt.x} cy={pt.y} r={10} fill="transparent" />
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isHovered ? 4.5 : 3}
                className="fill-[#27836B] dark:fill-[#45B698] stroke-white dark:stroke-[#12202B]"
                strokeWidth={1.5}
              />
              {(idx % 2 === 0 || idx === coords.length - 1) && (
                <text
                  x={pt.x}
                  y={height - 8}
                  textAnchor="middle"
                  className="fill-[#687783] dark:fill-[#8698A6] text-[10px] font-mono"
                >
                  {pt.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const ExpenseCategoryChart: React.FC<{ categories: CategoryBreakdownItem[] }> = ({
  categories,
}) => {
  if (categories.length === 0) {
    return (
      <div className="py-10 text-center text-sm text-[#687783] dark:text-[#8698A6]">
        Nenhuma despesa registrada.
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      {categories.map((cat) => (
        <div key={cat.category} className="space-y-1.5">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="font-medium text-[#172A3A] dark:text-[#EFF2EF] truncate">
              {cat.category}{' '}
              <span className="text-[#687783] dark:text-[#8698A6] font-normal">
                · {cat.count} {cat.count === 1 ? 'lançamento' : 'lançamentos'}
              </span>
            </span>
            <span className="font-mono tabular-nums font-medium text-[#172A3A] dark:text-[#EFF2EF] shrink-0">
              {formatBRL(cat.amount)}{' '}
              <span className="text-[#687783] dark:text-[#8698A6]">
                ({cat.percent.toFixed(1)}%)
              </span>
            </span>
          </div>
          <div className="w-full h-2 bg-[#F3F4F1] dark:bg-[#172937] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#263F50] dark:bg-[#CFA262] rounded-full"
              style={{ width: `${Math.max(cat.percent, 2)}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
};

export const OccupancyDonutChart: React.FC<{
  occupied: number;
  available: number;
  maintenance: number;
}> = ({ occupied, available, maintenance }) => {
  const total = Math.max(occupied + available + maintenance, 1);
  const pct = Math.round((occupied / total) * 100);
  const r = 46;
  const c = 2 * Math.PI * r;
  const occLen = (occupied / total) * c;
  const availLen = (available / total) * c;
  const maintLen = (maintenance / total) * c;

  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-6">
      <div className="relative w-32 h-32 shrink-0">
        <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90" role="img" aria-label={`Taxa de ocupação ${pct}%`}>
          <circle
            cx="60"
            cy="60"
            r={r}
            fill="none"
            strokeWidth="12"
            className="stroke-[#F3F4F1] dark:stroke-[#172937]"
          />
          {occupied > 0 && (
            <circle
              cx="60"
              cy="60"
              r={r}
              fill="none"
              strokeWidth="12"
              strokeDasharray={`${occLen} ${c}`}
              className="stroke-[#27836B] dark:stroke-[#45B698]"
            />
          )}
          {available > 0 && (
            <circle
              cx="60"
              cy="60"
              r={r}
              fill="none"
              strokeWidth="12"
              strokeDasharray={`${availLen} ${c}`}
              strokeDashoffset={-occLen}
              className="stroke-[#B78A4A] dark:stroke-[#CFA262]"
            />
          )}
          {maintenance > 0 && (
            <circle
              cx="60"
              cy="60"
              r={r}
              fill="none"
              strokeWidth="12"
              strokeDasharray={`${maintLen} ${c}`}
              strokeDashoffset={-(occLen + availLen)}
              className="stroke-[#687783]"
            />
          )}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-xl font-bold font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF]">
            {pct}%
          </span>
          <span className="text-[11px] text-[#687783] dark:text-[#8698A6]">Ocupação</span>
        </div>
      </div>

      <div className="flex-1 divide-y divide-[#E2E5DF] dark:divide-[#233748] text-sm">
        <div className="py-2 flex items-center justify-between">
          <span className="inline-flex items-center gap-2 text-[#435666] dark:text-[#B7C4CE]">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-[#27836B]" />
            Ocupadas
          </span>
          <span className="font-mono tabular-nums font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
            {occupied}
          </span>
        </div>
        <div className="py-2 flex items-center justify-between">
          <span className="inline-flex items-center gap-2 text-[#435666] dark:text-[#B7C4CE]">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-[#B78A4A]" />
            Disponíveis
          </span>
          <span className="font-mono tabular-nums font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
            {available}
          </span>
        </div>
        <div className="py-2 flex items-center justify-between">
          <span className="inline-flex items-center gap-2 text-[#435666] dark:text-[#B7C4CE]">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-[#687783]" />
            Manutenção
          </span>
          <span className="font-mono tabular-nums font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
            {maintenance}
          </span>
        </div>
      </div>
    </div>
  );
};

export const PendingBreakdownChart: React.FC<{
  receitasPendentes: number;
  despesasPendentes: number;
}> = ({ receitasPendentes, despesasPendentes }) => {
  const total = Math.max(receitasPendentes + despesasPendentes, 1);
  const recPct = (receitasPendentes / total) * 100;
  const despPct = (despesasPendentes / total) * 100;
  const saldoPrevisto = receitasPendentes - despesasPendentes;

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="text-[#435666] dark:text-[#B7C4CE]">Receitas a receber</span>
          <span className="font-mono tabular-nums font-semibold text-[#27836B] dark:text-[#45B698]">
            {formatBRL(receitasPendentes)}
          </span>
        </div>
        <div className="w-full h-2.5 bg-[#F3F4F1] dark:bg-[#172937] rounded-full overflow-hidden">
          <div className="h-full bg-[#27836B] rounded-full" style={{ width: `${recPct}%` }} />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="text-[#435666] dark:text-[#B7C4CE]">Despesas a pagar</span>
          <span className="font-mono tabular-nums font-semibold text-[#C65C55] dark:text-[#E27D76]">
            {formatBRL(despesasPendentes)}
          </span>
        </div>
        <div className="w-full h-2.5 bg-[#F3F4F1] dark:bg-[#172937] rounded-full overflow-hidden">
          <div className="h-full bg-[#C65C55] rounded-full" style={{ width: `${despPct}%` }} />
        </div>
      </div>

      <div className="pt-3 border-t border-[#E2E5DF] dark:border-[#233748] flex items-center justify-between text-sm">
        <span className="text-[#435666] dark:text-[#B7C4CE]">Saldo líquido previsto a vencer</span>
        <span
          className={`font-mono tabular-nums font-bold ${
            saldoPrevisto >= 0
              ? 'text-[#172A3A] dark:text-[#EFF2EF]'
              : 'text-[#C65C55] dark:text-[#E27D76]'
          }`}
        >
          {formatBRL(saldoPrevisto)}
        </span>
      </div>
    </div>
  );
};
