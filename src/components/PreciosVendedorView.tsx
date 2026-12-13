import { Search, X } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { calcularStockPorProducto } from '../lib/calculos';
import {
  calcularSubtotalCupCentavos,
  convertirDesdeCupCentavos,
  formatearCantidad,
  formatearMoneda,
} from '../lib/dinero';
import {
  MONEDAS,
  type Configuracion,
  type Moneda,
  type MovimientoInventario,
  type Producto,
} from '../types/modelo';

interface PreciosVendedorViewProps {
  configuracion: Configuracion;
  productos: Producto[];
  movimientosInventario: MovimientoInventario[];
}

export const PreciosVendedorView: React.FC<PreciosVendedorViewProps> = ({
  configuracion,
  productos,
  movimientosInventario,
}) => {
  const [busqueda, setBusqueda] = useState('');
  const [monedaVista, setMonedaVista] = useState<Moneda>('CUP');

  const stockMapa = useMemo(
    () => calcularStockPorProducto(movimientosInventario),
    [movimientosInventario]
  );

  const productosActivos = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return productos.filter((p) => {
      if (!p.activo) return false;
      if (!q) return true;
      return (
        p.nombre.toLowerCase().includes(q) ||
        (p.atajo && p.atajo.toLowerCase().includes(q)) ||
        p.categoria.toLowerCase().includes(q)
      );
    });
  }, [productos, busqueda]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="px-3 pt-3 pb-2 space-y-2.5 shrink-0">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Lista de precios</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Solo lectura · Precios calculados según la tasa vigente
          </p>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Buscar artículo..."
            className="w-full min-h-[48px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-11 pr-11 text-base text-slate-900 dark:text-white"
          />
          {busqueda && (
            <button
              type="button"
              onClick={() => setBusqueda('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500"
              aria-label="Limpiar búsqueda"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-4 gap-1.5 rounded-2xl bg-slate-200/70 dark:bg-slate-800 p-1">
          {MONEDAS.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMonedaVista(m)}
              className={`min-h-[42px] rounded-xl text-sm font-bold transition ${
                monedaVista === m
                  ? 'bg-slate-900 text-white dark:bg-emerald-600'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-4">
        {productosActivos.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-sm text-slate-500 dark:text-slate-400">
            No hay productos disponibles.
          </div>
        ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          {productosActivos.map((p) => {
            const stock = stockMapa.get(p.id) ?? 0;
            const cup = calcularSubtotalCupCentavos(
              1000,
              p.precio_venta_centavos,
              p.moneda_precio,
              configuracion.tasas_actuales
            );
            const precioMostrado = convertirDesdeCupCentavos(
              cup,
              monedaVista,
              configuracion.tasas_actuales
            );

            return (
              <div key={p.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0">
                  <p className="font-bold text-slate-900 dark:text-white truncate">{p.nombre}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {p.categoria} · Disponible:{' '}
                    {stock <= 0 ? 'Sin stock' : formatearCantidad(stock, p.unidad)}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-base font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    {formatearMoneda(precioMostrado, monedaVista)}
                  </p>
                  <p className="text-xs text-slate-400 tabular-nums">por {p.unidad}</p>
                </div>
              </div>
            );
          })}
        </div>
        )}
      </div>
    </div>
  );
};
