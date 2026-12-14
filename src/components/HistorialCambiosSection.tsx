import { History } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import {
  formatearFechaHoraDdMmAaaa,
  formatearNumeroHistorialBp,
  formatearNumeroHistorialCentavos,
  formatearVariacionPctDecimas,
} from '../db/historialDb';
import type { CambioHistorial, TipoCambioHistorial } from '../types/modelo';

interface HistorialCambiosSectionProps {
  historial: CambioHistorial[];
}

type FiltroHistorial = 'TODOS' | TipoCambioHistorial;

const FILTROS: Array<{ id: FiltroHistorial; label: string }> = [
  { id: 'TODOS', label: 'Todos' },
  { id: 'precio', label: 'Precios' },
  { id: 'costo', label: 'Costos' },
  { id: 'tasa', label: 'Tasas' },
  { id: 'ajuste', label: 'Ajustes' },
];

const TAMANO_PAGINA = 50;

function describirCambioLinea1(item: CambioHistorial): {
  titulo: string;
  variacion: string | null;
  decimas: number | null;
} {
  const ant =
    item.escala === 'bp'
      ? formatearNumeroHistorialBp(item.valor_anterior)
      : formatearNumeroHistorialCentavos(item.valor_anterior);
  const nvo =
    item.escala === 'bp'
      ? formatearNumeroHistorialBp(item.valor_nuevo)
      : formatearNumeroHistorialCentavos(item.valor_nuevo);

  const mismaMoneda = (item.moneda_anterior ?? null) === (item.moneda_nueva ?? null);
  const moneda = item.moneda_nueva ?? 'CUP';

  let detalleValores = `${ant} → ${nvo}`;
  if (item.escala === 'centavos') {
    detalleValores = mismaMoneda
      ? `${ant} → ${nvo} ${moneda}`
      : `${ant} ${item.moneda_anterior ?? ''} → ${nvo} ${item.moneda_nueva ?? ''}`.trim();
  }

  let titulo = '';
  switch (item.tipo) {
    case 'precio':
      titulo = `Precio · ${item.producto_nombre ?? item.objeto}: ${detalleValores}`;
      break;
    case 'costo':
      titulo = `Costo · ${item.producto_nombre ?? item.objeto}: ${detalleValores}`;
      break;
    case 'tasa':
      titulo = `Tasa ${item.objeto}: ${detalleValores}`;
      break;
    case 'ajuste':
      titulo = `Ajuste · ${item.objeto}: ${detalleValores}`;
      break;
  }

  return {
    titulo,
    variacion: formatearVariacionPctDecimas(item.variacion_pct_decimas),
    decimas: item.variacion_pct_decimas,
  };
}

function describirLinea2(item: CambioHistorial): string {
  const fechaHora = formatearFechaHoraDdMmAaaa(item.fecha_hora_iso);
  if (item.origen === 'Automático elTOQUE') {
    return `Automático (elTOQUE) · ${fechaHora}`;
  }
  return `${item.origen} · ${item.rol} · ${fechaHora}`;
}

interface ResumenMoneda {
  moneda: string;
  cambios: number;
  primero: CambioHistorial;
  ultimo: CambioHistorial;
  minimo: number;
  maximo: number;
  decimasTotal: number | null;
}

interface ResumenElToque {
  ultimaIso: string;
  total: number;
  monedas: ResumenMoneda[];
  detalle: CambioHistorial[];
}

/** Junta TODOS los cambios automáticos de tasas de elTOQUE en un solo resumen (los datos no se borran). */
function armarResumenElToque(items: CambioHistorial[]): ResumenElToque | null {
  const auto = items
    .filter((i) => i.tipo === 'tasa' && i.origen === 'Automático elTOQUE')
    .sort((a, b) => a.fecha_hora_iso.localeCompare(b.fecha_hora_iso));
  if (auto.length === 0) return null;
  const porMoneda = new Map<string, CambioHistorial[]>();
  for (const i of auto) {
    const lista = porMoneda.get(i.objeto) ?? [];
    lista.push(i);
    porMoneda.set(i.objeto, lista);
  }
  const monedas: ResumenMoneda[] = [...porMoneda.entries()].map(([moneda, lista]) => {
    const primero = lista[0];
    const ultimo = lista[lista.length - 1];
    const valores = lista.flatMap((x) => [x.valor_anterior, x.valor_nuevo]);
    const base = primero.valor_anterior;
    return {
      moneda,
      cambios: lista.length,
      primero,
      ultimo,
      minimo: Math.min(...valores),
      maximo: Math.max(...valores),
      decimasTotal: base > 0 ? Math.round(((ultimo.valor_nuevo - base) * 1000) / base) : null,
    };
  });
  return {
    ultimaIso: auto[auto.length - 1].fecha_hora_iso,
    total: auto.length,
    monedas,
    detalle: [...auto].reverse(),
  };
}

export const HistorialCambiosSection: React.FC<HistorialCambiosSectionProps> = ({
  historial,
}) => {
  const [filtro, setFiltro] = useState<FiltroHistorial>('TODOS');
  const [limite, setLimite] = useState<number>(TAMANO_PAGINA);

  const [verDetalleToque, setVerDetalleToque] = useState(false);

  const resumenToque = useMemo(() => armarResumenElToque(historial), [historial]);

  type Fila =
    | { tipo: 'cambio'; item: CambioHistorial; iso: string }
    | { tipo: 'resumen'; iso: string };

  const filtrados = useMemo<Fila[]>(() => {
    const base = historial.filter(
      (i) => !(i.tipo === 'tasa' && i.origen === 'Automático elTOQUE')
    );
    const filas: Fila[] = base
      .filter((item) => filtro === 'TODOS' || item.tipo === filtro)
      .map((item) => ({ tipo: 'cambio', item, iso: item.fecha_hora_iso }));
    if (resumenToque && (filtro === 'TODOS' || filtro === 'tasa')) {
      filas.push({ tipo: 'resumen', iso: resumenToque.ultimaIso });
    }
    return filas.sort((a, b) => b.iso.localeCompare(a.iso));
  }, [historial, filtro, resumenToque]);

  const visibles = useMemo(() => filtrados.slice(0, limite), [filtrados, limite]);
  const hayMas = filtrados.length > visibles.length;

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
      <div className="flex items-center gap-2">
        <History className="h-5 w-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Historial de cambios
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Registro automático de precios, costos, tasas y ajustes que afectan precios.
          </p>
        </div>
      </div>

      {/* Filtros */}
      <div className="flex flex-wrap gap-1.5">
        {FILTROS.map((f) => {
          const activo = filtro === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                setFiltro(f.id);
                setLimite(TAMANO_PAGINA);
              }}
              className={`min-h-[36px] px-3 rounded-xl border text-xs font-bold transition ${
                activo
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
              }`}
            >
              {f.label}
            </button>
          );
        })}
      </div>

      {visibles.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
          Todavía no hay cambios registrados.
        </p>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {visibles.map((fila) => {
            if (fila.tipo === 'resumen') {
              if (!resumenToque) return null;
              return (
                <div key="resumen-eltoque" className="py-2.5 space-y-1.5 min-w-0">
                  <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                    Tasas automáticas de elTOQUE · {resumenToque.total} cambios
                  </p>
                  {resumenToque.monedas.map((m) => {
                    const dec = m.decimasTotal;
                    const color =
                      dec !== null && dec > 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : dec !== null && dec < 0
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-slate-500 dark:text-slate-400';
                    return (
                      <p
                        key={m.moneda}
                        className="text-[11px] sm:text-xs text-slate-700 dark:text-slate-300 tabular-nums break-words"
                      >
                        <span className="font-bold">{m.moneda}</span>: ahora{' '}
                        {formatearNumeroHistorialCentavos(m.ultimo.valor_nuevo)} CUP · mín{' '}
                        {formatearNumeroHistorialCentavos(m.minimo)} · máx{' '}
                        {formatearNumeroHistorialCentavos(m.maximo)} · {m.cambios}{' '}
                        {m.cambios === 1 ? 'cambio' : 'cambios'}
                        {dec !== null && (
                          <span className={`ml-1 font-extrabold ${color}`}>
                            ({formatearVariacionPctDecimas(dec)} en total)
                          </span>
                        )}
                      </p>
                    );
                  })}
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    Último cambio: {formatearFechaHoraDdMmAaaa(resumenToque.ultimaIso)}
                  </p>
                  <button
                    type="button"
                    onClick={() => setVerDetalleToque((v) => !v)}
                    className="min-h-[32px] text-[11px] font-bold text-emerald-700 dark:text-emerald-400 underline"
                  >
                    {verDetalleToque ? 'Ocultar detalle' : 'Ver detalle'}
                  </button>
                  {verDetalleToque && (
                    <div className="max-h-64 overflow-y-auto rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1 divide-y divide-slate-200 dark:divide-slate-700">
                      {resumenToque.detalle.map((d) => (
                        <p
                          key={d.id}
                          className="py-1.5 text-[11px] text-slate-700 dark:text-slate-300 tabular-nums break-words"
                        >
                          {d.objeto}: {formatearNumeroHistorialCentavos(d.valor_anterior)} →{' '}
                          {formatearNumeroHistorialCentavos(d.valor_nuevo)} ·{' '}
                          {formatearFechaHoraDdMmAaaa(d.fecha_hora_iso)}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              );
            }
            const item = fila.item;
            const { titulo, variacion, decimas } = describirCambioLinea1(item);
            const linea2 = describirLinea2(item);
            const colorVariacion =
              decimas !== null && decimas > 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : decimas !== null && decimas < 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-500 dark:text-slate-400';

            return (
              <div key={item.id} className="py-2.5 space-y-0.5 min-w-0">
                <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white tabular-nums break-words">
                  <span>{titulo}</span>
                  {variacion && (
                    <span className={`ml-1.5 font-extrabold ${colorVariacion}`}>
                      ({variacion})
                    </span>
                  )}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums break-words">
                  {linea2}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {hayMas && (
        <button
          type="button"
          onClick={() => setLimite((n) => n + TAMANO_PAGINA)}
          className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100"
        >
          Ver más ({filtrados.length - visibles.length} restantes)
        </button>
      )}
    </section>
  );
};
