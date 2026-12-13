import { convertirACupCentavos, obtenerFechaHoraLocal } from './dinero';
import {
  FORMAS_PAGO,
  MONEDAS,
  type DetalleCubetaCierre,
  type FormaPago,
  type LoteCalculado,
  type Moneda,
  type MovimientoCaja,
  type MovimientoInventario,
  type Producto,
  type TasasSnapshot,
  type Venta,
} from '../types/modelo';

export function sumarDiasAFecha(fechaYmd: string, dias: number): string {
  const [y, m, d] = fechaYmd.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(y, m - 1, d + dias);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function calcularStockPorProducto(
  movimientos: MovimientoInventario[]
): Map<string, number> {
  const mapa = new Map<string, number>();
  for (const mov of movimientos) {
    if (mov.estado !== 'ACTIVO') continue;
    const actual = mapa.get(mov.producto_id) ?? 0;
    mapa.set(mov.producto_id, actual + mov.signo * mov.cantidad_milesimas);
  }
  return mapa;
}

export function calcularLotesPorProducto(
  movimientos: MovimientoInventario[],
  diasAlertaVencimiento = 15,
  fechaHoy = obtenerFechaHoraLocal().fecha
): Map<string, LoteCalculado[]> {
  const fechaLimite = sumarDiasAFecha(fechaHoy, diasAlertaVencimiento);
  const agrupado = new Map<
    string,
    { producto_id: string; lote: string; fecha_vencimiento: string | null; cantidad: number }
  >();

  for (const mov of movimientos) {
    if (mov.estado !== 'ACTIVO') continue;
    const loteKey = mov.lote?.trim() || 'GENERAL';
    const clave = `${mov.producto_id}::${loteKey}`;
    const prev = agrupado.get(clave);
    const delta = mov.signo * mov.cantidad_milesimas;
    if (prev) {
      prev.cantidad += delta;
      if (
        mov.fecha_vencimiento &&
        (!prev.fecha_vencimiento || mov.fecha_vencimiento < prev.fecha_vencimiento)
      ) {
        prev.fecha_vencimiento = mov.fecha_vencimiento;
      }
    } else {
      agrupado.set(clave, {
        producto_id: mov.producto_id,
        lote: loteKey,
        fecha_vencimiento: mov.fecha_vencimiento,
        cantidad: delta,
      });
    }
  }

  const resultado = new Map<string, LoteCalculado[]>();
  for (const entry of agrupado.values()) {
    if (entry.cantidad <= 0) continue;
    let estado_vencimiento: LoteCalculado['estado_vencimiento'] = 'SIN_FECHA';
    if (entry.fecha_vencimiento) {
      if (entry.fecha_vencimiento <= fechaHoy) {
        estado_vencimiento = 'VENCIDO';
      } else if (entry.fecha_vencimiento <= fechaLimite) {
        estado_vencimiento = 'POR_VENCER';
      } else {
        estado_vencimiento = 'VIGENTE';
      }
    }
    const lista = resultado.get(entry.producto_id) ?? [];
    lista.push({
      producto_id: entry.producto_id,
      lote: entry.lote,
      fecha_vencimiento: entry.fecha_vencimiento,
      cantidad_milesimas: entry.cantidad,
      estado_vencimiento,
    });
    resultado.set(entry.producto_id, lista);
  }

  // Ordenar por FEFO: primero los que vencen antes, luego sin fecha
  for (const lista of resultado.values()) {
    lista.sort((a, b) => {
      if (a.fecha_vencimiento && b.fecha_vencimiento) {
        return a.fecha_vencimiento.localeCompare(b.fecha_vencimiento);
      }
      if (a.fecha_vencimiento) return -1;
      if (b.fecha_vencimiento) return 1;
      return a.lote.localeCompare(b.lote);
    });
  }

  return resultado;
}

export function calcularLotesNegativosPorProducto(
  movimientos: MovimientoInventario[]
): Map<string, LoteCalculado[]> {
  const agrupado = new Map<
    string,
    { producto_id: string; lote: string; fecha_vencimiento: string | null; cantidad: number }
  >();

  for (const mov of movimientos) {
    if (mov.estado !== 'ACTIVO') continue;
    const loteKey = mov.lote?.trim() || 'GENERAL';
    const clave = `${mov.producto_id}::${loteKey}`;
    const prev = agrupado.get(clave);
    const delta = mov.signo * mov.cantidad_milesimas;
    if (prev) {
      prev.cantidad += delta;
      if (
        mov.fecha_vencimiento &&
        (!prev.fecha_vencimiento || mov.fecha_vencimiento < prev.fecha_vencimiento)
      ) {
        prev.fecha_vencimiento = mov.fecha_vencimiento;
      }
    } else {
      agrupado.set(clave, {
        producto_id: mov.producto_id,
        lote: loteKey,
        fecha_vencimiento: mov.fecha_vencimiento,
        cantidad: delta,
      });
    }
  }

  const resultado = new Map<string, LoteCalculado[]>();
  for (const entry of agrupado.values()) {
    if (entry.cantidad >= 0) continue;
    const lista = resultado.get(entry.producto_id) ?? [];
    lista.push({
      producto_id: entry.producto_id,
      lote: entry.lote,
      fecha_vencimiento: entry.fecha_vencimiento,
      cantidad_milesimas: entry.cantidad,
      estado_vencimiento: 'SIN_FECHA',
    });
    resultado.set(entry.producto_id, lista);
  }

  for (const lista of resultado.values()) {
    lista.sort((a, b) => a.lote.localeCompare(b.lote));
  }

  return resultado;
}

export function calcularDiferenciaCostoCupCentavos(
  diferenciaMilesimas: number,
  producto: Producto,
  tasas: TasasSnapshot
): { costoUnitarioCupCentavos: number; diferenciaCupCentavos: number } {
  const costoUnitarioCupCentavos = convertirACupCentavos(
    producto.costo_reposicion_centavos,
    producto.moneda_costo,
    tasas
  );
  const signo = diferenciaMilesimas < 0 ? -1 : 1;
  const abs = Math.abs(Math.trunc(diferenciaMilesimas));
  const diferenciaCupCentavos =
    signo * Math.trunc((abs * costoUnitarioCupCentavos + 500) / 1000);
  return { costoUnitarioCupCentavos, diferenciaCupCentavos };
}

export function claveCubeta(moneda: Moneda, formaPago: FormaPago): string {
  return `${moneda}::${formaPago}`;
}

export function calcularCubetasCajaParaFecha(params: {
  fecha: string;
  ventas: Venta[];
  movimientosCaja: MovimientoCaja[];
}): DetalleCubetaCierre[] {
  const { fecha, ventas, movimientosCaja } = params;
  const mapa = new Map<string, DetalleCubetaCierre>();

  for (const moneda of MONEDAS) {
    for (const forma_pago of FORMAS_PAGO) {
      mapa.set(claveCubeta(moneda, forma_pago), {
        moneda,
        forma_pago,
        apertura_centavos: 0,
        ventas_cobradas_centavos: 0,
        adiciones_centavos: 0,
        extracciones_centavos: 0,
        vuelto_centavos: 0,
        esperado_centavos: 0,
        contado_centavos: 0,
        diferencia_centavos: 0,
      });
    }
  }

  for (const mc of movimientosCaja) {
    if (mc.estado !== 'ACTIVO' || mc.fecha !== fecha) continue;
    const cubeta = mapa.get(claveCubeta(mc.moneda, mc.forma_pago));
    if (!cubeta) continue;
    if (mc.tipo === 'APERTURA') cubeta.apertura_centavos += mc.importe_centavos;
    if (mc.tipo === 'ADICION') cubeta.adiciones_centavos += mc.importe_centavos;
    if (mc.tipo === 'EXTRACCION') cubeta.extracciones_centavos += mc.importe_centavos;
  }

  for (const v of ventas) {
    if (v.importada_servidor || v.estado !== 'COMPLETADA' || v.fecha !== fecha) continue;
    for (const pago of v.pagos) {
      const cubeta = mapa.get(claveCubeta(pago.moneda, pago.forma_pago));
      if (cubeta) {
        cubeta.ventas_cobradas_centavos += pago.importe_recibido_centavos;
      }
    }
    if (v.vuelto && v.vuelto.importe_centavos > 0) {
      const cubetaVuelto = mapa.get(claveCubeta(v.vuelto.moneda, v.vuelto.forma_pago));
      if (cubetaVuelto) {
        cubetaVuelto.vuelto_centavos += v.vuelto.importe_centavos;
      }
    }
  }

  const resultado: DetalleCubetaCierre[] = [];
  for (const cubeta of mapa.values()) {
    cubeta.esperado_centavos =
      cubeta.apertura_centavos +
      cubeta.ventas_cobradas_centavos +
      cubeta.adiciones_centavos -
      cubeta.extracciones_centavos -
      cubeta.vuelto_centavos;
    cubeta.contado_centavos = cubeta.esperado_centavos;
    cubeta.diferencia_centavos = 0;
    resultado.push(cubeta);
  }

  return resultado;
}
