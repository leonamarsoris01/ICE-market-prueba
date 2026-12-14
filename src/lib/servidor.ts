import { generarSalt, hashPin } from './crypto';
import type { RolUsuario, UsuarioSesion } from '../types/modelo';
import { registrarHoraServidor } from './reloj';

export const API_URL = 'https://ice-api.leonamarsoris01.workers.dev';

const STORAGE_SESION_KEY = 'ice_servidor_sesion_v1';
const STORAGE_ULTIMO_USUARIO_KEY = 'ice_ultimo_nombre_usuario_v1';
const STORAGE_VERIFICADOR_OFFLINE_KEY = 'ice_verificador_pin_offline_v1';
const TIMEOUT_MS = 12_000;

export type RolServidor = 'dueno' | 'admin' | 'dependiente';

export interface UsuarioServidor extends UsuarioSesion {
  debe_cambiar_pin: boolean;
}

export interface SesionGuardadaServidor {
  token: string;
  usuario: UsuarioServidor;
  guardado_en: string;
}

export interface VerificadorPinOffline {
  nombre: string;
  pin_hash: string;
  pin_salt: string;
  usuario: UsuarioSesion;
  guardado_en: string;
}

export type ResultadoLoginServidor =
  | {
      ok: true;
      token: string;
      usuario: UsuarioServidor;
    }
  | {
      ok: false;
      esErrorRed: boolean;
      status: number | null;
      mensaje: string;
    };

const sesionExpiradaListeners = new Set<(mensaje: string) => void>();

export function suscribirSesionExpirada(listener: (mensaje: string) => void): () => void {
  sesionExpiradaListeners.add(listener);
  return () => {
    sesionExpiradaListeners.delete(listener);
  };
}

/**
 * La sesión del servidor vence a las 12 h. Cuando eso pasa NO se saca al usuario de la app:
 * se marca como vencida (para avisar y renovarla con el PIN) y los envíos esperan en cola.
 */
let sesionServidorVencidaFlag = false;
const sesionRenovadaListeners = new Set<() => void>();

export function sesionServidorVencida(): boolean {
  return sesionServidorVencidaFlag;
}

export function suscribirSesionRenovada(listener: () => void): () => void {
  sesionRenovadaListeners.add(listener);
  return () => {
    sesionRenovadaListeners.delete(listener);
  };
}

export function limpiarSesionVencida(): void {
  if (!sesionServidorVencidaFlag) return;
  sesionServidorVencidaFlag = false;
  for (const listener of sesionRenovadaListeners) {
    try {
      listener();
    } catch {
      // Ignorar errores en listeners de UI
    }
  }
}

export function notificarSesionExpirada(mensaje: string): void {
  sesionServidorVencidaFlag = true;
  for (const listener of sesionExpiradaListeners) {
    try {
      listener(mensaje);
    } catch {
      // Ignorar errores en listeners de UI
    }
  }
}

export function mapearRolServidor(rol: unknown): RolUsuario {
  if (typeof rol !== 'string') return 'VENDEDOR';
  switch (rol.trim().toLowerCase()) {
    case 'dueno':
    case 'dueño':
      return 'DUENO';
    case 'admin':
      return 'ADMIN';
    case 'dependiente':
    default:
      return 'VENDEDOR';
  }
}

export function leerSesionServidor(): SesionGuardadaServidor | null {
  try {
    const raw = localStorage.getItem(STORAGE_SESION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SesionGuardadaServidor> | null;
    if (
      !parsed ||
      typeof parsed.token !== 'string' ||
      !parsed.token ||
      !parsed.usuario ||
      typeof parsed.usuario.id !== 'string' ||
      typeof parsed.usuario.nombre !== 'string'
    ) {
      return null;
    }
    return {
      token: parsed.token,
      usuario: {
        id: parsed.usuario.id,
        nombre: parsed.usuario.nombre,
        rol:
          parsed.usuario.rol === 'DUENO' ||
          parsed.usuario.rol === 'ADMIN' ||
          parsed.usuario.rol === 'VENDEDOR'
            ? parsed.usuario.rol
            : 'VENDEDOR',
        debe_cambiar_pin: Boolean(parsed.usuario.debe_cambiar_pin),
      },
      guardado_en:
        typeof parsed.guardado_en === 'string' ? parsed.guardado_en : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function guardarSesionServidor(sesion: SesionGuardadaServidor): void {
  try {
    localStorage.setItem(STORAGE_SESION_KEY, JSON.stringify(sesion));
  } catch {
    // Ignorar si almacenamiento restringido
  }
}

export function borrarSesionServidor(): void {
  try {
    localStorage.removeItem(STORAGE_SESION_KEY);
  } catch {
    // Ignorar si almacenamiento restringido
  }
}

export function leerUltimoNombreUsuario(): string {
  try {
    return localStorage.getItem(STORAGE_ULTIMO_USUARIO_KEY) ?? '';
  } catch {
    return '';
  }
}

export function guardarUltimoNombreUsuario(nombre: string): void {
  try {
    const limpio = nombre.trim();
    if (limpio) {
      localStorage.setItem(STORAGE_ULTIMO_USUARIO_KEY, limpio);
    }
  } catch {
    // Ignorar si almacenamiento restringido
  }
}

export function leerVerificadorOffline(): VerificadorPinOffline | null {
  try {
    const raw = localStorage.getItem(STORAGE_VERIFICADOR_OFFLINE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VerificadorPinOffline> | null;
    if (
      !parsed ||
      typeof parsed.nombre !== 'string' ||
      typeof parsed.pin_hash !== 'string' ||
      typeof parsed.pin_salt !== 'string' ||
      !parsed.usuario ||
      typeof parsed.usuario.id !== 'string' ||
      typeof parsed.usuario.nombre !== 'string'
    ) {
      return null;
    }
    return {
      nombre: parsed.nombre,
      pin_hash: parsed.pin_hash,
      pin_salt: parsed.pin_salt,
      usuario: {
        id: parsed.usuario.id,
        nombre: parsed.usuario.nombre,
        rol:
          parsed.usuario.rol === 'DUENO' ||
          parsed.usuario.rol === 'ADMIN' ||
          parsed.usuario.rol === 'VENDEDOR'
            ? parsed.usuario.rol
            : 'VENDEDOR',
      },
      guardado_en:
        typeof parsed.guardado_en === 'string' ? parsed.guardado_en : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function guardarVerificadorOffline(
  nombre: string,
  pin: string,
  usuario: UsuarioSesion
): Promise<void> {
  const salt = generarSalt();
  const pinHash = await hashPin(pin, salt);
  const registro: VerificadorPinOffline = {
    nombre: nombre.trim(),
    pin_hash: pinHash,
    pin_salt: salt,
    usuario: {
      id: usuario.id,
      nombre: usuario.nombre,
      rol: usuario.rol,
    },
    guardado_en: new Date().toISOString(),
  };
  try {
    localStorage.setItem(STORAGE_VERIFICADOR_OFFLINE_KEY, JSON.stringify(registro));
  } catch {
    // Ignorar si almacenamiento restringido
  }
}

export async function verificarAccesoOffline(
  nombre: string,
  pin: string
): Promise<
  | { estado: 'OK'; usuario: UsuarioSesion }
  | { estado: 'SIN_SESION_PREVIA' }
  | { estado: 'INCORRECTO' }
> {
  const verificador = leerVerificadorOffline();
  if (!verificador) {
    return { estado: 'SIN_SESION_PREVIA' };
  }
  const nombreIgual =
    nombre.trim().toLowerCase() === verificador.nombre.trim().toLowerCase();
  if (!nombreIgual) {
    return { estado: 'INCORRECTO' };
  }
  const hashCalculado = await hashPin(pin, verificador.pin_salt);
  if (hashCalculado !== verificador.pin_hash) {
    return { estado: 'INCORRECTO' };
  }
  return { estado: 'OK', usuario: verificador.usuario };
}

function extraerMensajeError(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (typeof obj.error === 'string' && obj.error.trim()) {
      return obj.error.trim();
    }
    if (typeof obj.message === 'string' && obj.message.trim()) {
      return obj.message.trim();
    }
  }
  if (status === 429) {
    return 'Demasiados intentos. Espera unos minutos antes de volver a intentar.';
  }
  if (status === 401) {
    return 'Usuario o PIN incorrecto.';
  }
  return `Error del servidor (${status}).`;
}

export async function login(nombre: string, pin: string): Promise<ResultadoLoginServidor> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const resp = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        nombre: nombre.trim(),
        pin: pin.trim(),
      }),
      signal: controller.signal,
    });

    const data = (await resp.json().catch(() => null)) as {
      token?: unknown;
      usuario?: {
        id?: unknown;
        nombre?: unknown;
        rol?: unknown;
        debe_cambiar_pin?: unknown;
      };
      error?: unknown;
    } | null;

    if (!resp.ok) {
      return {
        ok: false,
        esErrorRed: false,
        status: resp.status,
        mensaje: extraerMensajeError(data, resp.status),
      };
    }

    if (
      !data ||
      typeof data.token !== 'string' ||
      !data.token ||
      !data.usuario ||
      typeof data.usuario.nombre !== 'string' ||
      (typeof data.usuario.id !== 'string' && typeof data.usuario.id !== 'number')
    ) {
      return {
        ok: false,
        esErrorRed: false,
        status: resp.status,
        mensaje: 'Respuesta inválida del servidor.',
      };
    }

    const usuarioMapeado: UsuarioServidor = {
      id: String(data.usuario.id),
      nombre: data.usuario.nombre.trim(),
      rol: mapearRolServidor(data.usuario.rol),
      debe_cambiar_pin: Boolean(data.usuario.debe_cambiar_pin),
    };

    guardarSesionServidor({
      token: data.token,
      usuario: usuarioMapeado,
      guardado_en: new Date().toISOString(),
    });
    limpiarSesionVencida();

    return {
      ok: true,
      token: data.token,
      usuario: usuarioMapeado,
    };
  } catch (err) {
    const mensaje =
      err instanceof DOMException && err.name === 'AbortError'
        ? 'El servidor tardó demasiado en responder.'
        : 'No se pudo conectar con el servidor.';
    return {
      ok: false,
      esErrorRed: true,
      status: null,
      mensaje,
    };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export async function cambiarPinServidor(
  pinActual: string,
  pinNuevo: string
): Promise<{ token: string; usuario: UsuarioServidor }> {
  const sesion = leerSesionServidor();
  if (!sesion?.token) {
    throw new Error('Tu sesión expiró. Vuelve a entrar.');
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const resp = await fetch(`${API_URL}/auth/pin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sesion.token}`,
      },
      body: JSON.stringify({
        pin_actual: pinActual.trim(),
        pin_nuevo: pinNuevo.trim(),
      }),
      signal: controller.signal,
    });

    const data = (await resp.json().catch(() => null)) as {
      token?: unknown;
      error?: unknown;
    } | null;

    if (!resp.ok) {
      throw new Error(extraerMensajeError(data, resp.status));
    }

    const nuevoToken =
      data && typeof data.token === 'string' && data.token ? data.token : sesion.token;
    const usuarioActualizado: UsuarioServidor = {
      ...sesion.usuario,
      debe_cambiar_pin: false,
    };

    guardarSesionServidor({
      token: nuevoToken,
      usuario: usuarioActualizado,
      guardado_en: new Date().toISOString(),
    });
    limpiarSesionVencida();

    return {
      token: nuevoToken,
      usuario: usuarioActualizado,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Tiempo de espera agotado al cambiar el PIN.');
    }
    throw err instanceof Error ? err : new Error('No se pudo cambiar el PIN en el servidor.');
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export async function apiFetch(ruta: string, opciones: RequestInit = {}): Promise<Response> {
  const sesion = leerSesionServidor();
  const headers = new Headers(opciones.headers);
  if (sesion?.token) {
    headers.set('Authorization', `Bearer ${sesion.token}`);
  }

  const url = ruta.startsWith('http')
    ? ruta
    : `${API_URL}${ruta.startsWith('/') ? ruta : `/${ruta}`}`;

  const resp = await fetch(url, {
    ...opciones,
    headers,
  });

  try {
    registrarHoraServidor(resp.headers.get('X-Hora-Servidor'));
  } catch {
    /* la hora es solo informativa */
  }

  if (resp.status === 401) {
    // No se borra la sesión local ni se saca al usuario: solo se marca vencida para renovarla con el PIN.
    notificarSesionExpirada('La sesión con el servidor venció.');
  }

  return resp;
}
