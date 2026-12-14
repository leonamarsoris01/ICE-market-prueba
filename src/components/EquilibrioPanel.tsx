import { Target } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { formatearMoneda } from '../lib/dinero';
import { lunesActual, obtenerSemana, type CalculoSemana } from '../lib/sueldos';
import { sumarDias } from '../lib/gastos';

const cup = (c: number) => formatearMoneda(c, 'CUP');

export interface Equilibrio {
  semanas: number;
  ventasPromSemana: number;
  margenBp: number; // ganancia bruta (sin impuesto) sobre ventas
  fijosSemana: number; // gastos + sueldos base, promedio semanal
  gastosSemana: number;
  sueldosBaseSemana: number;
  equilibrioSemana: number | null; // null si con este margen nunca se cubre
  vendedores: number;
  metaPorVendedor: number | null;
}

/** Pura y comprobable. Recibe los cálculos semanales (ya con costo de reposición). */
export function calcularEquilibrio(calculos: CalculoSemana[]): Equilibrio {
  const n = calculos.length;
  const suma = (f: (c: CalculoSemana) => number) => calculos.reduce((a, c) => a + f(c), 0);
  const ventas = suma((c) => c.ventas_cup_centavos);
  const margenNeto = suma((c) => c.ventas_cup_centavos - c.costo_cup_centavos - c.impuesto_cup_centavos);
  const gastos = suma((c) => c.gastos_cup_centavos);
  const sueldosBase = suma((c) => c.filas.reduce((a, f) => a + f.base_cup_centavos, 0));
  const div = Math.max(1, n);
  const margenBp = ventas > 0 ? Math.round((margenNeto * 10000) / ventas) : 0;
  const fijosSemana = Math.round((gastos + sueldosBase) / div);
  const equilibrioSemana = margenBp > 0 ? Math.round((fijosSemana * 10000) / margenBp) : null;
  const ultima = calculos[calculos.length - 1];
  const vendedores = ultima ? ultima.filas.length : 0;
  return {
    semanas: n,
    ventasPromSemana: Math.round(ventas / div),
    margenBp,
    fijosSemana,
    gastosSemana: Math.round(gastos / div),
    sueldosBaseSemana: Math.round(sueldosBase / div),
    equilibrioSemana,
    vendedores,
    metaPorVendedor: equilibrioSemana !== null && vendedores > 0 ? Math.ceil(equilibrioSemana / vendedores) : null,
  };
}

export function EquilibrioPanel() {
  const [e, setE] = useState<Equilibrio | null>(null);
  const [fallo, setFallo] = useState(false);
  useEffect(() => {
    let vivo = true;
    const base = lunesActual();
    const lunes = [4, 3, 2, 1].map((k) => sumarDias(base, -7 * k));
    Promise.all(lunes.map((d) => obtenerSemana(d)))
      .then((rs) => { if (vivo) setE(calcularEquilibrio(rs.map((r) => (r.cierre ? r.cierre.datos : r.calculo)))); })
      .catch(() => { if (vivo) setFallo(true); });
    return () => { vivo = false; };
  }, []);
  if (fallo || !e) return null;
  const pct = `${(e.margenBp / 100).toFixed(1).replace('.', ',')} %`;
  const falta = e.equilibrioSemana !== null ? e.equilibrioSemana - e.ventasPromSemana : null;
  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
      <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
        <Target className="h-4 w-4" /> Punto de equilibrio (promedio de las últimas {e.semanas} semanas)
      </h3>
      <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 p-2.5 space-y-0.5 text-xs tabular-nums">
        <div className="flex justify-between"><span className="text-slate-600 dark:text-slate-400">Vendes por semana</span><b>{cup(e.ventasPromSemana)}</b></div>
        <div className="flex justify-between"><span className="text-slate-600 dark:text-slate-400">Ganancia bruta sobre lo vendido</span><b>{pct}</b></div>
        <div className="flex justify-between"><span className="text-slate-600 dark:text-slate-400">Gastos fijos por semana</span><b>{cup(e.gastosSemana)}</b></div>
        <div className="flex justify-between"><span className="text-slate-600 dark:text-slate-400">Sueldos base por semana</span><b>{cup(e.sueldosBaseSemana)}</b></div>
      </div>
      {e.equilibrioSemana === null ? (
        <p className="text-xs font-bold text-red-600 dark:text-red-400">
          Con el margen de estas semanas no hay venta que alcance: cada venta deja cero o pérdida. Primero corrige los precios (mira Rentabilidad).
        </p>
      ) : (
        <div className="space-y-0.5">
          <p className="text-xs text-slate-700 dark:text-slate-300">
            Para no perder necesitas vender <b className="tabular-nums">{cup(e.equilibrioSemana)}</b> por semana (≈ <span className="tabular-nums">{cup(Math.ceil(e.equilibrioSemana / 7))}</span> por día).
          </p>
          {falta !== null && (
            <p className={`text-xs font-bold ${falta > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
              {falta > 0 ? `Te faltan ${cup(falta)} por semana para llegar.` : `Pasas el equilibrio por ${cup(-falta)} por semana.`}
            </p>
          )}
          {e.metaPorVendedor !== null && (
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Con {e.vendedores} vendedor(es) con sueldo, una meta mínima razonable sería {cup(e.metaPorVendedor)} cada uno. Es solo una guía; la meta real la defines en Sueldos.
            </p>
          )}
        </div>
      )}
      <p className="text-[10px] text-slate-500 dark:text-slate-400">Cálculo con el costo de reposición. Si el negocio es nuevo o hay pocas ventas, el resultado es poco fiable.</p>
    </section>
  );
}
