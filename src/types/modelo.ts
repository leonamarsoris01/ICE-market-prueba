export type Moneda = 'CUP' | 'USD' | 'EUR' | 'MLC';

export const MONEDAS: Moneda[] = ['CUP', 'USD', 'EUR', 'MLC'];

export type FormaPago = 'EFECTIVO' | 'TRANSFERENCIA';

export const FORMAS_PAGO: FormaPago[] = ['EFECTIVO', 'TRANSFERENCIA'];

export type RolUsuario = 'DUENO' | 'VENDEDOR' | 'ADMIN';

export type UnidadMedida = 'unidad' | 'libra' | 'kg' | 'litro' | 'caja';

export const UNIDADES_MEDIDA: UnidadMedida[] = ['unidad', 'libra', 'kg', 'litro', 'caja'];

export interface TasasSnapshot {
  CUP: number; // siempre 100 (1.00 CUP = 100 centavos)
  USD: number; // centavos de CUP por 1.00 USD
  EUR: number; // centavos de CUP por 1.00 EUR
  MLC: number; // centavos de CUP por 1.00 MLC
}

export interface Usuario {
  id: string;
  nombre: string;
  rol: RolUsuario;
  pin_hash: string;
  pin_salt: string;
  activo: boolean;
  creado_en: string;
}

export interface UsuarioSesion {
  id: string;
  nombre: string;
  rol: RolUsuario;
}

export type FuenteTasa = 'elTOQUE' | 'Manual';

export interface DetalleTasaMoneda {
  valor_centavos: number;
  fuente: FuenteTasa;
  actualizado_en: string; // ISO según reloj del teléfono
}

export type TasasDetallePorMoneda = Partial<
  Record<'USD' | 'EUR' | 'MLC', DetalleTasaMoneda>
>;

export interface Configuracion {
  id: 'global';
  nombre_mercado: string;
  moneda_principal: Moneda;
  tasas_actuales: TasasSnapshot;
  tasas_detalle?: TasasDetallePorMoneda;
  siguiente_folio_venta: number;
  permitir_venta_sin_stock: boolean;
  dias_alerta_vencimiento: number;
  ultimo_respaldo_en: string | null;
  actualizado_en: string;
  impuesto_ventas_bp?: number; // puntos base (100 = 1%, 1100 = 11%)
  margen_deseado_bp?: number; // puntos base (100 = 1%, 2000 = 20%)
  umbral_aviso_tasa_bp?: number; // puntos base (300 = 3% por defecto)
  redondeo_precio_cup?: 1 | 5 | 10 | 50; // paso hacia arriba en CUP enteros
  ultima_tasa_actualizada_en?: string | null;
}

export interface HistorialTasa {
  id: string;
  moneda: Moneda;
  tasa_anterior_cup_centavos: number;
  tasa_nueva_cup_centavos: number;
  fecha: string;
  hora: string;
  creado_en: string;
  usuario_id: string;
  usuario_nombre: string;
}

/**
 * Producto sin stock editable a mano:
 * el stock actual y por lote se calcula siempre sumando los movimientos activos.
 */
export interface Producto {
  id: string;
  nombre: string;
  atajo: string | null;
  categoria: string;
  unidad: UnidadMedida;
  unidades_por_caja: number; // entero >= 1
  permite_fraccion: boolean;
  moneda_costo: Moneda;
  costo_reposicion_centavos: number; // costo de reposición en centavos
  gastos_por_unidad_cup_centavos?: number; // gastos por unidad en centavos de CUP
  moneda_precio: Moneda;
  precio_venta_centavos: number;
  stock_minimo_milesimas: number;
  activo: boolean;
  creado_en: string;
  actualizado_en: string;
  tasa_referencia_cup_centavos?: number | null;
  tasa_referencia_moneda?: Moneda | null;
  precio_pendiente_aprobacion?: boolean;
  precio_aprobado_en?: string | null;
  precio_aprobado_por_id?: string | null;
  precio_aprobado_por_nombre?: string | null;
}

export interface LoteCalculado {
  producto_id: string;
  lote: string;
  fecha_vencimiento: string | null;
  cantidad_milesimas: number;
  estado_vencimiento: 'SIN_FECHA' | 'VIGENTE' | 'POR_VENCER' | 'VENCIDO';
}

export interface DatosAnulacion {
  motivo: string;
  usuario_id: string;
  usuario_nombre: string;
  fecha: string;
  hora: string;
  anulado_en: string;
}

export interface PagoVenta {
  id: string;
  forma_pago: FormaPago;
  moneda: Moneda;
  importe_recibido_centavos: number; // dinero recibido en esta moneda y forma de pago
  tasa_usada_cup_centavos: number;
  equivalente_cup_centavos: number;
}

export interface VueltoVenta {
  moneda: Moneda;
  forma_pago: FormaPago;
  importe_centavos: number;
  tasa_usada_cup_centavos: number;
  equivalente_cup_centavos: number;
}

export interface Venta {
  id: string;
  folio: number;
  fecha: string;
  hora: string;
  creado_en: string;
  usuario_id: string;
  usuario_nombre: string;
  moneda_principal_cobro: Moneda;
  es_pago_mixto: boolean;
  pagos: PagoVenta[];
  vuelto: VueltoVenta | null;
  tasas_snapshot: TasasSnapshot;
  total_cup_centavos: number;
  costo_total_cup_centavos: number;
  estado: 'COMPLETADA' | 'ANULADA';
  anulacion: DatosAnulacion | null;
  importada_servidor?: boolean;
}

export interface VentaItem {
  id: string;
  venta_id: string;
  producto_id: string;
  producto_nombre_snapshot: string;
  unidad_snapshot: UnidadMedida;
  cantidad_milesimas: number;
  moneda_precio_snapshot: Moneda;
  precio_unitario_centavos: number;
  costo_unitario_cup_centavos: number;
  subtotal_cup_centavos: number;
}

export type TipoMovimientoInventario =
  | 'ENTRADA'
  | 'VENTA'
  | 'MERMA'
  | 'CONSUMO_PROPIO'
  | 'AJUSTE_CONTEO'
  | 'REINGRESO_ANULACION';

export interface MovimientoInventario {
  id: string;
  tipo: TipoMovimientoInventario;
  signo: 1 | -1; // +1 suma al stock, -1 resta del stock
  producto_id: string;
  producto_nombre_snapshot: string;
  cantidad_milesimas: number; // siempre positivo
  lote: string | null;
  fecha_vencimiento: string | null; // YYYY-MM-DD por lote
  moneda: Moneda;
  importe_centavos: number;
  tasa_usada_cup_centavos: number;
  importe_cup_centavos: number;
  venta_id: string | null;
  conteo_id: string | null;
  /** Con qué se pagó esta compra (sale de la caja general). Solo en entradas. */
  pago_caja?: { moneda: Moneda; via: 'EFECTIVO' | 'TRANSFERENCIA'; importe_centavos: number } | null;
  nota: string;
  fecha: string;
  hora: string;
  creado_en: string;
  usuario_id: string;
  usuario_nombre: string;
  estado: 'ACTIVO' | 'ANULADO';
  anulacion: DatosAnulacion | null;
}

export interface ConteoFisico {
  id: string;
  producto_id: string;
  producto_nombre_snapshot: string;
  unidad_snapshot: UnidadMedida;
  esperado_milesimas: number;
  contado_milesimas: number;
  diferencia_milesimas: number; // contado - esperado
  costo_unitario_cup_centavos: number;
  diferencia_cup_centavos: number; // diferencia valorada al costo en CUP
  movimiento_ajuste_id: string | null;
  nota: string;
  fecha: string;
  hora: string;
  creado_en: string;
  usuario_id: string;
  usuario_nombre: string;
}

export type TipoMovimientoCaja =
  | 'APERTURA'
  | 'ADICION'
  | 'EXTRACCION'
  | 'FONDO_INICIAL'
  | 'INGRESO'
  | 'EGRESO'
  | 'RETIRO_DUENO'
  | 'CIERRE';

export type TipoExtraccionCaja =
  | 'GASTO_NEGOCIO'
  | 'PAGO_PROVEEDOR'
  | 'SALARIO'
  | 'IMPUESTO'
  | 'RETIRO_DUENO';

export interface MovimientoCaja {
  id: string;
  tipo: TipoMovimientoCaja;
  tipo_extraccion: TipoExtraccionCaja | null;
  moneda: Moneda;
  forma_pago: FormaPago;
  importe_centavos: number;
  tasa_usada_cup_centavos: number;
  importe_cup_centavos: number;
  motivo: string;
  fecha: string;
  hora: string;
  creado_en: string;
  usuario_id: string;
  usuario_nombre: string;
  estado: 'ACTIVO' | 'ANULADO';
  anulacion: DatosAnulacion | null;
}

export interface DetalleCubetaCierre {
  moneda: Moneda;
  forma_pago: FormaPago;
  apertura_centavos: number;
  ventas_cobradas_centavos: number;
  adiciones_centavos: number;
  extracciones_centavos: number;
  vuelto_centavos: number;
  esperado_centavos: number;
  contado_centavos: number;
  diferencia_centavos: number; // contado - esperado (<0 faltante, >0 sobrante)
}

export interface CierreCaja {
  id: string;
  fecha_cierre: string;
  hora_cierre: string;
  creado_en: string;
  usuario_id: string;
  usuario_nombre: string;
  cubetas: DetalleCubetaCierre[];
  nota: string;
}

export interface RespaldoLog {
  id: string;
  tipo: 'EXPORT_JSON' | 'IMPORT_JSON' | 'EXPORT_CSV';
  fecha: string;
  hora: string;
  creado_en: string;
  usuario_id: string;
  usuario_nombre: string;
}

export type TipoCambioHistorial = 'precio' | 'costo' | 'tasa' | 'ajuste';

export type OrigenCambioHistorial =
  | 'Manual'
  | 'Aprobación de precio sugerido'
  | 'Automático elTOQUE';

export type RolCambioHistorial = 'Dueño' | 'Admin' | 'Vendedor' | 'Sistema';

export interface CambioHistorial {
  id: string;
  fecha_hora_iso: string;
  tipo: TipoCambioHistorial;
  objeto: string; // nombre del producto, moneda o ajuste
  producto_id: string | null;
  producto_nombre: string | null; // nombre tal como estaba al momento del cambio
  valor_anterior: number; // entero (centavos para precio/costo/tasa, puntos base para ajuste)
  valor_nuevo: number; // entero
  moneda_anterior: Moneda | null;
  moneda_nueva: Moneda | null;
  escala: 'centavos' | 'bp';
  variacion_pct_decimas: number | null; // décimas de % en entero (ej. 47 = +4,7%)
  origen: OrigenCambioHistorial;
  rol: RolCambioHistorial;
}

export interface RespaldoCompletoJSON {
  formato: 'BODEGA_RAPIDA_RESPALDO_V2';
  exportado_en: string;
  almacenes: {
    usuarios: Usuario[];
    configuracion: Configuracion[];
    historial_tasas: HistorialTasa[];
    productos: Producto[];
    ventas: Venta[];
    venta_items: VentaItem[];
    movimientos_inventario: MovimientoInventario[];
    conteos_fisicos: ConteoFisico[];
    movimientos_caja: MovimientoCaja[];
    cierres_caja: CierreCaja[];
    respaldos_log: RespaldoLog[];
    historial_cambios?: CambioHistorial[];
  };
}

export interface LineaCarrito {
  producto: Producto;
  cantidad_milesimas: number;
}

export type MontosPorMoneda = Record<Moneda, number>;

export type TipoMovimientoTurnoCaja =
  | 'GASTO_NEGOCIO'
  | 'PAGO_PROVEEDOR'
  | 'ENTRADA_EFECTIVO'
  | 'IMPUESTO'
  | 'SALARIO'
  | 'RETIRO_DUENO';

export interface MovimientoTurnoCaja {
  id: string;
  tipo: TipoMovimientoTurnoCaja;
  moneda: Moneda;
  importe_centavos: number;
  nota: string;
  creado_en: string;
  usuario_id?: string;
  usuario_nombre?: string;
  pendiente_envio?: boolean;
}

export interface TurnoActualLocal {
  id: string;
  numero: number | null;
  usuario_id: string;
  abierto_en: string;
  fondo: MontosPorMoneda;
  estado: 'ABIERTO' | 'CERRANDO';
  movimientos: MovimientoTurnoCaja[];
  pendiente_envio?: boolean;
}

export interface UltimoCierreTurno {
  turno_id: string;
  turno_numero: number | null;
  usuario_id: string;
  cerrado_en: string;
  nota: string;
  esperado: MontosPorMoneda;
  contado: MontosPorMoneda;
  diferencia: MontosPorMoneda;
}

