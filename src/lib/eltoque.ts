import { parsearTextoACentavos } from './dinero';
import type {
  Configuracion,
  DetalleTasaMoneda,
  Moneda,
  TasasSnapshot,
} from '../types/modelo';

export const TASAS_WORKER_ENDPOINT = 'https://tasa-ice.leonamarsoris01.workers.dev';
export const INTERVALO_AUTO_CONSULTA_MS = 5 * 60 * 1000; // 5 minutos
export const HORAS_TASA_VIEJA_MS = 24 * 60 * 60 * 1000; // 24 horas

const LEGACY_ELTOQUE_STORAGE_KEY = 'bodega_eltoque_local_v1';
const STORAGE_ULTIMA_AUTO_MS_KEY = 'ice_tasa_ultima_auto_ms_v1';
const TIMEOUT_MS = 10_000; // 10 segundos

export type MonedaDivisa = 'USD' | 'EUR' | 'MLC';
export const MONEDAS_DIVISA: MonedaDivisa[] = ['USD', 'EUR', 'MLC'];

export type ResultadoConsultaWorker =
  | {
      ok: true;
      tasas: TasasSnapshot;
      actualizadoEnIso: string;
    }
  | {
      ok: false;
      mensaje: string;
    };

/**
 * Elimina cualquier token o configuración previa de elTOQUE en el almacenamiento local.
 */
export function limpiarTokenEltoqueLegacy(): void {
  try {
    localStorage.removeItem(LEGACY_ELTOQUE_STORAGE_KEY);
  } catch {
    // Ignorar si almacenamiento restringido
  }
}

export function leerUltimaConsultaAutoMs(): number {
  try {
    const raw = localStorage.getItem(STORAGE_ULTIMA_AUTO_MS_KEY);
    if (!raw) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function registrarConsultaAutoMs(ahoraMs = Date.now()): void {
  try {
    localStorage.setItem(STORAGE_ULTIMA_AUTO_MS_KEY, String(Math.trunc(ahoraMs)));
  } catch {
    // Ignorar si almacenamiento restringido
  }
}

export function puedeConsultarTasasAutomaticamente(ahoraMs = Date.now()): boolean {
  const ultima = leerUltimaConsultaAutoMs();
  return ahoraMs - ultima >= INTERVALO_AUTO_CONSULTA_MS;
}

export function validarTasaNumericaPositivaCentavos(
  centavos: number | undefined | null,
  moneda: Moneda
): number {
  if (centavos === undefined || centavos === null || !Number.isFinite(centavos)) {
    throw new Error(`El valor para ${moneda} no es numérico.`);
  }
  const entero = Math.trunc(centavos);
  if (entero <= 0) {
    throw new Error(`La tasa para ${moneda} no puede estar vacía ni ser cero.`);
  }
  return entero;
}

function numeroWorkerACentavos(valor: unknown, claveApi: string): number {
  if (typeof valor !== 'number' || !Number.isFinite(valor) || valor <= 0) {
    throw new Error(`Valor inválido o faltante para ${claveApi}.`);
  }
  const texto = valor.toFixed(2);
  const centavos = parsearTextoACentavos(texto);
  if (centavos <= 0) {
    throw new Error(`La tasa para ${claveApi} debe ser mayor que cero.`);
  }
  return centavos;
}

/**
 * Consulta GET sin cabeceras especiales y sin token al worker oficial,
 * mapeando únicamente USD -> USD, ECU -> EUR y MLC -> MLC.
 */
export async function consultarTasasWorker(): Promise<ResultadoConsultaWorker> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, mensaje: 'Sin conexión a internet.' };
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const resp = await fetch(TASAS_WORKER_ENDPOINT, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!resp.ok) {
      return { ok: false, mensaje: `Error HTTP ${resp.status}.` };
    }

    const data = (await resp.json()) as {
      tasas?: Record<string, unknown>;
    } | null;

    if (!data || typeof data !== 'object' || !data.tasas || typeof data.tasas !== 'object') {
      return { ok: false, mensaje: 'Respuesta sin objeto de tasas válido.' };
    }

    const usdCentavos = numeroWorkerACentavos(data.tasas.USD, 'USD');
    const eurCentavos = numeroWorkerACentavos(data.tasas.ECU, 'ECU');
    const mlcCentavos = numeroWorkerACentavos(data.tasas.MLC, 'MLC');

    return {
      ok: true,
      tasas: {
        CUP: 100,
        USD: usdCentavos,
        EUR: eurCentavos,
        MLC: mlcCentavos,
      },
      actualizadoEnIso: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, mensaje: 'Tiempo de espera agotado (10 s).' };
    }
    return {
      ok: false,
      mensaje: err instanceof Error ? err.message : 'No se pudo obtener la tasa.',
    };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export interface EstadoTasaMoneda {
  moneda: MonedaDivisa;
  valorCentavos: number;
  fuente: DetalleTasaMoneda['fuente'] | null;
  actualizadoEn: string | null;
}

/**
 * Devuelve el estado de una divisa. Si fue guardada antes de existir tasas_detalle,
 * se trata estrictamente como "sin fecha" sin modificar ni borrar el valor guardado.
 */
export function obtenerEstadoTasaMoneda(
  config: Configuracion,
  moneda: MonedaDivisa
): EstadoTasaMoneda {
  const detalle = config.tasas_detalle?.[moneda];
  const isoValido =
    detalle &&
    typeof detalle.actualizado_en === 'string' &&
    Number.isFinite(Date.parse(detalle.actualizado_en))
      ? detalle.actualizado_en
      : null;

  return {
    moneda,
    valorCentavos: config.tasas_actuales[moneda],
    fuente: isoValido && detalle ? detalle.fuente : null,
    actualizadoEn: isoValido,
  };
}

export function esTasaViejaOSinFecha(
  config: Configuracion,
  ahoraMs = Date.now()
): boolean {
  for (const moneda of MONEDAS_DIVISA) {
    const estado = obtenerEstadoTasaMoneda(config, moneda);
    if (!estado.actualizadoEn) return true;
    const ms = Date.parse(estado.actualizadoEn);
    if (!Number.isFinite(ms)) return true;
    if (ahoraMs - ms > HORAS_TASA_VIEJA_MS) return true;
  }
  return false;
}

export function formatearFechaHoraTasa(iso: string | null): string {
  if (!iso) return 'sin fecha';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'sin fecha';
  return new Date(ms).toLocaleString('es-ES', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

export function obtenerTextoUltimaFechaTasas(config: Configuracion | null | undefined): string {
  if (!config) return 'sin fecha';
  let masRecienteMs = -1;
  let masRecienteIso: string | null = null;
  for (const moneda of MONEDAS_DIVISA) {
    const estado = obtenerEstadoTasaMoneda(config, moneda);
    if (!estado.actualizadoEn) continue;
    const ms = Date.parse(estado.actualizadoEn);
    if (Number.isFinite(ms) && ms > masRecienteMs) {
      masRecienteMs = ms;
      masRecienteIso = estado.actualizadoEn;
    }
  }
  return formatearFechaHoraTasa(masRecienteIso);
}
