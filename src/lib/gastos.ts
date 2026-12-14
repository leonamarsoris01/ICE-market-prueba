/**
 * Gastos del negocio: lógica pura de fechas y períodos (sin red, sin pantalla).
 * Las fechas son texto "AAAA-MM-DD". Se calcula con fechas UTC para evitar saltos por horario.
 */

export type FrecuenciaGasto = 'diario' | 'semanal' | 'mensual';

export const CATEGORIAS_GASTO: Array<{ id: string; label: string }> = [
  { id: 'alquiler', label: 'Alquiler' },
  { id: 'electricidad', label: 'Electricidad' },
  { id: 'agua', label: 'Agua' },
  { id: 'transporte', label: 'Transporte' },
  { id: 'mantenimiento', label: 'Mantenimiento' },
  { id: 'comunicaciones', label: 'Comunicaciones' },
  { id: 'limpieza', label: 'Limpieza' },
  { id: 'otros', label: 'Otros' },
];

export function etiquetaCategoriaGasto(id: string): string {
  return CATEGORIAS_GASTO.find((c) => c.id === id)?.label ?? id;
}

export const ETIQUETA_FRECUENCIA: Record<FrecuenciaGasto, string> = {
  diario: 'Cada día',
  semanal: 'Cada semana',
  mensual: 'Cada mes',
};

const MS_DIA = 86_400_000;

function aMs(fecha: string): number {
  const [a, m, d] = fecha.split('-').map(Number);
  return Date.UTC(a, m - 1, d);
}

function deMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function fechaValida(texto: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  return deMs(aMs(texto)) === texto;
}

export function sumarDias(fecha: string, dias: number): string {
  return deMs(aMs(fecha) + dias * MS_DIA);
}

/** Suma meses conservando el día original (si el mes no llega, usa su último día). */
export function sumarMeses(fecha: string, meses: number): string {
  const [a, m, d] = fecha.split('-').map(Number);
  const total = a * 12 + (m - 1) + meses;
  const anio = Math.floor(total / 12);
  const mes = total % 12;
  const ultimo = new Date(Date.UTC(anio, mes + 1, 0)).getUTCDate();
  return deMs(Date.UTC(anio, mes, Math.min(d, ultimo)));
}

export function diasEntre(desde: string, hasta: string): number {
  return Math.round((aMs(hasta) - aMs(desde)) / MS_DIA);
}

/** Fecha de hoy en Cuba (America/Havana), como AAAA-MM-DD. */
export function hoyCuba(ahora = new Date()): string {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Havana',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ahora);
  return partes;
}

export interface PeriodoGasto {
  inicio: string;
  fin: string;
}

/**
 * Períodos de una plantilla que ya empezaron (inicio <= hoy) y no pasan de `hasta`.
 * - diario: 1 día. semanal: 7 días. mensual: del día N hasta el día anterior del mes siguiente.
 */
export function periodosDePlantilla(
  p: { frecuencia: FrecuenciaGasto; desde: string; hasta?: string | null },
  hoy: string
): PeriodoGasto[] {
  const limite = p.hasta && p.hasta < hoy ? p.hasta : hoy;
  const salida: PeriodoGasto[] = [];
  for (let k = 0; k < 800; k++) {
    let inicio: string;
    let fin: string;
    if (p.frecuencia === 'diario') {
      inicio = sumarDias(p.desde, k);
      fin = inicio;
    } else if (p.frecuencia === 'semanal') {
      inicio = sumarDias(p.desde, 7 * k);
      fin = sumarDias(inicio, 6);
    } else {
      inicio = sumarMeses(p.desde, k);
      fin = sumarDias(sumarMeses(p.desde, k + 1), -1);
    }
    if (inicio > limite) break;
    salida.push({ inicio, fin });
  }
  return salida;
}

export function idGastoDePeriodo(idPlantilla: string, inicio: string): string {
  return `rec-${idPlantilla}-${inicio}`;
}

export function nuevoIdPlantilla(): string {
  const azar = Math.random().toString(36).slice(2, 6);
  return `plan-${Date.now().toString(36)}-${azar}`;
}

export function nuevoIdGasto(): string {
  const azar = Math.random().toString(36).slice(2, 6);
  return `gas-${Date.now().toString(36)}-${azar}`;
}

/** Mes "AAAA-MM" al que se cuenta un gasto (el de su fecha de inicio). */
export function mesDeGasto(desde: string): string {
  return desde.slice(0, 7);
}

export function sumarMesTexto(mes: string, delta: number): string {
  return sumarMeses(`${mes}-01`, delta).slice(0, 7);
}

const NOMBRES_MES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

export function etiquetaMes(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  return `${NOMBRES_MES[m - 1]} ${a}`;
}

export function fechaCorta(f: string): string {
  const [a, m, d] = f.split('-');
  return `${d}/${m}/${a}`;
}
