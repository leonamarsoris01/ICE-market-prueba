import { AlertTriangle, Delete, KeyRound, Lock, Moon, Sun, User, WifiOff } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { useOnlineStatus } from '../hooks/usePWA';
import {
  borrarSesionServidor,
  cambiarPinServidor,
  guardarUltimoNombreUsuario,
  guardarVerificadorOffline,
  leerSesionServidor,
  leerUltimoNombreUsuario,
  leerVerificadorOffline,
  login,
  verificarAccesoOffline,
} from '../lib/servidor';
import type { UsuarioSesion } from '../types/modelo';
import { PWAInstallButton } from './PWAInstallButton';

interface PinLockScreenProps {
  nombreMercado: string;
  temaOscuro: boolean;
  onToggleTema: () => void;
  onAuthenticated: (sesion: UsuarioSesion, opciones?: { aviso?: string }) => void;
  usuarioBloqueado?: UsuarioSesion | null;
  avisoExterno?: string | null;
  onLimpiarAvisoExterno?: () => void;
}

const STORAGE_BLOQUEO_KEY = 'bodega_pin_bloqueo_v1';
const MAX_INTENTOS_POR_RONDA = 5;
const MAX_BLOQUEO_MS = 15 * 60 * 1000;

interface EstadoBloqueoPin {
  fallos: number;
  rondasBloqueo: number;
  bloqueadoHasta: number;
}

function leerEstadoBloqueo(): EstadoBloqueoPin {
  try {
    const raw = localStorage.getItem(STORAGE_BLOQUEO_KEY);
    if (!raw) return { fallos: 0, rondasBloqueo: 0, bloqueadoHasta: 0 };
    const parsed = JSON.parse(raw) as Partial<EstadoBloqueoPin>;
    return {
      fallos: typeof parsed.fallos === 'number' && parsed.fallos >= 0 ? Math.trunc(parsed.fallos) : 0,
      rondasBloqueo:
        typeof parsed.rondasBloqueo === 'number' && parsed.rondasBloqueo >= 0
          ? Math.trunc(parsed.rondasBloqueo)
          : 0,
      bloqueadoHasta:
        typeof parsed.bloqueadoHasta === 'number' && parsed.bloqueadoHasta >= 0
          ? parsed.bloqueadoHasta
          : 0,
    };
  } catch {
    return { fallos: 0, rondasBloqueo: 0, bloqueadoHasta: 0 };
  }
}

function guardarEstadoBloqueo(estado: EstadoBloqueoPin): void {
  try {
    if (estado.fallos === 0 && estado.rondasBloqueo === 0 && estado.bloqueadoHasta === 0) {
      localStorage.removeItem(STORAGE_BLOQUEO_KEY);
    } else {
      localStorage.setItem(STORAGE_BLOQUEO_KEY, JSON.stringify(estado));
    }
  } catch {
    // Ignorar si almacenamiento restringido
  }
}

function formatearCuentaRegresiva(msRestantes: number): string {
  const totalSeg = Math.max(0, Math.ceil(msRestantes / 1000));
  const min = Math.floor(totalSeg / 60);
  const seg = totalSeg % 60;
  return `${String(min).padStart(2, '0')}:${String(seg).padStart(2, '0')}`;
}

export const PinLockScreen: React.FC<PinLockScreenProps> = ({
  nombreMercado,
  temaOscuro,
  onToggleTema,
  onAuthenticated,
  usuarioBloqueado,
  avisoExterno,
  onLimpiarAvisoExterno,
}) => {
  const sesionGuardadaInicial = leerSesionServidor();
  const usuarioRecordado: UsuarioSesion | null =
    usuarioBloqueado ??
    (sesionGuardadaInicial && !sesionGuardadaInicial.usuario.debe_cambiar_pin
      ? {
          id: sesionGuardadaInicial.usuario.id,
          nombre: sesionGuardadaInicial.usuario.nombre,
          rol: sesionGuardadaInicial.usuario.rol,
        }
      : null);

  const [editandoUsuario, setEditandoUsuario] = useState<boolean>(() => !usuarioRecordado);
  const [nombreUsuario, setNombreUsuario] = useState<string>(
    () => usuarioRecordado?.nombre ?? leerUltimoNombreUsuario()
  );
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [verificando, setVerificando] = useState(false);
  const [bloqueo, setBloqueo] = useState<EstadoBloqueoPin>(() => leerEstadoBloqueo());
  const [ahoraMs, setAhoraMs] = useState<number>(() => Date.now());

  // Cambio obligatorio de PIN cuando el servidor responde debe_cambiar_pin = true
  const [sesionCambioObligatorio, setSesionCambioObligatorio] = useState<UsuarioSesion | null>(
    null
  );
  const [pinActualForm, setPinActualForm] = useState('');
  const [nuevoPinForm, setNuevoPinForm] = useState('');
  const [confirmarPinForm, setConfirmarPinForm] = useState('');
  const [errorCambioPin, setErrorCambioPin] = useState<string | null>(null);
  const [guardandoPin, setGuardandoPin] = useState(false);

  const isOnline = useOnlineStatus();

  const msRestantes = Math.max(0, bloqueo.bloqueadoHasta - ahoraMs);
  const estaBloqueado = msRestantes > 0;

  useEffect(() => {
    if (bloqueo.bloqueadoHasta <= Date.now()) return;
    setAhoraMs(Date.now());
    const id = window.setInterval(() => {
      const now = Date.now();
      setAhoraMs(now);
      if (now >= bloqueo.bloqueadoHasta) {
        window.clearInterval(id);
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [bloqueo.bloqueadoHasta]);

  const limpiarBloqueoLocal = () => {
    const limpio: EstadoBloqueoPin = { fallos: 0, rondasBloqueo: 0, bloqueadoHasta: 0 };
    setBloqueo(limpio);
    guardarEstadoBloqueo(limpio);
  };

  const registrarFalloLocal = (mensajeServidor?: string) => {
    const nuevoFallos = bloqueo.fallos + 1;
    if (nuevoFallos >= MAX_INTENTOS_POR_RONDA) {
      const nuevaRonda = bloqueo.rondasBloqueo + 1;
      const duracionMs = Math.min(MAX_BLOQUEO_MS, 60_000 * Math.pow(2, nuevaRonda - 1));
      const hasta = Date.now() + duracionMs;
      const siguiente: EstadoBloqueoPin = {
        fallos: 0,
        rondasBloqueo: nuevaRonda,
        bloqueadoHasta: hasta,
      };
      setBloqueo(siguiente);
      guardarEstadoBloqueo(siguiente);
      setAhoraMs(Date.now());
      setError(mensajeServidor ?? null);
    } else {
      const siguiente: EstadoBloqueoPin = {
        fallos: nuevoFallos,
        rondasBloqueo: bloqueo.rondasBloqueo,
        bloqueadoHasta: 0,
      };
      setBloqueo(siguiente);
      guardarEstadoBloqueo(siguiente);
      const restantes = MAX_INTENTOS_POR_RONDA - nuevoFallos;
      setError(
        mensajeServidor ??
          `Usuario o PIN incorrecto (${restantes} ${restantes === 1 ? 'intento' : 'intentos'} antes de bloqueo)`
      );
    }
    setPin('');
  };

  const intentarAccesoOffline = async (nombreLimpio: string, pinIngresado: string) => {
    const resultado = await verificarAccesoOffline(nombreLimpio, pinIngresado);
    if (resultado.estado === 'SIN_SESION_PREVIA') {
      setError('Necesitas internet para entrar la primera vez');
      setPin('');
      return;
    }
    if (resultado.estado === 'INCORRECTO') {
      registrarFalloLocal();
      return;
    }
    limpiarBloqueoLocal();
    guardarUltimoNombreUsuario(resultado.usuario.nombre);
    onAuthenticated(resultado.usuario, {
      aviso: 'Sin conexión: entraste con tu última sesión',
    });
  };

  const intentarAcceso = async () => {
    if (verificando || estaBloqueado) return;
    const nombreLimpio = nombreUsuario.trim();
    if (!nombreLimpio) {
      setError('Ingresa tu nombre de usuario.');
      return;
    }
    if (!/^\d{6,8}$/.test(pin)) {
      setError('El PIN debe tener entre 6 y 8 dígitos.');
      return;
    }

    onLimpiarAvisoExterno?.();
    setVerificando(true);
    setError(null);

    try {
      const sesionGuardada = leerSesionServidor();
      const sesionReutilizable: UsuarioSesion | null =
        usuarioBloqueado ??
        (sesionGuardada && !sesionGuardada.usuario.debe_cambiar_pin
          ? {
              id: sesionGuardada.usuario.id,
              nombre: sesionGuardada.usuario.nombre,
              rol: sesionGuardada.usuario.rol,
            }
          : null);

      const coincideConRecordado =
        Boolean(sesionReutilizable) &&
        nombreLimpio.toLowerCase() === sesionReutilizable!.nombre.trim().toLowerCase();
      const verificadorLocal = leerVerificadorOffline();
      const tieneVerificadorLocal =
        Boolean(verificadorLocal) &&
        verificadorLocal!.nombre.trim().toLowerCase() === nombreLimpio.toLowerCase();

      if (coincideConRecordado && tieneVerificadorLocal) {
        const resLocal = await verificarAccesoOffline(nombreLimpio, pin);
        if (resLocal.estado === 'OK') {
          limpiarBloqueoLocal();
          guardarUltimoNombreUsuario(sesionReutilizable!.nombre);
          onAuthenticated(
            sesionReutilizable!,
            sesionGuardada && !sesionGuardada.usuario.debe_cambiar_pin
              ? undefined
              : usuarioBloqueado
                ? undefined
                : { aviso: 'Sin conexión: entraste con tu última sesión' }
          );
          return;
        }
        if (resLocal.estado === 'INCORRECTO') {
          registrarFalloLocal();
          return;
        }
      }

      const tieneInternet = typeof navigator === 'undefined' ? isOnline : navigator.onLine;
      if (tieneInternet) {
        const res = await login(nombreLimpio, pin);
        if (res.ok) {
          limpiarBloqueoLocal();
          guardarUltimoNombreUsuario(res.usuario.nombre);

          const sesionBase: UsuarioSesion = {
            id: res.usuario.id,
            nombre: res.usuario.nombre,
            rol: res.usuario.rol,
          };

          if (res.usuario.debe_cambiar_pin) {
            setPin('');
            setPinActualForm('');
            setNuevoPinForm('');
            setConfirmarPinForm('');
            setErrorCambioPin(null);
            setSesionCambioObligatorio(sesionBase);
            return;
          }

          await guardarVerificadorOffline(res.usuario.nombre, pin, sesionBase);
          onAuthenticated(sesionBase);
          return;
        }

        if (!res.esErrorRed) {
          registrarFalloLocal(res.mensaje);
          return;
        }
      }

      await intentarAccesoOffline(nombreLimpio, pin);
    } catch {
      setError('Error al verificar usuario y PIN.');
    } finally {
      setVerificando(false);
    }
  };

  const presionarDigito = (d: string) => {
    if (verificando || estaBloqueado || pin.length >= 8) return;
    setPin((prev) => prev + d);
    setError(null);
  };

  const borrarUltimo = () => {
    if (verificando || estaBloqueado) return;
    setPin((prev) => prev.slice(0, -1));
    setError(null);
  };

  const manejarCambioPinObligatorio = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sesionCambioObligatorio) return;

    const actual = pinActualForm.trim();
    const nuevo = nuevoPinForm.trim();
    const confirmar = confirmarPinForm.trim();

    if (!actual) {
      setErrorCambioPin('Ingresa tu PIN actual.');
      return;
    }
    if (!/^\d{6,8}$/.test(nuevo)) {
      setErrorCambioPin('El nuevo PIN debe tener entre 6 y 8 dígitos.');
      return;
    }
    if (nuevo === actual) {
      setErrorCambioPin('El nuevo PIN debe ser distinto del PIN actual.');
      return;
    }
    if (nuevo !== confirmar) {
      setErrorCambioPin('El nuevo PIN y la confirmación no coinciden.');
      return;
    }

    setGuardandoPin(true);
    setErrorCambioPin(null);
    try {
      const res = await cambiarPinServidor(actual, nuevo);
      const sesionLista: UsuarioSesion = {
        id: res.usuario.id,
        nombre: res.usuario.nombre,
        rol: res.usuario.rol,
      };
      await guardarVerificadorOffline(res.usuario.nombre, nuevo, sesionLista);
      guardarUltimoNombreUsuario(res.usuario.nombre);
      setSesionCambioObligatorio(null);
      onAuthenticated(sesionLista);
    } catch (err) {
      setErrorCambioPin(err instanceof Error ? err.message : 'No se pudo cambiar el PIN.');
    } finally {
      setGuardandoPin(false);
    }
  };

  if (sesionCambioObligatorio) {
    return (
      <div className="min-h-dvh flex flex-col justify-between bg-[#F4F6F8] dark:bg-slate-950 px-4 py-5">
        <div className="mx-auto flex w-full max-w-md items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-400">
            {!isOnline && (
              <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-semibold">
                <WifiOff className="h-3.5 w-3.5" />
                Sin internet · Local
              </span>
            )}
            {isOnline && <span>Datos guardados en este teléfono</span>}
          </div>
          <button
            type="button"
            onClick={onToggleTema}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
            aria-label="Cambiar tema claro u oscuro"
          >
            {temaOscuro ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
        </div>

        <div className="mx-auto w-full max-w-sm my-auto py-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-4">
            <div className="text-center space-y-1.5">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-600 text-white">
                <KeyRound className="h-6 w-6" />
              </div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Cambio obligatorio de PIN
              </h1>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {sesionCambioObligatorio.nombre} ({sesionCambioObligatorio.rol === 'DUENO' ? 'Dueño' : sesionCambioObligatorio.rol === 'ADMIN' ? 'Admin' : 'Vendedor'}): debes cambiar tu PIN antes de entrar.
              </p>
            </div>

            {errorCambioPin && (
              <div className="rounded-xl bg-red-600 text-white p-3 text-xs font-semibold flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{errorCambioPin}</span>
              </div>
            )}

            <form onSubmit={(e) => void manejarCambioPinObligatorio(e)} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  PIN actual
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={8}
                  required
                  value={pinActualForm}
                  onChange={(e) => setPinActualForm(e.target.value.replace(/\D/g, ''))}
                  placeholder="Ingresa tu PIN actual"
                  className="w-full min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-base font-bold tabular-nums text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Nuevo PIN (6 a 8 dígitos)
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={8}
                  required
                  value={nuevoPinForm}
                  onChange={(e) => setNuevoPinForm(e.target.value.replace(/\D/g, ''))}
                  placeholder="Ej. 482915"
                  className="w-full min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-base font-bold tabular-nums text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Confirmar nuevo PIN
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={8}
                  required
                  value={confirmarPinForm}
                  onChange={(e) => setConfirmarPinForm(e.target.value.replace(/\D/g, ''))}
                  placeholder="Repite el nuevo PIN"
                  className="w-full min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-base font-bold tabular-nums text-slate-900 dark:text-white"
                />
              </div>

              <button
                type="submit"
                disabled={guardandoPin}
                className="w-full min-h-[50px] rounded-xl bg-emerald-600 text-sm font-bold text-white disabled:opacity-50"
              >
                {guardandoPin ? 'Guardando...' : 'Guardar nuevo PIN y entrar'}
              </button>

              <button
                type="button"
                disabled={guardandoPin}
                onClick={() => {
                  borrarSesionServidor();
                  setSesionCambioObligatorio(null);
                  setPin('');
                  setError(null);
                }}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300"
              >
                Volver al teclado
              </button>
            </form>
          </div>
        </div>

        <div className="text-center text-xs text-slate-500 dark:text-slate-500">
          Bodega Rápida · Funciona 100 % sin conexión
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex flex-col justify-between bg-[#F4F6F8] dark:bg-slate-950 px-4 py-5">
      <div className="mx-auto flex w-full max-w-md items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-400">
          {!isOnline && (
            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-semibold">
              <WifiOff className="h-3.5 w-3.5" />
              Sin internet · Local
            </span>
          )}
          {isOnline && <span>Datos guardados en este teléfono</span>}
        </div>
        <div className="flex items-center gap-2">
          <PWAInstallButton />
          <button
            type="button"
            onClick={onToggleTema}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
            aria-label="Cambiar tema claro u oscuro"
          >
            {temaOscuro ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-sm my-auto py-4">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-900 dark:bg-emerald-600 text-white shadow-sm">
            <Lock className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
            {nombreMercado}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {usuarioRecordado && !editandoUsuario
              ? 'Ingresa tu PIN (6 a 8 dígitos)'
              : 'Ingresa tu usuario y PIN (6 a 8 dígitos)'}
          </p>
        </div>

        {avisoExterno && (
          <div
            role="status"
            className="mt-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-200 text-center"
          >
            {avisoExterno}
          </div>
        )}

        {/* Usuario recordado o campo editable */}
        {usuarioRecordado && !editandoUsuario ? (
          <div className="mt-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <User className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {usuarioRecordado.nombre}
              </span>
            </div>
            <button
              type="button"
              disabled={verificando || estaBloqueado}
              onClick={() => {
                setEditandoUsuario(true);
                setNombreUsuario('');
                setPin('');
                setError(null);
              }}
              className="text-xs font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 shrink-0 disabled:opacity-40"
            >
              Cambiar usuario
            </button>
          </div>
        ) : (
          <div className="mt-4">
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="login-usuario"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300"
              >
                Usuario
              </label>
              {usuarioRecordado && (
                <button
                  type="button"
                  disabled={verificando || estaBloqueado}
                  onClick={() => {
                    setEditandoUsuario(false);
                    setNombreUsuario(usuarioRecordado.nombre);
                    setPin('');
                    setError(null);
                  }}
                  className="text-xs font-bold text-emerald-700 dark:text-emerald-400"
                >
                  Usar {usuarioRecordado.nombre}
                </button>
              )}
            </div>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                id="login-usuario"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                disabled={verificando || estaBloqueado}
                value={nombreUsuario}
                onChange={(e) => {
                  setNombreUsuario(e.target.value);
                  setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && pin.length >= 6) {
                    e.preventDefault();
                    void intentarAcceso();
                  }
                }}
                placeholder="Nombre de usuario"
                className="w-full min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 text-base font-semibold text-slate-900 dark:text-white disabled:opacity-50"
              />
            </div>
          </div>
        )}

        {/* Indicador de dígitos (6 a 8 dígitos) */}
        <div className="mt-5 flex justify-center gap-2.5" aria-label="PIN ingresado">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((idx) => {
            const activo = idx < pin.length;
            const visible = idx < 6 || pin.length > 6;
            if (!visible) return null;
            return (
              <div
                key={idx}
                className={`h-4 w-4 rounded-full border-2 transition-transform ${
                  activo
                    ? 'scale-110 border-emerald-600 bg-emerald-600 dark:border-emerald-400 dark:bg-emerald-400'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
                }`}
              />
            );
          })}
        </div>

        <div className="mt-3 min-h-[24px] text-center">
          {estaBloqueado ? (
            <p className="text-sm font-bold text-red-600 dark:text-red-400 tabular-nums">
              Demasiados intentos · Espera {formatearCuentaRegresiva(msRestantes)}
            </p>
          ) : error ? (
            <p className="text-sm font-semibold text-red-600 dark:text-red-400">{error}</p>
          ) : null}
        </div>

        {/* Teclado numérico táctil grande */}
        <div className="mt-4 grid grid-cols-3 gap-3">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digito) => (
            <button
              key={digito}
              type="button"
              disabled={verificando || estaBloqueado}
              onClick={() => presionarDigito(digito)}
              className="min-h-[60px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-2xl font-bold text-slate-900 dark:text-white shadow-xs transition active:scale-[0.96] active:bg-slate-100 dark:active:bg-slate-800 tabular-nums disabled:opacity-40"
            >
              {digito}
            </button>
          ))}
          <button
            type="button"
            disabled={verificando || estaBloqueado}
            onClick={() => {
              setPin('');
              setError(null);
            }}
            className="min-h-[60px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900/60 text-sm font-semibold text-slate-700 dark:text-slate-300 transition active:scale-[0.96] disabled:opacity-40"
          >
            Limpiar
          </button>
          <button
            type="button"
            disabled={verificando || estaBloqueado}
            onClick={() => presionarDigito('0')}
            className="min-h-[60px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-2xl font-bold text-slate-900 dark:text-white shadow-xs transition active:scale-[0.96] active:bg-slate-100 dark:active:bg-slate-800 tabular-nums disabled:opacity-40"
          >
            0
          </button>
          <button
            type="button"
            disabled={verificando || estaBloqueado || pin.length === 0}
            onClick={borrarUltimo}
            className="min-h-[60px] flex items-center justify-center rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900/60 text-slate-700 dark:text-slate-300 transition active:scale-[0.96] disabled:opacity-40"
            aria-label="Borrar último dígito"
          >
            <Delete className="h-6 w-6" />
          </button>
        </div>

        <button
          type="button"
          disabled={
            verificando || estaBloqueado || !nombreUsuario.trim() || pin.length < 6 || pin.length > 8
          }
          onClick={() => void intentarAcceso()}
          className="mt-4 w-full min-h-[54px] rounded-2xl bg-emerald-600 text-base font-bold text-white shadow-md transition active:scale-[0.98] hover:bg-emerald-700 disabled:opacity-40"
        >
          {verificando ? 'Verificando...' : 'Entrar'}
        </button>
      </div>

      <div className="text-center text-xs text-slate-500 dark:text-slate-500">
        Bodega Rápida · Funciona 100 % sin conexión
      </div>
    </div>
  );
};
