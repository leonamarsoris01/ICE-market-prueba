import type { Moneda, MovimientoCaja, Venta } from '../types/modelo';

export interface SaldoCajaMoneda {
  moneda: Moneda;
  base: number;
  ultimoCierre: string | null;
  fondoEIngresos: number;
  ventas: number;
  egresos: number;
  retirosDueno: number;
  esperado: number;
  hayActividad: boolean;
}

function importeNetoVentaEnMoneda(venta: Venta, moneda: Moneda): number {
  let neto = 0;
  for (const pago of venta.pagos) {
    if (pago.moneda === moneda) {
      neto += Math.trunc(pago.importe_recibido_centavos);
    }
  }
  if (venta.vuelto && venta.vuelto.moneda === moneda && venta.vuelto.importe_centavos > 0) {
    neto -= Math.trunc(venta.vuelto.importe_centavos);
  }
  return neto;
}

export function calcularSaldoCaja(
  moneda: Moneda,
  ventas: Venta[],
  movimientos: MovimientoCaja[]
): SaldoCajaMoneda {
  let ultimoCierreMov: MovimientoCaja | null = null;

  for (const m of movimientos) {
    if (m.moneda !== moneda) continue;
    if (m.tipo !== 'CIERRE') continue;
    if (m.estado !== 'ACTIVO') continue;
    if (!ultimoCierreMov || m.creado_en > ultimoCierreMov.creado_en) {
      ultimoCierreMov = m;
    }
  }

  const ultimoCierre = ultimoCierreMov ? ultimoCierreMov.creado_en : null;
  const base = ultimoCierreMov ? Math.trunc(ultimoCierreMov.importe_centavos) : 0;

  let fondoEIngresos = 0;
  let ventasTotal = 0;
  let egresos = 0;
  let retirosDueno = 0;
  let hayActividadPostCorte = false;

  for (const m of movimientos) {
    if (m.moneda !== moneda) continue;
    if (m.tipo === 'CIERRE') continue;

    const importe = Math.trunc(m.importe_centavos);
    const esDespuesDelCorte = ultimoCierre === null || m.creado_en > ultimoCierre;
    const esAntesDelCorte = ultimoCierre !== null && m.creado_en <= ultimoCierre;
    const anuladoDespuesDelCorte =
      m.estado === 'ANULADO' &&
      m.anulacion !== null &&
      ultimoCierre !== null &&
      m.anulacion.anulado_en > ultimoCierre;

    let signoEfecto: 1 | -1 | 0 = 0;
    if (esDespuesDelCorte && m.estado === 'ACTIVO') {
      signoEfecto = 1;
    } else if (esAntesDelCorte && anuladoDespuesDelCorte) {
      signoEfecto = -1;
    }

    if (signoEfecto === 0) continue;
    hayActividadPostCorte = true;

    if (
      m.tipo === 'FONDO_INICIAL' ||
      m.tipo === 'INGRESO' ||
      m.tipo === 'APERTURA' ||
      m.tipo === 'ADICION'
    ) {
      fondoEIngresos += signoEfecto * importe;
    } else if (
      m.tipo === 'RETIRO_DUENO' ||
      (m.tipo === 'EXTRACCION' && m.tipo_extraccion === 'RETIRO_DUENO')
    ) {
      retirosDueno += signoEfecto * importe;
    } else if (m.tipo === 'EGRESO' || m.tipo === 'EXTRACCION') {
      egresos += signoEfecto * importe;
    }
  }

  for (const v of ventas) {
    if (v.importada_servidor) continue;
    const monto = importeNetoVentaEnMoneda(v, moneda);
    if (monto === 0) continue;

    const esDespuesDelCorte = ultimoCierre === null || v.creado_en > ultimoCierre;
    const esAntesDelCorte = ultimoCierre !== null && v.creado_en <= ultimoCierre;
    const anuladaDespuesDelCorte =
      v.estado === 'ANULADA' &&
      v.anulacion !== null &&
      ultimoCierre !== null &&
      v.anulacion.anulado_en > ultimoCierre;

    if (esDespuesDelCorte && v.estado === 'COMPLETADA') {
      ventasTotal += monto;
      hayActividadPostCorte = true;
    } else if (esAntesDelCorte && anuladaDespuesDelCorte) {
      ventasTotal -= monto;
      hayActividadPostCorte = true;
    }
  }

  const esperado = base + fondoEIngresos + ventasTotal - egresos - retirosDueno;
  const hayActividad =
    ultimoCierre !== null ||
    hayActividadPostCorte ||
    base !== 0 ||
    fondoEIngresos !== 0 ||
    ventasTotal !== 0 ||
    egresos !== 0 ||
    retirosDueno !== 0;

  return {
    moneda,
    base,
    ultimoCierre,
    fondoEIngresos,
    ventas: ventasTotal,
    egresos,
    retirosDueno,
    esperado,
    hayActividad,
  };
}
