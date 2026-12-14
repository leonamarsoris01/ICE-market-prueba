import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  LockKeyhole,
  Plus,
  RefreshCw,
  Unlock,
  Wallet,
  X,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { formatearMoneda, parsearTextoACentavos } from '../lib/dinero';
import {
  abrirTurnoCajaLocal,
  cerrarTurnoCajaLocal,
  etiquetaTipoMovimientoCajaTurno,
  registrarMovimientoTurnoLocal,
  reintentarEnvioRechazado,
  tiposMovimientoPermitidosParaRol,
  type EnvioRechazadoInfo,
} from '../lib/sincronizacion';
import {
  MONEDAS,
  type Moneda,
  type MontosPorMoneda,
  type TipoMovimientoTurnoCaja,
  type TurnoActualLocal,
  type UltimoCierreTurno,
  type UsuarioSesion,
} from '../types/modelo';
import { CajasNegocioView } from './CajasNegocioView';
import { GastosView } from './GastosView';
import { SueldosView } from './SueldosView';
import { CajaGeneralView } from './CajaGeneralView';

interface CajaViewProps {
  usuario: UsuarioSesion;
  turnoActual: TurnoActualLocal | null;
  ultimoCierre: UltimoCierreTurno | null;
  enviosRechazados: EnvioRechazadoInfo[];
  onRefrescar: () => Promise<void>;
}

const MONTOS_INICIALES_TEXTO: Record<Moneda, string> = {
  CUP: '0',
  USD: '0',
  EUR: '0',
  MLC: '0',
};

function formatearHoraCorta(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '--:--';
  return new Date(ms).toLocaleTimeString('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function parsearMontosNoNegativos(
  textos: Record<Moneda, string>
): { ok: true; montos: MontosPorMoneda } | { ok: false; error: string } {
  const resultado: MontosPorMoneda = { CUP: 0, USD: 0, EUR: 0, MLC: 0 };
  for (const m of MONEDAS) {
    const raw = (textos[m] ?? '').trim();
    if (!raw) {
      resultado[m] = 0;
      continue;
    }
    const valor = parsearTextoACentavos(raw);
    if (!Number.isFinite(valor) || valor < 0) {
      return {
        ok: false,
        error: `El importe en ${m} debe ser mayor o igual a 0.`,
      };
    }
    resultado[m] = Math.trunc(valor);
  }
  return { ok: true, montos: resultado };
}

export const CajaView: React.FC<CajaViewProps> = ({
  usuario,
  turnoActual,
  ultimoCierre,
  enviosRechazados,
  onRefrescar,
}) => {
  const puedeVerResumenCierre = usuario.rol === 'DUENO' || usuario.rol === 'ADMIN';
  const puedeVerCajasNegocio = usuario.rol === 'DUENO' || usuario.rol === 'ADMIN';
  const [subTab, setSubTab] = useState<'MI_CAJA' | 'CAJAS_NEGOCIO' | 'GASTOS' | 'SUELDOS' | 'GENERAL'>('MI_CAJA');
  const tiposPermitidos = useMemo(
    () => tiposMovimientoPermitidosParaRol(usuario.rol),
    [usuario.rol]
  );

  // Abrir caja
  const [fondoTexto, setFondoTexto] = useState<Record<Moneda, string>>({
    ...MONTOS_INICIALES_TEXTO,
  });

  // Registrar movimiento de caja
  const [modalMovimientoAbierto, setModalMovimientoAbierto] = useState(false);
  const [tipoMov, setTipoMov] = useState<TipoMovimientoTurnoCaja>(
    () => tiposPermitidos[0]?.id ?? 'GASTO_NEGOCIO'
  );
  const [monedaMov, setMonedaMov] = useState<Moneda>('CUP');
  const [importeMovTexto, setImporteMovTexto] = useState('');
  const [notaMov, setNotaMov] = useState('');

  // Cerrar caja (arqueo ciego)
  const [modalCierreAbierto, setModalCierreAbierto] = useState(false);
  const [confirmandoCierre, setConfirmandoCierre] = useState(false);
  const [contadoTexto, setContadoTexto] = useState<Record<Moneda, string>>({
    ...MONTOS_INICIALES_TEXTO,
  });
  const [notaCierre, setNotaCierre] = useState('');

  // Estado UI
  const [procesando, setProcesando] = useState(false);
  const [reintentandoClave, setReintentandoClave] = useState<string | null>(null);
  const [avisoError, setAvisoError] = useState<string | null>(null);
  const [cajaRecienCerrada, setCajaRecienCerrada] = useState(false);

  useEffect(() => {
    if (!tiposPermitidos.some((t) => t.id === tipoMov)) {
      setTipoMov(tiposPermitidos[0]?.id ?? 'GASTO_NEGOCIO');
    }
  }, [tiposPermitidos, tipoMov]);

  useEffect(() => {
    if (turnoActual) {
      setCajaRecienCerrada(false);
    }
  }, [turnoActual?.id]);

  useEffect(() => {
    if (!puedeVerCajasNegocio && subTab !== 'MI_CAJA') {
      setSubTab('MI_CAJA');
    }
  }, [puedeVerCajasNegocio, subTab]);

  const rechazadosCaja = useMemo(
    () =>
      enviosRechazados.filter(
        (r) =>
          r.tipo === 'abrir_turno' ||
          r.tipo === 'mov_caja' ||
          r.tipo === 'cerrar_turno'
      ),
    [enviosRechazados]
  );

  const movimientosOrdenados = useMemo(() => {
    if (!turnoActual) return [];
    return [...turnoActual.movimientos].sort((a, b) =>
      b.creado_en.localeCompare(a.creado_en)
    );
  }, [turnoActual]);

  const manejarAbrirCaja = async (e: React.FormEvent) => {
    e.preventDefault();
    if (procesando) return;
    setAvisoError(null);

    const parsed = parsearMontosNoNegativos(fondoTexto);
    if (!parsed.ok) {
      setAvisoError(parsed.error);
      return;
    }

    setProcesando(true);
    try {
      await abrirTurnoCajaLocal({
        usuario,
        fondo: parsed.montos,
      });
      setFondoTexto({ ...MONTOS_INICIALES_TEXTO });
      setCajaRecienCerrada(false);
      await onRefrescar();
    } catch (err) {
      setAvisoError(err instanceof Error ? err.message : 'No se pudo abrir la caja.');
    } finally {
      setProcesando(false);
    }
  };

  const abrirModalMovimiento = () => {
    setAvisoError(null);
    setTipoMov(tiposPermitidos[0]?.id ?? 'GASTO_NEGOCIO');
    setMonedaMov('CUP');
    setImporteMovTexto('');
    setNotaMov('');
    setModalMovimientoAbierto(true);
  };

  const manejarRegistrarMovimiento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (procesando) return;
    setAvisoError(null);

    const importeCentavos = parsearTextoACentavos(importeMovTexto);
    if (!Number.isFinite(importeCentavos) || importeCentavos < 1) {
      setAvisoError('Escribe un importe mayor que cero.');
      return;
    }

    const notaLimpia = notaMov.trim();
    if (notaLimpia.length < 3 || notaLimpia.length > 200) {
      setAvisoError('La nota debe tener entre 3 y 200 caracteres.');
      return;
    }

    setProcesando(true);
    try {
      await registrarMovimientoTurnoLocal({
        usuario,
        tipo: tipoMov,
        moneda: monedaMov,
        importeCentavos,
        nota: notaLimpia,
      });
      setModalMovimientoAbierto(false);
      setImporteMovTexto('');
      setNotaMov('');
      await onRefrescar();
    } catch (err) {
      setAvisoError(
        err instanceof Error ? err.message : 'No se pudo registrar el movimiento de caja.'
      );
    } finally {
      setProcesando(false);
    }
  };

  const abrirModalCierre = () => {
    setAvisoError(null);
    setContadoTexto({ ...MONTOS_INICIALES_TEXTO });
    setNotaCierre('');
    setConfirmandoCierre(false);
    setModalCierreAbierto(true);
  };

  const solicitarConfirmacionCierre = (e: React.FormEvent) => {
    e.preventDefault();
    setAvisoError(null);
    const parsed = parsearMontosNoNegativos(contadoTexto);
    if (!parsed.ok) {
      setAvisoError(parsed.error);
      return;
    }
    if (notaCierre.trim().length > 200) {
      setAvisoError('La nota no puede pasar de 200 caracteres.');
      return;
    }
    setConfirmandoCierre(true);
  };

  const ejecutarCierre = async () => {
    if (procesando) return;
    const parsed = parsearMontosNoNegativos(contadoTexto);
    if (!parsed.ok) {
      setAvisoError(parsed.error);
      setConfirmandoCierre(false);
      return;
    }

    setProcesando(true);
    setAvisoError(null);
    try {
      const res = await cerrarTurnoCajaLocal({
        usuario,
        contado: parsed.montos,
        nota: notaCierre.trim().slice(0, 200),
      });
      setModalCierreAbierto(false);
      setConfirmandoCierre(false);
      setContadoTexto({ ...MONTOS_INICIALES_TEXTO });
      setNotaCierre('');
      setCajaRecienCerrada(res.cerradaEnServidor);
      await onRefrescar();
    } catch (err) {
      setAvisoError(err instanceof Error ? err.message : 'No se pudo cerrar la caja.');
      setConfirmandoCierre(false);
    } finally {
      setProcesando(false);
    }
  };

  const manejarReintentar = async (clave: string) => {
    setReintentandoClave(clave);
    setAvisoError(null);
    try {
      await reintentarEnvioRechazado(clave);
      await onRefrescar();
    } catch (err) {
      setAvisoError(err instanceof Error ? err.message : 'No se pudo reintentar el envío.');
    } finally {
      setReintentandoClave(null);
    }
  };

  const estaCerrando = turnoActual?.estado === 'CERRANDO';

  return (
    <div className="h-full overflow-y-auto px-3 py-3 space-y-3 pb-8">
      {puedeVerCajasNegocio && (
        <div
          role="tablist"
          aria-label="Secciones de caja"
          className={`grid ${usuario.rol === 'DUENO' ? 'grid-cols-5' : 'grid-cols-4'} gap-1 rounded-2xl bg-slate-200/75 dark:bg-slate-800/80 p-1`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'MI_CAJA'}
            onClick={() => setSubTab('MI_CAJA')}
            className={`min-h-[40px] rounded-xl text-xs font-extrabold transition ${
              subTab === 'MI_CAJA'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Mi caja
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'CAJAS_NEGOCIO'}
            onClick={() => setSubTab('CAJAS_NEGOCIO')}
            className={`min-h-[40px] rounded-xl text-xs font-extrabold transition ${
              subTab === 'CAJAS_NEGOCIO'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Cajas
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'GASTOS'}
            onClick={() => setSubTab('GASTOS')}
            className={`min-h-[40px] rounded-xl text-xs font-extrabold transition ${
              subTab === 'GASTOS'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Gastos
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'SUELDOS'}
            onClick={() => setSubTab('SUELDOS')}
            className={`min-h-[40px] rounded-xl text-xs font-extrabold transition ${
              subTab === 'SUELDOS'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Sueldos
          </button>
          {usuario.rol === 'DUENO' && (
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'GENERAL'}
              onClick={() => setSubTab('GENERAL')}
              className={`min-h-[40px] rounded-xl text-xs font-extrabold transition ${
                subTab === 'GENERAL'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              General
            </button>
          )}
        </div>
      )}

      {puedeVerCajasNegocio && subTab === 'CAJAS_NEGOCIO' ? (
        <CajasNegocioView usuario={usuario} onRefrescarTurnoLocal={onRefrescar} />
      ) : puedeVerCajasNegocio && subTab === 'GASTOS' ? (
        <GastosView usuario={usuario} />
      ) : puedeVerCajasNegocio && subTab === 'SUELDOS' ? (
        <SueldosView usuario={usuario} />
      ) : usuario.rol === 'DUENO' && subTab === 'GENERAL' ? (
        <CajaGeneralView />
      ) : (
        <>
      {avisoError && (
        <div
          role="alert"
          className="rounded-2xl bg-red-600 px-3.5 py-3 text-sm font-semibold text-white flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <span className="break-words">{avisoError}</span>
          </div>
          <button
            type="button"
            onClick={() => setAvisoError(null)}
            className="p-1 rounded-lg hover:bg-black/15 shrink-0"
            aria-label="Cerrar error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Rechazos del servidor en la cola de caja */}
      {rechazadosCaja.length > 0 && (
        <section className="rounded-2xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-3.5 space-y-2.5">
          <div className="flex items-center gap-2 text-red-800 dark:text-red-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <h2 className="text-sm font-bold">
              Movimientos de caja con error en servidor ({rechazadosCaja.length})
            </h2>
          </div>
          <div className="space-y-2">
            {rechazadosCaja.map((item) => (
              <div
                key={item.clave}
                className="rounded-xl border border-red-200 dark:border-red-900/70 bg-white dark:bg-slate-900 p-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    {item.titulo}
                  </p>
                  <p className="text-xs text-red-700 dark:text-red-300 mt-0.5 break-words">
                    {item.error}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={reintentandoClave === item.clave}
                  onClick={() => void manejarReintentar(item.clave)}
                  className="min-h-[38px] px-3 rounded-xl bg-red-600 text-xs font-bold text-white inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      reintentandoClave === item.clave ? 'animate-spin' : ''
                    }`}
                  />
                  <span>Reintentar</span>
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {!turnoActual ? (
        <>
          {cajaRecienCerrada && (
            <div
              role="status"
              className="rounded-2xl bg-emerald-600 px-4 py-3 text-white flex items-center gap-2.5 shadow-xs"
            >
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <div className="text-sm font-bold">Caja cerrada</div>
            </div>
          )}

          {/* Resumen del último cierre SOLO para Dueño / Admin */}
          {puedeVerResumenCierre && ultimoCierre && (
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    Último cierre
                    {ultimoCierre.turno_numero !== null
                      ? ` · Caja #${ultimoCierre.turno_numero}`
                      : ''}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Cerrada a las {formatearHoraCorta(ultimoCierre.cerrado_en)}
                    {ultimoCierre.nota ? ` · ${ultimoCierre.nota}` : ''}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {MONEDAS.map((m) => {
                  const esp = ultimoCierre.esperado[m];
                  const cont = ultimoCierre.contado[m];
                  const dif = ultimoCierre.diferencia[m];
                  const colorDif =
                    dif < 0
                      ? 'text-red-600 dark:text-red-400'
                      : dif > 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-600 dark:text-slate-300';
                  const textoDif =
                    dif < 0
                      ? `Faltante ${formatearMoneda(dif, m)}`
                      : dif > 0
                        ? `Sobrante +${formatearMoneda(dif, m)}`
                        : 'Cuadra (0)';

                  return (
                    <div
                      key={m}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-1 text-xs tabular-nums"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-extrabold text-slate-900 dark:text-white">{m}</span>
                        <span className={`font-extrabold ${colorDif}`}>{textoDif}</span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                        <span>Esperado:</span>
                        <span className="font-semibold">{formatearMoneda(esp, m)}</span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                        <span>Contado:</span>
                        <span className="font-semibold">{formatearMoneda(cont, m)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Formulario Abrir caja */}
          <form
            onSubmit={manejarAbrirCaja}
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4"
          >
            <div className="flex items-start gap-2.5">
              <div className="h-10 w-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Unlock className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Abrir caja
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Indica el efectivo inicial en caja para este turno. Solo efectivo.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {MONEDAS.map((m) => (
                <div key={m} className="space-y-1">
                  <label
                    htmlFor={`fondo-${m}`}
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300"
                  >
                    Fondo {m}
                  </label>
                  <input
                    id={`fondo-${m}`}
                    type="text"
                    inputMode="decimal"
                    value={fondoTexto[m]}
                    onChange={(e) =>
                      setFondoTexto((prev) => ({ ...prev, [m]: e.target.value }))
                    }
                    placeholder="0"
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-base font-bold tabular-nums text-slate-900 dark:text-white"
                  />
                </div>
              ))}
            </div>

            <button
              type="submit"
              disabled={procesando}
              className="w-full min-h-[52px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-base font-extrabold text-white shadow-xs transition active:scale-[0.99] disabled:opacity-50"
            >
              {procesando ? 'Abriendo caja...' : 'Abrir caja'}
            </button>
          </form>
        </>
      ) : (
        <>
          {/* Cabecera del turno abierto */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5 flex-wrap">
                  <Wallet className="h-5 w-5 text-emerald-600 shrink-0" />
                  <span>
                    {turnoActual.numero !== null
                      ? `Caja #${turnoActual.numero} abierta desde ${formatearHoraCorta(
                          turnoActual.abierto_en
                        )}`
                      : `Caja abierta desde ${formatearHoraCorta(turnoActual.abierto_en)}`}
                  </span>
                </h2>
              </div>
              {turnoActual.pendiente_envio && (
                <span className="inline-flex items-center gap-1 rounded-lg bg-amber-100 dark:bg-amber-950/70 px-2 py-1 text-[11px] font-bold text-amber-800 dark:text-amber-300 shrink-0">
                  <Clock className="h-3 w-3" />
                  Pendiente de envío
                </span>
              )}
            </div>

            {estaCerrando && (
              <div
                role="status"
                className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-3 py-2.5 text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2"
              >
                <Clock className="h-4 w-4 shrink-0" />
                <span>Tu caja está cerrándose (pendiente de envío).</span>
              </div>
            )}

            <div>
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-1.5">
                Fondo de apertura (efectivo)
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {MONEDAS.map((m) => (
                  <div
                    key={m}
                    className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 px-3 py-2 tabular-nums"
                  >
                    <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                      {m}
                    </p>
                    <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                      {formatearMoneda(turnoActual.fondo[m], m)}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={estaCerrando || procesando}
                onClick={abrirModalMovimiento}
                className="min-h-[48px] rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 text-sm font-extrabold text-white inline-flex items-center justify-center gap-2 disabled:opacity-45"
              >
                <Plus className="h-4 w-4" />
                <span>Registrar gasto o pago</span>
              </button>
              <button
                type="button"
                disabled={estaCerrando || procesando}
                onClick={abrirModalCierre}
                className="min-h-[48px] rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 px-4 text-sm font-extrabold text-white inline-flex items-center justify-center gap-2 disabled:opacity-45"
              >
                <LockKeyhole className="h-4 w-4" />
                <span>Cerrar caja</span>
              </button>
            </div>
          </section>

          {/* Movimientos del turno */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Movimientos del turno ({movimientosOrdenados.length})
            </h3>
            {movimientosOrdenados.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Aún no hay movimientos registrados en este turno.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {movimientosOrdenados.map((m) => {
                  const esEntrada = m.tipo === 'ENTRADA_EFECTIVO';
                  return (
                    <div key={m.id} className="py-2.5 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                            {etiquetaTipoMovimientoCajaTurno(m.tipo)}
                          </span>
                          {m.pendiente_envio && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 dark:bg-amber-950/70 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                              Pendiente de envío
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 break-words">
                          {m.nota}
                        </p>
                        <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                          {formatearHoraCorta(m.creado_en)}
                          {m.usuario_nombre ? ` · ${m.usuario_nombre}` : ''}
                        </p>
                      </div>
                      <span
                        className={`text-sm font-extrabold tabular-nums shrink-0 ${
                          esEntrada
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {esEntrada ? '+' : '-'}
                        {formatearMoneda(m.importe_centavos, m.moneda)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* Modal: Registrar gasto o pago */}
      {modalMovimientoAbierto && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs"
        >
          <form
            onSubmit={manejarRegistrarMovimiento}
            className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                Registrar gasto o pago
              </h3>
              <button
                type="button"
                onClick={() => setModalMovimientoAbierto(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Cerrar"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                Tipo de movimiento
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {tiposPermitidos.map((t) => {
                  const activo = tipoMov === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTipoMov(t.id)}
                      className={`min-h-[42px] px-2.5 py-1.5 rounded-xl text-xs font-bold text-left border transition ${
                        activo
                          ? t.id === 'RETIRO_DUENO'
                            ? 'border-amber-600 bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-300'
                            : 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label
                  htmlFor="mov-moneda"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Moneda
                </label>
                <select
                  id="mov-moneda"
                  value={monedaMov}
                  onChange={(e) => setMonedaMov(e.target.value as Moneda)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-sm font-bold text-slate-900 dark:text-white"
                >
                  {MONEDAS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2">
                <label
                  htmlFor="mov-importe"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Importe
                </label>
                <input
                  id="mov-importe"
                  type="text"
                  inputMode="decimal"
                  required
                  value={importeMovTexto}
                  onChange={(e) => setImporteMovTexto(e.target.value)}
                  placeholder="0.00"
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-base font-bold tabular-nums text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="mov-nota"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
              >
                Nota (3 a 200 caracteres)
              </label>
              <input
                id="mov-nota"
                type="text"
                required
                minLength={3}
                maxLength={200}
                value={notaMov}
                onChange={(e) => setNotaMov(e.target.value)}
                placeholder="Ej. Pago de hielo o cambio de efectivo"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>

            {avisoError && (
              <p className="text-xs font-semibold text-red-600 dark:text-red-400">{avisoError}</p>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={procesando}
                onClick={() => setModalMovimientoAbierto(false)}
                className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={procesando}
                className="flex-1 min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white disabled:opacity-50"
              >
                {procesando ? 'Guardando...' : 'Guardar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Cerrar caja (arqueo ciego) */}
      {modalCierreAbierto && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                Cerrar caja
              </h3>
              <button
                type="button"
                disabled={procesando}
                onClick={() => setModalCierreAbierto(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Cerrar"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {!confirmandoCierre ? (
              <form onSubmit={solicitarConfirmacionCierre} className="space-y-3.5">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Cuenta el efectivo que hay en caja por cada moneda. Solo efectivo.
                </p>

                <div className="grid grid-cols-2 gap-2.5">
                  {MONEDAS.map((m) => (
                    <div key={m} className="space-y-1">
                      <label
                        htmlFor={`contado-${m}`}
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300"
                      >
                        Efectivo contado {m}
                      </label>
                      <input
                        id={`contado-${m}`}
                        type="text"
                        inputMode="decimal"
                        value={contadoTexto[m]}
                        onChange={(e) =>
                          setContadoTexto((prev) => ({ ...prev, [m]: e.target.value }))
                        }
                        placeholder="0"
                        className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-base font-bold tabular-nums text-slate-900 dark:text-white"
                      />
                    </div>
                  ))}
                </div>

                <div>
                  <label
                    htmlFor="nota-cierre"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Nota (opcional, máx. 200 caracteres)
                  </label>
                  <input
                    id="nota-cierre"
                    type="text"
                    maxLength={200}
                    value={notaCierre}
                    onChange={(e) => setNotaCierre(e.target.value)}
                    placeholder="Observación de cierre"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>

                {avisoError && (
                  <p className="text-xs font-semibold text-red-600 dark:text-red-400">
                    {avisoError}
                  </p>
                )}

                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    disabled={procesando}
                    onClick={() => setModalCierreAbierto(false)}
                    className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={procesando}
                    className="flex-1 min-h-[48px] rounded-xl bg-slate-900 dark:bg-emerald-600 text-sm font-extrabold text-white"
                  >
                    Continuar
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <p className="text-sm font-bold text-slate-900 dark:text-white">
                  ¿Cerrar la caja? No podrás deshacerlo
                </p>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 grid grid-cols-2 gap-2 text-xs tabular-nums">
                  {MONEDAS.map((m) => {
                    const c = Math.max(0, parsearTextoACentavos(contadoTexto[m] || '0'));
                    return (
                      <div key={m} className="flex items-center justify-between">
                        <span className="text-slate-500 font-bold">{m}:</span>
                        <span className="font-extrabold text-slate-900 dark:text-white">
                          {formatearMoneda(c, m)}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {notaCierre.trim() && (
                  <p className="text-xs text-slate-600 dark:text-slate-300 break-words">
                    Nota: {notaCierre.trim()}
                  </p>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={procesando}
                    onClick={() => setConfirmandoCierre(false)}
                    className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
                  >
                    Volver
                  </button>
                  <button
                    type="button"
                    disabled={procesando}
                    onClick={() => void ejecutarCierre()}
                    className="flex-1 min-h-[48px] rounded-xl bg-red-600 text-sm font-extrabold text-white disabled:opacity-50"
                  >
                    {procesando ? 'Cerrando...' : 'Sí, cerrar caja'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};
