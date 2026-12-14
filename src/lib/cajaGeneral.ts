import { apiFetch } from './servidor';
import type { Moneda } from '../types/modelo';

export type ViaPago = 'EFECTIVO' | 'TRANSFERENCIA';
export const MONEDAS_CAJA: Moneda[] = ['CUP', 'USD', 'EUR', 'MLC'];
export const VIAS_CAJA: ViaPago[] = ['EFECTIVO', 'TRANSFERENCIA'];

export interface FlujoVia {
  ventas: number;
  vueltos: number;
  otras_entradas: number;
  salidas: number;
  neto: number;
}

export interface MovimientoGeneral {
  id: string;
  tipo: string;
  signo: number;
  moneda: Moneda;
  via: ViaPago;
  importe_centavos: number;
  concepto: string;
  fecha: string;
  hora: string;
  usuario_nombre: string;
  origen: 'general' | 'turno';
  anulado: boolean;
  anulacion_motivo?: string | null;
  grupo?: string | null;
  ref_tipo?: string | null;
}

export interface CajaGeneral {
  saldos: Record<Moneda, { EFECTIVO: number; TRANSFERENCIA: number; total: number }>;
  equivalente_cup_centavos: number;
  tasas_usadas: Partial<Record<Moneda, number>>;
  desde: string | null;
  hasta: string | null;
  periodo: Record<Moneda, Record<ViaPago, FlujoVia>>;
  movimientos: MovimientoGeneral[];
}

export const ETIQUETA_TIPO_GENERAL: Record<string, string> = {
  SALDO_INICIAL: 'Saldo inicial',
  DEPOSITO: 'Depósito',
  RETIRO_DUENO: 'Retiro del Dueño',
  AJUSTE_POS: 'Ajuste (+)',
  AJUSTE_NEG: 'Ajuste (−)',
  CAMBIO_SALE: 'Cambio de moneda (sale)',
  CAMBIO_ENTRA: 'Cambio de moneda (entra)',
  GASTO: 'Gasto pagado',
  COMPRA: 'Compra de mercancía',
  SUELDO: 'Sueldo pagado',
  ENTRADA_EFECTIVO: 'Entrada a una caja',
  GASTO_NEGOCIO: 'Gasto desde una caja',
  PAGO_PROVEEDOR: 'Pago a proveedor (caja)',
  IMPUESTO: 'Impuesto (caja)',
  SALARIO: 'Salario (caja)',
};

function mensaje(cuerpo: unknown, porDefecto: string): string {
  if (cuerpo && typeof cuerpo === 'object' && 'error' in cuerpo) {
    const e = (cuerpo as { error?: unknown }).error;
    if (typeof e === 'string' && e) return e;
  }
  return porDefecto;
}

export async function obtenerCajaGeneral(desde?: string, hasta?: string): Promise<CajaGeneral> {
  const qs = new URLSearchParams();
  if (desde) qs.set('desde', desde);
  if (hasta) qs.set('hasta', hasta);
  const resp = await apiFetch(`/general${qs.size ? `?${qs}` : ''}`, { cache: 'no-store' });
  const cuerpo = (await resp.json().catch(() => null)) as unknown;
  if (!resp.ok) throw new Error(mensaje(cuerpo, 'No se pudo leer la caja general.'));
  return cuerpo as CajaGeneral;
}

async function enviar(ruta: string, cuerpo: unknown, porDefecto: string): Promise<void> {
  const resp = await apiFetch(ruta, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });
  if (!resp.ok) throw new Error(mensaje(await resp.json().catch(() => null), porDefecto));
}

export const nuevoIdGeneral = () => `gen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export const registrarMovimientoGeneral = (cuerpo: Record<string, unknown>) =>
  enviar('/general/movimientos', cuerpo, 'No se pudo guardar el movimiento.');

export const anularMovimientoGeneral = (id: string, motivo: string) =>
  enviar(`/general/movimientos/${encodeURIComponent(id)}/anular`, { motivo }, 'No se pudo anular.');
