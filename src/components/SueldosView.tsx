import { CheckCircle2, ChevronLeft, ChevronRight, Lock, RefreshCw, Trophy, Unlock } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { convertirDesdeCupCentavos, formatearMoneda, parsearTextoACentavos } from '../lib/dinero';
import { fechaCorta, sumarDias } from '../lib/gastos';
import {
  anularPagoSueldo,
  aprobarSemana,
  pagarSueldo,
  type FilaSueldo,
  cerrarSemana,
  guardarConfigSueldo,
  listarConfigsSueldo,
  lunesActual,
  obtenerSemana,
  reabrirSemana,
  type CalculoSemana,
  type ConfigSueldo,
  type DocConfigSueldo,
  type RespuestaSemana,
} from '../lib/sueldos';
import { apiFetch } from '../lib/servidor';
import type { Moneda, TasasSnapshot, UsuarioSesion } from '../types/modelo';

interface UsuarioListado {
  id: string;
  nombre: string;
  rol: 'dueno' | 'admin' | 'dependiente';
  activo: number | boolean;
}

type Accion = 'cerrar' | 'aprobar' | 'reabrir';

const OPCIONES_PAGO: Array<{ valor: string; texto: string }> = [
  { valor: 'CUP|EFECTIVO', texto: 'CUP en efectivo' },
  { valor: 'CUP|TRANSFERENCIA', texto: 'CUP por transferencia' },
  { valor: 'USD|EFECTIVO', texto: 'USD en efectivo' },
  { valor: 'USD|TRANSFERENCIA', texto: 'USD por transferencia' },
  { valor: 'EUR|EFECTIVO', texto: 'EUR en efectivo' },
  { valor: 'EUR|TRANSFERENCIA', texto: 'EUR por transferencia' },
  { valor: 'MLC|EFECTIVO', texto: 'MLC en efectivo' },
  { valor: 'MLC|TRANSFERENCIA', texto: 'MLC por transferencia' },
];

const CLASE_INPUT =
  'w-full min-w-0 min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white';

const cup = (c: number) => formatearMoneda(c, 'CUP');

function bpATexto(bp: number): string {
  return String(bp / 100).replace('.', ',');
}
function textoABp(t: string): number | null {
  const limpio = t.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(limpio)) return null;
  const bp = Math.round(parseFloat(limpio) * 100);
  return bp >= 0 && bp <= 10000 ? bp : null;
}
function centavosATexto(c: number): string {
  return (c / 100).toFixed(2);
}

interface SueldosViewProps {
  usuario: UsuarioSesion;
}

export function SueldosView({ usuario }: SueldosViewProps) {
  const esDueno = usuario.rol === 'DUENO';
  const [semana, setSemana] = useState(() => lunesActual());
  const [datos, setDatos] = useState<RespuestaSemana | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState<Accion | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const pedidoActual = useRef(0);

  const [pagando, setPagando] = useState<FilaSueldo | null>(null);
  const [anulandoPago, setAnulandoPago] = useState<FilaSueldo | null>(null);
  const [formaPago, setFormaPago] = useState('CUP|EFECTIVO');
  const [importePago, setImportePago] = useState('');
  const [motivoAnular, setMotivoAnular] = useState('');
  const [errorPago, setErrorPago] = useState<string | null>(null);
  const [tasas, setTasas] = useState<TasasSnapshot | null>(null);
  const importeEditado = useRef(false);

  const sugerirImporte = useCallback(
    (forma: string, f: FilaSueldo, t: TasasSnapshot | null) => {
      const mon = forma.split('|')[0] as Moneda;
      if (mon === 'CUP') return centavosATexto(f.total_cup_centavos);
      return t ? centavosATexto(convertirDesdeCupCentavos(f.total_cup_centavos, mon, t)) : '';
    },
    []
  );

  const abrirPago = async (f: FilaSueldo) => {
    setErrorPago(null);
    importeEditado.current = false;
    setFormaPago('CUP|EFECTIVO');
    setImportePago(centavosATexto(f.total_cup_centavos));
    setPagando(f);
    try {
      const resp = await apiFetch('/docs/config/global', { cache: 'no-store' });
      const c = (await resp.json().catch(() => null)) as { data?: { tasas_actuales?: TasasSnapshot } } | null;
      if (resp.ok && c?.data?.tasas_actuales) setTasas(c.data.tasas_actuales);
    } catch {
      /* sin tasas: solo CUP */
    }
  };

  const confirmarPago = async () => {
    if (!pagando) return;
    const [moneda, via] = formaPago.split('|');
    const importe = parsearTextoACentavos(importePago);
    if (!(importe > 0)) {
      setErrorPago('Escribe el importe que vas a pagar.');
      return;
    }
    setTrabajando(true);
    setErrorPago(null);
    try {
      await pagarSueldo({ desde: semana, usuario_id: pagando.usuario_id, moneda, via, importe_centavos: importe });
      setAviso(`Pago registrado: ${pagando.nombre}. Salió de la caja general.`);
      setPagando(null);
      await cargar();
    } catch (e) {
      setErrorPago(e instanceof Error ? e.message : 'No se pudo registrar el pago.');
    } finally {
      setTrabajando(false);
    }
  };

  const confirmarAnularPago = async () => {
    if (!anulandoPago) return;
    if (motivoAnular.trim().length < 3) {
      setErrorPago('Escribe el motivo (mínimo 3 letras).');
      return;
    }
    setTrabajando(true);
    setErrorPago(null);
    try {
      await anularPagoSueldo({ desde: semana, usuario_id: anulandoPago.usuario_id, motivo: motivoAnular.trim() });
      setAviso('Pago anulado. El dinero volvió a la caja general.');
      setAnulandoPago(null);
      setMotivoAnular('');
      await cargar();
    } catch (e) {
      setErrorPago(e instanceof Error ? e.message : 'No se pudo anular el pago.');
    } finally {
      setTrabajando(false);
    }
  };

  const [configAbierta, setConfigAbierta] = useState(false);

  const cargar = useCallback(async () => {
    const mio = ++pedidoActual.current;
    setCargando(true);
    setError(null);
    try {
      const r = await obtenerSemana(semana);
      if (mio === pedidoActual.current) setDatos(r);
    } catch (e) {
      if (mio === pedidoActual.current) {
        setDatos(null);
        setError(e instanceof Error ? e.message : 'No se pudo cargar.');
      }
    } finally {
      if (mio === pedidoActual.current) setCargando(false);
    }
  }, [semana]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const ejecutar = async (accion: Accion) => {
    setTrabajando(true);
    setError(null);
    try {
      if (accion === 'cerrar') await cerrarSemana(semana);
      else if (accion === 'aprobar') await aprobarSemana(semana);
      else await reabrirSemana(semana);
      setAviso(
        accion === 'cerrar'
          ? 'Semana cerrada. Ahora el Dueño la revisa y la aprueba.'
          : accion === 'aprobar'
            ? 'Semana aprobada. Los sueldos quedan firmes.'
            : 'Semana reabierta. Puedes corregir lo necesario y cerrarla de nuevo.'
      );
      setConfirmar(null);
      await cargar();
    } catch (e) {
      setConfirmar(null);
      setError(e instanceof Error ? e.message : 'No se pudo completar.');
    } finally {
      setTrabajando(false);
    }
  };

  const cierre = datos?.cierre ?? null;
  const calculo: CalculoSemana | null = cierre ? cierre.datos : (datos?.calculo ?? null);
  const hayMasReciente = semana < lunesActual();
  const domingo = sumarDias(semana, 6);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between rounded-2xl bg-slate-200/75 dark:bg-slate-800/80 p-1">
        <button
          type="button"
          onClick={() => setSemana((s) => sumarDias(s, -7))}
          aria-label="Semana anterior"
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-300"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <span className="text-sm font-extrabold text-slate-900 dark:text-white">
          {fechaCorta(semana)} al {fechaCorta(domingo)}
        </span>
        <button
          type="button"
          onClick={() => setSemana((s) => sumarDias(s, 7))}
          disabled={!hayMasReciente}
          aria-label="Semana siguiente"
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-300 disabled:opacity-30"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      {aviso && !error && (
        <p role="status" className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-3 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
          {aviso}
        </p>
      )}

      {cargando && !calculo && <p className="text-center text-xs text-slate-500 py-6">Calculando la semana...</p>}

      {calculo && (
        <>
          <div className="flex items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-extrabold ${
                cierre?.estado === 'APROBADA'
                  ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
                  : cierre
                    ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300'
                    : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
              }`}
            >
              {cierre?.estado === 'APROBADA' ? <CheckCircle2 className="h-3.5 w-3.5" /> : cierre ? <Lock className="h-3.5 w-3.5" /> : null}
              {cierre?.estado === 'APROBADA' ? 'Aprobada' : cierre ? 'Cerrada, falta aprobar' : datos?.termino ? 'Terminó, sin cerrar' : 'En curso (vista previa)'}
            </span>
            <button
              type="button"
              onClick={() => void cargar()}
              disabled={cargando}
              aria-label="Actualizar"
              className="min-h-[36px] min-w-[36px] rounded-xl border border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-slate-300 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-1.5">
            <h3 className="text-xs font-extrabold text-slate-700 dark:text-slate-300">Ganancia de la semana</h3>
            <Linea etiqueta="Ventas" valor={cup(calculo.ventas_cup_centavos)} />
            <Linea etiqueta="Costo de la mercancía vendida" valor={`− ${cup(calculo.costo_cup_centavos)}`} />
            <Linea etiqueta={`Impuesto (${bpATexto(calculo.impuesto_ventas_bp)}%)`} valor={`− ${cup(calculo.impuesto_cup_centavos)}`} />
            <Linea etiqueta="Gastos del negocio (por día)" valor={`− ${cup(calculo.gastos_cup_centavos)}`} />
            <div className="border-t border-slate-100 dark:border-slate-800 pt-1.5">
              <Linea etiqueta="Ganancia neta" valor={cup(calculo.ganancia_neta_cup_centavos)} fuerte />
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5">
            <h3 className="text-xs font-extrabold text-slate-700 dark:text-slate-300">Sueldos</h3>
            {calculo.filas.length === 0 && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Nadie tiene sueldo configurado.{esDueno ? ' Defínelo abajo en "Sueldos y metas".' : ' El Dueño debe definirlo.'}
              </p>
            )}
            {calculo.filas.map((f) => {
              const pct = f.meta_cup_centavos > 0 ? Math.min(100, Math.floor((f.vendido_cup_centavos * 100) / f.meta_cup_centavos)) : 100;
              return (
                <div key={f.usuario_id} className="rounded-xl bg-slate-50 dark:bg-slate-950/60 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-extrabold text-slate-900 dark:text-white truncate">{f.nombre}</p>
                    <p className="text-sm font-black tabular-nums text-slate-900 dark:text-white">{cup(f.total_cup_centavos)}</p>
                  </div>
                  <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div className={`h-full rounded-full ${f.alcanzo_meta ? 'bg-yellow-400' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                    Vendió {cup(f.vendido_cup_centavos)} de {cup(f.meta_cup_centavos)}{' '}
                    {f.alcanzo_meta ? (
                      <span className="inline-flex items-center gap-0.5 font-extrabold text-yellow-700 dark:text-yellow-400">
                        <Trophy className="h-3 w-3" /> meta lograda
                      </span>
                    ) : (
                      <span className="font-bold">· sin llegar a la meta</span>
                    )}
                  </p>
                  {cierre?.estado === 'APROBADA' && f.total_cup_centavos > 0 && (() => {
                    const pago = (datos?.pagos ?? []).find((x) => x.usuario_id === f.usuario_id && !x.anulado_en);
                    if (pago)
                      return (
                        <div className="flex items-center justify-between gap-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 px-2 py-1.5">
                          <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                            Pagado el {new Date(pago.pagado_en).toLocaleDateString('es-ES')} · {formatearMoneda(pago.importe_centavos, pago.moneda)} {pago.via === 'EFECTIVO' ? 'en efectivo' : 'por transferencia'}
                          </p>
                          {esDueno && (
                            <button type="button" onClick={() => { setErrorPago(null); setMotivoAnular(''); setAnulandoPago(f); }} className="text-[11px] font-bold text-red-600 dark:text-red-400 underline">
                              Anular pago
                            </button>
                          )}
                        </div>
                      );
                    return esDueno ? (
                      <button type="button" onClick={() => void abrirPago(f)} className="w-full min-h-[44px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white">
                        Pagar sueldo
                      </button>
                    ) : (
                      <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">Pendiente de pago (lo paga el Dueño).</p>
                    );
                  })()}
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                    Base {cup(f.base_cup_centavos)} + bono {cup(f.bono_cup_centavos)} ({bpATexto(f.bono_bp)}% de la ganancia neta)
                  </p>
                </div>
              );
            })}
            {calculo.filas.length > 0 && (
              <div className="border-t border-slate-100 dark:border-slate-800 pt-1.5">
                <Linea etiqueta="Total de sueldos" valor={cup(calculo.total_sueldos_cup_centavos)} fuerte />
              </div>
            )}
          </section>

          {cierre && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Cerrada por {cierre.cerrado_por_nombre} el {new Date(cierre.cerrado_en).toLocaleDateString('es-ES')}
              {cierre.aprobado_por_nombre
                ? ` · aprobada por ${cierre.aprobado_por_nombre} el ${new Date(cierre.aprobado_en ?? '').toLocaleDateString('es-ES')}`
                : ''}
              . Lo cerrado queda congelado aunque después se anule una venta.
            </p>
          )}
          {cierre?.estado === 'CERRADA' && cierre.reabrible_hasta && (
            <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              {Date.parse(cierre.reabrible_hasta) > Date.now()
                ? `Plazo para revisar y reabrir (solo el Dueño): hasta el ${new Date(cierre.reabrible_hasta).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}.`
                : 'Pasó el plazo de 48 h para reabrir. Solo queda aprobarla.'}
            </p>
          )}

          <div className="grid gap-2">
            {!cierre && datos?.termino && (
              <button
                type="button"
                onClick={() => setConfirmar('cerrar')}
                className="min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white flex items-center justify-center gap-1.5"
              >
                <Lock className="h-4 w-4" /> Cerrar semana
              </button>
            )}
            {!cierre && !datos?.termino && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                La semana termina el domingo. Se puede cerrar a partir del lunes siguiente.
              </p>
            )}
            {cierre?.estado === 'CERRADA' && esDueno && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!!cierre.reabrible_hasta && Date.parse(cierre.reabrible_hasta) <= Date.now()}
                  onClick={() => setConfirmar('reabrir')}
                  className="min-h-[48px] rounded-xl disabled:opacity-40 border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5"
                >
                  <Unlock className="h-4 w-4" /> Reabrir
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmar('aprobar')}
                  className="min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white flex items-center justify-center gap-1.5"
                >
                  <CheckCircle2 className="h-4 w-4" /> Aprobar
                </button>
              </div>
            )}
            {cierre?.estado === 'CERRADA' && !esDueno && (
              <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                Esperando que el Dueño revise y apruebe los sueldos.
              </p>
            )}
          </div>
        </>
      )}

      {esDueno && <ConfigSueldos abierta={configAbierta} onAlternar={() => setConfigAbierta((v) => !v)} onGuardado={() => void cargar()} />}


      {pagando && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-3">
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">Pagar sueldo a {pagando.nombre}</h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">Sueldo de la semana: {cup(pagando.total_cup_centavos)}. Se descuenta de la caja general.</p>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              ¿Con qué le pagas?
              <select
                value={formaPago}
                onChange={(e) => {
                  setFormaPago(e.target.value);
                  importeEditado.current = false;
                  setImportePago(sugerirImporte(e.target.value, pagando, tasas));
                }}
                className={`${CLASE_INPUT} mt-1`}
              >
                {OPCIONES_PAGO.map((o) => (
                  <option key={o.valor} value={o.valor}>{o.texto}</option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              Importe en {formaPago.split('|')[0]}
              <input inputMode="decimal" value={importePago} onChange={(e) => { importeEditado.current = true; setImportePago(e.target.value); }} className={`${CLASE_INPUT} mt-1`} />
            </label>
            {errorPago && <p role="alert" className="text-xs font-bold text-red-600 dark:text-red-400">{errorPago}</p>}
            <div className="flex gap-2">
              <button type="button" disabled={trabajando} onClick={() => setPagando(null)} className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300">Cancelar</button>
              <button type="button" disabled={trabajando} onClick={() => void confirmarPago()} className="flex-1 min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white disabled:opacity-50">{trabajando ? 'Un momento...' : 'Marcar pagado'}</button>
            </div>
          </div>
        </div>
      )}

      {anulandoPago && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-3">
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">Anular el pago de {anulandoPago.nombre}</h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">El dinero vuelve a la caja general y el sueldo queda como pendiente de pago.</p>
            <input value={motivoAnular} onChange={(e) => setMotivoAnular(e.target.value)} placeholder="Motivo" maxLength={200} className={CLASE_INPUT} />
            {errorPago && <p role="alert" className="text-xs font-bold text-red-600 dark:text-red-400">{errorPago}</p>}
            <div className="flex gap-2">
              <button type="button" disabled={trabajando} onClick={() => setAnulandoPago(null)} className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300">Cancelar</button>
              <button type="button" disabled={trabajando} onClick={() => void confirmarAnularPago()} className="flex-1 min-h-[48px] rounded-xl bg-red-600 text-sm font-extrabold text-white disabled:opacity-50">{trabajando ? 'Un momento...' : 'Anular pago'}</button>
            </div>
          </div>
        </div>
      )}

      {confirmar && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-3.5">
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
              {confirmar === 'cerrar' ? 'Cerrar la semana' : confirmar === 'aprobar' ? 'Aprobar los sueldos' : 'Reabrir la semana'}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {confirmar === 'cerrar'
                ? 'Se congelan las cuentas de esta semana y queda pendiente que el Dueño las apruebe. Revisa antes que estén todos los gastos registrados.'
                : confirmar === 'aprobar'
                  ? `Total a pagar: ${cup(calculo?.total_sueldos_cup_centavos ?? 0)}. Una semana aprobada ya no se puede cambiar.`
                  : 'Se borra el cierre para corregir lo necesario (por ejemplo un gasto que faltaba) y luego cerrarla de nuevo.'}
            </p>
            <div className="flex gap-2">
              <button type="button" disabled={trabajando} onClick={() => setConfirmar(null)} className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300">
                Cancelar
              </button>
              <button type="button" disabled={trabajando} onClick={() => void ejecutar(confirmar)} className="flex-1 min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white disabled:opacity-50">
                {trabajando ? 'Un momento...' : confirmar === 'cerrar' ? 'Cerrar' : confirmar === 'aprobar' ? 'Aprobar' : 'Reabrir'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Linea({ etiqueta, valor, fuerte }: { etiqueta: string; valor: string; fuerte?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className={`text-xs ${fuerte ? 'font-extrabold text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`}>{etiqueta}</span>
      <span className={`tabular-nums ${fuerte ? 'text-base font-black text-slate-900 dark:text-white' : 'text-xs font-bold text-slate-800 dark:text-slate-200'}`}>{valor}</span>
    </div>
  );
}

/* ------------------------- Configuración (solo Dueño) ------------------------- */

interface FormPersona {
  base: string;
  meta: string;
  bono: string;
  activo: boolean;
}

function ConfigSueldos({ abierta, onAlternar, onGuardado }: { abierta: boolean; onAlternar: () => void; onGuardado: () => void }) {
  const [personas, setPersonas] = useState<UsuarioListado[]>([]);
  const [configs, setConfigs] = useState<Map<string, DocConfigSueldo>>(new Map());
  const [forms, setForms] = useState<Record<string, FormPersona>>({});
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [guardandoId, setGuardandoId] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      const resp = await apiFetch('/users', { cache: 'no-store' });
      const cuerpo = (await resp.json().catch(() => null)) as { usuarios?: UsuarioListado[] } | null;
      if (!resp.ok) throw new Error('No se pudo leer los usuarios.');
      const lista = (cuerpo?.usuarios ?? []).filter((u) => u.rol !== 'dueno' && Boolean(u.activo));
      const cfgs = await listarConfigsSueldo();
      const mapa = new Map(cfgs.map((c) => [c.id, c]));
      setPersonas(lista);
      setConfigs(mapa);
      const f: Record<string, FormPersona> = {};
      for (const u of lista) {
        const c = mapa.get(u.id)?.data;
        f[u.id] = c
          ? { base: centavosATexto(c.base_semanal_cup_centavos), meta: centavosATexto(c.umbral_ventas_cup_centavos), bono: bpATexto(c.bono_bp), activo: c.activo !== false }
          : { base: '', meta: '', bono: '', activo: true };
      }
      setForms(f);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sin conexión.');
    }
  }, []);

  useEffect(() => {
    if (abierta) void cargar();
  }, [abierta, cargar]);

  const guardar = async (u: UsuarioListado) => {
    const f = forms[u.id];
    setOk(null);
    const base = parsearTextoACentavos(f.base);
    const meta = parsearTextoACentavos(f.meta);
    const bono = textoABp(f.bono);
    if (f.base.trim() === '' || f.meta.trim() === '' || f.bono.trim() === '') return setError('Llena el sueldo base, la meta y el bono (puedes poner 0).');
    if (base < 0 || meta < 0) return setError('Los montos no pueden ser negativos.');
    if (bono === null) return setError('El bono debe ser un porcentaje entre 0 y 100 (ej. 10 o 7,5).');
    setGuardandoId(u.id);
    setError(null);
    try {
      const actual = configs.get(u.id);
      const data: ConfigSueldo = { id: u.id, base_semanal_cup_centavos: base, umbral_ventas_cup_centavos: meta, bono_bp: bono, activo: f.activo };
      await guardarConfigSueldo(actual?.version ?? 0, data);
      setOk(`Sueldo de ${u.nombre} guardado.`);
      await cargar();
      onGuardado();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setGuardandoId(null);
    }
  };

  const cambiar = (id: string, parche: Partial<FormPersona>) => setForms((p) => ({ ...p, [id]: { ...p[id], ...parche } }));

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-3">
      <button type="button" onClick={onAlternar} aria-expanded={abierta} className="w-full min-h-[40px] flex items-center justify-between text-left">
        <span className="text-sm font-extrabold text-slate-900 dark:text-white">Sueldos y metas por persona</span>
        <ChevronRight className={`h-4 w-4 text-slate-500 transition ${abierta ? 'rotate-90' : ''}`} />
      </button>
      {abierta && (
        <>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            El cambio vale para las semanas que todavía no se han cerrado. Las cerradas no se tocan. La persona solo verá la barra de su meta, nunca el sueldo ni el bono.
          </p>
          {error && <p role="alert" className="text-xs font-semibold text-red-600 dark:text-red-400">{error}</p>}
          {ok && !error && <p role="status" className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">{ok}</p>}
          {personas.length === 0 && !error && <p className="text-xs text-slate-500">No hay Vendedores ni Admins activos.</p>}
          {personas.map((u) => {
            const f = forms[u.id];
            if (!f) return null;
            return (
              <div key={u.id} className="rounded-xl bg-slate-50 dark:bg-slate-950/60 p-2.5 space-y-2">
                <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                  {u.nombre} <span className="text-xs font-semibold text-slate-500">· {u.rol === 'admin' ? 'Admin' : 'Vendedor'}</span>
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <label className="min-w-0 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    Sueldo base (CUP/semana)
                    <input type="text" inputMode="decimal" value={f.base} onChange={(e) => cambiar(u.id, { base: e.target.value })} placeholder="5000" className={`${CLASE_INPUT} mt-1`} />
                  </label>
                  <label className="min-w-0 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    Meta de ventas (CUP)
                    <input type="text" inputMode="decimal" value={f.meta} onChange={(e) => cambiar(u.id, { meta: e.target.value })} placeholder="40000" className={`${CLASE_INPUT} mt-1`} />
                  </label>
                  <label className="min-w-0 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    Bono (% ganancia)
                    <input type="text" inputMode="decimal" value={f.bono} onChange={(e) => cambiar(u.id, { bono: e.target.value })} placeholder="10" className={`${CLASE_INPUT} mt-1`} />
                  </label>
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <input type="checkbox" checked={f.activo} onChange={(e) => cambiar(u.id, { activo: e.target.checked })} className="h-4 w-4 rounded accent-emerald-600" />
                  Cobra sueldo semanal por esta calculadora
                </label>
                <button type="button" disabled={guardandoId === u.id} onClick={() => void guardar(u)} className="w-full min-h-[44px] rounded-xl bg-slate-900 dark:bg-emerald-600 text-xs font-extrabold text-white disabled:opacity-50">
                  {guardandoId === u.id ? 'Guardando...' : configs.has(u.id) ? 'Guardar cambios' : 'Guardar sueldo'}
                </button>
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}
