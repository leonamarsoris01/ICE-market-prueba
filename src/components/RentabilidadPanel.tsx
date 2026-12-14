import { AlertTriangle, TrendingUp } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { calcularStockPorProducto } from '../lib/calculos';
import { cargarEstadoCompleto } from '../db/indexedDb';
import { convertirACupCentavos, formatearMoneda } from '../lib/dinero';
import { calcularPrecioSugeridoCupCentavos, obtenerParametrosPrecios } from '../lib/preciosSugeridos';

const cup = (c: number) => formatearMoneda(c, 'CUP');

interface FilaProd {
  id: string;
  nombre: string;
  costoCup: number;
  precioCup: number;
  margenBp: number; // sobre el precio de venta
  sugeridoCup: number;
  stock: number;
}

interface Resultado {
  perdida: FilaProd[];
  bajo: FilaProd[];
  capitalCup: number;
  capitalParado: Array<{ nombre: string; valorCup: number }>;
  margenDeseadoBp: number;
}

/** Lógica pura y comprobable: todo con el costo de REPOSICIÓN a la tasa de hoy. */
export function analizarRentabilidad(estado: Awaited<ReturnType<typeof cargarEstadoCompleto>>): Resultado {
  const cfg = estado.configuracion;
  const tasas = cfg.tasas_actuales;
  const par = obtenerParametrosPrecios(cfg);
  const stockMapa = calcularStockPorProducto(estado.movimientosInventario);
  const perdida: FilaProd[] = [];
  const bajo: FilaProd[] = [];
  const valores: Array<{ nombre: string; valorCup: number }> = [];
  let capitalCup = 0;
  for (const p of estado.productos) {
    if (!p.activo) continue;
    if (!(p.costo_reposicion_centavos > 0) || !(p.precio_venta_centavos > 0)) continue;
    const costo = convertirACupCentavos(p.costo_reposicion_centavos, p.moneda_costo, tasas) + Math.max(0, p.gastos_por_unidad_cup_centavos ?? 0);
    const precio = convertirACupCentavos(p.precio_venta_centavos, p.moneda_precio, tasas);
    if (!(costo > 0) || !(precio > 0)) continue;
    const stock = Math.max(0, stockMapa.get(p.id) ?? 0);
    const sug = calcularPrecioSugeridoCupCentavos({
      costoReposicionCentavos: p.costo_reposicion_centavos, monedaCosto: p.moneda_costo,
      gastosPorUnidadCupCentavos: p.gastos_por_unidad_cup_centavos ?? 0, tasas,
      impuestoBp: par.impuesto_ventas_bp, margenBp: par.margen_deseado_bp, redondeoCup: par.redondeo_precio_cup,
    });
    const margenBp = Math.round(((precio - costo) * 10000) / precio);
    const fila: FilaProd = { id: p.id, nombre: p.nombre, costoCup: costo, precioCup: precio, margenBp, sugeridoCup: sug.ok ? sug.precioSugeridoCentavos : 0, stock };
    if (precio < costo) perdida.push(fila);
    else if (margenBp < par.margen_deseado_bp) bajo.push(fila);
    const valor = Math.round((costo * stock) / 1000);
    capitalCup += valor;
    if (valor > 0) valores.push({ nombre: p.nombre, valorCup: valor });
  }
  perdida.sort((a, b) => a.margenBp - b.margenBp);
  bajo.sort((a, b) => a.margenBp - b.margenBp);
  valores.sort((a, b) => b.valorCup - a.valorCup);
  return { perdida, bajo, capitalCup, capitalParado: valores.slice(0, 5), margenDeseadoBp: par.margen_deseado_bp };
}

const pct = (bp: number) => `${(bp / 100).toFixed(1).replace('.', ',')} %`;

export function RentabilidadPanel() {
  const [r, setR] = useState<Resultado | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let vivo = true;
    cargarEstadoCompleto()
      .then((e) => { if (vivo) setR(analizarRentabilidad(e)); })
      .catch(() => { if (vivo) setError(true); });
    return () => { vivo = false; };
  }, []);
  if (error) return null;
  if (!r) return null;
  const Fila = ({ f }: { f: FilaProd }) => (
    <li className="py-1.5 text-xs">
      <div className="flex justify-between gap-2">
        <span className="font-bold text-slate-900 dark:text-white truncate">{f.nombre}</span>
        <span className={`tabular-nums font-extrabold ${f.margenBp < 0 ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>margen {pct(f.margenBp)}</span>
      </div>
      <p className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
        Cuesta reponerlo {cup(f.costoCup)} · lo vendes a {cup(f.precioCup)}
        {f.sugeridoCup > 0 ? ` · precio sugerido ${cup(f.sugeridoCup)}` : ''}
      </p>
    </li>
  );
  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
      <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
        <TrendingUp className="h-4 w-4" /> Rentabilidad (con el costo de reponer hoy)
      </h3>
      <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 p-2.5">
        <p className="text-[11px] text-slate-600 dark:text-slate-400">Dinero metido en mercancía (a costo de reposición)</p>
        <p className="text-base font-black tabular-nums text-slate-900 dark:text-white">{cup(r.capitalCup)}</p>
        {r.capitalParado.length > 0 && (
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Lo que más pesa: {r.capitalParado.map((x) => `${x.nombre} (${cup(x.valorCup)})`).join(', ')}
          </p>
        )}
      </div>
      {r.perdida.length > 0 ? (
        <div>
          <p className="text-xs font-extrabold text-red-600 dark:text-red-400 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> Se venden por debajo de lo que cuesta reponerlos</p>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">{r.perdida.map((f) => <Fila key={f.id} f={f} />)}</ul>
        </div>
      ) : (
        <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400">Ningún producto se vende por debajo de su costo de reposición.</p>
      )}
      {r.bajo.length > 0 && (
        <div>
          <p className="text-xs font-extrabold text-amber-700 dark:text-amber-400">Margen menor al deseado ({pct(r.margenDeseadoBp)})</p>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">{r.bajo.map((f) => <Fila key={f.id} f={f} />)}</ul>
        </div>
      )}
      <p className="text-[10px] text-slate-500 dark:text-slate-400">Margen = ganancia sobre el precio de venta. Para cambiar un precio, hazlo en Stock; esto solo te avisa.</p>
    </section>
  );
}
