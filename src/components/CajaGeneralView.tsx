import { Ban, Plus, RefreshCw, X } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ETIQUETA_TIPO_GENERAL,
  MONEDAS_CAJA,
  VIAS_CAJA,
  anularMovimientoGeneral,
  nuevoIdGeneral,
  obtenerCajaGeneral,
  registrarMovimientoGeneral,
  type CajaGeneral,
  type MovimientoGeneral,
  type ViaPago,
} from '../lib/cajaGeneral';
import { formatearMoneda, parsearTextoACentavos } from '../lib/dinero';
import { fechaCorta, hoyCuba, sumarDias } from '../lib/gastos';
import type { Moneda } from '../types/modelo';
import { DescuadresPanel } from './DescuadresPanel';
import { ExposicionPanel } from './ExposicionPanel';
import { EquilibrioPanel } from './EquilibrioPanel';
import { RentabilidadPanel } from './RentabilidadPanel';

const CLASE_INPUT =
  'w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white';
const ETIQ_VIA: Record<ViaPago, string> = { EFECTIVO: 'Efectivo', TRANSFERENCIA: 'Transferencia' };

type Periodo = 'HOY' | '7D' | '30D' | 'TODO';
type TipoNuevo = 'SALDO_INICIAL' | 'DEPOSITO' | 'RETIRO_DUENO' | 'AJUSTE_POS' | 'AJUSTE_NEG' | 'CAMBIO';

const OPCIONES_TIPO: Array<{ valor: TipoNuevo; texto: string }> = [
  { valor: 'SALDO_INICIAL', texto: 'Saldo inicial (dinero con el que arrancas)' },
  { valor: 'DEPOSITO', texto: 'Depósito (pongo dinero al negocio)' },
  { valor: 'RETIRO_DUENO', texto: 'Retiro del Dueño (saco dinero)' },
  { valor: 'CAMBIO', texto: 'Cambio de moneda o de vía' },
  { valor: 'AJUSTE_POS', texto: 'Ajuste: me sobra dinero (+)' },
  { valor: 'AJUSTE_NEG', texto: 'Ajuste: me falta dinero (−)' },
];

function rangoDe(p: Periodo): { desde?: string; hasta?: string } {
  const hoy = hoyCuba();
  if (p === 'HOY') return { desde: hoy, hasta: hoy };
  if (p === '7D') return { desde: sumarDias(hoy, -6), hasta: hoy };
  if (p === '30D') return { desde: sumarDias(hoy, -29), hasta: hoy };
  return {};
}

function SelectorDinero(props: {
  moneda: Moneda;
  via: ViaPago;
  monto: string;
  onMoneda: (m: Moneda) => void;
  onVia: (v: ViaPago) => void;
  onMonto: (t: string) => void;
}) {
  return (
    <div className="grid grid-cols-3 gap-2">
      <select value={props.moneda} onChange={(e) => props.onMoneda(e.target.value as Moneda)} className={CLASE_INPUT} aria-label="Moneda">
        {MONEDAS_CAJA.map((m) => (
          <option key={m} value={m}>{m}</option>
        ))}
      </select>
      <select value={props.via} onChange={(e) => props.onVia(e.target.value as ViaPago)} className={CLASE_INPUT} aria-label="Vía">
        {VIAS_CAJA.map((v) => (
          <option key={v} value={v}>{ETIQ_VIA[v]}</option>
        ))}
      </select>
      <input inputMode="decimal" value={props.monto} onChange={(e) => props.onMonto(e.target.value)} placeholder="Monto" className={CLASE_INPUT} aria-label="Monto" />
    </div>
  );
}

export function CajaGeneralView() {
  const [periodo, setPeriodo] = useState<Periodo>('30D');
  const [datos, setDatos] = useState<CajaGeneral | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const [formAbierto, setFormAbierto] = useState(false);
  const [tipo, setTipo] = useState<TipoNuevo>('SALDO_INICIAL');
  const [moneda, setMoneda] = useState<Moneda>('CUP');
  const [via, setVia] = useState<ViaPago>('EFECTIVO');
  const [monto, setMonto] = useState('');
  const [monedaE, setMonedaE] = useState<Moneda>('CUP');
  const [viaE, setViaE] = useState<ViaPago>('EFECTIVO');
  const [montoE, setMontoE] = useState('');
  const [concepto, setConcepto] = useState('');
  const [fecha, setFecha] = useState(() => hoyCuba());
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState<string | null>(null);

  const [anulando, setAnulando] = useState<MovimientoGeneral | null>(null);
  const [motivo, setMotivo] = useState('');
  const [errorAnular, setErrorAnular] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const { desde, hasta } = rangoDe(periodo);
      setDatos(await obtenerCajaGeneral(desde, hasta));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo leer la caja general. Se necesita internet.');
    } finally {
      setCargando(false);
    }
  }, [periodo]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorForm(null);
    const importe = parsearTextoACentavos(monto);
    if (importe <= 0) return setErrorForm('Escribe un monto mayor que cero.');
    const importeE = parsearTextoACentavos(montoE);
    if (tipo === 'CAMBIO' && importeE <= 0) return setErrorForm('Escribe cuánto entra.');
    if (tipo !== 'SALDO_INICIAL' && concepto.trim().length < 3) return setErrorForm('Escribe un concepto (mínimo 3 letras).');
    setGuardando(true);
    try {
      const base = { id: nuevoIdGeneral(), tipo, concepto: concepto.trim(), fecha };
      await registrarMovimientoGeneral(
        tipo === 'CAMBIO'
          ? { ...base, sale: { moneda, via, importe_centavos: importe }, entra: { moneda: monedaE, via: viaE, importe_centavos: importeE } }
          : { ...base, moneda, via, importe_centavos: importe }
      );
      setFormAbierto(false);
      setMonto('');
      setMontoE('');
      setConcepto('');
      setAviso('Movimiento guardado.');
      await cargar();
    } catch (err) {
      setErrorForm(err instanceof Error ? err.message : 'No se pudo guardar.');
    } finally {
      setGuardando(false);
    }
  };

  const confirmarAnular = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!anulando) return;
    setErrorAnular(null);
    if (motivo.trim().length < 3) return setErrorAnular('Escribe el motivo (mínimo 3 letras).');
    try {
      await anularMovimientoGeneral(anulando.id, motivo.trim());
      setAnulando(null);
      setMotivo('');
      setAviso('Movimiento anulado.');
      await cargar();
    } catch (err) {
      setErrorAnular(err instanceof Error ? err.message : 'No se pudo anular.');
    }
  };

  const sinDatos =
    datos && MONEDAS_CAJA.every((m) => datos.saldos[m].EFECTIVO === 0 && datos.saldos[m].TRANSFERENCIA === 0) && datos.movimientos.length === 0;

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => {
            setFormAbierto(true);
            setErrorForm(null);
          }}
          className="flex-1 min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white flex items-center justify-center gap-1.5"
        >
          <Plus className="h-4 w-4" /> Registrar movimiento
        </button>
        <button type="button" onClick={() => void cargar()} aria-label="Actualizar" className="min-h-[48px] w-12 rounded-xl border border-slate-300 dark:border-slate-700 flex items-center justify-center">
          <RefreshCw className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {aviso && <p role="status" className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">{aviso}</p>}
      {error && <p role="alert" className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300">{error}</p>}

      {datos && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">Dinero que debe tener el negocio</h3>
          <p className="mt-0.5 text-2xl font-black tabular-nums text-slate-900 dark:text-white">
            {formatearMoneda(datos.equivalente_cup_centavos, 'CUP')}
            <span className="ml-1.5 text-[11px] font-semibold text-slate-500">en total, a la tasa de hoy</span>
          </p>
          <div className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
            {MONEDAS_CAJA.map((m) => {
              const s = datos.saldos[m];
              if (s.EFECTIVO === 0 && s.TRANSFERENCIA === 0 && m !== 'CUP') return null;
              return (
                <div key={m} className="py-2 grid grid-cols-[3rem_1fr_1fr] gap-2 text-xs items-baseline">
                  <span className="font-black text-slate-900 dark:text-white">{m}</span>
                  <span className="text-slate-600 dark:text-slate-300">
                    Efectivo <b className={`tabular-nums ${s.EFECTIVO < 0 ? 'text-red-600' : 'text-slate-900 dark:text-white'}`}>{formatearMoneda(s.EFECTIVO, m)}</b>
                  </span>
                  <span className="text-slate-600 dark:text-slate-300">
                    Transf. <b className={`tabular-nums ${s.TRANSFERENCIA < 0 ? 'text-red-600' : 'text-slate-900 dark:text-white'}`}>{formatearMoneda(s.TRANSFERENCIA, m)}</b>
                  </span>
                </div>
              );
            })}
          </div>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Incluye lo que está en las cajas de los dependientes. Solo es exacto si registras el saldo inicial y cada salida de dinero. Un saldo en rojo significa que falta registrar un saldo inicial o un depósito.
          </p>
        </section>
      )}

      <div role="tablist" aria-label="Período" className="grid grid-cols-4 gap-1 rounded-2xl bg-slate-200/75 dark:bg-slate-800/80 p-1">
        {([['HOY', 'Hoy'], ['7D', '7 días'], ['30D', '30 días'], ['TODO', 'Todo']] as Array<[Periodo, string]>).map(([v, t]) => (
          <button key={v} type="button" role="tab" aria-selected={periodo === v} onClick={() => setPeriodo(v)}
            className={`min-h-[36px] rounded-xl text-xs font-extrabold ${periodo === v ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}>
            {t}
          </button>
        ))}
      </div>

      {datos && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">Movimiento del período</h3>
          <div className="mt-1 space-y-1.5">
            {MONEDAS_CAJA.flatMap((m) =>
              VIAS_CAJA.map((v) => {
                const f = datos.periodo[m][v];
                if (!f.ventas && !f.vueltos && !f.otras_entradas && !f.salidas) return null;
                return (
                  <div key={m + v} className="text-xs rounded-lg bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1.5">
                    <div className="flex justify-between font-bold text-slate-900 dark:text-white">
                      <span>{m} · {ETIQ_VIA[v]}</span>
                      <span className={`tabular-nums ${f.neto < 0 ? 'text-red-600' : ''}`}>{formatearMoneda(f.neto, m)}</span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      Ventas +{formatearMoneda(f.ventas, m)} · Vueltos −{formatearMoneda(f.vueltos, m)} · Otras entradas +{formatearMoneda(f.otras_entradas, m)} · Salidas −{formatearMoneda(f.salidas, m)}
                    </p>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      <RentabilidadPanel />
      <EquilibrioPanel />
      <DescuadresPanel />
      {datos && <ExposicionPanel saldos={datos.saldos} />}

      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
        <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">Pagos y movimientos con su fecha</h3>
        {sinDatos && <p className="mt-2 text-xs text-slate-500">Todavía no hay nada. Empieza con "Registrar movimiento" → Saldo inicial.</p>}
        <ul className="mt-1 divide-y divide-slate-100 dark:divide-slate-800">
          {(datos?.movimientos ?? []).map((x) => (
            <li key={x.id} className={`py-2 flex items-start justify-between gap-2 ${x.anulado ? 'opacity-50' : ''}`}>
              <div className="min-w-0">
                <p className={`text-xs font-bold text-slate-900 dark:text-white ${x.anulado ? 'line-through' : ''}`}>
                  {ETIQUETA_TIPO_GENERAL[x.tipo] ?? x.tipo} · {ETIQ_VIA[x.via]}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {fechaCorta(x.fecha)} {x.hora.slice(0, 5)} · {x.concepto} · {x.usuario_nombre}
                  {x.anulado ? ` · ANULADO: ${x.anulacion_motivo ?? ''}` : ''}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className={`text-xs font-black tabular-nums ${x.signo > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                  {x.signo > 0 ? '+' : '−'}{formatearMoneda(x.importe_centavos, x.moneda)}
                </p>
                {!x.anulado && x.origen === 'general' && !x.ref_tipo && (
                  <button type="button" onClick={() => { setAnulando(x); setMotivo(''); setErrorAnular(null); }} className="mt-0.5 text-[11px] text-slate-500 underline inline-flex items-center gap-0.5">
                    <Ban className="h-3 w-3" /> Anular
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {formAbierto && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4">
          <form onSubmit={guardar} className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-4 space-y-3 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-slate-900 dark:text-white">Registrar movimiento</h3>
              <button type="button" onClick={() => setFormAbierto(false)} aria-label="Cerrar"><X className="h-5 w-5" /></button>
            </div>
            <select value={tipo} onChange={(e) => setTipo(e.target.value as TipoNuevo)} className={CLASE_INPUT} aria-label="Tipo de movimiento">
              {OPCIONES_TIPO.map((o) => <option key={o.valor} value={o.valor}>{o.texto}</option>)}
            </select>
            <p className="text-[11px] font-semibold text-slate-500">{tipo === 'CAMBIO' ? 'Lo que sale:' : 'Moneda, vía y monto:'}</p>
            <SelectorDinero moneda={moneda} via={via} monto={monto} onMoneda={setMoneda} onVia={setVia} onMonto={setMonto} />
            {tipo === 'CAMBIO' && (
              <>
                <p className="text-[11px] font-semibold text-slate-500">Lo que entra:</p>
                <SelectorDinero moneda={monedaE} via={viaE} monto={montoE} onMoneda={setMonedaE} onVia={setViaE} onMonto={setMontoE} />
              </>
            )}
            <input value={concepto} onChange={(e) => setConcepto(e.target.value)} placeholder={tipo === 'SALDO_INICIAL' ? 'Concepto (opcional)' : 'Concepto'} maxLength={200} className={CLASE_INPUT} />
            <label className="block text-[11px] font-semibold text-slate-500">
              Fecha
              <input type="date" value={fecha} max={hoyCuba()} onChange={(e) => setFecha(e.target.value)} className={`${CLASE_INPUT} mt-1`} />
            </label>
            {errorForm && <p role="alert" className="text-xs font-semibold text-red-600">{errorForm}</p>}
            <button type="submit" disabled={guardando} className="w-full min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white disabled:opacity-50">
              {guardando ? 'Guardando...' : 'Guardar'}
            </button>
          </form>
        </div>
      )}

      {anulando && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4">
          <form onSubmit={confirmarAnular} className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-4 space-y-3">
            <h3 className="text-base font-black text-slate-900 dark:text-white">Anular movimiento</h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {ETIQUETA_TIPO_GENERAL[anulando.tipo] ?? anulando.tipo} de {formatearMoneda(anulando.importe_centavos, anulando.moneda)}. Si es un cambio de moneda, se anulan los dos lados.
            </p>
            <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo" maxLength={200} className={CLASE_INPUT} autoFocus />
            {errorAnular && <p role="alert" className="text-xs font-semibold text-red-600">{errorAnular}</p>}
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setAnulando(null)} className="min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold">Cancelar</button>
              <button type="submit" className="min-h-[48px] rounded-xl bg-red-600 text-sm font-extrabold text-white">Anular</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
