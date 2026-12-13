import { calcularSaldoCaja } from '../lib/caja';
import {
  calcularCubetasCajaParaFecha,
  calcularDiferenciaCostoCupCentavos,
  calcularLotesPorProducto,
  calcularStockPorProducto,
  sumarDiasAFecha,
} from '../lib/calculos';
import { generarId, generarSalt, hashPin } from '../lib/crypto';
import {
  calcularCostoCupCentavos,
  calcularSubtotalCupCentavos,
  convertirACupCentavos,
  convertirDesdeCupCentavos,
  formatearCantidad,
  formatearCentavos,
  obtenerFechaHoraLocal,
} from '../lib/dinero';
import { PARAMETROS_PRECIOS_DEFECTO } from '../lib/preciosSugeridos';
import {
  cargarHistorialCambios,
  importarHistorialCambiosSinDuplicados,
  registrarCambiosHistorial,
  rolDesdeUsuario,
  type EntradaCambioHistorial,
} from './historialDb';
import type {
  CierreCaja,
  Configuracion,
  ConteoFisico,
  DetalleCubetaCierre,
  FormaPago,
  HistorialTasa,
  LineaCarrito,
  Moneda,
  MovimientoCaja,
  MovimientoInventario,
  PagoVenta,
  Producto,
  RespaldoCompletoJSON,
  RespaldoLog,
  RolUsuario,
  TasasDetallePorMoneda,
  TasasSnapshot,
  TipoExtraccionCaja,
  TipoMovimientoCaja,
  TipoMovimientoInventario,
  Usuario,
  UsuarioSesion,
  Venta,
  VentaItem,
} from '../types/modelo';

const DB_NAME = 'mercado_cuba_db';
const DB_VERSION = 2;

const STORES = {
  USUARIOS: 'usuarios',
  CONFIGURACION: 'configuracion',
  HISTORIAL_TASAS: 'historial_tasas',
  PRODUCTOS: 'productos',
  VENTAS: 'ventas',
  VENTA_ITEMS: 'venta_items',
  MOVIMIENTOS_INVENTARIO: 'movimientos_inventario',
  CONTEOS_FISICOS: 'conteos_fisicos',
  MOVIMIENTOS_CAJA: 'movimientos_caja',
  CIERRES_CAJA: 'cierres_caja',
  RESPALDOS_LOG: 'respaldos_log',
} as const;

export const DEMO_PRODUCT_IDS: ReadonlySet<string> = new Set([
  'prod-arroz',
  'prod-frijoles',
  'prod-aceite',
  'prod-pollo',
  'prod-huevos',
  'prod-azucar',
  'prod-cafe',
  'prod-refresco',
  'prod-agua',
  'prod-pan',
  'prod-jabon',
  'prod-detergente',
]);

let dbPromise: Promise<IDBDatabase> | null = null;

export type HandlerCambioSync = (params: {
  tipo: 'config' | 'producto' | 'venta' | 'anular' | 'mov' | 'anular_mov';
  ids: string[];
  motivo?: string;
  usuario?: UsuarioSesion | null;
}) => Promise<void>;

let handlerCambioSync: HandlerCambioSync | null = null;

export function registrarHandlerCambioSync(handler: HandlerCambioSync): void {
  handlerCambioSync = handler;
}

async function notificarCambioSync(params: {
  tipo: 'config' | 'producto' | 'venta' | 'anular' | 'mov' | 'anular_mov';
  ids: string[];
  motivo?: string;
  usuario?: UsuarioSesion | null;
}): Promise<void> {
  if (!handlerCambioSync || params.ids.length === 0) return;
  try {
    await handlerCambioSync(params);
  } catch (err) {
    console.warn('Error al encolar cambio para sincronización:', err);
  }
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Error en IndexedDB'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Error en transacción IndexedDB'));
    tx.onabort = () => reject(tx.error ?? new Error('Transacción abortada'));
  });
}

export function abrirDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = req.result;
      const oldVersion = event.oldVersion;

      // Si viene de esquema v1 inicial, recreamos almacenes para garantizar estructura v2 limpia
      if (oldVersion > 0 && oldVersion < 2) {
        for (const name of Array.from(db.objectStoreNames)) {
          db.deleteObjectStore(name);
        }
      }

      if (!db.objectStoreNames.contains(STORES.USUARIOS)) {
        const s = db.createObjectStore(STORES.USUARIOS, { keyPath: 'id' });
        s.createIndex('rol', 'rol', { unique: false });
        s.createIndex('activo', 'activo', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.CONFIGURACION)) {
        db.createObjectStore(STORES.CONFIGURACION, { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains(STORES.HISTORIAL_TASAS)) {
        const s = db.createObjectStore(STORES.HISTORIAL_TASAS, { keyPath: 'id' });
        s.createIndex('fecha', 'fecha', { unique: false });
        s.createIndex('moneda', 'moneda', { unique: false });
        s.createIndex('creado_en', 'creado_en', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.PRODUCTOS)) {
        const s = db.createObjectStore(STORES.PRODUCTOS, { keyPath: 'id' });
        s.createIndex('categoria', 'categoria', { unique: false });
        s.createIndex('activo', 'activo', { unique: false });
        s.createIndex('nombre', 'nombre', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.VENTAS)) {
        const s = db.createObjectStore(STORES.VENTAS, { keyPath: 'id' });
        s.createIndex('folio', 'folio', { unique: true });
        s.createIndex('fecha', 'fecha', { unique: false });
        s.createIndex('estado', 'estado', { unique: false });
        s.createIndex('usuario_id', 'usuario_id', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.VENTA_ITEMS)) {
        const s = db.createObjectStore(STORES.VENTA_ITEMS, { keyPath: 'id' });
        s.createIndex('venta_id', 'venta_id', { unique: false });
        s.createIndex('producto_id', 'producto_id', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.MOVIMIENTOS_INVENTARIO)) {
        const s = db.createObjectStore(STORES.MOVIMIENTOS_INVENTARIO, { keyPath: 'id' });
        s.createIndex('producto_id', 'producto_id', { unique: false });
        s.createIndex('fecha', 'fecha', { unique: false });
        s.createIndex('tipo', 'tipo', { unique: false });
        s.createIndex('estado', 'estado', { unique: false });
        s.createIndex('venta_id', 'venta_id', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.CONTEOS_FISICOS)) {
        const s = db.createObjectStore(STORES.CONTEOS_FISICOS, { keyPath: 'id' });
        s.createIndex('producto_id', 'producto_id', { unique: false });
        s.createIndex('fecha', 'fecha', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.MOVIMIENTOS_CAJA)) {
        const s = db.createObjectStore(STORES.MOVIMIENTOS_CAJA, { keyPath: 'id' });
        s.createIndex('fecha', 'fecha', { unique: false });
        s.createIndex('moneda', 'moneda', { unique: false });
        s.createIndex('forma_pago', 'forma_pago', { unique: false });
        s.createIndex('tipo', 'tipo', { unique: false });
        s.createIndex('estado', 'estado', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.CIERRES_CAJA)) {
        const s = db.createObjectStore(STORES.CIERRES_CAJA, { keyPath: 'id' });
        s.createIndex('fecha_cierre', 'fecha_cierre', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.RESPALDOS_LOG)) {
        const s = db.createObjectStore(STORES.RESPALDOS_LOG, { keyPath: 'id' });
        s.createIndex('creado_en', 'creado_en', { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('No se pudo abrir IndexedDB'));
    };
  });
  return dbPromise;
}

async function inicializarDatosPorDefectoSiVacio(): Promise<void> {
  const db = await abrirDB();
  const txCheck = db.transaction([STORES.CONFIGURACION], 'readonly');
  const configExistente = await reqToPromise(
    txCheck.objectStore(STORES.CONFIGURACION).get('global')
  );

  if (configExistente) return;

  const { fecha, hora, iso } = obtenerFechaHoraLocal();

  const configInicial: Configuracion = {
    id: 'global',
    nombre_mercado: 'Mercado La Esquina',
    moneda_principal: 'CUP',
    tasas_actuales: {
      CUP: 100,
      USD: 32000,
      EUR: 34000,
      MLC: 27500,
    },
    siguiente_folio_venta: 1,
    permitir_venta_sin_stock: true,
    dias_alerta_vencimiento: 15,
    ultimo_respaldo_en: null,
    actualizado_en: iso,
  };

  const productosSeed: Array<{
    prod: Producto;
    lote: string;
    stockInicial: number;
    vencimiento: string | null;
  }> = [
    {
      prod: {
        id: 'prod-arroz',
        nombre: 'Arroz Blanco',
        atajo: 'ARZ',
        categoria: 'Granos',
        unidad: 'libra',
        unidades_por_caja: 1,
        permite_fraccion: true,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 18500,
        moneda_precio: 'CUP',
        precio_venta_centavos: 24000,
        stock_minimo_milesimas: 25000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-ARZ-01',
      stockInicial: 120000,
      vencimiento: sumarDiasAFecha(fecha, 120),
    },
    {
      prod: {
        id: 'prod-frijoles',
        nombre: 'Frijoles Negros',
        atajo: 'FRJ',
        categoria: 'Granos',
        unidad: 'libra',
        unidades_por_caja: 1,
        permite_fraccion: true,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 27000,
        moneda_precio: 'CUP',
        precio_venta_centavos: 35000,
        stock_minimo_milesimas: 15000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-FRJ-01',
      stockInicial: 80000,
      vencimiento: sumarDiasAFecha(fecha, 90),
    },
    {
      prod: {
        id: 'prod-aceite',
        nombre: 'Aceite Vegetal 1L',
        atajo: 'ACT',
        categoria: 'Despensa',
        unidad: 'litro',
        unidades_por_caja: 12,
        permite_fraccion: false,
        moneda_costo: 'USD',
        costo_reposicion_centavos: 230,
        moneda_precio: 'CUP',
        precio_venta_centavos: 98000,
        stock_minimo_milesimas: 10000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-ACT-01',
      stockInicial: 36000,
      vencimiento: sumarDiasAFecha(fecha, 180),
    },
    {
      prod: {
        id: 'prod-pollo',
        nombre: 'Pollo Paquete',
        atajo: 'PLL',
        categoria: 'Cárnicos',
        unidad: 'libra',
        unidades_por_caja: 1,
        permite_fraccion: true,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 34000,
        moneda_precio: 'CUP',
        precio_venta_centavos: 42000,
        stock_minimo_milesimas: 15000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-PLL-01',
      stockInicial: 65000,
      vencimiento: sumarDiasAFecha(fecha, 10), // Próximo a vencer para probar alertas
    },
    {
      prod: {
        id: 'prod-huevos',
        nombre: 'Cartón de Huevos',
        atajo: 'HVO',
        categoria: 'Cárnicos',
        unidad: 'caja',
        unidades_por_caja: 30,
        permite_fraccion: false,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 245000,
        moneda_precio: 'CUP',
        precio_venta_centavos: 290000,
        stock_minimo_milesimas: 5000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-HVO-01',
      stockInicial: 18000,
      vencimiento: sumarDiasAFecha(fecha, 14),
    },
    {
      prod: {
        id: 'prod-azucar',
        nombre: 'Azúcar Refino',
        atajo: 'AZC',
        categoria: 'Granos',
        unidad: 'libra',
        unidades_por_caja: 1,
        permite_fraccion: true,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 21000,
        moneda_precio: 'CUP',
        precio_venta_centavos: 28000,
        stock_minimo_milesimas: 12000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-AZC-01',
      stockInicial: 50000,
      vencimiento: null,
    },
    {
      prod: {
        id: 'prod-cafe',
        nombre: 'Café Molido 250g',
        atajo: 'CAF',
        categoria: 'Despensa',
        unidad: 'unidad',
        unidades_por_caja: 20,
        permite_fraccion: false,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 48000,
        moneda_precio: 'CUP',
        precio_venta_centavos: 65000,
        stock_minimo_milesimas: 6000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-CAF-01',
      stockInicial: 24000,
      vencimiento: sumarDiasAFecha(fecha, 150),
    },
    {
      prod: {
        id: 'prod-refresco',
        nombre: 'Refresco Lata 355ml',
        atajo: 'REF',
        categoria: 'Bebidas',
        unidad: 'unidad',
        unidades_por_caja: 24,
        permite_fraccion: false,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 15500,
        moneda_precio: 'CUP',
        precio_venta_centavos: 22000,
        stock_minimo_milesimas: 24000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-REF-01',
      stockInicial: 96000,
      vencimiento: sumarDiasAFecha(fecha, 200),
    },
    {
      prod: {
        id: 'prod-agua',
        nombre: 'Agua Natural 1.5L',
        atajo: 'AGU',
        categoria: 'Bebidas',
        unidad: 'unidad',
        unidades_por_caja: 12,
        permite_fraccion: false,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 13500,
        moneda_precio: 'CUP',
        precio_venta_centavos: 20000,
        stock_minimo_milesimas: 12000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-AGU-01',
      stockInicial: 48000,
      vencimiento: null,
    },
    {
      prod: {
        id: 'prod-pan',
        nombre: 'Pan Flauta',
        atajo: 'PAN',
        categoria: 'Panadería',
        unidad: 'unidad',
        unidades_por_caja: 1,
        permite_fraccion: false,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 6500,
        moneda_precio: 'CUP',
        precio_venta_centavos: 10000,
        stock_minimo_milesimas: 10000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-PAN-HOY',
      stockInicial: 40000,
      vencimiento: sumarDiasAFecha(fecha, 2),
    },
    {
      prod: {
        id: 'prod-jabon',
        nombre: 'Jabón de Baño',
        atajo: 'JAB',
        categoria: 'Aseo',
        unidad: 'unidad',
        unidades_por_caja: 36,
        permite_fraccion: false,
        moneda_costo: 'CUP',
        costo_reposicion_centavos: 12500,
        moneda_precio: 'CUP',
        precio_venta_centavos: 18000,
        stock_minimo_milesimas: 10000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-JAB-01',
      stockInicial: 45000,
      vencimiento: null,
    },
    {
      prod: {
        id: 'prod-detergente',
        nombre: 'Detergente 500g',
        atajo: 'DET',
        categoria: 'Aseo',
        unidad: 'unidad',
        unidades_por_caja: 20,
        permite_fraccion: false,
        moneda_costo: 'USD',
        costo_reposicion_centavos: 105,
        moneda_precio: 'CUP',
        precio_venta_centavos: 45000,
        stock_minimo_milesimas: 8000,
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      },
      lote: 'L-DET-01',
      stockInicial: 30000,
      vencimiento: null,
    },
  ];

  const tx = db.transaction(
    [STORES.CONFIGURACION, STORES.PRODUCTOS, STORES.MOVIMIENTOS_INVENTARIO],
    'readwrite'
  );

  if (!configExistente) {
    tx.objectStore(STORES.CONFIGURACION).put(configInicial);
    const prodStore = tx.objectStore(STORES.PRODUCTOS);
    const movStore = tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO);
    const existentes = await reqToPromise(prodStore.getAll());
    if (existentes.length === 0) {
      for (const item of productosSeed) {
        prodStore.put(item.prod);
        const tasa = configInicial.tasas_actuales[item.prod.moneda_costo];
        const importeTotal = Math.trunc(
          (item.stockInicial * item.prod.costo_reposicion_centavos + 500) / 1000
        );
        const importeCup = convertirACupCentavos(
          importeTotal,
          item.prod.moneda_costo,
          configInicial.tasas_actuales
        );
        movStore.put({
          id: generarId(),
          tipo: 'ENTRADA',
          signo: 1,
          producto_id: item.prod.id,
          producto_nombre_snapshot: item.prod.nombre,
          cantidad_milesimas: item.stockInicial,
          lote: item.lote,
          fecha_vencimiento: item.vencimiento,
          moneda: item.prod.moneda_costo,
          importe_centavos: importeTotal,
          tasa_usada_cup_centavos: tasa,
          importe_cup_centavos: importeCup,
          venta_id: null,
          conteo_id: null,
          nota: 'Inventario inicial',
          fecha,
          hora,
          creado_en: iso,
          usuario_id: 'usr-dueno-1',
          usuario_nombre: 'Dueño Principal',
          estado: 'ACTIVO',
          anulacion: null,
        } satisfies MovimientoInventario);
      }
    }
  }

  await txDone(tx);
}

export interface SnapshotEstadoApp {
  configuracion: Configuracion;
  productos: Producto[];
  ventas: Venta[];
  ventaItems: VentaItem[];
  movimientosInventario: MovimientoInventario[];
  conteosFisicos: ConteoFisico[];
  movimientosCaja: MovimientoCaja[];
  cierresCaja: CierreCaja[];
  historialTasas: HistorialTasa[];
  usuarios: Usuario[];
  respaldosLog: RespaldoLog[];
}

export async function cargarEstadoCompleto(): Promise<SnapshotEstadoApp> {
  await inicializarDatosPorDefectoSiVacio();
  const db = await abrirDB();
  const storeNames = Object.values(STORES);
  const tx = db.transaction(storeNames, 'readonly');

  const [
    configs,
    productos,
    ventas,
    ventaItems,
    movimientosInventario,
    conteosFisicos,
    movimientosCaja,
    cierresCaja,
    historialTasas,
    usuarios,
    respaldosLog,
  ] = await Promise.all([
    reqToPromise<Configuracion[]>(tx.objectStore(STORES.CONFIGURACION).getAll()),
    reqToPromise<Producto[]>(tx.objectStore(STORES.PRODUCTOS).getAll()),
    reqToPromise<Venta[]>(tx.objectStore(STORES.VENTAS).getAll()),
    reqToPromise<VentaItem[]>(tx.objectStore(STORES.VENTA_ITEMS).getAll()),
    reqToPromise<MovimientoInventario[]>(tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO).getAll()),
    reqToPromise<ConteoFisico[]>(tx.objectStore(STORES.CONTEOS_FISICOS).getAll()),
    reqToPromise<MovimientoCaja[]>(tx.objectStore(STORES.MOVIMIENTOS_CAJA).getAll()),
    reqToPromise<CierreCaja[]>(tx.objectStore(STORES.CIERRES_CAJA).getAll()),
    reqToPromise<HistorialTasa[]>(tx.objectStore(STORES.HISTORIAL_TASAS).getAll()),
    reqToPromise<Usuario[]>(tx.objectStore(STORES.USUARIOS).getAll()),
    reqToPromise<RespaldoLog[]>(tx.objectStore(STORES.RESPALDOS_LOG).getAll()),
  ]);

  return {
    configuracion: configs[0],
    productos: productos.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
    ventas: ventas.sort((a, b) => b.folio - a.folio),
    ventaItems,
    movimientosInventario: movimientosInventario.sort((a, b) =>
      b.creado_en.localeCompare(a.creado_en)
    ),
    conteosFisicos: conteosFisicos.sort((a, b) => b.creado_en.localeCompare(a.creado_en)),
    movimientosCaja: movimientosCaja.sort((a, b) => b.creado_en.localeCompare(a.creado_en)),
    cierresCaja: cierresCaja.sort((a, b) => b.creado_en.localeCompare(a.creado_en)),
    historialTasas: historialTasas.sort((a, b) => b.creado_en.localeCompare(a.creado_en)),
    usuarios: usuarios.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
    respaldosLog: respaldosLog.sort((a, b) => b.creado_en.localeCompare(a.creado_en)),
  };
}

export async function autenticarPorPin(pin: string): Promise<UsuarioSesion | null> {
  await inicializarDatosPorDefectoSiVacio();
  const db = await abrirDB();
  const tx = db.transaction([STORES.USUARIOS], 'readonly');
  const usuarios = await reqToPromise<Usuario[]>(tx.objectStore(STORES.USUARIOS).getAll());
  for (const u of usuarios) {
    if (!u.activo) continue;
    const hashed = await hashPin(pin, u.pin_salt);
    if (hashed === u.pin_hash) {
      return { id: u.id, nombre: u.nombre, rol: u.rol };
    }
  }
  return null;
}

export interface PagoEntrada {
  forma_pago: FormaPago;
  moneda: Moneda;
  importe_recibido_centavos: number;
}

export async function registrarVentaRapida(params: {
  lineas: LineaCarrito[];
  pagosInput: PagoEntrada[];
  monedaVuelto: Moneda;
  usuario: UsuarioSesion;
}): Promise<Venta> {
  const { lineas, pagosInput, monedaVuelto, usuario } = params;
  if (lineas.length === 0) {
    throw new Error('Agrega al menos un producto para cobrar.');
  }
  if (pagosInput.length === 0) {
    throw new Error('Debes indicar al menos una forma de pago.');
  }

  const db = await abrirDB();
  const tx = db.transaction(
    [
      STORES.CONFIGURACION,
      STORES.PRODUCTOS,
      STORES.VENTAS,
      STORES.VENTA_ITEMS,
      STORES.MOVIMIENTOS_INVENTARIO,
    ],
    'readwrite'
  );

  const configStore = tx.objectStore(STORES.CONFIGURACION);
  const prodStore = tx.objectStore(STORES.PRODUCTOS);
  const ventaStore = tx.objectStore(STORES.VENTAS);
  const itemStore = tx.objectStore(STORES.VENTA_ITEMS);
  const movStore = tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO);

  const [config, todosMovs] = await Promise.all([
    reqToPromise<Configuracion | undefined>(configStore.get('global')),
    reqToPromise<MovimientoInventario[]>(movStore.getAll()),
  ]);
  if (!config) throw new Error('Configuración no encontrada.');

  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  const tasasSnapshot: TasasSnapshot = { ...config.tasas_actuales };
  const stockMapa = calcularStockPorProducto(todosMovs);
  const lotesMapa = calcularLotesPorProducto(todosMovs, config.dias_alerta_vencimiento, fecha);

  const ventaId = generarId();
  const folio = config.siguiente_folio_venta;

  let totalCupCentavos = 0;
  let costoTotalCupCentavos = 0;

  const itemsAGuardar: VentaItem[] = [];
  const movimientosAGuardar: MovimientoInventario[] = [];

  for (const linea of lineas) {
    const prod = await reqToPromise<Producto | undefined>(prodStore.get(linea.producto.id));
    if (!prod || !prod.activo) {
      throw new Error(`El producto "${linea.producto.nombre}" no está disponible.`);
    }
    const cant = Math.trunc(linea.cantidad_milesimas);
    if (cant <= 0) {
      throw new Error(`Cantidad inválida para "${prod.nombre}".`);
    }
    const stockActual = stockMapa.get(prod.id) ?? 0;
    if (!config.permitir_venta_sin_stock && stockActual < cant) {
      throw new Error(`Stock insuficiente para "${prod.nombre}".`);
    }

    const subtotalCup = calcularSubtotalCupCentavos(
      cant,
      prod.precio_venta_centavos,
      prod.moneda_precio,
      tasasSnapshot
    );
    const costoUnitCup = convertirACupCentavos(
      prod.costo_reposicion_centavos,
      prod.moneda_costo,
      tasasSnapshot
    );
    const costoLineaCup = calcularCostoCupCentavos(
      cant,
      prod.costo_reposicion_centavos,
      prod.moneda_costo,
      tasasSnapshot
    );

    totalCupCentavos += subtotalCup;
    costoTotalCupCentavos += costoLineaCup;

    itemsAGuardar.push({
      id: generarId(),
      venta_id: ventaId,
      producto_id: prod.id,
      producto_nombre_snapshot: prod.nombre,
      unidad_snapshot: prod.unidad,
      cantidad_milesimas: cant,
      moneda_precio_snapshot: prod.moneda_precio,
      precio_unitario_centavos: prod.precio_venta_centavos,
      costo_unitario_cup_centavos: costoUnitCup,
      subtotal_cup_centavos: subtotalCup,
    });

    // Asignar salida por FEFO (lotes próximos a vencer primero) para mantener saldo exacto por lote
    let restante = cant;
    const lotesProd = lotesMapa.get(prod.id) ?? [];
    for (const lote of lotesProd) {
      if (restante <= 0) break;
      if (lote.cantidad_milesimas <= 0) continue;
      const tomar = Math.min(restante, lote.cantidad_milesimas);
      const parteCup = Math.trunc((subtotalCup * tomar + Math.trunc(cant / 2)) / cant);
      movimientosAGuardar.push({
        id: generarId(),
        tipo: 'VENTA',
        signo: -1,
        producto_id: prod.id,
        producto_nombre_snapshot: prod.nombre,
        cantidad_milesimas: tomar,
        lote: lote.lote,
        fecha_vencimiento: lote.fecha_vencimiento,
        moneda: prod.moneda_precio,
        importe_centavos: convertirDesdeCupCentavos(parteCup, prod.moneda_precio, tasasSnapshot),
        tasa_usada_cup_centavos: tasasSnapshot[prod.moneda_precio],
        importe_cup_centavos: parteCup,
        venta_id: ventaId,
        conteo_id: null,
        nota: `Venta #${folio}`,
        fecha,
        hora,
        creado_en: iso,
        usuario_id: usuario.id,
        usuario_nombre: usuario.nombre,
        estado: 'ACTIVO',
        anulacion: null,
      });
      restante -= tomar;
    }

    if (restante > 0) {
      const parteCup = Math.trunc((subtotalCup * restante + Math.trunc(cant / 2)) / cant);
      movimientosAGuardar.push({
        id: generarId(),
        tipo: 'VENTA',
        signo: -1,
        producto_id: prod.id,
        producto_nombre_snapshot: prod.nombre,
        cantidad_milesimas: restante,
        lote: 'GENERAL',
        fecha_vencimiento: null,
        moneda: prod.moneda_precio,
        importe_centavos: convertirDesdeCupCentavos(parteCup, prod.moneda_precio, tasasSnapshot),
        tasa_usada_cup_centavos: tasasSnapshot[prod.moneda_precio],
        importe_cup_centavos: parteCup,
        venta_id: ventaId,
        conteo_id: null,
        nota: `Venta #${folio}`,
        fecha,
        hora,
        creado_en: iso,
        usuario_id: usuario.id,
        usuario_nombre: usuario.nombre,
        estado: 'ACTIVO',
        anulacion: null,
      });
    }
  }

  // Procesar pagos (simple o mixto)
  const pagos: PagoVenta[] = [];
  let totalPagadoCup = 0;

  for (const p of pagosInput) {
    const recibido = Math.trunc(p.importe_recibido_centavos);
    if (recibido <= 0) continue;
    const tasa = tasasSnapshot[p.moneda];
    const eqCup = convertirACupCentavos(recibido, p.moneda, tasasSnapshot);
    totalPagadoCup += eqCup;
    pagos.push({
      id: generarId(),
      forma_pago: p.forma_pago,
      moneda: p.moneda,
      importe_recibido_centavos: recibido,
      tasa_usada_cup_centavos: tasa,
      equivalente_cup_centavos: eqCup,
    });
  }

  if (pagos.length === 0) {
    throw new Error('El importe recibido debe ser mayor que cero.');
  }

  // Tolerancia de 1 centavo por redondeo inverso entre monedas extranjeras y CUP
  if (totalPagadoCup + 2 < totalCupCentavos) {
    throw new Error('El monto pagado es menor que el total de la venta.');
  }

  const excedenteCup = Math.max(0, totalPagadoCup - totalCupCentavos);
  let vuelto: Venta['vuelto'] = null;
  if (excedenteCup > 2) {
    const vueltoCentavos = convertirDesdeCupCentavos(excedenteCup, monedaVuelto, tasasSnapshot);
    if (vueltoCentavos > 0) {
      vuelto = {
        moneda: monedaVuelto,
        forma_pago: 'EFECTIVO',
        importe_centavos: vueltoCentavos,
        tasa_usada_cup_centavos: tasasSnapshot[monedaVuelto],
        equivalente_cup_centavos: excedenteCup,
      };
    }
  }

  const venta: Venta = {
    id: ventaId,
    folio,
    fecha,
    hora,
    creado_en: iso,
    usuario_id: usuario.id,
    usuario_nombre: usuario.nombre,
    moneda_principal_cobro: pagos[0].moneda,
    es_pago_mixto: pagos.length > 1,
    pagos,
    vuelto,
    tasas_snapshot: tasasSnapshot,
    total_cup_centavos: totalCupCentavos,
    costo_total_cup_centavos: costoTotalCupCentavos,
    estado: 'COMPLETADA',
    anulacion: null,
  };

  configStore.put({
    ...config,
    siguiente_folio_venta: folio + 1,
    actualizado_en: iso,
  });
  ventaStore.put(venta);
  for (const item of itemsAGuardar) itemStore.put(item);
  for (const mov of movimientosAGuardar) movStore.put(mov);

  await txDone(tx);
  await notificarCambioSync({
    tipo: 'venta',
    ids: [venta.id],
    usuario,
  });
  return venta;
}

export async function anularVenta(params: {
  ventaId: string;
  motivo: string;
  usuario: UsuarioSesion;
}): Promise<void> {
  const { ventaId, motivo, usuario } = params;
  if (usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede anular ventas.');
  }
  const motivoLimpio = motivo.trim();
  if (!motivoLimpio) {
    throw new Error('Debes indicar el motivo de la anulación.');
  }

  const db = await abrirDB();
  const tx = db.transaction([STORES.VENTAS, STORES.MOVIMIENTOS_INVENTARIO], 'readwrite');
  const ventaStore = tx.objectStore(STORES.VENTAS);
  const movStore = tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO);

  const venta = await reqToPromise<Venta | undefined>(ventaStore.get(ventaId));
  if (!venta) throw new Error('Venta no encontrada.');
  if (venta.estado === 'ANULADA') throw new Error('Esta venta ya fue anulada.');

  const movsVenta = await reqToPromise<MovimientoInventario[]>(
    movStore.index('venta_id').getAll(ventaId)
  );
  const { fecha, hora, iso } = obtenerFechaHoraLocal();

  ventaStore.put({
    ...venta,
    estado: 'ANULADA',
    anulacion: {
      motivo: motivoLimpio,
      usuario_id: usuario.id,
      usuario_nombre: usuario.nombre,
      fecha,
      hora,
      anulado_en: iso,
    },
  });

  for (const mov of movsVenta) {
    if (mov.estado !== 'ACTIVO' || mov.tipo !== 'VENTA') continue;
    movStore.put({
      id: generarId(),
      tipo: 'REINGRESO_ANULACION',
      signo: 1,
      producto_id: mov.producto_id,
      producto_nombre_snapshot: mov.producto_nombre_snapshot,
      cantidad_milesimas: mov.cantidad_milesimas,
      lote: mov.lote,
      fecha_vencimiento: mov.fecha_vencimiento,
      moneda: mov.moneda,
      importe_centavos: mov.importe_centavos,
      tasa_usada_cup_centavos: mov.tasa_usada_cup_centavos,
      importe_cup_centavos: mov.importe_cup_centavos,
      venta_id: venta.id,
      conteo_id: null,
      nota: `Anulación venta #${venta.folio}: ${motivoLimpio}`,
      fecha,
      hora,
      creado_en: iso,
      usuario_id: usuario.id,
      usuario_nombre: usuario.nombre,
      estado: 'ACTIVO',
      anulacion: null,
    } satisfies MovimientoInventario);
  }

  await txDone(tx);
  await notificarCambioSync({
    tipo: 'anular',
    ids: [ventaId],
    motivo: motivoLimpio,
    usuario,
  });
}

export async function guardarProducto(params: {
  id?: string;
  nombre: string;
  atajo: string | null;
  categoria: string;
  unidad: Producto['unidad'];
  unidades_por_caja: number;
  permite_fraccion: boolean;
  moneda_costo: Moneda;
  costo_reposicion_centavos: number;
  gastos_por_unidad_cup_centavos?: number;
  moneda_precio: Moneda;
  precio_venta_centavos: number;
  stock_minimo_milesimas: number;
  entrada_inicial?: {
    cantidad_milesimas: number;
    lote: string | null;
    fecha_vencimiento: string | null;
  };
  usuario: UsuarioSesion;
}): Promise<Producto> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede crear o editar productos.');
  }

  const db = await abrirDB();
  const tx = db.transaction(
    [STORES.PRODUCTOS, STORES.CONFIGURACION, STORES.MOVIMIENTOS_INVENTARIO],
    'readwrite'
  );
  const prodStore = tx.objectStore(STORES.PRODUCTOS);
  const config = await reqToPromise<Configuracion | undefined>(
    tx.objectStore(STORES.CONFIGURACION).get('global')
  );
  if (!config) throw new Error('Configuración no encontrada.');

  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  const existente = params.id
    ? await reqToPromise<Producto | undefined>(prodStore.get(params.id))
    : undefined;

  const unidadesPorCaja = Math.max(1, Math.trunc(params.unidades_por_caja || 1));
  const nuevoCosto = Math.trunc(params.costo_reposicion_centavos);
  const nuevosGastos =
    params.gastos_por_unidad_cup_centavos !== undefined
      ? Math.max(0, Math.trunc(params.gastos_por_unidad_cup_centavos))
      : (existente?.gastos_por_unidad_cup_centavos ?? 0);

  const cambioBaseCosto = existente
    ? existente.costo_reposicion_centavos !== nuevoCosto ||
      existente.moneda_costo !== params.moneda_costo ||
      (existente.gastos_por_unidad_cup_centavos ?? 0) !== nuevosGastos
    : false;

  const producto: Producto = existente
    ? {
        ...existente,
        nombre: params.nombre.trim(),
        atajo: params.atajo ? params.atajo.trim().toUpperCase() : null,
        categoria: params.categoria.trim() || 'General',
        unidad: params.unidad,
        unidades_por_caja: unidadesPorCaja,
        permite_fraccion: params.permite_fraccion,
        moneda_costo: params.moneda_costo,
        costo_reposicion_centavos: nuevoCosto,
        gastos_por_unidad_cup_centavos: nuevosGastos,
        moneda_precio: params.moneda_precio,
        precio_venta_centavos: Math.trunc(params.precio_venta_centavos),
        stock_minimo_milesimas: Math.trunc(params.stock_minimo_milesimas),
        precio_pendiente_aprobacion: cambioBaseCosto ? true : existente.precio_pendiente_aprobacion,
        actualizado_en: iso,
      }
    : {
        id: generarId(),
        nombre: params.nombre.trim(),
        atajo: params.atajo ? params.atajo.trim().toUpperCase() : null,
        categoria: params.categoria.trim() || 'General',
        unidad: params.unidad,
        unidades_por_caja: unidadesPorCaja,
        permite_fraccion: params.permite_fraccion,
        moneda_costo: params.moneda_costo,
        costo_reposicion_centavos: nuevoCosto,
        gastos_por_unidad_cup_centavos: nuevosGastos,
        moneda_precio: params.moneda_precio,
        precio_venta_centavos: Math.trunc(params.precio_venta_centavos),
        stock_minimo_milesimas: Math.trunc(params.stock_minimo_milesimas),
        activo: true,
        creado_en: iso,
        actualizado_en: iso,
      };

  prodStore.put(producto);

  if (!existente && params.entrada_inicial && params.entrada_inicial.cantidad_milesimas > 0) {
    const cant = Math.trunc(params.entrada_inicial.cantidad_milesimas);
    const tasa = config.tasas_actuales[params.moneda_costo];
    const importeTotal = Math.trunc(
      (cant * Math.trunc(params.costo_reposicion_centavos) + 500) / 1000
    );
    const importeCup = convertirACupCentavos(
      importeTotal,
      params.moneda_costo,
      config.tasas_actuales
    );
    tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO).put({
      id: generarId(),
      tipo: 'ENTRADA',
      signo: 1,
      producto_id: producto.id,
      producto_nombre_snapshot: producto.nombre,
      cantidad_milesimas: cant,
      lote: params.entrada_inicial.lote?.trim() || `L-${fecha.replace(/-/g, '')}`,
      fecha_vencimiento: params.entrada_inicial.fecha_vencimiento || null,
      moneda: params.moneda_costo,
      importe_centavos: importeTotal,
      tasa_usada_cup_centavos: tasa,
      importe_cup_centavos: importeCup,
      venta_id: null,
      conteo_id: null,
      nota: 'Entrada inicial',
      fecha,
      hora,
      creado_en: iso,
      usuario_id: params.usuario.id,
      usuario_nombre: params.usuario.nombre,
      estado: 'ACTIVO',
      anulacion: null,
    } satisfies MovimientoInventario);
  }

  await txDone(tx);

  if (existente) {
    const entradas: EntradaCambioHistorial[] = [];
    const rol = rolDesdeUsuario(params.usuario);
    if (
      existente.precio_venta_centavos !== producto.precio_venta_centavos ||
      existente.moneda_precio !== producto.moneda_precio
    ) {
      entradas.push({
        fecha_hora_iso: iso,
        tipo: 'precio',
        objeto: producto.nombre,
        producto_id: producto.id,
        producto_nombre: producto.nombre,
        valor_anterior: existente.precio_venta_centavos,
        valor_nuevo: producto.precio_venta_centavos,
        moneda_anterior: existente.moneda_precio,
        moneda_nueva: producto.moneda_precio,
        escala: 'centavos',
        origen: 'Manual',
        rol,
      });
    }
    if (
      existente.costo_reposicion_centavos !== producto.costo_reposicion_centavos ||
      existente.moneda_costo !== producto.moneda_costo
    ) {
      entradas.push({
        fecha_hora_iso: iso,
        tipo: 'costo',
        objeto: producto.nombre,
        producto_id: producto.id,
        producto_nombre: producto.nombre,
        valor_anterior: existente.costo_reposicion_centavos,
        valor_nuevo: producto.costo_reposicion_centavos,
        moneda_anterior: existente.moneda_costo,
        moneda_nueva: producto.moneda_costo,
        escala: 'centavos',
        origen: 'Manual',
        rol,
      });
    }
    if (entradas.length > 0) {
      await registrarCambiosHistorial(entradas);
    }
  }

  await notificarCambioSync({
    tipo: 'producto',
    ids: [producto.id],
    usuario: params.usuario,
  });

  return producto;
}

export async function alternarEstadoProducto(params: {
  productoId: string;
  activo: boolean;
  usuario: UsuarioSesion;
}): Promise<void> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede desactivar o reactivar productos.');
  }
  const db = await abrirDB();
  const tx = db.transaction([STORES.PRODUCTOS], 'readwrite');
  const prodStore = tx.objectStore(STORES.PRODUCTOS);
  const prod = await reqToPromise<Producto | undefined>(prodStore.get(params.productoId));
  if (!prod) throw new Error('Producto no encontrado.');
  const { iso } = obtenerFechaHoraLocal();
  prodStore.put({ ...prod, activo: params.activo, actualizado_en: iso });
  await txDone(tx);
  await notificarCambioSync({
    tipo: 'producto',
    ids: [params.productoId],
    usuario: params.usuario,
  });
}

export async function registrarMovimientoInventario(params: {
  productoId: string;
  tipo: Extract<TipoMovimientoInventario, 'ENTRADA' | 'MERMA' | 'CONSUMO_PROPIO'>;
  cantidadMilesimas: number;
  lote: string | null;
  fechaVencimiento: string | null;
  moneda: Moneda;
  importeCentavos: number;
  nota: string;
  usuario: UsuarioSesion;
}): Promise<void> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede registrar movimientos de inventario.');
  }
  const cant = Math.trunc(params.cantidadMilesimas);
  if (cant <= 0) throw new Error('La cantidad debe ser mayor que cero.');

  const db = await abrirDB();
  const tx = db.transaction(
    [STORES.PRODUCTOS, STORES.CONFIGURACION, STORES.MOVIMIENTOS_INVENTARIO],
    'readwrite'
  );
  const prod = await reqToPromise<Producto | undefined>(
    tx.objectStore(STORES.PRODUCTOS).get(params.productoId)
  );
  if (!prod) throw new Error('Producto no encontrado.');
  const config = await reqToPromise<Configuracion | undefined>(
    tx.objectStore(STORES.CONFIGURACION).get('global')
  );
  if (!config) throw new Error('Configuración no encontrada.');

  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  const signo: 1 | -1 = params.tipo === 'ENTRADA' ? 1 : -1;
  const tasa = config.tasas_actuales[params.moneda];
  const importe = Math.trunc(params.importeCentavos);
  const importeCup = convertirACupCentavos(importe, params.moneda, config.tasas_actuales);

  const movId = generarId();

  tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO).put({
    id: movId,
    tipo: params.tipo,
    signo,
    producto_id: prod.id,
    producto_nombre_snapshot: prod.nombre,
    cantidad_milesimas: cant,
    lote:
      params.lote?.trim() ||
      (params.tipo === 'ENTRADA' ? `L-${fecha.replace(/-/g, '')}` : 'GENERAL'),
    fecha_vencimiento: params.fechaVencimiento || null,
    moneda: params.moneda,
    importe_centavos: importe,
    tasa_usada_cup_centavos: tasa,
    importe_cup_centavos: importeCup,
    venta_id: null,
    conteo_id: null,
    nota: params.nota.trim() || params.tipo,
    fecha,
    hora,
    creado_en: iso,
    usuario_id: params.usuario.id,
    usuario_nombre: params.usuario.nombre,
    estado: 'ACTIVO',
    anulacion: null,
  } satisfies MovimientoInventario);

  await txDone(tx);
  await notificarCambioSync({
    tipo: 'mov',
    ids: [movId],
    usuario: params.usuario,
  });
}

export async function anularMovimientoInventario(params: {
  movimientoId: string;
  motivo: string;
  usuario: UsuarioSesion;
}): Promise<void> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede anular movimientos.');
  }
  const motivoLimpio = params.motivo.trim();
  if (!motivoLimpio) throw new Error('Indica el motivo de la anulación.');

  const db = await abrirDB();
  const tx = db.transaction([STORES.MOVIMIENTOS_INVENTARIO], 'readwrite');
  const movStore = tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO);
  const mov = await reqToPromise<MovimientoInventario | undefined>(
    movStore.get(params.movimientoId)
  );
  if (!mov) throw new Error('Movimiento no encontrado.');
  if (mov.estado === 'ANULADO') throw new Error('Este movimiento ya fue anulado.');
  if (mov.venta_id) throw new Error('Las salidas por venta se anulan desde la venta.');

  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  movStore.put({
    ...mov,
    estado: 'ANULADO',
    anulacion: {
      motivo: motivoLimpio,
      usuario_id: params.usuario.id,
      usuario_nombre: params.usuario.nombre,
      fecha,
      hora,
      anulado_en: iso,
    },
  });

  await txDone(tx);
  if (mov.tipo !== 'VENTA' && mov.tipo !== 'REINGRESO_ANULACION') {
    await notificarCambioSync({
      tipo: 'anular_mov',
      ids: [mov.id],
      motivo: motivoLimpio,
      usuario: params.usuario,
    });
  }
}

export async function registrarConteoFisico(params: {
  productoId: string;
  contadoMilesimas: number;
  nota: string;
  usuario: UsuarioSesion;
}): Promise<ConteoFisico> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede registrar conteos físicos.');
  }
  const contado = Math.trunc(params.contadoMilesimas);
  if (contado < 0) throw new Error('Lo contado no puede ser negativo.');

  const db = await abrirDB();
  const tx = db.transaction(
    [
      STORES.PRODUCTOS,
      STORES.CONFIGURACION,
      STORES.MOVIMIENTOS_INVENTARIO,
      STORES.CONTEOS_FISICOS,
    ],
    'readwrite'
  );

  const [prod, config, todosMovs] = await Promise.all([
    reqToPromise<Producto | undefined>(tx.objectStore(STORES.PRODUCTOS).get(params.productoId)),
    reqToPromise<Configuracion | undefined>(tx.objectStore(STORES.CONFIGURACION).get('global')),
    reqToPromise<MovimientoInventario[]>(
      tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO).getAll()
    ),
  ]);

  if (!prod) throw new Error('Producto no encontrado.');
  if (!config) throw new Error('Configuración no encontrada.');

  const stockMapa = calcularStockPorProducto(todosMovs);
  const esperado = stockMapa.get(prod.id) ?? 0;
  const diferencia = contado - esperado;
  const { costoUnitarioCupCentavos, diferenciaCupCentavos } =
    calcularDiferenciaCostoCupCentavos(diferencia, prod, config.tasas_actuales);

  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  const conteoId = generarId();
  let movimientoAjusteId: string | null = null;

  if (diferencia !== 0) {
    movimientoAjusteId = generarId();
    const signo: 1 | -1 = diferencia > 0 ? 1 : -1;
    const absDif = Math.abs(diferencia);
    const absCup = Math.abs(diferenciaCupCentavos);

    tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO).put({
      id: movimientoAjusteId,
      tipo: 'AJUSTE_CONTEO',
      signo,
      producto_id: prod.id,
      producto_nombre_snapshot: prod.nombre,
      cantidad_milesimas: absDif,
      lote: 'GENERAL',
      fecha_vencimiento: null,
      moneda: 'CUP',
      importe_centavos: absCup,
      tasa_usada_cup_centavos: 100,
      importe_cup_centavos: absCup,
      venta_id: null,
      conteo_id: conteoId,
      nota:
        params.nota.trim() ||
        `Ajuste por conteo (${signo > 0 ? 'sobrante' : 'faltante'})`,
      fecha,
      hora,
      creado_en: iso,
      usuario_id: params.usuario.id,
      usuario_nombre: params.usuario.nombre,
      estado: 'ACTIVO',
      anulacion: null,
    } satisfies MovimientoInventario);
  }

  const conteo: ConteoFisico = {
    id: conteoId,
    producto_id: prod.id,
    producto_nombre_snapshot: prod.nombre,
    unidad_snapshot: prod.unidad,
    esperado_milesimas: esperado,
    contado_milesimas: contado,
    diferencia_milesimas: diferencia,
    costo_unitario_cup_centavos: costoUnitarioCupCentavos,
    diferencia_cup_centavos: diferenciaCupCentavos,
    movimiento_ajuste_id: movimientoAjusteId,
    nota: params.nota.trim() || 'Conteo físico',
    fecha,
    hora,
    creado_en: iso,
    usuario_id: params.usuario.id,
    usuario_nombre: params.usuario.nombre,
  };

  tx.objectStore(STORES.CONTEOS_FISICOS).put(conteo);
  await txDone(tx);
  if (movimientoAjusteId) {
    await notificarCambioSync({
      tipo: 'mov',
      ids: [movimientoAjusteId],
      usuario: params.usuario,
    });
  }
  return conteo;
}

export async function registrarMovimientoCaja(params: {
  tipo: TipoMovimientoCaja;
  tipoExtraccion?: TipoExtraccionCaja | null;
  moneda: Moneda;
  formaPago?: FormaPago;
  importeCentavos: number;
  motivo: string;
  usuario: UsuarioSesion;
}): Promise<void> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede operar la caja / fondo.');
  }
  if (params.tipo === 'CIERRE') {
    throw new Error('Usa la opción de cierre de caja para registrar un cierre.');
  }
  const importe = Math.trunc(params.importeCentavos);
  if (importe <= 0) throw new Error('El importe debe ser mayor que cero.');
  const motivoLimpio = params.motivo.trim();
  if (!motivoLimpio) throw new Error('Debes indicar el motivo.');
  if (params.tipo === 'EXTRACCION' && !params.tipoExtraccion) {
    throw new Error('Selecciona el tipo de extracción.');
  }

  const formaPago: FormaPago = params.formaPago ?? 'EFECTIVO';
  const tipoExtraccion: TipoExtraccionCaja | null =
    params.tipo === 'EXTRACCION'
      ? (params.tipoExtraccion ?? null)
      : params.tipo === 'RETIRO_DUENO'
        ? 'RETIRO_DUENO'
        : params.tipo === 'EGRESO'
          ? 'GASTO_NEGOCIO'
          : null;

  const db = await abrirDB();
  const tx = db.transaction([STORES.CONFIGURACION, STORES.MOVIMIENTOS_CAJA], 'readwrite');
  const config = await reqToPromise<Configuracion | undefined>(
    tx.objectStore(STORES.CONFIGURACION).get('global')
  );
  if (!config) throw new Error('Configuración no encontrada.');

  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  const tasa = config.tasas_actuales[params.moneda];
  const importeCup = convertirACupCentavos(importe, params.moneda, config.tasas_actuales);

  tx.objectStore(STORES.MOVIMIENTOS_CAJA).put({
    id: generarId(),
    tipo: params.tipo,
    tipo_extraccion: tipoExtraccion,
    moneda: params.moneda,
    forma_pago: formaPago,
    importe_centavos: importe,
    tasa_usada_cup_centavos: tasa,
    importe_cup_centavos: importeCup,
    motivo: motivoLimpio,
    fecha,
    hora,
    creado_en: iso,
    usuario_id: params.usuario.id,
    usuario_nombre: params.usuario.nombre,
    estado: 'ACTIVO',
    anulacion: null,
  } satisfies MovimientoCaja);

  await txDone(tx);
}

export async function anularMovimientoCaja(params: {
  movimientoId: string;
  motivo: string;
  usuario: UsuarioSesion;
}): Promise<void> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede anular movimientos de caja.');
  }
  const motivoLimpio = params.motivo.trim();
  if (!motivoLimpio) throw new Error('Indica el motivo de la anulación.');

  const db = await abrirDB();
  const tx = db.transaction([STORES.MOVIMIENTOS_CAJA], 'readwrite');
  const store = tx.objectStore(STORES.MOVIMIENTOS_CAJA);
  const mov = await reqToPromise<MovimientoCaja | undefined>(store.get(params.movimientoId));
  if (!mov) throw new Error('Movimiento no encontrado.');
  if (mov.tipo === 'CIERRE') {
    throw new Error('Un cierre no se anula. Haz un cierre nuevo.');
  }
  if (mov.estado === 'ANULADO') throw new Error('Ya está anulado.');

  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  store.put({
    ...mov,
    estado: 'ANULADO',
    anulacion: {
      motivo: motivoLimpio,
      usuario_id: params.usuario.id,
      usuario_nombre: params.usuario.nombre,
      fecha,
      hora,
      anulado_en: iso,
    },
  });

  await txDone(tx);
}

export async function registrarCierreCaja(params: {
  fechaCierre: string;
  contadosPorCubeta: Record<string, number>;
  nota: string;
  usuario: UsuarioSesion;
}): Promise<CierreCaja>;
export async function registrarCierreCaja(params: {
  moneda: Moneda;
  contadoCentavos: number;
  usuario: UsuarioSesion;
}): Promise<{ esperado: number; contado: number; diferencia: number }>;
export async function registrarCierreCaja(
  params:
    | {
        fechaCierre: string;
        contadosPorCubeta: Record<string, number>;
        nota: string;
        usuario: UsuarioSesion;
      }
    | {
        moneda: Moneda;
        contadoCentavos: number;
        usuario: UsuarioSesion;
      }
): Promise<CierreCaja | { esperado: number; contado: number; diferencia: number }> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede registrar el cierre de caja.');
  }

  if ('moneda' in params) {
    const contado = Math.trunc(params.contadoCentavos);
    if (!Number.isFinite(contado) || contado < 0) {
      throw new Error('El total contado no puede ser negativo.');
    }

    const db = await abrirDB();
    const tx = db.transaction(
      [STORES.CONFIGURACION, STORES.VENTAS, STORES.MOVIMIENTOS_CAJA],
      'readwrite'
    );

    const [config, ventas, movimientosCaja] = await Promise.all([
      reqToPromise<Configuracion | undefined>(tx.objectStore(STORES.CONFIGURACION).get('global')),
      reqToPromise<Venta[]>(tx.objectStore(STORES.VENTAS).getAll()),
      reqToPromise<MovimientoCaja[]>(tx.objectStore(STORES.MOVIMIENTOS_CAJA).getAll()),
    ]);
    if (!config) throw new Error('Configuración no encontrada.');

    const saldo = calcularSaldoCaja(params.moneda, ventas, movimientosCaja);
    const esperado = saldo.esperado;
    const diferencia = contado - esperado;

    const estadoTexto =
      diferencia === 0
        ? `Cuadra ${formatearCentavos(0)}`
        : diferencia < 0
          ? `FALTANTE ${formatearCentavos(Math.abs(diferencia))}`
          : `SOBRANTE ${formatearCentavos(diferencia)}`;

    const motivo = `Cierre · esperado ${formatearCentavos(esperado)} · contado ${formatearCentavos(contado)} · ${estadoTexto}`;
    const { fecha, hora, iso } = obtenerFechaHoraLocal();
    const tasa = config.tasas_actuales[params.moneda];
    const importeCup = convertirACupCentavos(contado, params.moneda, config.tasas_actuales);

    tx.objectStore(STORES.MOVIMIENTOS_CAJA).put({
      id: generarId(),
      tipo: 'CIERRE',
      tipo_extraccion: null,
      moneda: params.moneda,
      forma_pago: 'EFECTIVO',
      importe_centavos: contado,
      tasa_usada_cup_centavos: tasa,
      importe_cup_centavos: importeCup,
      motivo,
      fecha,
      hora,
      creado_en: iso,
      usuario_id: params.usuario.id,
      usuario_nombre: params.usuario.nombre,
      estado: 'ACTIVO',
      anulacion: null,
    } satisfies MovimientoCaja);

    await txDone(tx);
    return { esperado, contado, diferencia };
  }

  const db = await abrirDB();
  const tx = db.transaction(
    [STORES.VENTAS, STORES.MOVIMIENTOS_CAJA, STORES.CIERRES_CAJA],
    'readwrite'
  );

  const [ventas, movimientosCaja] = await Promise.all([
    reqToPromise<Venta[]>(tx.objectStore(STORES.VENTAS).getAll()),
    reqToPromise<MovimientoCaja[]>(tx.objectStore(STORES.MOVIMIENTOS_CAJA).getAll()),
  ]);

  const cubetasBase = calcularCubetasCajaParaFecha({
    fecha: params.fechaCierre,
    ventas,
    movimientosCaja,
  });

  const cubetas: DetalleCubetaCierre[] = cubetasBase.map((c) => {
    const key = `${c.moneda}::${c.forma_pago}`;
    const contado =
      key in params.contadosPorCubeta
        ? Math.trunc(params.contadosPorCubeta[key])
        : c.esperado_centavos;
    return {
      ...c,
      contado_centavos: contado,
      diferencia_centavos: contado - c.esperado_centavos,
    };
  });

  const { hora, iso } = obtenerFechaHoraLocal();
  const cierre: CierreCaja = {
    id: generarId(),
    fecha_cierre: params.fechaCierre,
    hora_cierre: hora,
    creado_en: iso,
    usuario_id: params.usuario.id,
    usuario_nombre: params.usuario.nombre,
    cubetas,
    nota: params.nota.trim() || `Cierre ${params.fechaCierre}`,
  };

  tx.objectStore(STORES.CIERRES_CAJA).put(cierre);
  await txDone(tx);
  return cierre;
}

export async function actualizarConfiguracionYTasas(params: {
  nombre_mercado: string;
  permitir_venta_sin_stock: boolean;
  dias_alerta_vencimiento: number;
  tasas: TasasSnapshot;
  marcarTasaActualizada?: boolean;
  forzarManualTodas?: boolean;
  usuario: UsuarioSesion;
}): Promise<void> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede modificar tasas y ajustes.');
  }

  const db = await abrirDB();
  const tx = db.transaction([STORES.CONFIGURACION, STORES.HISTORIAL_TASAS], 'readwrite');
  const configStore = tx.objectStore(STORES.CONFIGURACION);
  const histStore = tx.objectStore(STORES.HISTORIAL_TASAS);
  const actual = await reqToPromise<Configuracion | undefined>(configStore.get('global'));
  if (!actual) throw new Error('Configuración no encontrada.');

  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  const monedasACheck: Array<'USD' | 'EUR' | 'MLC'> = ['USD', 'EUR', 'MLC'];
  const detalleNuevo: TasasDetallePorMoneda = { ...(actual.tasas_detalle ?? {}) };
  const entradasHistorial: EntradaCambioHistorial[] = [];
  const rol = rolDesdeUsuario(params.usuario);
  let huboCambioTasa = false;

  for (const m of monedasACheck) {
    const anterior = actual.tasas_actuales[m];
    const nueva = Math.trunc(params.tasas[m]);
    if (nueva <= 0) throw new Error(`La tasa para ${m} debe ser mayor que cero.`);
    if (anterior !== nueva) {
      huboCambioTasa = true;
      histStore.put({
        id: generarId(),
        moneda: m,
        tasa_anterior_cup_centavos: anterior,
        tasa_nueva_cup_centavos: nueva,
        fecha,
        hora,
        creado_en: iso,
        usuario_id: params.usuario.id,
        usuario_nombre: params.usuario.nombre,
      } satisfies HistorialTasa);
      entradasHistorial.push({
        fecha_hora_iso: iso,
        tipo: 'tasa',
        objeto: m,
        valor_anterior: anterior,
        valor_nuevo: nueva,
        moneda_anterior: 'CUP',
        moneda_nueva: 'CUP',
        escala: 'centavos',
        origen: 'Manual',
        rol,
      });
    }
    if (anterior !== nueva || params.forzarManualTodas || params.marcarTasaActualizada) {
      detalleNuevo[m] = {
        valor_centavos: nueva,
        fuente: 'Manual',
        actualizado_en: iso,
      };
    }
  }

  configStore.put({
    ...actual,
    nombre_mercado: params.nombre_mercado.trim() || actual.nombre_mercado,
    permitir_venta_sin_stock: params.permitir_venta_sin_stock,
    dias_alerta_vencimiento: Math.max(1, Math.trunc(params.dias_alerta_vencimiento || 15)),
    tasas_actuales: {
      CUP: 100,
      USD: Math.trunc(params.tasas.USD),
      EUR: Math.trunc(params.tasas.EUR),
      MLC: Math.trunc(params.tasas.MLC),
    },
    tasas_detalle: detalleNuevo,
    ultima_tasa_actualizada_en:
      huboCambioTasa || params.marcarTasaActualizada
        ? iso
        : (actual.ultima_tasa_actualizada_en ?? actual.actualizado_en),
    actualizado_en: iso,
  });

  await txDone(tx);
  if (entradasHistorial.length > 0) {
    await registrarCambiosHistorial(entradasHistorial);
  }
  await notificarCambioSync({
    tipo: 'config',
    ids: ['global'],
    usuario: params.usuario,
  });
}

export async function actualizarTasasAutomaticas(params: {
  tasas: TasasSnapshot;
  actualizadoEnIso: string;
  usuario?: UsuarioSesion | null;
}): Promise<void> {
  const db = await abrirDB();
  const tx = db.transaction([STORES.CONFIGURACION, STORES.HISTORIAL_TASAS], 'readwrite');
  const configStore = tx.objectStore(STORES.CONFIGURACION);
  const histStore = tx.objectStore(STORES.HISTORIAL_TASAS);
  const actual = await reqToPromise<Configuracion | undefined>(configStore.get('global'));
  if (!actual) throw new Error('Configuración no encontrada.');

  const ahoraIso = params.actualizadoEnIso || new Date().toISOString();
  const parsedDate = new Date(ahoraIso);
  const { fecha, hora } = obtenerFechaHoraLocal(
    Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate
  );

  const monedasACheck: Array<'USD' | 'EUR' | 'MLC'> = ['USD', 'EUR', 'MLC'];
  const detalleNuevo: TasasDetallePorMoneda = { ...(actual.tasas_detalle ?? {}) };
  const entradasHistorial: EntradaCambioHistorial[] = [];
  const rol = rolDesdeUsuario(params.usuario);

  for (const m of monedasACheck) {
    const anterior = actual.tasas_actuales[m];
    const nueva = Math.trunc(params.tasas[m]);
    if (!Number.isFinite(nueva) || nueva <= 0) {
      throw new Error(`La tasa automática para ${m} debe ser mayor que cero.`);
    }
    if (anterior !== nueva) {
      histStore.put({
        id: generarId(),
        moneda: m,
        tasa_anterior_cup_centavos: anterior,
        tasa_nueva_cup_centavos: nueva,
        fecha,
        hora,
        creado_en: ahoraIso,
        usuario_id: params.usuario?.id ?? 'sistema-eltoque',
        usuario_nombre: params.usuario?.nombre
          ? `${params.usuario.nombre} (elTOQUE)`
          : 'elTOQUE (automático)',
      } satisfies HistorialTasa);
      entradasHistorial.push({
        fecha_hora_iso: ahoraIso,
        tipo: 'tasa',
        objeto: m,
        valor_anterior: anterior,
        valor_nuevo: nueva,
        moneda_anterior: 'CUP',
        moneda_nueva: 'CUP',
        escala: 'centavos',
        origen: 'Automático elTOQUE',
        rol,
      });
    }
    detalleNuevo[m] = {
      valor_centavos: nueva,
      fuente: 'elTOQUE',
      actualizado_en: ahoraIso,
    };
  }

  configStore.put({
    ...actual,
    tasas_actuales: {
      CUP: 100,
      USD: Math.trunc(params.tasas.USD),
      EUR: Math.trunc(params.tasas.EUR),
      MLC: Math.trunc(params.tasas.MLC),
    },
    tasas_detalle: detalleNuevo,
    ultima_tasa_actualizada_en: ahoraIso,
    actualizado_en: ahoraIso,
  });

  await txDone(tx);
  if (entradasHistorial.length > 0) {
    await registrarCambiosHistorial(entradasHistorial);
  }
  await notificarCambioSync({
    tipo: 'config',
    ids: ['global'],
    usuario: params.usuario,
  });
}

export async function actualizarConfiguracionPreciosSugeridos(params: {
  impuesto_ventas_bp: number;
  margen_deseado_bp: number;
  umbral_aviso_tasa_bp: number;
  redondeo_precio_cup: 1 | 5 | 10 | 50;
  usuario: UsuarioSesion;
}): Promise<void> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede configurar precios sugeridos.');
  }
  const imp = Math.trunc(params.impuesto_ventas_bp);
  const mar = Math.trunc(params.margen_deseado_bp);
  const umb = Math.trunc(params.umbral_aviso_tasa_bp);
  if (imp < 0 || mar < 0 || umb < 0) {
    throw new Error('Los porcentajes no pueden ser negativos.');
  }
  if (imp + mar >= 10000) {
    throw new Error('Impuestos + margen deben ser menores que 100%.');
  }
  if (
    params.redondeo_precio_cup !== 1 &&
    params.redondeo_precio_cup !== 5 &&
    params.redondeo_precio_cup !== 10 &&
    params.redondeo_precio_cup !== 50
  ) {
    throw new Error('El redondeo debe ser 1, 5, 10 o 50 CUP.');
  }

  const db = await abrirDB();
  const tx = db.transaction([STORES.CONFIGURACION], 'readwrite');
  const configStore = tx.objectStore(STORES.CONFIGURACION);
  const actual = await reqToPromise<Configuracion | undefined>(configStore.get('global'));
  if (!actual) throw new Error('Configuración no encontrada.');

  const impAnterior = Math.max(
    0,
    Math.trunc(actual.impuesto_ventas_bp ?? PARAMETROS_PRECIOS_DEFECTO.impuesto_ventas_bp)
  );
  const marAnterior = Math.max(
    0,
    Math.trunc(actual.margen_deseado_bp ?? PARAMETROS_PRECIOS_DEFECTO.margen_deseado_bp)
  );
  const umbAnterior = Math.max(
    0,
    Math.trunc(actual.umbral_aviso_tasa_bp ?? PARAMETROS_PRECIOS_DEFECTO.umbral_aviso_tasa_bp)
  );

  const { iso } = obtenerFechaHoraLocal();
  configStore.put({
    ...actual,
    impuesto_ventas_bp: imp,
    margen_deseado_bp: mar,
    umbral_aviso_tasa_bp: umb,
    redondeo_precio_cup: params.redondeo_precio_cup,
    actualizado_en: iso,
  });
  await txDone(tx);

  const rol = rolDesdeUsuario(params.usuario);
  const entradasHistorial: EntradaCambioHistorial[] = [];
  if (imp !== impAnterior) {
    entradasHistorial.push({
      fecha_hora_iso: iso,
      tipo: 'ajuste',
      objeto: 'Impuestos %',
      valor_anterior: impAnterior,
      valor_nuevo: imp,
      escala: 'bp',
      origen: 'Manual',
      rol,
    });
  }
  if (mar !== marAnterior) {
    entradasHistorial.push({
      fecha_hora_iso: iso,
      tipo: 'ajuste',
      objeto: 'Margen %',
      valor_anterior: marAnterior,
      valor_nuevo: mar,
      escala: 'bp',
      origen: 'Manual',
      rol,
    });
  }
  if (umb !== umbAnterior) {
    entradasHistorial.push({
      fecha_hora_iso: iso,
      tipo: 'ajuste',
      objeto: 'Umbral %',
      valor_anterior: umbAnterior,
      valor_nuevo: umb,
      escala: 'bp',
      origen: 'Manual',
      rol,
    });
  }
  if (entradasHistorial.length > 0) {
    await registrarCambiosHistorial(entradasHistorial);
  }
  await notificarCambioSync({
    tipo: 'config',
    ids: ['global'],
    usuario: params.usuario,
  });
}

export async function aprobarPreciosProductos(params: {
  aprobaciones: Array<{
    productoId: string;
    precioAprobadoCentavos: number;
    tasaReferenciaCupCentavos: number;
    monedaCosto: Moneda;
  }>;
  usuario: UsuarioSesion;
}): Promise<number> {
  if (params.usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede aprobar precios.');
  }
  if (params.aprobaciones.length === 0) return 0;

  const db = await abrirDB();
  const tx = db.transaction([STORES.CONFIGURACION, STORES.PRODUCTOS], 'readwrite');
  const config = await reqToPromise<Configuracion | undefined>(
    tx.objectStore(STORES.CONFIGURACION).get('global')
  );
  if (!config) throw new Error('Configuración no encontrada.');

  const imp = Math.max(0, Math.trunc(config.impuesto_ventas_bp ?? 0));
  const mar = Math.max(0, Math.trunc(config.margen_deseado_bp ?? 2000));
  if (imp + mar >= 10000) {
    throw new Error('No se pueden aprobar precios mientras impuestos + margen sean 100% o más.');
  }

  const prodStore = tx.objectStore(STORES.PRODUCTOS);
  const { iso } = obtenerFechaHoraLocal();
  const entradasHistorial: EntradaCambioHistorial[] = [];
  const rol = rolDesdeUsuario(params.usuario);
  let aprobados = 0;

  for (const item of params.aprobaciones) {
    const prod = await reqToPromise<Producto | undefined>(prodStore.get(item.productoId));
    if (!prod) throw new Error('Producto no encontrado al aprobar.');
    if (prod.moneda_precio !== 'CUP') {
      throw new Error(`El producto "${prod.nombre}" no cobra en CUP (no aplica).`);
    }
    const tasaActual = Math.trunc(config.tasas_actuales[prod.moneda_costo] ?? 0);
    if (prod.moneda_costo !== 'CUP' && tasaActual <= 0) {
      throw new Error(`No hay tasa válida para ${prod.moneda_costo} en "${prod.nombre}".`);
    }
    const precioAprobado = Math.trunc(item.precioAprobadoCentavos);
    const tasaRef = Math.trunc(item.tasaReferenciaCupCentavos);
    if (precioAprobado <= 0 || tasaRef <= 0) {
      throw new Error(`Precio o tasa inválidos para "${prod.nombre}".`);
    }

    if (prod.precio_venta_centavos !== precioAprobado) {
      entradasHistorial.push({
        fecha_hora_iso: iso,
        tipo: 'precio',
        objeto: prod.nombre,
        producto_id: prod.id,
        producto_nombre: prod.nombre,
        valor_anterior: prod.precio_venta_centavos,
        valor_nuevo: precioAprobado,
        moneda_anterior: prod.moneda_precio,
        moneda_nueva: prod.moneda_precio,
        escala: 'centavos',
        origen: 'Aprobación de precio sugerido',
        rol,
      });
    }

    prodStore.put({
      ...prod,
      precio_venta_centavos: precioAprobado,
      tasa_referencia_cup_centavos: tasaRef,
      tasa_referencia_moneda: prod.moneda_costo,
      precio_pendiente_aprobacion: false,
      precio_aprobado_en: iso,
      precio_aprobado_por_id: params.usuario.id,
      precio_aprobado_por_nombre: params.usuario.nombre,
      actualizado_en: iso,
    });
    aprobados++;
  }

  await txDone(tx);
  if (entradasHistorial.length > 0) {
    await registrarCambiosHistorial(entradasHistorial);
  }
  await notificarCambioSync({
    tipo: 'producto',
    ids: params.aprobaciones.map((a) => a.productoId),
    usuario: params.usuario,
  });
  return aprobados;
}

export async function guardarUsuario(params: {
  nombre: string;
  rol: RolUsuario;
  pin: string;
  autor: UsuarioSesion;
}): Promise<void> {
  if (params.autor.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede gestionar usuarios.');
  }
  const pinLimpio = params.pin.trim();
  if (!/^\d{4,6}$/.test(pinLimpio)) {
    throw new Error('El PIN debe tener entre 4 y 6 dígitos.');
  }

  const db = await abrirDB();
  const txCheck = db.transaction([STORES.USUARIOS], 'readonly');
  const todos = await reqToPromise<Usuario[]>(txCheck.objectStore(STORES.USUARIOS).getAll());
  for (const u of todos) {
    if (!u.activo) continue;
    if ((await hashPin(pinLimpio, u.pin_salt)) === u.pin_hash) {
      throw new Error('Ese PIN ya pertenece a otro usuario activo.');
    }
  }

  const salt = generarSalt();
  const pin_hash = await hashPin(pinLimpio, salt);
  const { iso } = obtenerFechaHoraLocal();

  const tx = db.transaction([STORES.USUARIOS], 'readwrite');
  tx.objectStore(STORES.USUARIOS).put({
    id: generarId(),
    nombre: params.nombre.trim() || (params.rol === 'DUENO' ? 'Dueño' : 'Vendedor'),
    rol: params.rol,
    pin_hash,
    pin_salt: salt,
    activo: true,
    creado_en: iso,
  } satisfies Usuario);
  await txDone(tx);
}

export async function cambiarPinOEstadoUsuario(params: {
  usuarioId: string;
  nuevoPin?: string;
  activo?: boolean;
  autor: UsuarioSesion;
}): Promise<void> {
  if (params.autor.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede editar usuarios.');
  }
  const db = await abrirDB();
  const txRead = db.transaction([STORES.USUARIOS], 'readonly');
  const todos = await reqToPromise<Usuario[]>(txRead.objectStore(STORES.USUARIOS).getAll());
  const objetivo = todos.find((u) => u.id === params.usuarioId);
  if (!objetivo) throw new Error('Usuario no encontrado.');

  if (params.activo === false && objetivo.rol === 'DUENO') {
    const otrosDuenosActivos = todos.filter(
      (u) => u.id !== objetivo.id && u.rol === 'DUENO' && u.activo
    );
    if (otrosDuenosActivos.length === 0) {
      throw new Error('Debe quedar al menos un Dueño activo.');
    }
  }

  let pinHash = objetivo.pin_hash;
  let pinSalt = objetivo.pin_salt;
  if (params.nuevoPin) {
    const pinLimpio = params.nuevoPin.trim();
    if (!/^\d{4,6}$/.test(pinLimpio)) {
      throw new Error('El PIN debe tener entre 4 y 6 dígitos.');
    }
    for (const u of todos) {
      if (!u.activo || u.id === objetivo.id) continue;
      if ((await hashPin(pinLimpio, u.pin_salt)) === u.pin_hash) {
        throw new Error('Ese PIN ya pertenece a otro usuario activo.');
      }
    }
    pinSalt = generarSalt();
    pinHash = await hashPin(pinLimpio, pinSalt);
  }

  const tx = db.transaction([STORES.USUARIOS], 'readwrite');
  tx.objectStore(STORES.USUARIOS).put({
    ...objetivo,
    pin_hash: pinHash,
    pin_salt: pinSalt,
    activo: params.activo ?? objetivo.activo,
  });
  await txDone(tx);
}

export async function cambiarPinPropio(params: {
  usuarioId: string;
  pinActual: string;
  nuevoPin: string;
  sesion: UsuarioSesion;
}): Promise<void> {
  if (params.sesion.id !== params.usuarioId) {
    throw new Error('Cada usuario solo puede cambiar su propio PIN.');
  }

  const pinActualLimpio = params.pinActual.trim();
  const nuevoPinLimpio = params.nuevoPin.trim();

  if (!/^\d{4,6}$/.test(nuevoPinLimpio)) {
    throw new Error('El nuevo PIN debe tener entre 4 y 6 dígitos.');
  }
  if (nuevoPinLimpio === '1234' || nuevoPinLimpio === '0000') {
    throw new Error('No puedes usar 1234 ni 0000 como nuevo PIN.');
  }

  const db = await abrirDB();
  const txRead = db.transaction([STORES.USUARIOS], 'readonly');
  const todos = await reqToPromise<Usuario[]>(txRead.objectStore(STORES.USUARIOS).getAll());
  const objetivo = todos.find((u) => u.id === params.usuarioId);
  if (!objetivo || !objetivo.activo) {
    throw new Error('Usuario no encontrado o inactivo.');
  }

  if ((await hashPin(pinActualLimpio, objetivo.pin_salt)) !== objetivo.pin_hash) {
    throw new Error('El PIN actual no es correcto.');
  }

  for (const u of todos) {
    if (!u.activo || u.id === objetivo.id) continue;
    if ((await hashPin(nuevoPinLimpio, u.pin_salt)) === u.pin_hash) {
      throw new Error('Ese PIN ya pertenece a otro usuario activo.');
    }
  }

  const salt = generarSalt();
  const pinHash = await hashPin(nuevoPinLimpio, salt);

  const tx = db.transaction([STORES.USUARIOS], 'readwrite');
  tx.objectStore(STORES.USUARIOS).put({
    ...objetivo,
    pin_hash: pinHash,
    pin_salt: salt,
  });
  await txDone(tx);
}

export function filtrarProductosDeEjemploBorrables(
  productos: Producto[],
  ventaItems: VentaItem[]
): Producto[] {
  const conVentas = new Set(ventaItems.map((it) => it.producto_id));
  return productos.filter(
    (p) =>
      DEMO_PRODUCT_IDS.has(p.id) &&
      p.creado_en === p.actualizado_en &&
      !conVentas.has(p.id)
  );
}

export async function borrarProductosDeEjemplo(usuario: UsuarioSesion): Promise<Producto[]> {
  if (usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede borrar los productos de ejemplo.');
  }

  const db = await abrirDB();
  const tx = db.transaction(
    [STORES.PRODUCTOS, STORES.VENTA_ITEMS, STORES.MOVIMIENTOS_INVENTARIO],
    'readwrite'
  );
  const prodStore = tx.objectStore(STORES.PRODUCTOS);
  const itemStore = tx.objectStore(STORES.VENTA_ITEMS);
  const movStore = tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO);

  const [productos, ventaItems, movsInv] = await Promise.all([
    reqToPromise<Producto[]>(prodStore.getAll()),
    reqToPromise<VentaItem[]>(itemStore.getAll()),
    reqToPromise<MovimientoInventario[]>(movStore.getAll()),
  ]);

  const borrables = filtrarProductosDeEjemploBorrables(productos, ventaItems);
  const idsABorrar = new Set(borrables.map((p) => p.id));

  for (const p of borrables) {
    prodStore.delete(p.id);
  }
  for (const m of movsInv) {
    if (idsABorrar.has(m.producto_id) && !m.venta_id) {
      movStore.delete(m.id);
    }
  }

  await txDone(tx);
  return borrables;
}

export async function exportarRespaldoJSON(usuario: UsuarioSesion): Promise<string> {
  const estado = await cargarEstadoCompleto();
  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  const nuevoLog: RespaldoLog = {
    id: generarId(),
    tipo: 'EXPORT_JSON',
    fecha,
    hora,
    creado_en: iso,
    usuario_id: usuario.id,
    usuario_nombre: usuario.nombre,
  };

  const db = await abrirDB();
  const tx = db.transaction([STORES.CONFIGURACION, STORES.RESPALDOS_LOG], 'readwrite');
  const configActualizada: Configuracion = {
    ...estado.configuracion,
    ultimo_respaldo_en: iso,
    actualizado_en: iso,
  };
  tx.objectStore(STORES.CONFIGURACION).put(configActualizada);
  tx.objectStore(STORES.RESPALDOS_LOG).put(nuevoLog);
  await txDone(tx);

  const respaldo: RespaldoCompletoJSON = {
    formato: 'BODEGA_RAPIDA_RESPALDO_V2',
    exportado_en: iso,
    almacenes: {
      usuarios: estado.usuarios,
      configuracion: [configActualizada],
      historial_tasas: estado.historialTasas,
      productos: estado.productos,
      ventas: estado.ventas,
      venta_items: estado.ventaItems,
      movimientos_inventario: estado.movimientosInventario,
      conteos_fisicos: estado.conteosFisicos,
      movimientos_caja: estado.movimientosCaja,
      cierres_caja: estado.cierresCaja,
      respaldos_log: [nuevoLog, ...estado.respaldosLog],
      historial_cambios: await cargarHistorialCambios(),
    },
  };

  return JSON.stringify(respaldo, null, 2);
}

export async function importarRespaldoJSON(
  contenidoJSON: string,
  usuario: UsuarioSesion
): Promise<void> {
  if (usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede restaurar un respaldo completo.');
  }

  let parsed: RespaldoCompletoJSON;
  try {
    parsed = JSON.parse(contenidoJSON) as RespaldoCompletoJSON;
  } catch {
    throw new Error('El archivo no es un JSON válido.');
  }

  if (
    !parsed ||
    parsed.formato !== 'BODEGA_RAPIDA_RESPALDO_V2' ||
    !parsed.almacenes ||
    !Array.isArray(parsed.almacenes.usuarios) ||
    !Array.isArray(parsed.almacenes.configuracion) ||
    !Array.isArray(parsed.almacenes.productos) ||
    !Array.isArray(parsed.almacenes.ventas)
  ) {
    throw new Error('El archivo no corresponde a un respaldo válido de Bodega Rápida.');
  }

  const db = await abrirDB();
  const allStores = Object.values(STORES);
  const tx = db.transaction(allStores, 'readwrite');

  for (const name of allStores) {
    tx.objectStore(name).clear();
  }

  const a = parsed.almacenes;
  for (const x of a.usuarios) tx.objectStore(STORES.USUARIOS).put(x);
  for (const x of a.configuracion) tx.objectStore(STORES.CONFIGURACION).put(x);
  for (const x of a.historial_tasas ?? []) tx.objectStore(STORES.HISTORIAL_TASAS).put(x);
  for (const x of a.productos) tx.objectStore(STORES.PRODUCTOS).put(x);
  for (const x of a.ventas) tx.objectStore(STORES.VENTAS).put(x);
  for (const x of a.venta_items ?? []) tx.objectStore(STORES.VENTA_ITEMS).put(x);
  for (const x of a.movimientos_inventario ?? [])
    tx.objectStore(STORES.MOVIMIENTOS_INVENTARIO).put(x);
  for (const x of a.conteos_fisicos ?? []) tx.objectStore(STORES.CONTEOS_FISICOS).put(x);
  for (const x of a.movimientos_caja ?? []) tx.objectStore(STORES.MOVIMIENTOS_CAJA).put(x);
  for (const x of a.cierres_caja ?? []) tx.objectStore(STORES.CIERRES_CAJA).put(x);
  for (const x of a.respaldos_log ?? []) tx.objectStore(STORES.RESPALDOS_LOG).put(x);

  const { fecha, hora, iso } = obtenerFechaHoraLocal();
  tx.objectStore(STORES.RESPALDOS_LOG).put({
    id: generarId(),
    tipo: 'IMPORT_JSON',
    fecha,
    hora,
    creado_en: iso,
    usuario_id: usuario.id,
    usuario_nombre: usuario.nombre,
  } satisfies RespaldoLog);

  await txDone(tx);
  if (Array.isArray(a.historial_cambios) && a.historial_cambios.length > 0) {
    await importarHistorialCambiosSinDuplicados(a.historial_cambios);
  }
}

function escaparCsv(valor: string | number | null | undefined): string {
  const s = valor === null || valor === undefined ? '' : String(valor);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function exportarVentasCSV(usuario: UsuarioSesion): Promise<string> {
  const estado = await cargarEstadoCompleto();
  const incluirCostos = usuario.rol === 'DUENO';
  const { fecha, hora, iso } = obtenerFechaHoraLocal();

  const db = await abrirDB();
  const tx = db.transaction([STORES.RESPALDOS_LOG], 'readwrite');
  tx.objectStore(STORES.RESPALDOS_LOG).put({
    id: generarId(),
    tipo: 'EXPORT_CSV',
    fecha,
    hora,
    creado_en: iso,
    usuario_id: usuario.id,
    usuario_nombre: usuario.nombre,
  } satisfies RespaldoLog);
  await txDone(tx);

  const encabezados = [
    'Folio',
    'Fecha',
    'Hora',
    'Vendedor',
    'Estado',
    'Pago_Mixto',
    'Pagos_Detalle',
    'Vuelto',
    'Total_CUP',
    ...(incluirCostos ? ['Costo_Total_CUP', 'Ganancia_CUP'] : []),
    'Motivo_Anulacion',
    'Anulado_Por',
  ];

  const filas = estado.ventas.map((v) => {
    const ganancia = v.total_cup_centavos - v.costo_total_cup_centavos;
    const detallePagos = v.pagos
      .map(
        (p) =>
          `${p.forma_pago} ${formatearCentavos(p.importe_recibido_centavos)} ${p.moneda} (tasa ${formatearCentavos(p.tasa_usada_cup_centavos, false)})`
      )
      .join(' + ');
    const vueltoTxt = v.vuelto
      ? `${formatearCentavos(v.vuelto.importe_centavos)} ${v.vuelto.moneda}`
      : '';
    const cols = [
      v.folio,
      v.fecha,
      v.hora,
      v.usuario_nombre,
      v.estado,
      v.es_pago_mixto ? 'SI' : 'NO',
      detallePagos,
      vueltoTxt,
      formatearCentavos(v.total_cup_centavos),
      ...(incluirCostos
        ? [formatearCentavos(v.costo_total_cup_centavos), formatearCentavos(ganancia)]
        : []),
      v.anulacion?.motivo ?? '',
      v.anulacion?.usuario_nombre ?? '',
    ];
    return cols.map(escaparCsv).join(',');
  });

  return '\uFEFF' + [encabezados.join(','), ...filas].join('\r\n');
}

export async function exportarInventarioCSV(usuario: UsuarioSesion): Promise<string> {
  const estado = await cargarEstadoCompleto();
  const incluirCostos = usuario.rol === 'DUENO';
  const stockMapa = calcularStockPorProducto(estado.movimientosInventario);
  const { fecha, hora, iso } = obtenerFechaHoraLocal();

  const db = await abrirDB();
  const tx = db.transaction([STORES.RESPALDOS_LOG], 'readwrite');
  tx.objectStore(STORES.RESPALDOS_LOG).put({
    id: generarId(),
    tipo: 'EXPORT_CSV',
    fecha,
    hora,
    creado_en: iso,
    usuario_id: usuario.id,
    usuario_nombre: usuario.nombre,
  } satisfies RespaldoLog);
  await txDone(tx);

  const encabezados = [
    'Nombre',
    'Atajo',
    'Categoria',
    'Unidad',
    'Unidades_Por_Caja',
    'Stock_Calculado',
    'Stock_Minimo',
    'Moneda_Precio',
    'Precio_Venta',
    ...(incluirCostos ? ['Moneda_Costo', 'Costo_Reposicion'] : []),
    'Activo',
  ];

  const filas = estado.productos.map((p) => {
    const stock = stockMapa.get(p.id) ?? 0;
    const cols = [
      p.nombre,
      p.atajo ?? '',
      p.categoria,
      p.unidad,
      p.unidades_por_caja,
      formatearCantidad(stock, p.unidad),
      formatearCantidad(p.stock_minimo_milesimas, p.unidad),
      p.moneda_precio,
      formatearCentavos(p.precio_venta_centavos),
      ...(incluirCostos
        ? [p.moneda_costo, formatearCentavos(p.costo_reposicion_centavos)]
        : []),
      p.activo ? 'SI' : 'NO',
    ];
    return cols.map(escaparCsv).join(',');
  });

  return '\uFEFF' + [encabezados.join(','), ...filas].join('\r\n');
}
