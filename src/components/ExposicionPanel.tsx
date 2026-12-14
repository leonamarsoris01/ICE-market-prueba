import { Scale } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { cargarEstadoCompleto } from '../db/indexedDb';
import { calcularStockPorProducto } from '../lib/calculos';
import type { CajaGeneral } from '../lib/cajaGeneral';
import { convertirACupCentavos, formatearMoneda } from '../lib/dinero';
import type { Moneda, TasasSnapshot } from '../types/modelo';

const DIVISAS: Moneda[] = ['USD', 'EUR', 'MLC'];
const cup = (c: number) => formatearMoneda(c, 'CUP');
const signo = (c: number) => `${c >= 0 ? '+' : '−'}${cup(Math.abs(c))}`;

export interface FilaExposicion {
  moneda: Moneda;
  efectivoDivisa: number; // centavos de la divisa (caja general)
  inventarioDivisa: number; // costo de reponer el stock, en esa divisa
  efectivoCup: number;
  inventarioCup: number;
}

export interface Exposicion {
  filas: FilaExposicion[];
  totalEfectivoCup: number;
  totalInventarioCup: number;
  /** Efecto neto en CUP si todas las divisas suben `pct` %: lo que vale tu dinero menos lo que cuesta más reponer. */
  efectoNeto: (pct: number) => { efectivo: number; inventario: number; neto: number };
}

export function calcularExposicion(params: {
  saldos: CajaGeneral['saldos'];
  tasas: TasasSnapshot;
  inventarioPorDivisa: Partial<Record<Moneda, number>>;
}): Exposicion {
  const filas: FilaExposicion[] = DIVISAS.map((m) => {
    const efectivoDivisa = params.saldos[m]?.total ?? 0;
    const inventarioDivisa = params.inventarioPorDivisa[m] ?? 0;
    return {
      moneda: m,
      efectivoDivisa,
      inventarioDivisa,
      efectivoCup: convertirACupCentavos(efectivoDivisa, m, params.tasas),
      inventarioCup: convertirACupCentavos(inventarioDivisa, m, params.tasas),
    };
  }).filter((f) => f.efectivoDivisa !== 0 || f.inventarioDivisa !== 0);
  const totalEfectivoCup = filas.reduce((a, f) => a + f.efectivoCup, 0);
  const totalInventarioCup = filas.reduce((a, f) => a + f.inventarioCup, 0);
  return {
    filas,
    totalEfectivoCup,
    totalInventarioCup,
    efectoNeto: (pct) => {
      const efectivo = Math.round((totalEfectivoCup * pct) / 100);
      const inventario = -Math.round((totalInventarioCup * pct) / 100);
      return { efectivo, inventario, neto: efectivo + inventario };
    },
  };
}

export function ExposicionPanel({ saldos }: { saldos: CajaGeneral['saldos'] }) {
  const [exp, setExp] = useState<Exposicion | null>(null);
  useEffect(() => {
    let vivo = true;
    cargarEstadoCompleto()
      .then((e) => {
        if (!vivo) return;
        const stock = calcularStockPorProducto(e.movimientosInventario);
        const inv: Partial<Record<Moneda, number>> = {};
        for (const p of e.productos) {
          if (!p.activo || p.moneda_costo === 'CUP' || !(p.costo_reposicion_centavos > 0)) continue;
          const s = Math.max(0, stock.get(p.id) ?? 0);
          inv[p.moneda_costo] = (inv[p.moneda_costo] ?? 0) + Math.round((p.costo_reposicion_centavos * s) / 1000);
        }
        setExp(calcularExposicion({ saldos, tasas: e.configuracion.tasas_actuales, inventarioPorDivisa: inv }));
      })
      .catch(() => undefined);
    return () => { vivo = false; };
  }, [saldos]);
  if (!exp) return null;
  if (exp.filas.length === 0)
    return (
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
        <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5"><Scale className="h-4 w-4" /> Riesgo por la tasa</h3>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">No tienes dinero en divisas ni mercancía que se compre en divisas: la tasa no te afecta por ahora.</p>
      </section>
    );
  const e10 = exp.efectoNeto(10);
  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
      <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5"><Scale className="h-4 w-4" /> Riesgo por la tasa</h3>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-xs tabular-nums">
        {exp.filas.map((f) => (
          <li key={f.moneda} className="py-1.5">
            <div className="flex justify-between"><span className="font-bold text-slate-900 dark:text-white">{f.moneda} en caja</span><span>{formatearMoneda(f.efectivoDivisa, f.moneda)} ≈ {cup(f.efectivoCup)}</span></div>
            <div className="flex justify-between text-slate-600 dark:text-slate-400"><span>Mercancía que se repone en {f.moneda}</span><span>{formatearMoneda(f.inventarioDivisa, f.moneda)} ≈ {cup(f.inventarioCup)}</span></div>
          </li>
        ))}
      </ul>
      <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 p-2.5 text-xs space-y-0.5 tabular-nums">
        <p className="font-bold text-slate-800 dark:text-slate-100">Si las divisas suben 10 % frente al CUP:</p>
        <div className="flex justify-between"><span className="text-slate-600 dark:text-slate-400">Tu dinero en divisas vale</span><b className="text-emerald-700 dark:text-emerald-400">{signo(e10.efectivo)}</b></div>
        <div className="flex justify-between"><span className="text-slate-600 dark:text-slate-400">Reponer la mercancía cuesta</span><b className="text-red-600 dark:text-red-400">{signo(e10.inventario)}</b></div>
        <div className="flex justify-between border-t border-slate-200 dark:border-slate-800 pt-0.5"><span className="font-bold">Efecto neto</span><b>{signo(e10.neto)}</b></div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-0.5">Si baja 10 %, el efecto es el contrario.</p>
      </div>
      <p className="text-[10px] text-slate-500 dark:text-slate-400">
        {e10.neto >= 0
          ? 'Tienes más dinero en divisas del que cuesta reponer tu mercancía: una subida de la tasa te favorece y una bajada te perjudica.'
          : 'Tu mercancía en divisas pesa más que tu dinero en divisas: una subida de la tasa te perjudica porque reponer sale más caro.'}
      </p>
    </section>
  );
}
