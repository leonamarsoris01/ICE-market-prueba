import { convertirACupCentavos } from './dinero';
import type { Configuracion, Moneda, Producto, TasasSnapshot } from '../types/modelo';

export type PasoRedondeoCup = 1 | 5 | 10 | 50;

export interface ParametrosPreciosSugeridos {
  impuesto_ventas_bp: number; // 100 = 1%, 10000 = 100%
  margen_deseado_bp: number;
  umbral_aviso_tasa_bp: number; // 300 = 3% por defecto
  redondeo_precio_cup: PasoRedondeoCup;
}

export const PARAMETROS_PRECIOS_DEFECTO: ParametrosPreciosSugeridos = {
  impuesto_ventas_bp: 0,
  margen_deseado_bp: 2000, // 20%
  umbral_aviso_tasa_bp: 300, // 3%
  redondeo_precio_cup: 5,
};

export function obtenerParametrosPrecios(config: Configuracion): ParametrosPreciosSugeridos {
  const redondeo = config.redondeo_precio_cup;
  const pasoValido: PasoRedondeoCup =
    redondeo === 1 || redondeo === 5 || redondeo === 10 || redondeo === 50 ? redondeo : 5;
  return {
    impuesto_ventas_bp: Math.max(0, Math.trunc(config.impuesto_ventas_bp ?? 0)),
    margen_deseado_bp: Math.max(
      0,
      Math.trunc(config.margen_deseado_bp ?? PARAMETROS_PRECIOS_DEFECTO.margen_deseado_bp)
    ),
    umbral_aviso_tasa_bp: Math.max(
      0,
      Math.trunc(config.umbral_aviso_tasa_bp ?? PARAMETROS_PRECIOS_DEFECTO.umbral_aviso_tasa_bp)
    ),
    redondeo_precio_cup: pasoValido,
  };
}

/**
 * Convierte texto entero o decimal (ej. "11", "11.5", "3,25") a puntos base enteros (1% = 100 bp)
 * sin usar aritmética de punto flotante.
 */
export function parsearPorcentajeABp(texto: string): number {
  const limpio = texto.trim().replace(/\s+/g, '').replace(',', '.');
  if (!limpio) return 0;
  if (limpio.startsWith('-')) return -1;
  const soloDigitos = limpio.replace(/[^0-9.]/g, '');
  if (!soloDigitos) return 0;
  const [enteraRaw = '0', decRaw = ''] = soloDigitos.split('.');
  const entera = parseInt(enteraRaw || '0', 10);
  const decPadded = (decRaw + '00').slice(0, 2);
  const dec = parseInt(decPadded, 10);
  if (!Number.isFinite(entera) || !Number.isFinite(dec)) return 0;
  return entera * 100 + dec;
}

export function formatearBpAPorcentaje(bp: number): string {
  const entero = Math.trunc(bp);
  const signo = entero < 0 ? '-' : '';
  const abs = Math.abs(entero);
  const pct = Math.trunc(abs / 100);
  const resto = abs % 100;
  if (resto === 0) return `${signo}${pct}`;
  const dec = String(resto).padStart(2, '0').replace(/0+$/, '');
  return `${signo}${pct}.${dec}`;
}

/**
 * Redondeo techo hacia arriba en enteros (sin Math.ceil sobre decimales).
 */
export function redondearTechoCupCentavos(
  centavos: number,
  pasoCup: PasoRedondeoCup
): number {
  const entero = Math.max(0, Math.trunc(centavos));
  const pasoCentavos = Math.trunc(pasoCup) * 100;
  if (pasoCentavos <= 0 || entero === 0) return entero;
  return Math.trunc((entero + pasoCentavos - 1) / pasoCentavos) * pasoCentavos;
}

export interface ResultadoCalculoPrecio {
  ok: boolean;
  error: string | null;
  costoCupCentavos: number;
  precioSinRedondearCentavos: number;
  precioSugeridoCentavos: number;
}

/**
 * Fórmula exacta en enteros:
 * costo_CUP = costo_en_divisa * tasa_actual + gastos_por_unidad
 * precio = costo_CUP / (1 - impuestos - margen)
 * Si impuestos + margen >= 100% (10000 bp), retorna error y no calcula.
 */
export function calcularPrecioSugeridoCupCentavos(params: {
  costoReposicionCentavos: number;
  monedaCosto: Moneda;
  gastosPorUnidadCupCentavos: number;
  tasas: TasasSnapshot;
  impuestoBp: number;
  margenBp: number;
  redondeoCup: PasoRedondeoCup;
}): ResultadoCalculoPrecio {
  const impuesto = Math.trunc(params.impuestoBp);
  const margen = Math.trunc(params.margenBp);

  if (impuesto < 0 || margen < 0) {
    return {
      ok: false,
      error: 'Impuestos y margen no pueden ser negativos.',
      costoCupCentavos: 0,
      precioSinRedondearCentavos: 0,
      precioSugeridoCentavos: 0,
    };
  }

  const denominadorBp = 10000 - impuesto - margen;
  if (denominadorBp <= 0) {
    return {
      ok: false,
      error: 'Impuestos + margen deben ser menores que 100%.',
      costoCupCentavos: 0,
      precioSinRedondearCentavos: 0,
      precioSugeridoCentavos: 0,
    };
  }

  const tasaCosto = Math.trunc(params.tasas[params.monedaCosto] ?? 0);
  if (params.monedaCosto !== 'CUP' && tasaCosto <= 0) {
    return {
      ok: false,
      error: `No hay tasa válida para ${params.monedaCosto}.`,
      costoCupCentavos: 0,
      precioSinRedondearCentavos: 0,
      precioSugeridoCentavos: 0,
    };
  }

  const costoDivisaCup = convertirACupCentavos(
    Math.trunc(params.costoReposicionCentavos),
    params.monedaCosto,
    params.tasas
  );
  const gastosCup = Math.max(0, Math.trunc(params.gastosPorUnidadCupCentavos));
  const costoCupCentavos = costoDivisaCup + gastosCup;

  // División entera redondeada al centavo más cercano
  const numerador = costoCupCentavos * 10000;
  const precioSinRedondearCentavos = Math.trunc(
    (numerador + Math.trunc(denominadorBp / 2)) / denominadorBp
  );
  const precioSugeridoCentavos = redondearTechoCupCentavos(
    precioSinRedondearCentavos,
    params.redondeoCup
  );

  return {
    ok: true,
    error: null,
    costoCupCentavos,
    precioSinRedondearCentavos,
    precioSugeridoCentavos,
  };
}

export type MotivoPorAprobar = 'SIN_REFERENCIA' | 'CAMBIO_COSTO' | 'VARIACION_TASA';

export interface EvaluacionProductoPrecio {
  producto: Producto;
  aplica: boolean;
  requiereAprobacion: boolean;
  motivo: MotivoPorAprobar | null;
  error: string | null;
  tasaActualCosto: number;
  costoCupCentavos: number;
  precioSinRedondearCentavos: number;
  precioSugeridoCentavos: number;
}

export function evaluarProductoPrecioSugerido(
  producto: Producto,
  config: Configuracion
): EvaluacionProductoPrecio {
  if (producto.moneda_precio !== 'CUP') {
    return {
      producto,
      aplica: false,
      requiereAprobacion: false,
      motivo: null,
      error: null,
      tasaActualCosto: 0,
      costoCupCentavos: 0,
      precioSinRedondearCentavos: 0,
      precioSugeridoCentavos: 0,
    };
  }

  const p = obtenerParametrosPrecios(config);
  const tasaActualCosto = Math.trunc(config.tasas_actuales[producto.moneda_costo] ?? 0);

  const calc = calcularPrecioSugeridoCupCentavos({
    costoReposicionCentavos: producto.costo_reposicion_centavos,
    monedaCosto: producto.moneda_costo,
    gastosPorUnidadCupCentavos: producto.gastos_por_unidad_cup_centavos ?? 0,
    tasas: config.tasas_actuales,
    impuestoBp: p.impuesto_ventas_bp,
    margenBp: p.margen_deseado_bp,
    redondeoCup: p.redondeo_precio_cup,
  });

  let requiereAprobacion = false;
  let motivo: MotivoPorAprobar | null = null;

  if (
    producto.tasa_referencia_cup_centavos === undefined ||
    producto.tasa_referencia_cup_centavos === null
  ) {
    // Primer uso: sin tasa de referencia, aparece una vez para fijar su base
    requiereAprobacion = true;
    motivo = 'SIN_REFERENCIA';
  } else if (producto.precio_pendiente_aprobacion) {
    // Editado costo, moneda de costo o gastos por unidad
    requiereAprobacion = true;
    motivo = 'CAMBIO_COSTO';
  } else if (
    producto.moneda_costo !== 'CUP' &&
    producto.tasa_referencia_cup_centavos > 0 &&
    tasaActualCosto > 0
  ) {
    if (
      producto.tasa_referencia_moneda &&
      producto.tasa_referencia_moneda !== producto.moneda_costo
    ) {
      requiereAprobacion = true;
      motivo = 'CAMBIO_COSTO';
    } else {
      const diff = Math.abs(tasaActualCosto - producto.tasa_referencia_cup_centavos);
      if (diff * 10000 > producto.tasa_referencia_cup_centavos * p.umbral_aviso_tasa_bp) {
        requiereAprobacion = true;
        motivo = 'VARIACION_TASA';
      }
    }
  }

  return {
    producto,
    aplica: true,
    requiereAprobacion,
    motivo,
    error: calc.error,
    tasaActualCosto,
    costoCupCentavos: calc.costoCupCentavos,
    precioSinRedondearCentavos: calc.precioSinRedondearCentavos,
    precioSugeridoCentavos: calc.precioSugeridoCentavos,
  };
}

/**
 * Prueba interna verificable:
 * costo 1000 CUP (100000 centavos), impuestos 11% (1100 bp), margen 20% (2000 bp)
 * = 144928 centavos (1449.28 CUP) antes de redondear.
 */
export function verificarPruebaFormulaBase(): {
  ok: boolean;
  esperadoCentavos: number;
  obtenidoCentavos: number;
} {
  const res = calcularPrecioSugeridoCupCentavos({
    costoReposicionCentavos: 100000,
    monedaCosto: 'CUP',
    gastosPorUnidadCupCentavos: 0,
    tasas: { CUP: 100, USD: 32000, EUR: 34000, MLC: 27500 },
    impuestoBp: 1100,
    margenBp: 2000,
    redondeoCup: 1,
  });
  return {
    ok: res.ok && res.precioSinRedondearCentavos === 144928,
    esperadoCentavos: 144928,
    obtenidoCentavos: res.precioSinRedondearCentavos,
  };
}
