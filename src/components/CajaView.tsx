import { AlertTriangle, Ban, CheckCircle2, LockKeyhole, Plus, Wallet, X } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import {
  anularMovimientoCaja,
  registrarCierreCaja,
  registrarMovimientoCaja,
} from '../db/indexedDb';
import { calcularCubetasCajaParaFecha, claveCubeta } from '../lib/calculos';
import {
  formatearCentavos,
  formatearMoneda,
  obtenerFechaHoraLocal,
  parsearTextoACentavos,
} from '../lib/dinero';
import {
  FORMAS_PAGO,
  MONEDAS,
  type CierreCaja,
  type FormaPago,
  type Moneda,
  type MovimientoCaja,
  type TipoExtraccionCaja,
  type TipoMovimientoCaja,
  type UsuarioSesion,
  type Venta,
} from '../types/modelo';

interface CajaViewProps {
  ventas: Venta[];
  movimientosCaja: MovimientoCaja[];
  cierresCaja: CierreCaja[];
  usuario: UsuarioSesion;
  onRefrescar: () => Promise<void>;
}

const TIPOS_EXTRACCION: Array<{ id: TipoExtraccionCaja; label: string; nota?: string }> = [
  { id: 'GASTO_NEGOCIO', label: 'Gasto del negocio' },
  { id: 'PAGO_PROVEEDOR', label: 'Pago a proveedor' },
  { id: 'SALARIO', label: 'Salario' },
  { id: 'IMPUESTO', label: 'Impuesto' },
  { id: 'RETIRO_DUENO', label: 'Retiro del dueño', nota: 'No es gasto del negocio' },
];

export const CajaView: React.FC<CajaViewProps> = ({
  ventas,
  movimientosCaja,
  cierresCaja,
  usuario,
  onRefrescar,
}) => {
  const { fecha: hoy } = obtenerFechaHoraLocal();
  const [subTab, setSubTab] = useState<'MOVIMIENTOS' | 'CIERRE'>('MOVIMIENTOS');
  const [fechaCaja, setFechaCaja] = useState<string>(hoy);

  // Formulario de movimiento
  const [tipo, setTipo] = useState<TipoMovimientoCaja>('APERTURA');
  const [tipoExtraccion, setTipoExtraccion] = useState<TipoExtraccionCaja>('GASTO_NEGOCIO');
  const [moneda, setMoneda] = useState<Moneda>('CUP');
  const [formaPago, setFormaPago] = useState<FormaPago>('EFECTIVO');
  const [importeTexto, setImporteTexto] = useState('');
  const [motivo, setMotivo] = useState('');

  // Cierre de caja
  const [mostrarTodasCubetas, setMostrarTodasCubetas] = useState(false);
  const [contadosTexto, setContadosTexto] = useState<Record<string, string>>({});
  const [notaCierre, setNotaCierre] = useState('');

  // Anulación
  const [movAAnular, setMovAAnular] = useState<MovimientoCaja | null>(null);
  const [motivoAnulacion, setMotivoAnulacion] = useState('');

  const [mensaje, setMensaje] = useState<{ tipo: 'ok' | 'err'; texto: string } | null>(null);
  const [procesando, setProcesando] = useState(false);

  const cubetasDia = useMemo(
    () =>
      calcularCubetasCajaParaFecha({
        fecha: fechaCaja,
        ventas,
        movimientosCaja,
      }),
    [fechaCaja, ventas, movimientosCaja]
  );

  const cubetasVisibles = useMemo(() => {
    if (mostrarTodasCubetas) return cubetasDia;
    const activas = cubetasDia.filter(
      (c) =>
        c.apertura_centavos !== 0 ||
        c.ventas_cobradas_centavos !== 0 ||
        c.adiciones_centavos !== 0 ||
        c.extracciones_centavos !== 0 ||
        c.vuelto_centavos !== 0
    );
    return activas.length > 0 ? activas : cubetasDia.slice(0, 2); // CUP Efectivo y Transf por defecto
  }, [cubetasDia, mostrarTodasCubetas]);

  const movimientosDelDia = useMemo(
    () => movimientosCaja.filter((m) => m.fecha === fechaCaja),
    [movimientosCaja, fechaCaja]
  );

  const enviarMovimiento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (procesando) return;
    setProcesando(true);
    setMensaje(null);
    try {
      await registrarMovimientoCaja({
        tipo,
        tipoExtraccion: tipo === 'EXTRACCION' ? tipoExtraccion : null,
        moneda,
        formaPago,
        importeCentavos: parsearTextoACentavos(importeTexto),
        motivo:
          motivo.trim() ||
          (tipo === 'APERTURA'
            ? 'Apertura de fondo'
            : tipo === 'ADICION'
              ? 'Adición a fondo'
              : TIPOS_EXTRACCION.find((t) => t.id === tipoExtraccion)?.label ?? 'Extracción'),
        usuario,
      });
      setImporteTexto('');
      setMotivo('');
      await onRefrescar();
      setMensaje({ tipo: 'ok', texto: 'Movimiento de fondo registrado.' });
    } catch (err) {
      setMensaje({
        tipo: 'err',
        texto: err instanceof Error ? err.message : 'No se pudo registrar.',
      });
    } finally {
      setProcesando(false);
    }
  };

  const enviarCierre = async (e: React.FormEvent) => {
    e.preventDefault();
    if (procesando) return;
    setProcesando(true);
    setMensaje(null);
    try {
      const contadosPorCubeta: Record<string, number> = {};
      for (const c of cubetasDia) {
        const key = claveCubeta(c.moneda, c.forma_pago);
        const txt = contadosTexto[key];
        if (txt !== undefined && txt.trim() !== '') {
          contadosPorCubeta[key] = parsearTextoACentavos(txt);
        }
      }
      await registrarCierreCaja({
        fechaCierre: fechaCaja,
        contadosPorCubeta,
        nota: notaCierre,
        usuario,
      });
      setContadosTexto({});
      setNotaCierre('');
      await onRefrescar();
      setMensaje({ tipo: 'ok', texto: `Cierre de caja registrado para ${fechaCaja}.` });
    } catch (err) {
      setMensaje({
        tipo: 'err',
        texto: err instanceof Error ? err.message : 'No se pudo cerrar caja.',
      });
    } finally {
      setProcesando(false);
    }
  };

  const confirmarAnulacion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movAAnular || procesando) return;
    setProcesando(true);
    setMensaje(null);
    try {
      await anularMovimientoCaja({
        movimientoId: movAAnular.id,
        motivo: motivoAnulacion,
        usuario,
      });
      setMovAAnular(null);
      setMotivoAnulacion('');
      await onRefrescar();
    } catch (err) {
      setMensaje({
        tipo: 'err',
        texto: err instanceof Error ? err.message : 'No se pudo anular.',
      });
    } finally {
      setProcesando(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Cabecera */}
      <div className="shrink-0 px-3 pt-3 pb-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
          <button
            type="button"
            onClick={() => setSubTab('MOVIMIENTOS')}
            className={`min-h-[40px] px-3.5 rounded-lg text-xs font-bold ${
              subTab === 'MOVIMIENTOS'
                ? 'bg-slate-900 text-white dark:bg-emerald-600'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            Fondo / Movimientos
          </button>
          <button
            type="button"
            onClick={() => setSubTab('CIERRE')}
            className={`min-h-[40px] px-3.5 rounded-lg text-xs font-bold ${
              subTab === 'CIERRE'
                ? 'bg-slate-900 text-white dark:bg-emerald-600'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            Cierre de caja
          </button>
        </div>

        <input
          type="date"
          value={fechaCaja}
          onChange={(e) => setFechaCaja(e.target.value)}
          className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs font-bold text-slate-900 dark:text-white tabular-nums"
        />
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3 pb-8">
        {mensaje && (
          <div
            className={`rounded-2xl p-3 text-sm font-semibold flex items-center gap-2 ${
              mensaje.tipo === 'ok'
                ? 'bg-emerald-600 text-white'
                : 'bg-red-600 text-white'
            }`}
          >
            {mensaje.tipo === 'ok' ? (
              <CheckCircle2 className="h-5 w-5 shrink-0" />
            ) : (
              <AlertTriangle className="h-5 w-5 shrink-0" />
            )}
            <span>{mensaje.texto}</span>
          </div>
        )}

        {/* Saldo vivo por moneda y forma de pago */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Wallet className="h-4 w-4 text-emerald-600" />
              <span>Esperado en caja ({fechaCaja})</span>
            </h2>
            <button
              type="button"
              onClick={() => setMostrarTodasCubetas((v) => !v)}
              className="text-xs font-bold text-emerald-700 dark:text-emerald-400"
            >
              {mostrarTodasCubetas ? 'Ver activas' : 'Ver las 8 cubetas'}
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {cubetasVisibles.map((c) => (
              <div
                key={claveCubeta(c.moneda, c.forma_pago)}
                className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-2.5 tabular-nums"
              >
                <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  {c.moneda} · {c.forma_pago === 'EFECTIVO' ? 'Efectivo' : 'Transf.'}
                </p>
                <p className="mt-0.5 text-base font-extrabold text-slate-900 dark:text-white">
                  {formatearMoneda(c.esperado_centavos, c.moneda)}
                </p>
              </div>
            ))}
          </div>
        </section>

        {subTab === 'MOVIMIENTOS' ? (
          <>
            {/* Formulario Apertura / Adición / Extracción */}
            <form
              onSubmit={enviarMovimiento}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Plus className="h-4 w-4" />
                <span>Registrar movimiento de fondo</span>
              </h3>

              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['APERTURA', 'Apertura'],
                    ['ADICION', 'Adición'],
                    ['EXTRACCION', 'Extracción'],
                  ] as const
                ).map(([t, label]) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTipo(t)}
                    className={`min-h-[44px] rounded-xl text-xs font-bold ${
                      tipo === t
                        ? 'bg-slate-900 text-white dark:bg-emerald-600'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tipo === 'EXTRACCION' && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
                    Tipo de extracción *
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {TIPOS_EXTRACCION.map((te) => (
                      <button
                        key={te.id}
                        type="button"
                        onClick={() => setTipoExtraccion(te.id)}
                        className={`min-h-[42px] px-2.5 py-1.5 rounded-xl text-left text-xs font-bold border ${
                          tipoExtraccion === te.id
                            ? te.id === 'RETIRO_DUENO'
                              ? 'border-amber-600 bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-300'
                              : 'border-slate-900 bg-slate-900 text-white dark:border-emerald-600 dark:bg-emerald-600'
                            : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <div>{te.label}</div>
                        {te.nota && (
                          <div className="text-[10px] font-normal opacity-80">{te.nota}</div>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
                  {FORMAS_PAGO.map((fp) => (
                    <button
                      key={fp}
                      type="button"
                      onClick={() => setFormaPago(fp)}
                      className={`min-h-[40px] rounded-lg text-xs font-bold ${
                        formaPago === fp
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {fp === 'EFECTIVO' ? 'Efectivo' : 'Transf.'}
                    </button>
                  ))}
                </div>

                <div className="flex gap-1.5">
                  <select
                    value={moneda}
                    onChange={(e) => setMoneda(e.target.value as Moneda)}
                    className="min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs font-bold text-slate-900 dark:text-white"
                  >
                    {MONEDAS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    inputMode="decimal"
                    value={importeTexto}
                    onChange={(e) => setImporteTexto(e.target.value)}
                    placeholder="Importe"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <input
                type="text"
                required
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                placeholder={
                  tipo === 'APERTURA'
                    ? 'Motivo (ej. Fondo inicial turno mañana)'
                    : tipo === 'ADICION'
                      ? 'Motivo (ej. Cambio traído del banco)'
                      : 'Motivo (ej. Pago proveedor / Retiro personal)'
                }
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
              />

              <button
                type="submit"
                disabled={procesando}
                className="w-full min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white"
              >
                {procesando ? 'Guardando...' : 'Registrar movimiento'}
              </button>
            </form>

            {/* Movimientos del día */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Movimientos del {fechaCaja} ({movimientosDelDia.length})
              </h3>
              {movimientosDelDia.length === 0 ? (
                <p className="text-xs text-slate-500">Sin movimientos registrados en esta fecha.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {movimientosDelDia.map((mc) => {
                    const anulado = mc.estado === 'ANULADO';
                    const etiquetaExt = mc.tipo_extraccion
                      ? TIPOS_EXTRACCION.find((t) => t.id === mc.tipo_extraccion)?.label
                      : null;

                    return (
                      <div key={mc.id} className="py-2.5 flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                            <span className={anulado ? 'line-through text-slate-400' : ''}>
                              {mc.tipo}
                              {etiquetaExt ? ` · ${etiquetaExt}` : ''}
                            </span>
                            {mc.tipo_extraccion === 'RETIRO_DUENO' && (
                              <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                                (No es gasto)
                              </span>
                            )}
                            {anulado && (
                              <span className="inline-flex items-center gap-0.5 text-red-600">
                                <Ban className="h-3 w-3" /> ANULADO
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                            {mc.motivo}
                          </p>
                          <p className="text-[11px] text-slate-400 tabular-nums">
                            {mc.hora} · {mc.forma_pago === 'EFECTIVO' ? 'Efectivo' : 'Transf.'} ·{' '}
                            {mc.usuario_nombre}
                          </p>
                          {mc.anulacion && (
                            <p className="text-[11px] text-red-600 dark:text-red-400 mt-0.5">
                              Anulado por {mc.anulacion.usuario_nombre}: {mc.anulacion.motivo}
                            </p>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          <p
                            className={`text-sm font-extrabold tabular-nums ${
                              anulado
                                ? 'line-through text-slate-400'
                                : mc.tipo === 'EXTRACCION'
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {mc.tipo === 'EXTRACCION' ? '-' : '+'}
                            {formatearMoneda(mc.importe_centavos, mc.moneda)}
                          </p>
                          {!anulado && (
                            <button
                              type="button"
                              onClick={() => {
                                setMovAAnular(mc);
                                setMotivoAnulacion('');
                              }}
                              className="text-xs font-bold text-red-600 dark:text-red-400 mt-0.5"
                            >
                              Anular
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ) : (
          <>
            {/* Cierre de caja */}
            <form
              onSubmit={enviarCierre}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
            >
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <LockKeyhole className="h-5 w-5 text-emerald-600" />
                  <span>Cierre de caja ({fechaCaja})</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Esperado = Apertura + Ventas cobradas + Adiciones − Extracciones − Vuelto
                </p>
              </div>

              <div className="space-y-2.5">
                {cubetasVisibles.map((c) => {
                  const key = claveCubeta(c.moneda, c.forma_pago);
                  const txt = contadosTexto[key];
                  const contado =
                    txt !== undefined && txt.trim() !== ''
                      ? parsearTextoACentavos(txt)
                      : c.esperado_centavos;
                  const dif = contado - c.esperado_centavos;

                  return (
                    <div
                      key={key}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                          {c.moneda} · {c.forma_pago === 'EFECTIVO' ? 'Efectivo' : 'Transferencia'}
                        </span>
                        <span
                          className={`text-xs font-extrabold tabular-nums ${
                            dif === 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : dif < 0
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {dif === 0
                            ? 'Cuadrado (0)'
                            : dif < 0
                              ? `Faltante: ${formatearMoneda(dif, c.moneda)}`
                              : `Sobrante: +${formatearMoneda(dif, c.moneda)}`}
                        </span>
                      </div>

                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums leading-relaxed">
                        Ap. {formatearCentavos(c.apertura_centavos)} + Ventas{' '}
                        {formatearCentavos(c.ventas_cobradas_centavos)} + Adic.{' '}
                        {formatearCentavos(c.adiciones_centavos)} − Extr.{' '}
                        {formatearCentavos(c.extracciones_centavos)} − Vuelto{' '}
                        {formatearCentavos(c.vuelto_centavos)} ={' '}
                        <strong className="text-slate-900 dark:text-white">
                          Esp. {formatearMoneda(c.esperado_centavos, c.moneda)}
                        </strong>
                      </div>

                      <div className="flex items-center gap-2">
                        <label className="text-xs font-bold text-slate-700 dark:text-slate-300 shrink-0">
                          Contado:
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={
                            txt ?? formatearCentavos(c.esperado_centavos).replace(/,/g, '')
                          }
                          onChange={(e) =>
                            setContadosTexto((prev) => ({ ...prev, [key]: e.target.value }))
                          }
                          className="flex-1 min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <input
                type="text"
                value={notaCierre}
                onChange={(e) => setNotaCierre(e.target.value)}
                placeholder="Observación del cierre (opcional)"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
              />

              <button
                type="submit"
                disabled={procesando}
                className="w-full min-h-[52px] rounded-xl bg-slate-900 dark:bg-emerald-600 text-sm font-extrabold text-white"
              >
                {procesando ? 'Guardando cierre...' : 'Guardar cierre de caja'}
              </button>
            </form>

            {/* Cierres guardados */}
            {cierresCaja.length > 0 && (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  Cierres registrados ({cierresCaja.length})
                </h4>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {cierresCaja.map((cierre) => {
                    const conActividad = cierre.cubetas.filter(
                      (c) =>
                        c.esperado_centavos !== 0 ||
                        c.contado_centavos !== 0 ||
                        c.diferencia_centavos !== 0
                    );
                    return (
                      <div key={cierre.id} className="py-2.5 space-y-1 text-xs">
                        <div className="flex items-center justify-between font-bold text-slate-900 dark:text-white">
                          <span>
                            {cierre.fecha_cierre} {cierre.hora_cierre}
                          </span>
                          <span className="text-slate-500 font-normal">
                            {cierre.usuario_nombre}
                          </span>
                        </div>
                        <p className="text-slate-500">{cierre.nota}</p>
                        <div className="space-y-0.5 tabular-nums">
                          {conActividad.map((cub) => (
                            <div
                              key={claveCubeta(cub.moneda, cub.forma_pago)}
                              className="flex items-center justify-between"
                            >
                              <span className="text-slate-600 dark:text-slate-300">
                                {cub.moneda} {cub.forma_pago === 'EFECTIVO' ? 'Efec.' : 'Transf.'}:
                                Cont. {formatearMoneda(cub.contado_centavos, cub.moneda)} (Esp.{' '}
                                {formatearMoneda(cub.esperado_centavos, cub.moneda)})
                              </span>
                              <span
                                className={`font-bold ${
                                  cub.diferencia_centavos === 0
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : cub.diferencia_centavos < 0
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                {cub.diferencia_centavos === 0
                                  ? '0'
                                  : cub.diferencia_centavos < 0
                                    ? `Faltante ${formatearMoneda(cub.diferencia_centavos, cub.moneda)}`
                                    : `Sobrante +${formatearMoneda(cub.diferencia_centavos, cub.moneda)}`}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </div>

      {/* Modal Anular Movimiento Caja */}
      {movAAnular && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <form
            onSubmit={confirmarAnulacion}
            className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-red-600 dark:text-red-400">
                Anular movimiento de caja
              </h3>
              <button
                type="button"
                onClick={() => setMovAAnular(null)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {movAAnular.tipo} · {formatearMoneda(movAAnular.importe_centavos, movAAnular.moneda)} ·{' '}
              {movAAnular.motivo}
            </p>
            <input
              type="text"
              required
              value={motivoAnulacion}
              onChange={(e) => setMotivoAnulacion(e.target.value)}
              placeholder="Motivo de anulación *"
              className="w-full min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMovAAnular(null)}
                className="flex-1 min-h-[48px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={procesando}
                className="flex-1 min-h-[48px] rounded-xl bg-red-600 text-sm font-bold text-white"
              >
                Anular
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
