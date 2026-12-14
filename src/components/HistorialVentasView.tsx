import { AlertTriangle, Ban, ChevronDown, ChevronUp, X } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { anularVenta } from '../db/indexedDb';
import {
  formatearCantidad,
  formatearCentavos,
  formatearMoneda,
  obtenerFechaHoraLocal,
} from '../lib/dinero';
import {
  FORMAS_PAGO,
  MONEDAS,
  type FormaPago,
  type Moneda,
  type MovimientoCaja,
  type UsuarioSesion,
  type Venta,
  type VentaItem,
} from '../types/modelo';

interface HistorialVentasViewProps {
  ventas: Venta[];
  ventaItems: VentaItem[];
  movimientosCaja: MovimientoCaja[];
  foliosServidor?: Record<string, number>;
  usuario: UsuarioSesion;
  onRefrescar: () => Promise<void>;
}

export const HistorialVentasView: React.FC<HistorialVentasViewProps> = ({
  ventas,
  ventaItems,
  movimientosCaja,
  foliosServidor,
  usuario,
  onRefrescar,
}) => {
  const { fecha: hoy } = obtenerFechaHoraLocal();
  const [subTab, setSubTab] = useState<'LISTA' | 'RESUMEN'>('LISTA');
  const [fechaFiltro, setFechaFiltro] = useState<string>(hoy);
  const [verTodasFechas, setVerTodasFechas] = useState(false);
  const [filtroEstado, setFiltroEstado] = useState<'TODAS' | 'COMPLETADA' | 'ANULADA'>('TODAS');
  const [expandidaId, setExpandidaId] = useState<string | null>(null);
  const [ventaAAnular, setVentaAAnular] = useState<Venta | null>(null);
  const [motivoAnulacion, setMotivoAnulacion] = useState('');
  const [errorAnulacion, setErrorAnulacion] = useState<string | null>(null);
  const [procesando, setProcesando] = useState(false);

  const itemsPorVenta = useMemo(() => {
    const map = new Map<string, VentaItem[]>();
    for (const item of ventaItems) {
      const lista = map.get(item.venta_id) ?? [];
      lista.push(item);
      map.set(item.venta_id, lista);
    }
    return map;
  }, [ventaItems]);

  const ventasFiltradas = useMemo(() => {
    return ventas.filter((v) => {
      if (!verTodasFechas && v.fecha !== fechaFiltro) return false;
      if (filtroEstado !== 'TODAS' && v.estado !== filtroEstado) return false;
      return true;
    });
  }, [ventas, verTodasFechas, fechaFiltro, filtroEstado]);

  // Resumen diario estricto para fechaFiltro
  const resumenDiario = useMemo(() => {
    const ventasDia = ventas.filter(
      (v) => v.fecha === fechaFiltro && v.estado === 'COMPLETADA'
    );

    let totalCup = 0;
    let costoCup = 0;
    let gastosOperativosCup = 0;
    let retirosDuenoCup = 0;

    const porFormaYMoneda = new Map<
      string,
      { forma: FormaPago; moneda: Moneda; cobrado: number; vuelto: number; ops: number }
    >();
    for (const fp of FORMAS_PAGO) {
      for (const m of MONEDAS) {
        porFormaYMoneda.set(`${fp}::${m}`, {
          forma: fp,
          moneda: m,
          cobrado: 0,
          vuelto: 0,
          ops: 0,
        });
      }
    }

    const porVendedor = new Map<
      string,
      { nombre: string; ventasCount: number; totalCup: number; efectivoCup: number; transfCup: number }
    >();

    const porProducto = new Map<
      string,
      {
        nombre: string;
        unidad: string;
        cantidadMilesimas: number;
        totalCup: number;
        costoCup: number;
      }
    >();

    for (const v of ventasDia) {
      totalCup += v.total_cup_centavos;
      costoCup += v.costo_total_cup_centavos;

      const vend = porVendedor.get(v.usuario_id) ?? {
        nombre: v.usuario_nombre,
        ventasCount: 0,
        totalCup: 0,
        efectivoCup: 0,
        transfCup: 0,
      };
      vend.ventasCount += 1;
      vend.totalCup += v.total_cup_centavos;

      for (const pago of v.pagos) {
        const entry = porFormaYMoneda.get(`${pago.forma_pago}::${pago.moneda}`);
        if (entry) {
          entry.cobrado += pago.importe_recibido_centavos;
          entry.ops += 1;
        }
        if (pago.forma_pago === 'EFECTIVO') {
          vend.efectivoCup += pago.equivalente_cup_centavos;
        } else {
          vend.transfCup += pago.equivalente_cup_centavos;
        }
      }

      if (v.vuelto && v.vuelto.importe_centavos > 0) {
        const entryVuelto = porFormaYMoneda.get(
          `${v.vuelto.forma_pago}::${v.vuelto.moneda}`
        );
        if (entryVuelto) {
          entryVuelto.vuelto += v.vuelto.importe_centavos;
        }
        vend.efectivoCup -= v.vuelto.equivalente_cup_centavos;
      }

      porVendedor.set(v.usuario_id, vend);

      const items = itemsPorVenta.get(v.id) ?? [];
      for (const it of items) {
        const prod = porProducto.get(it.producto_id) ?? {
          nombre: it.producto_nombre_snapshot,
          unidad: it.unidad_snapshot,
          cantidadMilesimas: 0,
          totalCup: 0,
          costoCup: 0,
        };
        prod.cantidadMilesimas += it.cantidad_milesimas;
        prod.totalCup += it.subtotal_cup_centavos;
        prod.costoCup += Math.trunc(
          (it.cantidad_milesimas * it.costo_unitario_cup_centavos + 500) / 1000
        );
        porProducto.set(it.producto_id, prod);
      }
    }

    for (const mc of movimientosCaja) {
      if (mc.estado !== 'ACTIVO' || mc.fecha !== fechaFiltro || mc.tipo !== 'EXTRACCION') {
        continue;
      }
      if (mc.tipo_extraccion === 'RETIRO_DUENO') {
        retirosDuenoCup += mc.importe_cup_centavos;
      } else {
        gastosOperativosCup += mc.importe_cup_centavos;
      }
    }

    return {
      cantidadVentas: ventasDia.length,
      totalCup,
      costoCup,
      gananciaBrutaCup: totalCup - costoCup,
      gastosOperativosCup,
      retirosDuenoCup,
      utilidadNetaCup: totalCup - costoCup - gastosOperativosCup,
      porFormaYMoneda: Array.from(porFormaYMoneda.values()).filter(
        (x) => x.cobrado > 0 || x.vuelto > 0
      ),
      porVendedor: Array.from(porVendedor.values()).sort((a, b) => b.totalCup - a.totalCup),
      porProducto: Array.from(porProducto.values()).sort((a, b) => b.totalCup - a.totalCup),
    };
  }, [ventas, fechaFiltro, itemsPorVenta, movimientosCaja]);

  const confirmarAnulacion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ventaAAnular || procesando) return;
    setProcesando(true);
    setErrorAnulacion(null);
    try {
      await anularVenta({
        ventaId: ventaAAnular.id,
        motivo: motivoAnulacion,
        usuario,
      });
      setVentaAAnular(null);
      setMotivoAnulacion('');
      await onRefrescar();
    } catch (err) {
      setErrorAnulacion(err instanceof Error ? err.message : 'No se pudo anular.');
    } finally {
      setProcesando(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Cabecera de pestañas y fecha */}
      <div className="shrink-0 px-3 pt-3 pb-2 space-y-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
            <button
              type="button"
              onClick={() => setSubTab('LISTA')}
              className={`min-h-[40px] px-3.5 rounded-lg text-xs font-bold ${
                subTab === 'LISTA'
                  ? 'bg-slate-900 text-white dark:bg-emerald-600'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              Ventas ({ventasFiltradas.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('RESUMEN')}
              className={`min-h-[40px] px-3.5 rounded-lg text-xs font-bold ${
                subTab === 'RESUMEN'
                  ? 'bg-slate-900 text-white dark:bg-emerald-600'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              Resumen diario
            </button>
          </div>

          <input
            type="date"
            value={fechaFiltro}
            onChange={(e) => {
              setFechaFiltro(e.target.value);
              setVerTodasFechas(false);
            }}
            className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs font-bold text-slate-900 dark:text-white tabular-nums"
          />
        </div>

        {subTab === 'LISTA' && (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setVerTodasFechas((v) => !v)}
              className={`min-h-[36px] px-3 rounded-xl text-xs font-bold border ${
                verTodasFechas
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-emerald-600 dark:bg-emerald-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {verTodasFechas ? 'Mostrando todas las fechas' : 'Ver todas las fechas'}
            </button>

            <div className="flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
              {(['TODAS', 'COMPLETADA', 'ANULADA'] as const).map((est) => (
                <button
                  key={est}
                  type="button"
                  onClick={() => setFiltroEstado(est)}
                  className={`min-h-[34px] px-2.5 rounded-lg text-xs font-bold ${
                    filtroEstado === est
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {est === 'TODAS' ? 'Todas' : est === 'COMPLETADA' ? 'Activas' : 'Anul.'}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Cuerpo desplazable */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3 pb-6">
        {subTab === 'RESUMEN' ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                <p className="text-xs text-slate-500 dark:text-slate-400">Vendido ({fechaFiltro})</p>
                <p className="mt-1 text-lg font-extrabold text-slate-900 dark:text-white tabular-nums">
                  {formatearMoneda(resumenDiario.totalCup, 'CUP')}
                </p>
                <p className="text-xs text-slate-500 tabular-nums">
                  {resumenDiario.cantidadVentas} ventas
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                <p className="text-xs text-slate-500 dark:text-slate-400">Ganancia bruta</p>
                <p className="mt-1 text-lg font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {formatearMoneda(resumenDiario.gananciaBrutaCup, 'CUP')}
                </p>
                <p className="text-xs text-slate-500 tabular-nums">
                  Costo: {formatearMoneda(resumenDiario.costoCup, 'CUP')}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                <p className="text-xs text-slate-500 dark:text-slate-400">Gastos / Pagos caja</p>
                <p className="mt-1 text-lg font-extrabold text-slate-900 dark:text-white tabular-nums">
                  {formatearMoneda(resumenDiario.gastosOperativosCup, 'CUP')}
                </p>
                <p className="text-xs text-slate-500 tabular-nums">
                  Retiro dueño (no gasto): {formatearMoneda(resumenDiario.retirosDuenoCup, 'CUP')}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                <p className="text-xs text-slate-500 dark:text-slate-400">Resultado neto</p>
                <p
                  className={`mt-1 text-lg font-extrabold tabular-nums ${
                    resumenDiario.utilidadNetaCup >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {formatearMoneda(resumenDiario.utilidadNetaCup, 'CUP')}
                </p>
              </div>
            </div>

            {/* Por Forma de Pago y Moneda */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Por forma de pago y moneda
              </h3>
              {resumenDiario.porFormaYMoneda.length === 0 ? (
                <p className="text-xs text-slate-500">Sin cobros registrados en esta fecha.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {resumenDiario.porFormaYMoneda.map((row) => {
                    const neto = row.cobrado - row.vuelto;
                    return (
                      <div
                        key={`${row.forma}-${row.moneda}`}
                        className="py-2 flex items-center justify-between text-xs tabular-nums"
                      >
                        <div>
                          <span className="font-bold text-slate-900 dark:text-white">
                            {row.forma === 'EFECTIVO' ? 'Efectivo' : 'Transferencia'} · {row.moneda}
                          </span>
                          <span className="ml-2 text-slate-500">
                            ({row.ops} pagos{row.vuelto > 0 ? ` · vuelto -${formatearMoneda(row.vuelto, row.moneda)}` : ''})
                          </span>
                        </div>
                        <span className="font-extrabold text-slate-900 dark:text-white">
                          {formatearMoneda(neto, row.moneda)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Por Vendedor */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Por vendedor</h3>
              {resumenDiario.porVendedor.length === 0 ? (
                <p className="text-xs text-slate-500">Sin ventas en esta fecha.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {resumenDiario.porVendedor.map((vend) => (
                    <div
                      key={vend.nombre}
                      className="py-2 flex items-center justify-between text-xs tabular-nums"
                    >
                      <div>
                        <p className="font-bold text-slate-900 dark:text-white">{vend.nombre}</p>
                        <p className="text-slate-500">
                          {vend.ventasCount} ventas · Efec. {formatearMoneda(vend.efectivoCup, 'CUP')} · Transf.{' '}
                          {formatearMoneda(vend.transfCup, 'CUP')}
                        </p>
                      </div>
                      <span className="font-extrabold text-emerald-700 dark:text-emerald-400">
                        {formatearMoneda(vend.totalCup, 'CUP')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Por Producto */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Por producto</h3>
              {resumenDiario.porProducto.length === 0 ? (
                <p className="text-xs text-slate-500">Sin productos vendidos en esta fecha.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {resumenDiario.porProducto.map((prod) => (
                    <div
                      key={prod.nombre}
                      className="py-2 flex items-center justify-between text-xs tabular-nums"
                    >
                      <div>
                        <p className="font-bold text-slate-900 dark:text-white">{prod.nombre}</p>
                        <p className="text-slate-500">
                          {formatearCantidad(prod.cantidadMilesimas, prod.unidad)} · Ganancia{' '}
                          {formatearMoneda(prod.totalCup - prod.costoCup, 'CUP')}
                        </p>
                      </div>
                      <span className="font-extrabold text-slate-900 dark:text-white">
                        {formatearMoneda(prod.totalCup, 'CUP')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : ventasFiltradas.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
            <p className="font-semibold text-slate-700 dark:text-slate-300">
              No hay ventas registradas en este filtro
            </p>
          </div>
        ) : (
          ventasFiltradas.map((v) => {
            const expandida = expandidaId === v.id;
            const items = itemsPorVenta.get(v.id) ?? [];
            const ganancia = v.total_cup_centavos - v.costo_total_cup_centavos;
            const anulada = v.estado === 'ANULADA';

            return (
              <div
                key={v.id}
                className={`rounded-2xl border bg-white dark:bg-slate-900 ${
                  anulada
                    ? 'border-red-200 dark:border-red-900/60 opacity-85'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setExpandidaId(expandida ? null : v.id)}
                  className="w-full p-3.5 text-left flex items-center justify-between gap-3 min-h-[64px]"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-bold text-slate-900 dark:text-white">
                      {foliosServidor?.[v.id] !== undefined ? (
                        <span className="tabular-nums">Servidor #{foliosServidor[v.id]}</span>
                      ) : (
                        <>
                          <span className="tabular-nums">Venta #{v.folio}</span>
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                            · Pendiente de envío
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{v.hora}</span>
                      {v.es_pago_mixto && (
                        <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                          · Mixto
                        </span>
                      )}
                      {anulada && (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-red-600 dark:text-red-400">
                          <Ban className="h-3.5 w-3.5" />
                          ANULADA
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
                      {v.fecha} · {v.usuario_nombre} ·{' '}
                      {v.pagos
                        .map(
                          (p) =>
                            `${p.forma_pago === 'EFECTIVO' ? 'Efec.' : 'Transf.'} ${formatearMoneda(
                              p.importe_recibido_centavos,
                              p.moneda
                            )}`
                        )
                        .join(' + ')}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right">
                      <p
                        className={`text-base font-extrabold tabular-nums ${
                          anulada
                            ? 'line-through text-slate-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {formatearMoneda(v.total_cup_centavos, 'CUP')}
                      </p>
                      {!anulada && (
                        <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          +{formatearMoneda(ganancia, 'CUP')}
                        </p>
                      )}
                    </div>
                    {expandida ? (
                      <ChevronUp className="h-5 w-5 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-5 w-5 text-slate-400" />
                    )}
                  </div>
                </button>

                {expandida && (
                  <div className="border-t border-slate-100 dark:border-slate-800 px-3.5 py-3 space-y-2.5 text-sm">
                    <div className="space-y-1.5">
                      {items.map((it) => (
                        <div
                          key={it.id}
                          className="flex items-center justify-between text-xs text-slate-700 dark:text-slate-300 tabular-nums"
                        >
                          <span>
                            {formatearCantidad(it.cantidad_milesimas, it.unidad_snapshot)} ×{' '}
                            {it.producto_nombre_snapshot}
                          </span>
                          <span className="font-semibold">
                            {formatearMoneda(it.subtotal_cup_centavos, 'CUP')}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {v.pagos.map((p) => (
                        <p key={p.id}>
                          Pago: {p.forma_pago === 'EFECTIVO' ? 'Efectivo' : 'Transferencia'} ·{' '}
                          {formatearMoneda(p.importe_recibido_centavos, p.moneda)} (Tasa{' '}
                          {formatearCentavos(p.tasa_usada_cup_centavos, false)} · Eq.{' '}
                          {formatearMoneda(p.equivalente_cup_centavos, 'CUP')})
                        </p>
                      ))}
                      {v.vuelto && v.vuelto.importe_centavos > 0 && (
                        <p className="font-semibold text-amber-700 dark:text-amber-400">
                          Vuelto entregado: {formatearMoneda(v.vuelto.importe_centavos, v.vuelto.moneda)}
                        </p>
                      )}
                      <p>Costo congelado: {formatearMoneda(v.costo_total_cup_centavos, 'CUP')}</p>
                    </div>

                    {v.anulacion ? (
                      <div className="rounded-xl bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-800 dark:text-red-300">
                        <p className="font-bold">Motivo: {v.anulacion.motivo}</p>
                        <p className="mt-0.5">
                          Anulada por {v.anulacion.usuario_nombre} el {v.anulacion.fecha} a las{' '}
                          {v.anulacion.hora}
                        </p>
                      </div>
                    ) : usuario.rol === 'DUENO' ? (
                      <button
                        type="button"
                        onClick={() => {
                          setVentaAAnular(v);
                          setMotivoAnulacion('');
                          setErrorAnulacion(null);
                        }}
                        className="w-full min-h-[44px] rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs font-bold text-red-700 dark:text-red-300"
                      >
                        Anular venta y devolver stock
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Modal anulación */}
      {ventaAAnular && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <form
            onSubmit={confirmarAnulacion}
            className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
                <AlertTriangle className="h-5 w-5" />
                <h3 className="text-lg font-bold">
                  {foliosServidor?.[ventaAAnular.id] !== undefined
                    ? `Anular Servidor #${foliosServidor[ventaAAnular.id]}`
                    : `Anular Venta #${ventaAAnular.folio}`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setVentaAAnular(null)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-sm text-slate-600 dark:text-slate-300">
              La venta no se borra. Queda marcada como ANULADA por{' '}
              <strong>{usuario.nombre}</strong> y devuelve el stock al inventario.
            </p>

            <input
              type="text"
              required
              value={motivoAnulacion}
              onChange={(e) => setMotivoAnulacion(e.target.value)}
              placeholder="Motivo de anulación *"
              className="w-full min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
            />

            {errorAnulacion && (
              <p className="text-xs font-semibold text-red-600 dark:text-red-400">
                {errorAnulacion}
              </p>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setVentaAAnular(null)}
                className="flex-1 min-h-[48px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={procesando}
                className="flex-1 min-h-[48px] rounded-xl bg-red-600 text-sm font-bold text-white"
              >
                {procesando ? 'Anulando...' : 'Confirmar anulación'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
