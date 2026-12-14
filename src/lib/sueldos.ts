/**
 * Sueldos semanales: llamadas al servidor y ayudas de fechas.
 * El cálculo lo hace el servidor (el vendedor no tiene acceso a costos).
 */
import { apiFetch } from './servidor';
import { hoyCuba, sumarDias } from './gastos';

export interface MiMetaSemanal {
  configurado: boolean;
  semana_desde: string;
  semana_hasta: string;
  vendido_cup_centavos?: number;
  meta_cup_centavos?: number;
}

export interface FilaSueldo {
  usuario_id: string;
  nombre: string;
  base_cup_centavos: number;
  meta_cup_centavos: number;
  bono_bp: number;
  vendido_cup_centavos: number;
  alcanzo_meta: boolean;
  bono_cup_centavos: number;
  total_cup_centavos: number;
}

export interface CalculoSemana {
  desde: string;
  hasta: string;
  impuesto_ventas_bp: number;
  ventas_cup_centavos: number;
  costo_cup_centavos: number;
  ganancia_bruta_cup_centavos: number;
  impuesto_cup_centavos: number;
  gastos_cup_centavos: number;
  ganancia_neta_cup_centavos: number;
  filas: FilaSueldo[];
  total_sueldos_cup_centavos: number;
}

export interface CierreSemana {
  desde: string;
  hasta: string;
  estado: 'CERRADA' | 'APROBADA';
  datos: CalculoSemana;
  cerrado_por_nombre: string;
  cerrado_en: string;
  /** Hasta cuándo el Dueño puede reabrirla (48 h desde el cierre); null si ya está aprobada. */
  reabrible_hasta?: string | null;
  aprobado_por_nombre: string | null;
  aprobado_en: string | null;
}

export interface RespuestaSemana {
  calculo: CalculoSemana;
  cierre: CierreSemana | null;
  termino: boolean;
}

export interface ConfigSueldo {
  id: string;
  base_semanal_cup_centavos: number;
  umbral_ventas_cup_centavos: number;
  bono_bp: number;
  activo: boolean;
}

export interface DocConfigSueldo {
  id: string;
  version: number;
  data: ConfigSueldo;
}

function mensajeDeError(cuerpo: unknown, porDefecto: string): string {
  if (cuerpo && typeof cuerpo === 'object' && 'error' in cuerpo) {
    const e = (cuerpo as { error?: unknown }).error;
    if (typeof e === 'string' && e) return e;
  }
  return porDefecto;
}

async function pedir<T>(ruta: string, opciones: RequestInit, porDefecto: string): Promise<T> {
  let resp: Response;
  try {
    resp = await apiFetch(ruta, { cache: 'no-store', ...opciones });
  } catch {
    throw new Error('Sin conexión. Los sueldos se ven y se cierran solo con internet.');
  }
  const cuerpo = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(mensajeDeError(cuerpo, porDefecto));
  return cuerpo as T;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

export const obtenerMiMeta = () => pedir<MiMetaSemanal>('/sueldos/mio', {}, 'No se pudo leer tu meta.');

export const obtenerSemana = (desde: string) =>
  pedir<RespuestaSemana>(`/sueldos/semana?desde=${desde}`, {}, 'No se pudo calcular la semana.');

const accionSemana = (accion: 'cerrar' | 'aprobar' | 'reabrir', desde: string) =>
  pedir<{ ok: boolean }>(
    `/sueldos/semana/${accion}`,
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ desde }) },
    'No se pudo completar.'
  );
export const cerrarSemana = (desde: string) => accionSemana('cerrar', desde);
export const aprobarSemana = (desde: string) => accionSemana('aprobar', desde);
export const reabrirSemana = (desde: string) => accionSemana('reabrir', desde);

export async function listarConfigsSueldo(): Promise<DocConfigSueldo[]> {
  const r = await pedir<{ docs: DocConfigSueldo[] }>('/docs/sueldo_config', {}, 'No se pudo leer los sueldos.');
  return Array.isArray(r.docs) ? r.docs : [];
}

export async function guardarConfigSueldo(version: number, data: ConfigSueldo): Promise<void> {
  await pedir<unknown>(
    `/docs/sueldo_config/${data.id}`,
    { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ version, data }) },
    'No se pudo guardar el sueldo.'
  );
}

/** Lunes de la semana a la que pertenece la fecha (AAAA-MM-DD). */
export function lunesDe(fecha: string): string {
  const d = new Date(`${fecha}T12:00:00Z`).getUTCDay();
  return sumarDias(fecha, -((d + 6) % 7));
}

export const lunesActual = () => lunesDe(hoyCuba());
