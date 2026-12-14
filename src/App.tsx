/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  AlertTriangle,
  Boxes,
  ClipboardList,
  Lock,
  Moon,
  ReceiptText,
  RefreshCw,
  Settings,
  ShoppingCart,
  Sun,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AjustesRespaldoView } from './components/AjustesRespaldoView';
import { CajaView } from './components/CajaView';
import { MetaSemanalBanner } from './components/MetaSemanalBanner';
import { RelojAviso } from './components/RelojAviso';
import { AvisosRelojDueno } from './components/AvisosRelojDueno';
import { HistorialVentasView } from './components/HistorialVentasView';
import { InventarioView } from './components/InventarioView';
import { PinLockScreen } from './components/PinLockScreen';
import { PreciosVendedorView } from './components/PreciosVendedorView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { VentaRapidaView } from './components/VentaRapidaView';
import {
  cargarHistorialCambios,
  suscribirAvisoHistorial,
} from './db/historialDb';
import {
  actualizarTasasAutomaticas,
  cargarEstadoCompleto,
  type SnapshotEstadoApp,
} from './db/indexedDb';
import { useOnlineStatus } from './hooks/usePWA';
import { calcularLotesPorProducto, calcularStockPorProducto } from './lib/calculos';
import { obtenerFechaHoraLocal } from './lib/dinero';
import {
  consultarTasasWorker,
  esTasaViejaOSinFecha,
  limpiarTokenEltoqueLegacy,
  obtenerTextoUltimaFechaTasas,
  puedeConsultarTasasAutomaticamente,
  registrarConsultaAutoMs,
} from './lib/eltoque';
import {
  borrarSesionServidor,
  login as loginServidor,
  sesionServidorVencida,
  suscribirSesionExpirada,
  suscribirSesionRenovada,
} from './lib/servidor';
import {
  leerFoliosServidorMapa,
  leerTurnoActualLocal,
  leerUltimoCierreTurno,
  listarEnviosRechazados,
  sincronizarConServidor,
  suscribirAvisosSync,
  suscribirDatosActualizadosSync,
  suscribirEstadoSync,
  type AvisoSync,
  type EnvioRechazadoInfo,
  type EstadoSync,
} from './lib/sincronizacion';
import type {
  CambioHistorial,
  TurnoActualLocal,
  UltimoCierreTurno,
  UsuarioSesion,
} from './types/modelo';

const INTERVALO_SYNC_MS = 2 * 60 * 1000;
const INACTIVIDAD_BLOQUEO_MS = 10 * 60 * 1000;

function formatearHoraSync(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleTimeString('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

type PestanaDueno = 'VENDER' | 'VENTAS' | 'STOCK' | 'CAJA' | 'AJUSTES';
type PestanaVendedor = 'VENDER' | 'PRECIOS' | 'CAJA';

export default function App() {
  const [estado, setEstado] = useState<SnapshotEstadoApp | null>(null);
  const [cargando, setCargando] = useState(true);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [usuario, setUsuario] = useState<UsuarioSesion | null>(null);
  const [bloqueado, setBloqueado] = useState(false);
  const [tabDueno, setTabDueno] = useState<PestanaDueno>('VENDER');
  const [tabVendedor, setTabVendedor] = useState<PestanaVendedor>('VENDER');
  const [temaOscuro, setTemaOscuro] = useState<boolean>(() => {
    try {
      return localStorage.getItem('bodega_tema_oscuro') === '1';
    } catch {
      return false;
    }
  });

  const [ahoraMs, setAhoraMs] = useState<number>(() => Date.now());
  const [actualizandoTasas, setActualizandoTasas] = useState(false);
  const [avisoTasa, setAvisoTasa] = useState<{ tipo: 'ok' | 'aviso'; texto: string } | null>(null);
  const [avisoHistorial, setAvisoHistorial] = useState<string | null>(null);
  const [historialCambios, setHistorialCambios] = useState<CambioHistorial[]>([]);
  const [enfocarManualNonce, setEnfocarManualNonce] = useState(0);
  const [avisoSoloDuenoManual, setAvisoSoloDuenoManual] = useState(false);
  const [avisoSesion, setAvisoSesion] = useState<string | null>(null);
  const [sesionVencida, setSesionVencida] = useState<boolean>(() => sesionServidorVencida());
  const [renovando, setRenovando] = useState(false);
  const [pinRenovar, setPinRenovar] = useState('');
  const [errorRenovar, setErrorRenovar] = useState<string | null>(null);
  const [cargandoRenovar, setCargandoRenovar] = useState(false);
  const [avisoLoginExterno, setAvisoLoginExterno] = useState<string | null>(null);
  const [syncEstado, setSyncEstado] = useState<EstadoSync>({
    sincronizando: false,
    pendientes: 0,
    ventasPendientes: 0,
    movimientosPendientes: 0,
    cajaPendientes: 0,
    cierreCajaPendiente: false,
    enviosRechazados: 0,
    ultimaBajadaEn: null,
    tieneCorte: true,
  });
  const [foliosServidor, setFoliosServidor] = useState<Record<string, number>>({});
  const [turnoActual, setTurnoActual] = useState<TurnoActualLocal | null>(null);
  const [ultimoCierre, setUltimoCierre] = useState<UltimoCierreTurno | null>(null);
  const [enviosRechazados, setEnviosRechazados] = useState<EnvioRechazadoInfo[]>([]);
  const [avisoSync, setAvisoSync] = useState<AvisoSync | null>(null);

  const estadoRef = useRef<SnapshotEstadoApp | null>(null);
  estadoRef.current = estado;
  const usuarioRef = useRef<UsuarioSesion | null>(null);
  usuarioRef.current = usuario;
  const actualizandoRef = useRef(false);
  const autoInicioHechoRef = useRef(false);
  const ultimaActividadMsRef = useRef<number>(Date.now());
  const ocultadoEnMsRef = useRef<number | null>(null);

  const isOnline = useOnlineStatus();

  useEffect(() => {
    limpiarTokenEltoqueLegacy();
    const unsubHistorial = suscribirAvisoHistorial((msg) => setAvisoHistorial(msg));
    // La sesión del servidor venció: NO se saca al usuario (se perdería el carrito). Se avisa y se renueva con el PIN.
    const unsubSesion = suscribirSesionExpirada(() => {
      setSesionVencida(true);
    });
    const unsubRenovada = suscribirSesionRenovada(() => {
      setSesionVencida(false);
      setRenovando(false);
      setPinRenovar('');
      setErrorRenovar(null);
    });
    const unsubEstadoSync = suscribirEstadoSync((est) => setSyncEstado(est));
    const unsubAvisosSync = suscribirAvisosSync((av) => setAvisoSync(av));
    return () => {
      unsubHistorial();
      unsubSesion();
      unsubRenovada();
      unsubEstadoSync();
      unsubAvisosSync();
    };
  }, []);

  useEffect(() => {
    const recalcular = () => setAhoraMs(Date.now());
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        recalcular();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', recalcular);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', recalcular);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (temaOscuro) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('bodega_tema_oscuro', temaOscuro ? '1' : '0');
    } catch {
      // Ignorar si almacenamiento restringido
    }
  }, [temaOscuro]);

  const renovarSesionConPin = useCallback(async () => {
    const actual = usuarioRef.current;
    if (!actual) return;
    const pin = pinRenovar.trim();
    if (!/^\d{6,8}$/.test(pin)) {
      setErrorRenovar('Escribe tu PIN (6 a 8 dígitos).');
      return;
    }
    setCargandoRenovar(true);
    setErrorRenovar(null);
    try {
      const res = await loginServidor(actual.nombre, pin);
      if (!res.ok) {
        setErrorRenovar(res.mensaje);
        return;
      }
      if (res.usuario.id !== actual.id) {
        setErrorRenovar('Ese PIN pertenece a otra cuenta.');
        borrarSesionServidor();
        return;
      }
      void sincronizarConServidor(actual);
    } finally {
      setCargandoRenovar(false);
      setPinRenovar('');
    }
  }, [pinRenovar]);

  const cerrarSesion = useCallback(() => {
    borrarSesionServidor();
    setBloqueado(false);
    setAvisoSesion(null);
    setTurnoActual(null);
    setUltimoCierre(null);
    setUsuario(null);
  }, []);

  const refrescarEstado = useCallback(async () => {
    try {
      const u = usuarioRef.current;
      const [snap, hist, foliosMap, turno, cierre, rechazados] = await Promise.all([
        cargarEstadoCompleto(),
        cargarHistorialCambios().catch(() => [] as CambioHistorial[]),
        leerFoliosServidorMapa(),
        u ? leerTurnoActualLocal(u.id) : Promise.resolve(null),
        u ? leerUltimoCierreTurno(u.id, u.rol) : Promise.resolve(null),
        listarEnviosRechazados(),
      ]);
      setEstado(snap);
      setHistorialCambios(hist);
      setFoliosServidor(foliosMap);
      setTurnoActual(turno);
      setUltimoCierre(cierre);
      setEnviosRechazados(rechazados);
      setAhoraMs(Date.now());
      setErrorCarga(null);
    } catch (err) {
      setErrorCarga(err instanceof Error ? err.message : 'Error al abrir la base de datos local.');
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void refrescarEstado();
    return suscribirDatosActualizadosSync(() => {
      void refrescarEstado();
    });
  }, [refrescarEstado]);

  useEffect(() => {
    void refrescarEstado();
  }, [usuario?.id, refrescarEstado]);

  useEffect(() => {
    void listarEnviosRechazados()
      .then(setEnviosRechazados)
      .catch(() => undefined);
  }, [syncEstado.enviosRechazados]);

  const ejecutarActualizacionTasas = useCallback(
    async (esAutomatica: boolean) => {
      const u = usuarioRef.current;
      if (!u || (u.rol !== 'DUENO' && u.rol !== 'ADMIN')) return;
      if (actualizandoRef.current) return;
      if (esAutomatica) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) return;
        if (!puedeConsultarTasasAutomaticamente()) return;
      }

      actualizandoRef.current = true;
      setActualizandoTasas(true);
      registrarConsultaAutoMs();

      try {
        const res = await consultarTasasWorker();
        if (res.ok) {
          await actualizarTasasAutomaticas({
            tasas: res.tasas,
            actualizadoEnIso: res.actualizadoEnIso,
            usuario: usuarioRef.current,
          });
          await refrescarEstado();
          setAhoraMs(Date.now());
          setAvisoTasa({ tipo: 'ok', texto: 'Tasa actualizada desde elTOQUE' });
        } else {
          const fechaTexto = obtenerTextoUltimaFechaTasas(estadoRef.current?.configuracion);
          setAvisoTasa({
            tipo: 'aviso',
            texto: `No se pudo actualizar la tasa. Usando la última guardada (${fechaTexto})`,
          });
        }
      } catch {
        const fechaTexto = obtenerTextoUltimaFechaTasas(estadoRef.current?.configuracion);
        setAvisoTasa({
          tipo: 'aviso',
          texto: `No se pudo actualizar la tasa. Usando la última guardada (${fechaTexto})`,
        });
      } finally {
        actualizandoRef.current = false;
        setActualizandoTasas(false);
      }
    },
    [refrescarEstado]
  );

  // Actualización automática de tasas (elTOQUE) solo para DUENO y ADMIN
  useEffect(() => {
    if (!usuario) {
      autoInicioHechoRef.current = false;
      return;
    }
    const puedeActualizar = usuario.rol === 'DUENO' || usuario.rol === 'ADMIN';
    if (!cargando && estado && puedeActualizar && !autoInicioHechoRef.current) {
      autoInicioHechoRef.current = true;
      void ejecutarActualizacionTasas(true);
    }
  }, [cargando, estado, usuario, ejecutarActualizacionTasas]);

  // Bloqueo por 10 min de inactividad en primer plano o >10 min en segundo plano (sin perder carrito ni turno)
  useEffect(() => {
    if (!usuario || bloqueado) return;

    ultimaActividadMsRef.current = Date.now();
    ocultadoEnMsRef.current =
      document.visibilityState === 'hidden' ? Date.now() : null;

    const registrarInteraccion = () => {
      if (document.visibilityState === 'hidden') return;
      ultimaActividadMsRef.current = Date.now();
    };

    const verificarBloqueo = () => {
      const ahora = Date.now();
      const enSegundoPlanoMs =
        ocultadoEnMsRef.current !== null ? ahora - ocultadoEnMsRef.current : 0;
      const sinInteraccionMs = ahora - ultimaActividadMsRef.current;
      if (
        enSegundoPlanoMs >= INACTIVIDAD_BLOQUEO_MS ||
        sinInteraccionMs >= INACTIVIDAD_BLOQUEO_MS
      ) {
        setBloqueado(true);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        ocultadoEnMsRef.current = ocultadoEnMsRef.current ?? Date.now();
      } else {
        verificarBloqueo();
        ocultadoEnMsRef.current = null;
      }
    };

    const onRegreso = () => {
      if (document.visibilityState === 'visible') {
        verificarBloqueo();
        ocultadoEnMsRef.current = null;
      }
    };

    window.addEventListener('pointerdown', registrarInteraccion, { passive: true });
    window.addEventListener('keydown', registrarInteraccion, { passive: true });
    window.addEventListener('touchstart', registrarInteraccion, { passive: true });
    window.addEventListener('scroll', registrarInteraccion, { capture: true, passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onRegreso);
    window.addEventListener('focus', onRegreso);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        verificarBloqueo();
      }
    }, 5_000);

    return () => {
      window.removeEventListener('pointerdown', registrarInteraccion);
      window.removeEventListener('keydown', registrarInteraccion);
      window.removeEventListener('touchstart', registrarInteraccion);
      window.removeEventListener('scroll', registrarInteraccion, true);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onRegreso);
      window.removeEventListener('focus', onRegreso);
      window.clearInterval(intervalId);
    };
  }, [usuario, bloqueado]);

  // Sincronización con servidor: al entrar, al volver a primer plano, al recuperar conexión y cada 2 minutos
  // (Sigue funcionando con la pantalla bloqueada: el bloqueo solo oculta la interfaz.)
  useEffect(() => {
    if (!usuario || cargando) return;

    const dispararSync = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void sincronizarConServidor(usuario);
    };

    dispararSync();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        dispararSync();
      }
    };
    const onOnline = () => {
      dispararSync();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    const intervalId = window.setInterval(dispararSync, INTERVALO_SYNC_MS);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.clearInterval(intervalId);
    };
  }, [usuario, cargando]);

  const alertaTasaVieja = useMemo(() => {
    if (!estado) return false;
    return esTasaViejaOSinFecha(estado.configuracion, ahoraMs);
  }, [estado, ahoraMs]);

  const alertaRespaldo24h = useMemo(() => {
    if (!estado) return false;
    const ultimo = estado.configuracion.ultimo_respaldo_en;
    if (!ultimo) {
      return estado.ventas.length > 0;
    }
    const ms = Date.now() - Date.parse(ultimo);
    return Number.isFinite(ms) && ms > 24 * 60 * 60 * 1000;
  }, [estado]);

  const totalAlertasStock = useMemo(() => {
    if (!estado) return 0;
    const { fecha: hoy } = obtenerFechaHoraLocal();
    const stockMapa = calcularStockPorProducto(estado.movimientosInventario);
    const lotesMapa = calcularLotesPorProducto(
      estado.movimientosInventario,
      estado.configuracion.dias_alerta_vencimiento,
      hoy
    );
    let count = 0;
    for (const p of estado.productos) {
      if (!p.activo) continue;
      const stock = stockMapa.get(p.id) ?? 0;
      if (stock <= p.stock_minimo_milesimas) count++;
      const lotes = lotesMapa.get(p.id) ?? [];
      for (const l of lotes) {
        if (l.estado_vencimiento === 'VENCIDO' || l.estado_vencimiento === 'POR_VENCER') {
          count++;
        }
      }
    }
    return count;
  }, [estado]);

  if (cargando) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#F4F6F8] dark:bg-slate-950 p-6">
        <p className="text-base font-semibold text-slate-700 dark:text-slate-300">
          Cargando caja local...
        </p>
      </div>
    );
  }

  if (errorCarga || !estado) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center bg-[#F4F6F8] dark:bg-slate-950 p-6 text-center space-y-3">
        <p className="text-base font-bold text-red-600 dark:text-red-400">
          {errorCarga ?? 'No se pudo iniciar la base local.'}
        </p>
        <button
          type="button"
          onClick={() => void refrescarEstado()}
          className="min-h-[48px] px-5 rounded-xl bg-slate-900 text-white text-sm font-bold"
        >
          Reintentar
        </button>
      </div>
    );
  }

  if (!usuario) {
    return (
      <PinLockScreen
        nombreMercado={estado.configuracion.nombre_mercado}
        temaOscuro={temaOscuro}
        onToggleTema={() => setTemaOscuro((v) => !v)}
        avisoExterno={avisoLoginExterno}
        onLimpiarAvisoExterno={() => setAvisoLoginExterno(null)}
        onAuthenticated={(sesion, opciones) => {
          ultimaActividadMsRef.current = Date.now();
          ocultadoEnMsRef.current = null;
          setBloqueado(false);
          setUsuario(sesion);
          setAvisoLoginExterno(null);
          setAvisoSesion(opciones?.aviso ?? null);
          setTabDueno('VENDER');
          setTabVendedor('VENDER');
        }}
      />
    );
  }

  const esDueno = usuario.rol === 'DUENO';
  // Dueño y Admin usan el menú completo; lo que cada uno puede hacer lo limita cada pantalla.
  const esGestion = usuario.rol === 'DUENO' || usuario.rol === 'ADMIN';
  const puedeEditarTasas = usuario.rol === 'DUENO' || usuario.rol === 'ADMIN';
  const partesPendientes: string[] = [];
  if (syncEstado.pendientes > 0) {
    partesPendientes.push(
      `${syncEstado.pendientes} ${syncEstado.pendientes === 1 ? 'cambio' : 'cambios'}`
    );
  }
  if (syncEstado.ventasPendientes > 0) {
    partesPendientes.push(
      `${syncEstado.ventasPendientes} ${syncEstado.ventasPendientes === 1 ? 'venta' : 'ventas'}`
    );
  }
  if (syncEstado.movimientosPendientes > 0) {
    partesPendientes.push(
      `${syncEstado.movimientosPendientes} ${
        syncEstado.movimientosPendientes === 1 ? 'movimiento' : 'movimientos'
      }`
    );
  }
  if (syncEstado.cajaPendientes > 0) {
    partesPendientes.push(`${syncEstado.cajaPendientes} de caja`);
  }
  const hayPendientesSync = partesPendientes.length > 0;
  const hayColaSinCorte =
    !syncEstado.tieneCorte &&
    (syncEstado.ventasPendientes > 0 || syncEstado.movimientosPendientes > 0);
  const textoIndicadorSync = !isOnline
    ? hayPendientesSync
      ? `Sin conexión (${partesPendientes.join(', ')})`
      : 'Sin conexión'
    : hayPendientesSync
      ? `Pendiente: ${partesPendientes.join(', ')}${
          hayColaSinCorte ? ' · falta subir inventario inicial (Ajustes)' : ''
        }`
      : syncEstado.ultimaBajadaEn
        ? `Sincronizado ${formatearHoraSync(syncEstado.ultimaBajadaEn)}`
        : syncEstado.sincronizando
          ? 'Sincronizando...'
          : 'Sincronizado';

  return (
    <>
      {bloqueado && (
        <PinLockScreen
          nombreMercado={estado.configuracion.nombre_mercado}
          temaOscuro={temaOscuro}
          onToggleTema={() => setTemaOscuro((v) => !v)}
          usuarioBloqueado={usuario}
          avisoExterno={avisoLoginExterno}
          onLimpiarAvisoExterno={() => setAvisoLoginExterno(null)}
          onAuthenticated={(sesion, opciones) => {
            ultimaActividadMsRef.current = Date.now();
            ocultadoEnMsRef.current = null;
            setBloqueado(false);
            setAvisoLoginExterno(null);
            if (sesion.id !== usuario.id) {
              setUsuario(sesion);
              setAvisoSesion(opciones?.aviso ?? null);
              setTabDueno('VENDER');
              setTabVendedor('VENDER');
            } else if (opciones?.aviso) {
              setAvisoSesion(opciones.aviso);
            }
          }}
        />
      )}
      <div
        aria-hidden={bloqueado}
        className={
          bloqueado
            ? 'hidden'
            : 'h-dvh flex flex-col bg-[#F4F6F8] dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden'
        }
      >
      {/* Barra superior compacta */}
      <header className="shrink-0 min-h-13 py-1 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 flex items-center justify-between gap-2">
        <div className="min-w-0 flex flex-col justify-center">
          <div className="min-w-0 flex items-center gap-1.5">
            <span className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-white truncate">
              {estado.configuracion.nombre_mercado}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
              · {usuario.nombre} (
              {esDueno ? 'Dueño' : usuario.rol === 'ADMIN' ? 'Admin' : 'Vendedor'})
            </span>
          </div>
          <span
            className={`text-[11px] leading-tight truncate ${
              !isOnline || hayPendientesSync
                ? 'text-amber-700 dark:text-amber-400 font-semibold'
                : 'text-emerald-700 dark:text-emerald-400 font-medium'
            }`}
          >
            {textoIndicadorSync}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!isOnline && (
            <span
              className="inline-flex items-center gap-1 text-xs font-bold text-amber-700 dark:text-amber-400 px-1"
              title="Sin internet. Todo se guarda en el teléfono."
            >
              <WifiOff className="h-4 w-4" />
            </span>
          )}
          <PWAInstallButton />
          <button
            type="button"
            onClick={() => setTemaOscuro((v) => !v)}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Cambiar tema claro u oscuro"
          >
            {temaOscuro ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={cerrarSesion}
            className="min-h-[40px] px-2.5 inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
            aria-label="Bloquear caja y cambiar usuario"
          >
            <Lock className="h-3.5 w-3.5" />
            <span>PIN</span>
          </button>
        </div>
      </header>

      {/* Aviso de sesión sin conexión */}
      {avisoSesion && (
        <div
          role="status"
          className="shrink-0 bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-900 px-3 py-1.5 flex items-center justify-between gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200"
        >
          <span className="min-w-0 break-words">{avisoSesion}</span>
          <button
            type="button"
            onClick={() => setAvisoSesion(null)}
            aria-label="Cerrar aviso de sesión"
            className="shrink-0 p-1 rounded-lg hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Sesión del servidor vencida: se puede seguir trabajando; los envíos esperan hasta renovarla */}
      {sesionVencida && (
        <div
          role="alert"
          className="shrink-0 bg-amber-100 dark:bg-amber-950/80 border-b border-amber-300 dark:border-amber-800 px-3 py-2 text-xs font-bold text-amber-950 dark:text-amber-100"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 break-words">
              La sesión con el servidor venció. Puedes seguir vendiendo; los envíos esperan hasta renovarla.
            </span>
            <button
              type="button"
              onClick={() => setRenovando((v) => !v)}
              className="shrink-0 min-h-[34px] rounded-lg bg-amber-800 px-3 py-1 text-xs font-bold text-white"
            >
              {renovando ? 'Cancelar' : 'Renovar sesión'}
            </button>
          </div>
          {renovando && (
            <form
              className="mt-2 flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void renovarSesionConPin();
              }}
            >
              <input
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                maxLength={8}
                value={pinRenovar}
                onChange={(e) => setPinRenovar(e.target.value.replace(/\D/g, ''))}
                placeholder="Tu PIN"
                className="min-h-[40px] w-36 rounded-lg border border-amber-400 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
              <button
                type="submit"
                disabled={cargandoRenovar}
                className="min-h-[40px] rounded-lg bg-emerald-700 px-3 text-xs font-bold text-white disabled:opacity-50"
              >
                {cargandoRenovar ? 'Renovando...' : 'Renovar'}
              </button>
              {errorRenovar && (
                <span className="text-xs font-bold text-red-700 dark:text-red-300">{errorRenovar}</span>
              )}
            </form>
          )}
        </div>
      )}

      {/* Aviso discreto de sincronización (conflicto 409 o permiso 403) */}
      {avisoSync && (
        <div
          role="status"
          className={`shrink-0 border-b px-3 py-1.5 flex items-center justify-between gap-2 text-xs font-semibold ${
            avisoSync.tipo === 'error'
              ? 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
              : 'bg-sky-50 dark:bg-sky-950/60 border-sky-200 dark:border-sky-900 text-sky-900 dark:text-sky-200'
          }`}
        >
          <span className="min-w-0 break-words">{avisoSync.texto}</span>
          <button
            type="button"
            onClick={() => setAvisoSync(null)}
            aria-label="Cerrar aviso de sincronización"
            className="shrink-0 p-1 rounded-lg hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Alerta no bloqueante si la tasa tiene más de 24h o no tiene fecha */}
      {alertaTasaVieja && (
        <div
          role="status"
          className="shrink-0 bg-amber-100 dark:bg-amber-950/80 border-b border-amber-300 dark:border-amber-800 px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
        >
          <div className="flex items-start sm:items-center gap-1.5 text-xs font-bold text-amber-950 dark:text-amber-100 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400 mt-0.5 sm:mt-0" />
            <span>
              Atención: la tasa tiene más de 24 horas o no tiene fecha. Los precios pueden estar mal.
            </span>
          </div>
          {puedeEditarTasas && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={actualizandoTasas}
                onClick={() => void ejecutarActualizacionTasas(false)}
                className="min-h-[34px] inline-flex items-center gap-1 rounded-lg bg-emerald-700 dark:bg-emerald-600 px-2.5 py-1 text-xs font-bold text-white disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${actualizandoTasas ? 'animate-spin' : ''}`} />
                <span>{actualizandoTasas ? 'Actualizando...' : 'Actualizar ahora'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (esGestion) {
                    setTabDueno('AJUSTES');
                    setEnfocarManualNonce((n) => n + 1);
                  } else {
                    setAvisoSoloDuenoManual(true);
                  }
                }}
                className="min-h-[34px] rounded-lg border border-amber-700/40 dark:border-amber-500/40 bg-white/80 dark:bg-slate-900 px-2.5 py-1 text-xs font-bold text-amber-950 dark:text-amber-200 whitespace-nowrap"
              >
                Poner manual
              </button>
            </div>
          )}
        </div>
      )}

      {/* Aviso corto del resultado de actualización de tasa */}
      {avisoTasa && (
        <div
          role="status"
          className={`shrink-0 border-b px-3 py-1.5 flex items-center justify-between gap-2 text-xs font-semibold ${
            avisoTasa.tipo === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
              : 'bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
          }`}
        >
          <span className="min-w-0 break-words">{avisoTasa.texto}</span>
          <button
            type="button"
            onClick={() => setAvisoTasa(null)}
            aria-label="Cerrar aviso de tasa"
            className="shrink-0 p-1 rounded-lg hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Aviso discreto si falló el registro en el historial separado */}
      {avisoHistorial && (
        <div
          role="status"
          className="shrink-0 bg-slate-100 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 py-1 flex items-center justify-between gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-300"
        >
          <span className="min-w-0 truncate">{avisoHistorial}</span>
          <button
            type="button"
            onClick={() => setAvisoHistorial(null)}
            aria-label="Cerrar aviso de historial"
            className="shrink-0 p-1 rounded hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Aviso si hace > 24 h sin respaldo completo */}
      {esDueno && alertaRespaldo24h && tabDueno !== 'AJUSTES' && (
        <div className="shrink-0 bg-amber-100 dark:bg-amber-950/70 border-b border-amber-200 dark:border-amber-900 px-3 py-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <span className="truncate">Hace más de 24 h sin respaldo en archivo</span>
          </div>
          <button
            type="button"
            onClick={() => setTabDueno('AJUSTES')}
            className="shrink-0 rounded-lg bg-amber-800 dark:bg-amber-600 px-2.5 py-1 text-xs font-bold text-white"
          >
            Respaldar
          </button>
        </div>
      )}

      <RelojAviso />
      {esGestion && <AvisosRelojDueno />}

      {/* Meta semanal: solo aparece si el Dueño te configuró una */}
      <MetaSemanalBanner
        usuarioId={usuario.id}
        refrescarClave={estado.ventas.length + syncEstado.ventasPendientes * 1000}
      />

      {/* Contenido principal */}
      <main className="flex-1 min-h-0 mx-auto w-full max-w-7xl overflow-hidden">
        {esGestion ? (
          <>
            {tabDueno === 'VENDER' && (
              <VentaRapidaView
                configuracion={estado.configuracion}
                productos={estado.productos}
                movimientosInventario={estado.movimientosInventario}
                usuario={usuario}
                turnoActual={turnoActual}
                cierrePendiente={syncEstado.cierreCajaPendiente}
                onIrACaja={() => setTabDueno('CAJA')}
                onVentaRegistrada={async () => {
                  await refrescarEstado();
                }}
              />
            )}
            {tabDueno === 'VENTAS' && (
              <HistorialVentasView
                ventas={estado.ventas}
                ventaItems={estado.ventaItems}
                movimientosCaja={estado.movimientosCaja}
                foliosServidor={foliosServidor}
                usuario={usuario}
                onRefrescar={refrescarEstado}
              />
            )}
            {tabDueno === 'STOCK' && (
              <InventarioView
                configuracion={estado.configuracion}
                productos={estado.productos}
                movimientos={estado.movimientosInventario}
                conteos={estado.conteosFisicos}
                usuario={usuario}
                onRefrescar={refrescarEstado}
              />
            )}
            {tabDueno === 'CAJA' && (
              <CajaView
                usuario={usuario}
                turnoActual={turnoActual}
                ultimoCierre={ultimoCierre}
                enviosRechazados={enviosRechazados}
                onRefrescar={refrescarEstado}
              />
            )}
            {tabDueno === 'AJUSTES' && (
              <AjustesRespaldoView
                configuracion={estado.configuracion}
                historialTasas={estado.historialTasas}
                historialCambios={historialCambios}
                usuarios={estado.usuarios}
                ventas={estado.ventas}
                movimientosCaja={estado.movimientosCaja}
                productos={estado.productos}
                ventaItems={estado.ventaItems}
                usuario={usuario}
                alertaRespaldo24h={alertaRespaldo24h}
                actualizandoTasas={actualizandoTasas}
                onActualizarTasaAhora={() => ejecutarActualizacionTasas(false)}
                enfocarManualNonce={enfocarManualNonce}
                onRefrescar={refrescarEstado}
              />
            )}
          </>
        ) : (
          <>
            {tabVendedor === 'VENDER' && (
              <VentaRapidaView
                configuracion={estado.configuracion}
                productos={estado.productos}
                movimientosInventario={estado.movimientosInventario}
                usuario={usuario}
                turnoActual={turnoActual}
                cierrePendiente={syncEstado.cierreCajaPendiente}
                onIrACaja={() => setTabVendedor('CAJA')}
                onVentaRegistrada={async () => {
                  await refrescarEstado();
                }}
              />
            )}
            {tabVendedor === 'PRECIOS' && (
              <PreciosVendedorView
                configuracion={estado.configuracion}
                productos={estado.productos}
                movimientosInventario={estado.movimientosInventario}
              />
            )}
            {tabVendedor === 'CAJA' && (
              <CajaView
                usuario={usuario}
                turnoActual={turnoActual}
                ultimoCierre={ultimoCierre}
                enviosRechazados={enviosRechazados}
                onRefrescar={refrescarEstado}
              />
            )}
          </>
        )}
      </main>

      {/* Navegación inferior ergonómica para pulgar */}
      <nav
        aria-label="Navegación principal"
        className="shrink-0 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pb-safe"
      >
        {esGestion ? (
          <div className="mx-auto max-w-2xl grid grid-cols-5 h-15">
            {(
              [
                { id: 'VENDER', label: 'Vender', Icon: ShoppingCart },
                { id: 'VENTAS', label: 'Ventas', Icon: ReceiptText },
                {
                  id: 'STOCK',
                  label: totalAlertasStock > 0 ? `Stock (${totalAlertasStock})` : 'Stock',
                  Icon: Boxes,
                },
                { id: 'CAJA', label: 'Caja', Icon: Wallet },
                { id: 'AJUSTES', label: 'Ajustes', Icon: Settings },
              ] as const
            ).map(({ id, label, Icon }) => {
              const activa = tabDueno === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTabDueno(id)}
                  className={`flex flex-col items-center justify-center gap-0.5 text-[10px] sm:text-[11px] font-bold transition ${
                    activa
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : id === 'STOCK' && totalAlertasStock > 0
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <Icon className="h-5 w-5" strokeWidth={activa ? 2.4 : 2} />
                  <span className="truncate max-w-full px-0.5">{label}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="mx-auto max-w-md grid grid-cols-3 h-15">
            {(
              [
                { id: 'VENDER', label: 'Venta Rápida', Icon: ShoppingCart },
                { id: 'PRECIOS', label: 'Ver Precios', Icon: ClipboardList },
                { id: 'CAJA', label: 'Caja', Icon: Wallet },
              ] as const
            ).map(({ id, label, Icon }) => {
              const activa = tabVendedor === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTabVendedor(id)}
                  className={`flex flex-col items-center justify-center gap-0.5 text-xs font-bold transition ${
                    activa
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <Icon className="h-5 w-5" strokeWidth={activa ? 2.4 : 2} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        )}
      </nav>

      {/* Aviso si un Vendedor pulsa Poner manual */}
      {avisoSoloDuenoManual && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xl">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Tasa manual (solo Dueño)
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Solo el Dueño con su PIN puede modificar la tasa manual. Puedes seguir vendiendo o cambiar de usuario.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAvisoSoloDuenoManual(false)}
                className="min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                Seguir vendiendo
              </button>
              <button
                type="button"
                onClick={() => {
                  setAvisoSoloDuenoManual(false);
                  cerrarSesion();
                }}
                className="min-h-[44px] rounded-xl bg-slate-900 dark:bg-emerald-600 text-xs font-bold text-white"
              >
                PIN de Dueño
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </>
  );
}
