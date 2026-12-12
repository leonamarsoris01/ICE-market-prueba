import type { Moneda, TasasSnapshot } from '../types/modelo';

/**
 * Toda la matemática monetaria y de cantidades se ejecuta en enteros.
 * - Dinero: centavos (100 = 1.00 unidad)
 * - Tasas: centavos de CUP por 1.00 unidad de la moneda (ej. 32000 = 320.00 CUP)
 * - Cantidades: milésimas (1000 = 1 unidad / 1.000 lb)
 */

export function convertirACupCentavos(
  importeCentavos: number,
  moneda: Moneda,
  tasas: TasasSnapshot
): number {
  const entero = Math.trunc(importeCentavos);
  if (moneda === 'CUP') return entero;
  const tasa = Math.trunc(tasas[moneda]);
  if (tasa <= 0) return 0;
  const signo = entero < 0 ? -1 : 1;
  const abs = Math.abs(entero);
  return signo * Math.trunc((abs * tasa + 50) / 100);
}

export function convertirDesdeCupCentavos(
  cupCentavos: number,
  monedaDestino: Moneda,
  tasas: TasasSnapshot
): number {
  const entero = Math.trunc(cupCentavos);
  if (monedaDestino === 'CUP') return entero;
  const tasa = Math.trunc(tasas[monedaDestino]);
  if (tasa <= 0) return 0;
  const signo = entero < 0 ? -1 : 1;
  const abs = Math.abs(entero);
  return signo * Math.trunc((abs * 100 + Math.trunc(tasa / 2)) / tasa);
}

export function convertirEntreMonedas(
  importeCentavos: number,
  origen: Moneda,
  destino: Moneda,
  tasas: TasasSnapshot
): number {
  if (origen === destino) return Math.trunc(importeCentavos);
  const enCup = convertirACupCentavos(importeCentavos, origen, tasas);
  return convertirDesdeCupCentavos(enCup, destino, tasas);
}

export function calcularSubtotalCupCentavos(
  cantidadMilesimas: number,
  precioUnitarioCentavos: number,
  monedaPrecio: Moneda,
  tasas: TasasSnapshot
): number {
  const precioCup = convertirACupCentavos(precioUnitarioCentavos, monedaPrecio, tasas);
  const cant = Math.trunc(cantidadMilesimas);
  return Math.trunc((cant * precioCup + 500) / 1000);
}

export function calcularCostoCupCentavos(
  cantidadMilesimas: number,
  costoUnitarioCentavos: number,
  monedaCosto: Moneda,
  tasas: TasasSnapshot
): number {
  const costoCup = convertirACupCentavos(costoUnitarioCentavos, monedaCosto, tasas);
  const cant = Math.trunc(cantidadMilesimas);
  return Math.trunc((cant * costoCup + 500) / 1000);
}

function agregarSeparadorMiles(enteroStr: string): string {
  return enteroStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatearCentavos(centavos: number, mostrarDecimalesSiempre = true): string {
  const entero = Math.trunc(centavos);
  const negativo = entero < 0;
  const abs = Math.abs(entero);
  const unidades = Math.trunc(abs / 100);
  const resto = abs % 100;
  const prefijo = negativo ? '-' : '';
  const unidadesStr = agregarSeparadorMiles(String(unidades));
  if (!mostrarDecimalesSiempre && resto === 0) {
    return `${prefijo}${unidadesStr}`;
  }
  return `${prefijo}${unidadesStr}.${String(resto).padStart(2, '0')}`;
}

export function formatearMoneda(centavos: number, moneda: Moneda): string {
  const mostrarDecimales = moneda !== 'CUP' || Math.abs(Math.trunc(centavos)) % 100 !== 0;
  const numero = formatearCentavos(centavos, mostrarDecimales);
  switch (moneda) {
    case 'CUP':
      return `$${numero} CUP`;
    case 'USD':
      return `$${numero} USD`;
    case 'EUR':
      return `€${numero} EUR`;
    case 'MLC':
      return `${numero} MLC`;
  }
}

export function formatearNumeroCorto(centavos: number, moneda: Moneda): string {
  const mostrarDecimales = moneda !== 'CUP' || Math.abs(Math.trunc(centavos)) % 100 !== 0;
  return formatearCentavos(centavos, mostrarDecimales);
}

/**
 * Convierte texto de entrada (ej. "320", "320.5", "12,75") a centavos enteros sin flotantes.
 */
export function parsearTextoACentavos(texto: string): number {
  const limpio = texto.trim().replace(/\s+/g, '').replace(',', '.');
  if (!limpio) return 0;
  const negativo = limpio.startsWith('-');
  const sinSigno = negativo ? limpio.slice(1) : limpio;
  const soloDigitos = sinSigno.replace(/[^0-9.]/g, '');
  if (!soloDigitos) return 0;

  const [parteEnteraRaw = '0', parteDecimalRaw = ''] = soloDigitos.split('.');
  const parteEntera = parseInt(parteEnteraRaw || '0', 10);
  const decPadded = (parteDecimalRaw + '00').slice(0, 2);
  const parteDecimal = parseInt(decPadded, 10);

  if (!Number.isFinite(parteEntera) || !Number.isFinite(parteDecimal)) return 0;
  const total = parteEntera * 100 + parteDecimal;
  return negativo ? -total : total;
}

/**
 * Convierte texto de cantidad (ej. "2", "1.5", "0.25") a milésimas enteras sin flotantes.
 */
export function parsearTextoAMilesimas(texto: string): number {
  const limpio = texto.trim().replace(/\s+/g, '').replace(',', '.');
  if (!limpio) return 0;
  const soloDigitos = limpio.replace(/[^0-9.]/g, '');
  if (!soloDigitos) return 0;
  const [parteEnteraRaw = '0', parteDecimalRaw = ''] = soloDigitos.split('.');
  const parteEntera = parseInt(parteEnteraRaw || '0', 10);
  const decPadded = (parteDecimalRaw + '000').slice(0, 3);
  const parteDecimal = parseInt(decPadded, 10);
  if (!Number.isFinite(parteEntera) || !Number.isFinite(parteDecimal)) return 0;
  return parteEntera * 1000 + parteDecimal;
}

export function formatearCantidad(milesimas: number, unidad: string): string {
  const entero = Math.trunc(milesimas);
  const abs = Math.abs(entero);
  const signo = entero < 0 ? '-' : '';
  const unidades = Math.trunc(abs / 1000);
  const resto = abs % 1000;
  if (resto === 0) {
    return `${signo}${unidades} ${unidad}`;
  }
  const dec = String(resto).padStart(3, '0').replace(/0+$/, '');
  return `${signo}${unidades}.${dec} ${unidad}`;
}

export function obtenerFechaHoraLocal(ahora = new Date()): {
  fecha: string;
  hora: string;
  iso: string;
} {
  const y = ahora.getFullYear();
  const m = String(ahora.getMonth() + 1).padStart(2, '0');
  const d = String(ahora.getDate()).padStart(2, '0');
  const hh = String(ahora.getHours()).padStart(2, '0');
  const mm = String(ahora.getMinutes()).padStart(2, '0');
  const ss = String(ahora.getSeconds()).padStart(2, '0');
  return {
    fecha: `${y}-${m}-${d}`,
    hora: `${hh}:${mm}:${ss}`,
    iso: ahora.toISOString(),
  };
}
