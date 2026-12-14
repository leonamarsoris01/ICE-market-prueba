import { UserX } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { cargarEstadoCompleto } from '../db/indexedDb';
import { convertirACupCentavos, formatearMoneda } from '../lib/dinero';
import { hoyCuba, sumarDias } from '../lib/gastos';
import { apiFetch } from '../lib/servidor';
import type { Moneda, TasasSnapshot } from '../types/modelo';

const cup = (c: number) => formatearMoneda(c, 'CUP');
const MONEDAS: Moneda[] = ['CUP', 'USD', 'EUR', 'MLC'];

export interface TurnoCierre {
  usuario_id: string;
  usuario_nombre: string;
  rol?: string;
  estado: string;
  diferencia?: Partial<Record<Moneda, number>> | null;
}

export interface FilaDescuadre {
  usuario_id: string;
  nombre: string;
  cierres: number;
  conDescuadre: number;
  faltanteCup: number; // positivo = dinero que faltó
  sobranteCup: number;
  peorFaltanteCup: number;
  recurrente: boolean;
}

/** Pura: agrupa por persona los turnos CERRADOS. Diferencia = contado − esperado (negativa = faltó dinero). */
export function calcularDescuadres(turnos: TurnoCierre[], tasas: TasasSnapshot): FilaDescuadre[] {
  const mapa = new Map<string, FilaDescuadre>();
  for (const t of turnos) {
    if (t.estado !== 'CERRADO' || !t.diferencia) continue;
    let f = mapa.get(t.usuario_id);
    if (!f) {
      f = { usuario_id: t.usuario_id, nombre: t.usuario_nombre, cierres: 0, conDescuadre: 0, faltanteCup: 0, sobranteCup: 0, peorFaltanteCup: 0, recurrente: false };
      mapa.set(t.usuario_id, f);
    }
    f.cierres += 1;
    let netoCup = 0;
    let hay = false;
    for (const m of MONEDAS) {
      const d = t.diferencia[m] ?? 0;
      if (d === 0) continue;
      hay = true;
      netoCup += d < 0 ? -convertirACupCentavos(-d, m, tasas) : convertirACupCentavos(d, m, tasas);
    }
    if (!hay) continue;
    f.conDescuadre += 1;
    if (netoCup < 0) {
      f.faltanteCup += -netoCup;
      f.peorFaltanteCup = Math.max(f.peorFaltanteCup, -netoCup);
    } else if (netoCup > 0) f.sobranteCup += netoCup;
  }
  const filas = [...mapa.values()];
  for (const f of filas) f.recurrente = f.conDescuadre >= 3 && f.conDescuadre * 100 >= f.cierres * 30;
  return filas.sort((a, b) => b.faltanteCup - a.faltanteCup || b.conDescuadre - a.conDescuadre);
}

export function DescuadresPanel() {
  const [filas, setFilas] = useState<FilaDescuadre[] | null>(null);
  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const desde = sumarDias(hoyCuba(), -89);
        const [resp, estado] = await Promise.all([apiFetch(`/turnos?limite=200&desde=${desde}`, { cache: 'no-store' }), cargarEstadoCompleto()]);
        const cuerpo = (await resp.json().catch(() => null)) as { turnos?: TurnoCierre[] } | null;
        if (!resp.ok || !cuerpo?.turnos) return;
        if (vivo) setFilas(calcularDescuadres(cuerpo.turnos, estado.configuracion.tasas_actuales));
      } catch {
        /* sin conexión: el panel simplemente no aparece */
      }
    })();
    return () => { vivo = false; };
  }, []);
  if (!filas) return null;
  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
      <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
        <UserX className="h-4 w-4" /> Descuadres de caja por persona (últimos 90 días)
      </h3>
      {filas.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">Todavía no hay cajas cerradas para comparar.</p>
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {filas.map((f) => (
            <li key={f.usuario_id} className="py-1.5 text-xs">
              <div className="flex justify-between gap-2">
                <span className="font-bold text-slate-900 dark:text-white truncate">{f.nombre}</span>
                <span className={`font-extrabold ${f.recurrente ? 'text-red-600 dark:text-red-400' : f.conDescuadre > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                  {f.conDescuadre === 0 ? 'Sin descuadres' : `${f.conDescuadre} de ${f.cierres} cierres`}
                </span>
              </div>
              {f.conDescuadre > 0 && (
                <p className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                  Faltó en total {cup(f.faltanteCup)} · sobró {cup(f.sobranteCup)}
                  {f.peorFaltanteCup > 0 ? ` · el peor día faltó ${cup(f.peorFaltanteCup)}` : ''}
                </p>
              )}
              {f.recurrente && <p className="text-[11px] font-bold text-red-600 dark:text-red-400">Se repite: conviene hablar con esta persona o revisar cómo cuenta.</p>}
            </li>
          ))}
        </ul>
      )}
      <p className="text-[10px] text-slate-500 dark:text-slate-400">Valores en CUP a la tasa de hoy. "Se repite" = 3 o más descuadres y al menos 30 % de sus cierres. Un sobrante también es un error de conteo o de cobro.</p>
    </section>
  );
}
