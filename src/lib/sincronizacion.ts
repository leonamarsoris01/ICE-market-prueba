import { abrirDB, registrarHandlerCambioSync } from '../db/indexedDb';
import { calcularLotesPorProducto } from './calculos';
import { sha256Hex } from './crypto';
import { apiFetch, leerSesionServidor, notificarSesionExpirada } from './servidor';
import type {
  Configuracion,
  Moneda,
  MovimientoInventario,
  Producto,
  TasasDetallePorMoneda,
  UnidadMedida,
  UsuarioSesion,
  Venta,
  VentaItem,
} from '../types/modelo';

export const SYNC_DB_NAME = 'ice_market_sync';
export const SYNC_DB_VERSION = 3;

const STORE_VERSIONES = 'versiones';
const STORE_PENDIENTES = 'pendientes';
const STORE_COLA_ENVIO = 'cola_envio';
const STORE_FOLIOS_SERVIDOR = 'folios_servidor';
const STORE_AJUSTES = 'ajustes';
const STORE_ALERTAS_SERVIDOR = 'alertas_servidor';

const STORAGE_ULTIMA_BAJADA_KEY = 'ice_sync_ultima_bajada_v1';

const APP_STORE_CONFIGURACION = 'configuracion';
const APP_STORE_PRODUCTOS = 'productos';
const APP_STORE_VENTAS = 'ventas';
const APP_STORE_VENTA_ITEMS = 'venta_items';
const APP_STORE_MOVIMIENTOS_INVENTARIO = 'movimientos_inventario';

const AJUSTE_CORTE_EN = 'corte_en';
const AJUSTE_INVENTARIO_INICIAL_SUBIDO = 'inventario_inicial_subido';

export type TipoDocSync = 'config' | 'producto';
export type TipoColaEnvio = 'venta' | 'anular' | 'mov' | 'anular_mov';
export type EstadoColaEnvio = 'pendiente' | 'rechazada';

export interface RegistroVersionSync {
  clave: string;
  tipo: TipoDocSync;
  id: string;
  version: number;
  actualizado_en: string | null;
  ultimo_dato: Record<string, unknown>;
}

export interface RegistroPendienteSync {
  clave: string;
  tipo: TipoDocSync;
  id: string;
  creado_en: string;
}

export interface RegistroColaEnvio {
  clave: string;
  tipo: TipoColaEnvio;
  venta_id: string;
  mov_id?: string;
  creado_en: string;
  estado: EstadoColaEnvio;
  error: string | null;
  intentos: number;
  motivo?: string;
}

export interface RegistroFolioServidor {
  venta_id: string;
  folio: number;
  actualizado_en: string;
}

export interface RegistroAlertasServidor {
  id: string;
  alertas: unknown[];
  actualizado_en: string;
}

interface RegistroAjusteSync {
  clave: string;
  valor: string | boolean;
}

export interface EstadoSync {
  sincronizando: boolean;
  pendientes: number;
  ventasPendientes: number;
  movimientosPendientes: number;
  enviosRechazados: number;
  ultimaBajadaEn: string | null;
}

export interface EnvioRechazadoInfo {
  clave: string;
  tipo: TipoColaEnvio;
  entidad_id: string;
  titulo: string;
  error: string;
  creado_en: string;
}

export interface AvisoSync {
  tipo: 'info' | 'error';
  texto: string;
}

export interface ProgresoSubidaCatalogo {
  actual: number;
  total: number;
  nombreActual: string;
}

export interface ResultadoSubidaCatalogo {
  total: number;
  subidos: number;
  yaExistian: number;
  errores: number;
}

export interface EstadoAjustesSync {
  corte_en: string | null;
  inventario_inicial_subido: boolean;
}

let syncDbPromise: Promise<IDBDatabase> | null = null;
let sincronizandoAhora = false;
let encolandoSync = false;
let colaPush: Promise<void> = Promise.resolve();

const estadoListeners = new Set<(estado: EstadoSync) => void>();
const avisoListeners = new Set<(aviso: AvisoSync) => void>();
const datosActualizadosListeners = new Set<() => void>();

function claveDoc(tipo: TipoDocSync, id: string): string {
  return `${tipo}:${id}`;
}

function claveCola(tipo: TipoColaEnvio, ventaId: string): string {
  return `${tipo}:${ventaId}`;
}

function leerUltimaBajadaEn(): string | null {
  try {
    const raw = localStorage.getItem(STORAGE_ULTIMA_BAJADA_KEY);
    if (!raw) return null;
    return Number.isFinite(Date.parse(raw)) ? raw : null;
  } catch {
    return null;
  }
}

function guardarUltimaBajadaEn(iso: string): void {
  try {
    localStorage.setItem(STORAGE_ULTIMA_BAJADA_KEY, iso);
  } catch {
    // Ignorar si almacenamiento restringido
  }
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Error en IndexedDB sincronización'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Error en transacción de sincronización'));
    tx.onabort = () => reject(tx.error ?? new Error('Transacción de sincronización abortada'));
  });
}

function abrirSyncDB(): Promise<IDBDatabase> {
  if (syncDbPromise) return syncDbPromise;
  syncDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(SYNC_DB_NAME, SYNC_DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_VERSIONES)) {
        db.createObjectStore(STORE_VERSIONES, { keyPath: 'clave' });
      }
      if (!db.objectStoreNames.contains(STORE_PENDIENTES)) {
        const s = db.createObjectStore(STORE_PENDIENTES, { keyPath: 'clave' });
        s.createIndex('creado_en', 'creado_en', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_COLA_ENVIO)) {
        const s = db.createObjectStore(STORE_COLA_ENVIO, { keyPath: 'clave' });
        s.createIndex('creado_en', 'creado_en', { unique: false });
        s.createIndex('estado', 'estado', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_FOLIOS_SERVIDOR)) {
        db.createObjectStore(STORE_FOLIOS_SERVIDOR, { keyPath: 'venta_id' });
      }
      if (!db.objectStoreNames.contains(STORE_AJUSTES)) {
        db.createObjectStore(STORE_AJUSTES, { keyPath: 'clave' });
      }
      if (!db.objectStoreNames.contains(STORE_ALERTAS_SERVIDOR)) {
        db.createObjectStore(STORE_ALERTAS_SERVIDOR, { keyPath: 'id' });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      syncDbPromise = null;
      reject(req.error ?? new Error('No se pudo abrir la base de sincronización'));
    };
  });
  return syncDbPromise;
}

export function puedeUsuarioSubir(usuario?: UsuarioSesion | null): boolean {
  return Boolean(usuario && (usuario.rol === 'DUENO' || usuario.rol === 'ADMIN'));
}

async function leerVersionSync(
  tipo: TipoDocSync,
  id: string
): Promise<RegistroVersionSync | null> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_VERSIONES], 'readonly');
  const reg = await reqToPromise<RegistroVersionSync | undefined>(
    tx.objectStore(STORE_VERSIONES).get(claveDoc(tipo, id))
  );
  return reg ?? null;
}

async function guardarVersionSync(reg: RegistroVersionSync): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_VERSIONES], 'readwrite');
  tx.objectStore(STORE_VERSIONES).put(reg);
  await txDone(tx);
}

async function listarPendientesSync(): Promise<RegistroPendienteSync[]> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_PENDIENTES], 'readonly');
  const lista = await reqToPromise<RegistroPendienteSync[]>(
    tx.objectStore(STORE_PENDIENTES).getAll()
  );
  return lista.sort((a, b) => a.creado_en.localeCompare(b.creado_en));
}

async function contarPendientesSync(): Promise<number> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_PENDIENTES], 'readonly');
  return reqToPromise<number>(tx.objectStore(STORE_PENDIENTES).count());
}

async function obtenerClavesPendientesSet(): Promise<Set<string>> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_PENDIENTES], 'readonly');
  const keys = await reqToPromise<IDBValidKey[]>(
    tx.objectStore(STORE_PENDIENTES).getAllKeys()
  );
  return new Set(keys.map((k) => String(k)));
}

async function encolarPendientes(tipo: TipoDocSync, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_PENDIENTES], 'readwrite');
  const store = tx.objectStore(STORE_PENDIENTES);
  const ahora = new Date().toISOString();
  for (const id of ids) {
    const clave = claveDoc(tipo, id);
    const reg: RegistroPendienteSync = {
      clave,
      tipo,
      id,
      creado_en: ahora,
    };
    store.put(reg);
  }
  await txDone(tx);
}

async function quitarPendienteSync(tipo: TipoDocSync, id: string): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_PENDIENTES], 'readwrite');
  tx.objectStore(STORE_PENDIENTES).delete(claveDoc(tipo, id));
  await txDone(tx);
}

// ==========================================
// Ajustes, Folios de Servidor y Cola de Ventas
// ==========================================

async function leerCorteEn(): Promise<string | null> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readonly');
  const reg = await reqToPromise<RegistroAjusteSync | undefined>(
    tx.objectStore(STORE_AJUSTES).get(AJUSTE_CORTE_EN)
  );
  if (!reg || typeof reg.valor !== 'string' || !reg.valor) return null;
  return Number.isFinite(Date.parse(reg.valor)) ? reg.valor : null;
}

async function depurarColaAnteriorACorte(corteEn: string): Promise<void> {
  const corteMs = Date.parse(corteEn);
  if (!Number.isFinite(corteMs)) return;

  const dbSync = await abrirSyncDB();
  const txCola = dbSync.transaction([STORE_COLA_ENVIO], 'readonly');
  const items = await reqToPromise<RegistroColaEnvio[]>(
    txCola.objectStore(STORE_COLA_ENVIO).getAll()
  );
  if (items.length === 0) return;

  const ventasIds = Array.from(
    new Set(items.filter((i) => i.tipo === 'venta' || i.tipo === 'anular').map((i) => i.venta_id))
  );
  const movIds = Array.from(
    new Set(
      items
        .filter((i) => i.tipo === 'mov' || i.tipo === 'anular_mov')
        .map((i) => i.mov_id ?? i.venta_id)
    )
  );

  const dbApp = await abrirDB();
  const txApp = dbApp.transaction(
    [APP_STORE_VENTAS, APP_STORE_MOVIMIENTOS_INVENTARIO],
    'readonly'
  );
  const ventasStore = txApp.objectStore(APP_STORE_VENTAS);
  const movsStore = txApp.objectStore(APP_STORE_MOVIMIENTOS_INVENTARIO);

  const [ventas, movs] = await Promise.all([
    Promise.all(ventasIds.map((vid) => reqToPromise<Venta | undefined>(ventasStore.get(vid)))),
    Promise.all(
      movIds.map((mid) => reqToPromise<MovimientoInventario | undefined>(movsStore.get(mid)))
    ),
  ]);

  const ventaPorId = new Map<string, Venta>();
  for (let i = 0; i < ventasIds.length; i++) {
    const v = ventas[i];
    if (v) ventaPorId.set(ventasIds[i], v);
  }
  const movPorId = new Map<string, MovimientoInventario>();
  for (let i = 0; i < movIds.length; i++) {
    const m = movs[i];
    if (m) movPorId.set(movIds[i], m);
  }

  const clavesABorrar: string[] = [];
  for (const item of items) {
    let fechaMs = Date.parse(item.creado_en);
    if (item.tipo === 'venta' || item.tipo === 'anular') {
      const venta = ventaPorId.get(item.venta_id);
      if (venta) fechaMs = Date.parse(venta.creado_en);
    } else {
      const mov = movPorId.get(item.mov_id ?? item.venta_id);
      if (mov) fechaMs = Date.parse(mov.creado_en);
    }
    if (Number.isFinite(fechaMs) && fechaMs <= corteMs) {
      clavesABorrar.push(item.clave);
    }
  }

  if (clavesABorrar.length > 0) {
    const txDel = dbSync.transaction([STORE_COLA_ENVIO], 'readwrite');
    const delStore = txDel.objectStore(STORE_COLA_ENVIO);
    for (const c of clavesABorrar) {
      delStore.delete(c);
    }
    await txDone(txDel);
  }
}

async function guardarCorteEn(iso: string): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readwrite');
  tx.objectStore(STORE_AJUSTES).put({
    clave: AJUSTE_CORTE_EN,
    valor: iso,
  } satisfies RegistroAjusteSync);
  await txDone(tx);
  await depurarColaAnteriorACorte(iso);
}

async function marcarInventarioInicialSubido(): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readwrite');
  tx.objectStore(STORE_AJUSTES).put({
    clave: AJUSTE_INVENTARIO_INICIAL_SUBIDO,
    valor: true,
  } satisfies RegistroAjusteSync);
  await txDone(tx);
}

export async function leerEstadoAjustesSync(): Promise<EstadoAjustesSync> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readonly');
  const store = tx.objectStore(STORE_AJUSTES);
  const [corteReg, invReg] = await Promise.all([
    reqToPromise<RegistroAjusteSync | undefined>(store.get(AJUSTE_CORTE_EN)),
    reqToPromise<RegistroAjusteSync | undefined>(store.get(AJUSTE_INVENTARIO_INICIAL_SUBIDO)),
  ]);
  return {
    corte_en:
      corteReg && typeof corteReg.valor === 'string' && Number.isFinite(Date.parse(corteReg.valor))
        ? corteReg.valor
        : null,
    inventario_inicial_subido: Boolean(invReg && invReg.valor === true),
  };
}

async function leerFolioServidor(ventaId: string): Promise<number | null> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_FOLIOS_SERVIDOR], 'readonly');
  const reg = await reqToPromise<RegistroFolioServidor | undefined>(
    tx.objectStore(STORE_FOLIOS_SERVIDOR).get(ventaId)
  );
  return reg && typeof reg.folio === 'number' && Number.isFinite(reg.folio) ? reg.folio : null;
}

async function guardarFolioServidor(ventaId: string, folio: number): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_FOLIOS_SERVIDOR], 'readwrite');
  tx.objectStore(STORE_FOLIOS_SERVIDOR).put({
    venta_id: ventaId,
    folio,
    actualizado_en: new Date().toISOString(),
  } satisfies RegistroFolioServidor);
  await txDone(tx);
}

async function guardarAlertasServidor(movId: string, alertas: unknown[]): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_ALERTAS_SERVIDOR], 'readwrite');
  tx.objectStore(STORE_ALERTAS_SERVIDOR).put({
    id: movId,
    alertas,
    actualizado_en: new Date().toISOString(),
  } satisfies RegistroAlertasServidor);
  await txDone(tx);
}

export async function leerFoliosServidorMapa(): Promise<Record<string, number>> {
  try {
    const db = await abrirSyncDB();
    const tx = db.transaction([STORE_FOLIOS_SERVIDOR], 'readonly');
    const lista = await reqToPromise<RegistroFolioServidor[]>(
      tx.objectStore(STORE_FOLIOS_SERVIDOR).getAll()
    );
    const mapa: Record<string, number> = {};
    for (const r of lista) {
      if (r && typeof r.venta_id === 'string' && typeof r.folio === 'number') {
        mapa[r.venta_id] = r.folio;
      }
    }
    return mapa;
  } catch {
    return {};
  }
}

async function leerRegistroColaEnvio(clave: string): Promise<RegistroColaEnvio | null> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_COLA_ENVIO], 'readonly');
  const reg = await reqToPromise<RegistroColaEnvio | undefined>(
    tx.objectStore(STORE_COLA_ENVIO).get(clave)
  );
  return reg ?? null;
}

async function guardarRegistroColaEnvio(reg: RegistroColaEnvio): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_COLA_ENVIO], 'readwrite');
  tx.objectStore(STORE_COLA_ENVIO).put(reg);
  await txDone(tx);
}

async function quitarRegistroColaEnvio(clave: string): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_COLA_ENVIO], 'readwrite');
  tx.objectStore(STORE_COLA_ENVIO).delete(clave);
  await txDone(tx);
}

const ORDEN_TIPO_COLA: Record<TipoColaEnvio, number> = {
  venta: 0,
  mov: 1,
  anular: 2,
  anular_mov: 3,
};

async function listarColaEnvio(): Promise<RegistroColaEnvio[]> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_COLA_ENVIO], 'readonly');
  const lista = await reqToPromise<RegistroColaEnvio[]>(
    tx.objectStore(STORE_COLA_ENVIO).getAll()
  );
  return lista.sort((a, b) => {
    const cmp = a.creado_en.localeCompare(b.creado_en);
    if (cmp !== 0) return cmp;
    const ord = ORDEN_TIPO_COLA[a.tipo] - ORDEN_TIPO_COLA[b.tipo];
    if (ord !== 0) return ord;
    return a.clave.localeCompare(b.clave);
  });
}

async function contarColaEnvioPorEstado(): Promise<{
  ventasPendientes: number;
  movimientosPendientes: number;
  rechazadas: number;
}> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_COLA_ENVIO], 'readonly');
  const lista = await reqToPromise<RegistroColaEnvio[]>(
    tx.objectStore(STORE_COLA_ENVIO).getAll()
  );
  let ventasPendientes = 0;
  let movimientosPendientes = 0;
  let rechazadas = 0;
  for (const r of lista) {
    if (r.estado === 'rechazada') {
      rechazadas++;
    } else if (r.tipo === 'mov' || r.tipo === 'anular_mov') {
      movimientosPendientes++;
    } else {
      ventasPendientes++;
    }
  }
  return { ventasPendientes, movimientosPendientes, rechazadas };
}

function etiquetaTipoMovimientoSync(tipo: MovimientoInventario['tipo']): string {
  switch (tipo) {
    case 'ENTRADA':
      return 'Entrada';
    case 'MERMA':
      return 'Merma';
    case 'CONSUMO_PROPIO':
      return 'Consumo propio';
    case 'AJUSTE_CONTEO':
      return 'Ajuste por conteo';
    case 'VENTA':
      return 'Venta';
    case 'REINGRESO_ANULACION':
      return 'Reingreso por anulación';
  }
}

export async function listarEnviosRechazados(): Promise<EnvioRechazadoInfo[]> {
  try {
    const cola = await listarColaEnvio();
    const rechazados = cola.filter((r) => r.estado === 'rechazada');
    if (rechazados.length === 0) return [];

    const dbApp = await abrirDB();
    const tx = dbApp.transaction(
      [APP_STORE_VENTAS, APP_STORE_MOVIMIENTOS_INVENTARIO],
      'readonly'
    );
    const ventasStore = tx.objectStore(APP_STORE_VENTAS);
    const movsStore = tx.objectStore(APP_STORE_MOVIMIENTOS_INVENTARIO);

    const detalles = await Promise.all(
      rechazados.map(async (r) => {
        if (r.tipo === 'venta' || r.tipo === 'anular') {
          const v = await reqToPromise<Venta | undefined>(ventasStore.get(r.venta_id));
          const base = v ? `Venta #${v.folio}` : r.venta_id;
          return {
            entidadId: r.venta_id,
            titulo: r.tipo === 'anular' ? `Anulación · ${base}` : base,
          };
        }
        const movId = r.mov_id ?? r.venta_id;
        const m = await reqToPromise<MovimientoInventario | undefined>(movsStore.get(movId));
        const base = m
          ? `${etiquetaTipoMovimientoSync(m.tipo)} · ${m.producto_nombre_snapshot} (${m.fecha} ${m.hora})`
          : `Movimiento ${movId}`;
        return {
          entidadId: movId,
          titulo: r.tipo === 'anular_mov' ? `Anulación · ${base}` : base,
        };
      })
    );

    return rechazados.map((r, idx) => ({
      clave: r.clave,
      tipo: r.tipo,
      entidad_id: detalles[idx].entidadId,
      titulo: detalles[idx].titulo,
      error: r.error ?? 'Error desconocido al enviar al servidor.',
      creado_en: r.creado_en,
    }));
  } catch {
    return [];
  }
}

export async function obtenerEstadoSync(): Promise<EstadoSync> {
  const [pendientes, colaConteo] = await Promise.all([
    contarPendientesSync().catch(() => 0),
    contarColaEnvioPorEstado().catch(() => ({
      ventasPendientes: 0,
      movimientosPendientes: 0,
      rechazadas: 0,
    })),
  ]);
  return {
    sincronizando: sincronizandoAhora || encolandoSync,
    pendientes,
    ventasPendientes: colaConteo.ventasPendientes,
    movimientosPendientes: colaConteo.movimientosPendientes,
    enviosRechazados: colaConteo.rechazadas,
    ultimaBajadaEn: leerUltimaBajadaEn(),
  };
}

async function emitirEstadoSync(): Promise<void> {
  const estado = await obtenerEstadoSync();
  for (const listener of estadoListeners) {
    try {
      listener(estado);
    } catch {
      // Ignorar errores en UI
    }
  }
}

function emitirAvisoSync(aviso: AvisoSync): void {
  for (const listener of avisoListeners) {
    try {
      listener(aviso);
    } catch {
      // Ignorar errores en UI
    }
  }
}

function emitirDatosActualizados(): void {
  for (const listener of datosActualizadosListeners) {
    try {
      listener();
    } catch {
      // Ignorar errores en UI
    }
  }
}

export function suscribirEstadoSync(listener: (estado: EstadoSync) => void): () => void {
  estadoListeners.add(listener);
  void obtenerEstadoSync().then((e) => {
    if (estadoListeners.has(listener)) listener(e);
  });
  return () => {
    estadoListeners.delete(listener);
  };
}

export function suscribirAvisosSync(listener: (aviso: AvisoSync) => void): () => void {
  avisoListeners.add(listener);
  return () => {
    avisoListeners.delete(listener);
  };
}

export function suscribirDatosActualizadosSync(listener: () => void): () => void {
  datosActualizadosListeners.add(listener);
  return () => {
    datosActualizadosListeners.delete(listener);
  };
}

function esMonedaValida(valor: unknown): valor is Moneda {
  return valor === 'CUP' || valor === 'USD' || valor === 'EUR' || valor === 'MLC';
}

function esUnidadValida(valor: unknown): valor is UnidadMedida {
  return (
    valor === 'unidad' ||
    valor === 'libra' ||
    valor === 'kg' ||
    valor === 'litro' ||
    valor === 'caja'
  );
}

function numeroPositivoO(valor: unknown, fallback: number): number {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) return fallback;
  const entero = Math.trunc(valor);
  return entero > 0 ? entero : fallback;
}

function sonIgualesCanonico(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sonIgualesCanonico(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, k)) return false;
    if (!sonIgualesCanonico(objA[k], objB[k])) return false;
  }
  return true;
}

function normalizarConfigSinCamposLocales(
  cfg: Record<string, unknown>
): Record<string, unknown> {
  const copia: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (k === 'siguiente_folio_venta' || k === 'ultimo_respaldo_en') continue;
    copia[k] = v;
  }
  return copia;
}

function fusionarConfigRemota(
  serverData: Record<string, unknown>,
  localConfig: Configuracion | undefined
): Configuracion {
  const serverTasas =
    serverData.tasas_actuales && typeof serverData.tasas_actuales === 'object'
      ? (serverData.tasas_actuales as Record<string, unknown>)
      : null;

  const redondeoServer = serverData.redondeo_precio_cup;
  const redondeoValido =
    redondeoServer === 1 ||
    redondeoServer === 5 ||
    redondeoServer === 10 ||
    redondeoServer === 50
      ? redondeoServer
      : (localConfig?.redondeo_precio_cup ?? (0 as unknown as Configuracion['redondeo_precio_cup']));

  const impuesto =
    typeof serverData.impuesto_ventas_bp === 'number' &&
    Number.isFinite(serverData.impuesto_ventas_bp)
      ? Math.trunc(serverData.impuesto_ventas_bp)
      : (localConfig?.impuesto_ventas_bp ?? 0);

  const margen =
    typeof serverData.margen_deseado_bp === 'number' &&
    Number.isFinite(serverData.margen_deseado_bp)
      ? Math.trunc(serverData.margen_deseado_bp)
      : (localConfig?.margen_deseado_bp ?? 0);

  const umbral =
    typeof serverData.umbral_aviso_tasa_bp === 'number' &&
    Number.isFinite(serverData.umbral_aviso_tasa_bp)
      ? Math.trunc(serverData.umbral_aviso_tasa_bp)
      : (localConfig?.umbral_aviso_tasa_bp ?? 0);

  return {
    id: 'global',
    nombre_mercado:
      typeof serverData.nombre_mercado === 'string' && serverData.nombre_mercado.trim()
        ? serverData.nombre_mercado
        : (localConfig?.nombre_mercado ?? 'Mercado La Esquina'),
    moneda_principal: esMonedaValida(serverData.moneda_principal)
      ? serverData.moneda_principal
      : (localConfig?.moneda_principal ?? 'CUP'),
    tasas_actuales: {
      CUP: 100,
      USD: numeroPositivoO(serverTasas?.USD, localConfig?.tasas_actuales.USD ?? 32000),
      EUR: numeroPositivoO(serverTasas?.EUR, localConfig?.tasas_actuales.EUR ?? 34000),
      MLC: numeroPositivoO(serverTasas?.MLC, localConfig?.tasas_actuales.MLC ?? 27500),
    },
    tasas_detalle:
      'tasas_detalle' in serverData &&
      serverData.tasas_detalle &&
      typeof serverData.tasas_detalle === 'object'
        ? (serverData.tasas_detalle as TasasDetallePorMoneda)
        : localConfig?.tasas_detalle,
    siguiente_folio_venta: localConfig?.siguiente_folio_venta ?? 1,
    permitir_venta_sin_stock:
      typeof serverData.permitir_venta_sin_stock === 'boolean'
        ? serverData.permitir_venta_sin_stock
        : (localConfig?.permitir_venta_sin_stock ?? true),
    dias_alerta_vencimiento:
      typeof serverData.dias_alerta_vencimiento === 'number' &&
      Number.isFinite(serverData.dias_alerta_vencimiento)
        ? Math.max(1, Math.trunc(serverData.dias_alerta_vencimiento))
        : (localConfig?.dias_alerta_vencimiento ?? 15),
    ultimo_respaldo_en: localConfig?.ultimo_respaldo_en ?? null,
    actualizado_en:
      typeof serverData.actualizado_en === 'string'
        ? serverData.actualizado_en
        : (localConfig?.actualizado_en ?? new Date().toISOString()),
    impuesto_ventas_bp: impuesto,
    margen_deseado_bp: margen,
    umbral_aviso_tasa_bp: umbral,
    redondeo_precio_cup: redondeoValido,
    ultima_tasa_actualizada_en:
      'ultima_tasa_actualizada_en' in serverData
        ? typeof serverData.ultima_tasa_actualizada_en === 'string' ||
          serverData.ultima_tasa_actualizada_en === null
          ? serverData.ultima_tasa_actualizada_en
          : (localConfig?.ultima_tasa_actualizada_en ?? null)
        : (localConfig?.ultima_tasa_actualizada_en ?? null),
  };
}

function fusionarProductoRemoto(
  docId: string,
  serverData: Record<string, unknown>,
  localProd: Producto | undefined
): Producto {
  const ahoraIso = new Date().toISOString();
  const id =
    typeof serverData.id === 'string' && serverData.id.trim() ? serverData.id : docId;

  return {
    id,
    nombre:
      typeof serverData.nombre === 'string' && serverData.nombre.trim()
        ? serverData.nombre
        : (localProd?.nombre ?? 'Producto'),
    atajo:
      'atajo' in serverData
        ? typeof serverData.atajo === 'string'
          ? serverData.atajo
          : null
        : (localProd?.atajo ?? null),
    categoria:
      typeof serverData.categoria === 'string'
        ? serverData.categoria
        : (localProd?.categoria ?? 'General'),
    unidad: esUnidadValida(serverData.unidad)
      ? serverData.unidad
      : (localProd?.unidad ?? 'unidad'),
    unidades_por_caja:
      typeof serverData.unidades_por_caja === 'number' &&
      Number.isFinite(serverData.unidades_por_caja)
        ? Math.max(1, Math.trunc(serverData.unidades_por_caja))
        : (localProd?.unidades_por_caja ?? 1),
    permite_fraccion:
      typeof serverData.permite_fraccion === 'boolean'
        ? serverData.permite_fraccion
        : (localProd?.permite_fraccion ?? false),
    moneda_costo: esMonedaValida(serverData.moneda_costo)
      ? serverData.moneda_costo
      : (localProd?.moneda_costo ?? 'CUP'),
    costo_reposicion_centavos:
      typeof serverData.costo_reposicion_centavos === 'number' &&
      Number.isFinite(serverData.costo_reposicion_centavos)
        ? Math.trunc(serverData.costo_reposicion_centavos)
        : (localProd?.costo_reposicion_centavos ?? 0),
    gastos_por_unidad_cup_centavos:
      typeof serverData.gastos_por_unidad_cup_centavos === 'number' &&
      Number.isFinite(serverData.gastos_por_unidad_cup_centavos)
        ? Math.trunc(serverData.gastos_por_unidad_cup_centavos)
        : (localProd?.gastos_por_unidad_cup_centavos ?? 0),
    moneda_precio: esMonedaValida(serverData.moneda_precio)
      ? serverData.moneda_precio
      : (localProd?.moneda_precio ?? 'CUP'),
    precio_venta_centavos:
      typeof serverData.precio_venta_centavos === 'number' &&
      Number.isFinite(serverData.precio_venta_centavos)
        ? Math.trunc(serverData.precio_venta_centavos)
        : (localProd?.precio_venta_centavos ?? 0),
    stock_minimo_milesimas:
      typeof serverData.stock_minimo_milesimas === 'number' &&
      Number.isFinite(serverData.stock_minimo_milesimas)
        ? Math.trunc(serverData.stock_minimo_milesimas)
        : (localProd?.stock_minimo_milesimas ?? 0),
    activo:
      typeof serverData.activo === 'boolean'
        ? serverData.activo
        : (localProd?.activo ?? true),
    creado_en:
      typeof serverData.creado_en === 'string'
        ? serverData.creado_en
        : (localProd?.creado_en ?? ahoraIso),
    actualizado_en:
      typeof serverData.actualizado_en === 'string'
        ? serverData.actualizado_en
        : (localProd?.actualizado_en ?? ahoraIso),
    tasa_referencia_cup_centavos:
      'tasa_referencia_cup_centavos' in serverData
        ? typeof serverData.tasa_referencia_cup_centavos === 'number'
          ? Math.trunc(serverData.tasa_referencia_cup_centavos)
          : null
        : (localProd?.tasa_referencia_cup_centavos ?? null),
    tasa_referencia_moneda:
      'tasa_referencia_moneda' in serverData
        ? esMonedaValida(serverData.tasa_referencia_moneda)
          ? serverData.tasa_referencia_moneda
          : null
        : (localProd?.tasa_referencia_moneda ?? null),
    precio_pendiente_aprobacion:
      'precio_pendiente_aprobacion' in serverData
        ? Boolean(serverData.precio_pendiente_aprobacion)
        : localProd?.precio_pendiente_aprobacion,
    precio_aprobado_en:
      'precio_aprobado_en' in serverData
        ? typeof serverData.precio_aprobado_en === 'string'
          ? serverData.precio_aprobado_en
          : null
        : (localProd?.precio_aprobado_en ?? null),
    precio_aprobado_por_id:
      'precio_aprobado_por_id' in serverData
        ? typeof serverData.precio_aprobado_por_id === 'string'
          ? serverData.precio_aprobado_por_id
          : null
        : (localProd?.precio_aprobado_por_id ?? null),
    precio_aprobado_por_nombre:
      'precio_aprobado_por_nombre' in serverData
        ? typeof serverData.precio_aprobado_por_nombre === 'string'
          ? serverData.precio_aprobado_por_nombre
          : null
        : (localProd?.precio_aprobado_por_nombre ?? null),
  };
}

async function guardarConfigLocalmente(
  serverData: Record<string, unknown>
): Promise<boolean> {
  const db = await abrirDB();
  const tx = db.transaction([APP_STORE_CONFIGURACION], 'readwrite');
  const store = tx.objectStore(APP_STORE_CONFIGURACION);
  const actual = await reqToPromise<Configuracion | undefined>(store.get('global'));
  const fusionada = fusionarConfigRemota(serverData, actual);
  const cambio = !actual || !sonIgualesCanonico(actual, fusionada);
  if (cambio) {
    store.put(fusionada);
  }
  await txDone(tx);
  return cambio;
}

async function guardarProductoLocalmente(
  docId: string,
  serverData: Record<string, unknown>
): Promise<boolean> {
  const db = await abrirDB();
  const tx = db.transaction([APP_STORE_PRODUCTOS], 'readwrite');
  const store = tx.objectStore(APP_STORE_PRODUCTOS);
  const actual = await reqToPromise<Producto | undefined>(store.get(docId));
  const fusionado = fusionarProductoRemoto(docId, serverData, actual);
  const cambio = !actual || !sonIgualesCanonico(actual, fusionado);
  if (cambio) {
    store.put(fusionado);
  }
  await txDone(tx);
  return cambio;
}

async function leerDocumentoLocal(
  tipo: TipoDocSync,
  id: string
): Promise<Record<string, unknown> | null> {
  const db = await abrirDB();
  const storeName = tipo === 'config' ? APP_STORE_CONFIGURACION : APP_STORE_PRODUCTOS;
  const tx = db.transaction([storeName], 'readonly');
  const doc = await reqToPromise<Record<string, unknown> | undefined>(
    tx.objectStore(storeName).get(id)
  );
  return doc ?? null;
}

function construirPayloadConfigParaServidor(
  configLocal: Record<string, unknown>,
  ultimoDatoServidor?: Record<string, unknown> | null
): Record<string, unknown> {
  return {
    ...configLocal,
    siguiente_folio_venta:
      ultimoDatoServidor && typeof ultimoDatoServidor.siguiente_folio_venta === 'number'
        ? ultimoDatoServidor.siguiente_folio_venta
        : 1,
    ultimo_respaldo_en:
      ultimoDatoServidor && 'ultimo_respaldo_en' in ultimoDatoServidor
        ? ultimoDatoServidor.ultimo_respaldo_en
        : null,
  };
}

type ResultadoPutDoc =
  | { estado: 'OK'; version: number }
  | { estado: 'SIN_CAMBIOS' }
  | { estado: 'CONFLICTO'; nombreObjeto: string }
  | { estado: 'PROHIBIDO' }
  | { estado: 'NO_AUTORIZADO' }
  | { estado: 'ERROR_RED' };

async function enviarDocumentoAlServidor(params: {
  tipo: TipoDocSync;
  id: string;
  forzarVersionCero?: boolean;
  silenciarAvisoConflicto?: boolean;
}): Promise<ResultadoPutDoc> {
  const { tipo, id, forzarVersionCero = false, silenciarAvisoConflicto = false } = params;
  const localDoc = await leerDocumentoLocal(tipo, id);
  if (!localDoc) {
    await quitarPendienteSync(tipo, id);
    return { estado: 'SIN_CAMBIOS' };
  }

  const regVersion = await leerVersionSync(tipo, id);
  const versionAEnviar = forzarVersionCero ? 0 : (regVersion?.version ?? 0);

  let payload: Record<string, unknown> = localDoc;
  if (tipo === 'config') {
    if (!forzarVersionCero && regVersion?.ultimo_dato) {
      const sinLocalesActual = normalizarConfigSinCamposLocales(localDoc);
      const sinLocalesServidor = normalizarConfigSinCamposLocales(regVersion.ultimo_dato);
      if (sonIgualesCanonico(sinLocalesActual, sinLocalesServidor)) {
        await quitarPendienteSync(tipo, id);
        return { estado: 'SIN_CAMBIOS' };
      }
    }
    payload = construirPayloadConfigParaServidor(localDoc, regVersion?.ultimo_dato ?? null);
  }

  try {
    const resp = await apiFetch(`/docs/${tipo}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        version: versionAEnviar,
        data: payload,
      }),
    });

    if (resp.status === 401) {
      return { estado: 'NO_AUTORIZADO' };
    }

    if (resp.status === 403) {
      await quitarPendienteSync(tipo, id);
      emitirAvisoSync({
        tipo: 'error',
        texto: 'No tienes permiso para cambiar esto',
      });
      return { estado: 'PROHIBIDO' };
    }

    if (resp.status === 409) {
      const body = (await resp.json().catch(() => null)) as {
        actual?: {
          id?: unknown;
          version?: unknown;
          actualizado_en?: unknown;
          data?: unknown;
        };
      } | null;

      const actual = body?.actual;
      const actualData =
        actual && actual.data && typeof actual.data === 'object'
          ? (actual.data as Record<string, unknown>)
          : null;
      const actualVersion =
        actual && typeof actual.version === 'number' && Number.isFinite(actual.version)
          ? actual.version
          : versionAEnviar;
      const actualIso =
        actual && typeof actual.actualizado_en === 'string' ? actual.actualizado_en : null;

      let nombreObjeto = tipo === 'config' ? 'la configuración' : 'un producto';
      if (actualData) {
        if (tipo === 'config') {
          await guardarConfigLocalmente(actualData);
          nombreObjeto = 'la configuración';
        } else {
          await guardarProductoLocalmente(id, actualData);
          nombreObjeto =
            typeof actualData.nombre === 'string' && actualData.nombre.trim()
              ? actualData.nombre.trim()
              : typeof localDoc.nombre === 'string' && localDoc.nombre.trim()
                ? localDoc.nombre.trim()
                : 'un producto';
        }
        await guardarVersionSync({
          clave: claveDoc(tipo, id),
          tipo,
          id,
          version: actualVersion,
          actualizado_en: actualIso,
          ultimo_dato: actualData,
        });
      }

      await quitarPendienteSync(tipo, id);

      if (!silenciarAvisoConflicto) {
        emitirAvisoSync({
          tipo: 'info',
          texto: `Otro usuario cambió ${nombreObjeto}; se actualizó`,
        });
      }

      return { estado: 'CONFLICTO', nombreObjeto };
    }

    if (!resp.ok) {
      return { estado: 'ERROR_RED' };
    }

    const body = (await resp.json().catch(() => null)) as {
      id?: unknown;
      version?: unknown;
    } | null;
    const nuevaVersion =
      body && typeof body.version === 'number' && Number.isFinite(body.version)
        ? body.version
        : versionAEnviar + 1;

    await guardarVersionSync({
      clave: claveDoc(tipo, id),
      tipo,
      id,
      version: nuevaVersion,
      actualizado_en:
        typeof payload.actualizado_en === 'string'
          ? payload.actualizado_en
          : new Date().toISOString(),
      ultimo_dato: payload,
    });
    await quitarPendienteSync(tipo, id);
    return { estado: 'OK', version: nuevaVersion };
  } catch {
    return { estado: 'ERROR_RED' };
  }
}

async function enviarColaPendientes(usuario?: UsuarioSesion | null): Promise<{
  huboCambiosLocales: boolean;
  noAutorizado: boolean;
}> {
  if (!puedeUsuarioSubir(usuario)) {
    return { huboCambiosLocales: false, noAutorizado: false };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { huboCambiosLocales: false, noAutorizado: false };
  }
  if (!leerSesionServidor()?.token) {
    return { huboCambiosLocales: false, noAutorizado: false };
  }

  const pendientes = await listarPendientesSync();
  let huboCambiosLocales = false;
  let noAutorizado = false;

  for (const p of pendientes) {
    const res = await enviarDocumentoAlServidor({
      tipo: p.tipo,
      id: p.id,
    });
    if (res.estado === 'NO_AUTORIZADO') {
      noAutorizado = true;
      break;
    }
    if (res.estado === 'CONFLICTO') {
      huboCambiosLocales = true;
    }
  }

  return { huboCambiosLocales, noAutorizado };
}

function respuestaStockTieneFilas(body: unknown): boolean {
  if (Array.isArray(body)) return body.length > 0;
  if (!body || typeof body !== 'object') return false;
  const obj = body as Record<string, unknown>;
  for (const key of ['stock', 'rows', 'items', 'docs', 'data', 'resultados', 'lotes']) {
    if (Array.isArray(obj[key]) && (obj[key] as unknown[]).length > 0) {
      return true;
    }
  }
  return false;
}

async function verificarOCrearCorteDesdeStockSiFalta(): Promise<{
  corteEn: string | null;
  noAutorizado: boolean;
}> {
  const actual = await leerCorteEn();
  if (actual) {
    return { corteEn: actual, noAutorizado: false };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { corteEn: null, noAutorizado: false };
  }
  if (!leerSesionServidor()?.token) {
    return { corteEn: null, noAutorizado: false };
  }

  try {
    const resp = await apiFetch('/stock', {
      method: 'GET',
      cache: 'no-store',
    });
    if (resp.status === 401) {
      notificarSesionExpirada('Inicia sesión de nuevo para enviar las ventas pendientes');
      return { corteEn: null, noAutorizado: true };
    }
    if (!resp.ok) {
      return { corteEn: null, noAutorizado: false };
    }
    const body = (await resp.json().catch(() => null)) as unknown;
    if (respuestaStockTieneFilas(body)) {
      const ahora = new Date().toISOString();
      await guardarCorteEn(ahora);
      return { corteEn: ahora, noAutorizado: false };
    }
    return { corteEn: null, noAutorizado: false };
  } catch {
    return { corteEn: null, noAutorizado: false };
  }
}

async function leerDatosLocalesVenta(ventaId: string): Promise<{
  venta: Venta | null;
  items: VentaItem[];
  movimientos: MovimientoInventario[];
}> {
  const db = await abrirDB();
  const tx = db.transaction(
    [APP_STORE_VENTAS, APP_STORE_VENTA_ITEMS, APP_STORE_MOVIMIENTOS_INVENTARIO],
    'readonly'
  );
  const [venta, items, movimientos] = await Promise.all([
    reqToPromise<Venta | undefined>(tx.objectStore(APP_STORE_VENTAS).get(ventaId)),
    reqToPromise<VentaItem[]>(
      tx.objectStore(APP_STORE_VENTA_ITEMS).index('venta_id').getAll(ventaId)
    ),
    reqToPromise<MovimientoInventario[]>(
      tx.objectStore(APP_STORE_MOVIMIENTOS_INVENTARIO).index('venta_id').getAll(ventaId)
    ),
  ]);
  return {
    venta: venta ?? null,
    items,
    movimientos,
  };
}

async function leerMovimientoLocal(movId: string): Promise<MovimientoInventario | null> {
  const db = await abrirDB();
  const tx = db.transaction([APP_STORE_MOVIMIENTOS_INVENTARIO], 'readonly');
  const mov = await reqToPromise<MovimientoInventario | undefined>(
    tx.objectStore(APP_STORE_MOVIMIENTOS_INVENTARIO).get(movId)
  );
  return mov ?? null;
}

function esTipoMovimientoManualSincronizable(
  tipo: MovimientoInventario['tipo']
): tipo is 'ENTRADA' | 'MERMA' | 'CONSUMO_PROPIO' | 'AJUSTE_CONTEO' {
  return (
    tipo === 'ENTRADA' ||
    tipo === 'MERMA' ||
    tipo === 'CONSUMO_PROPIO' ||
    tipo === 'AJUSTE_CONTEO'
  );
}

function formatearNotaMovimiento(tipo: MovimientoInventario['tipo'], nota: string): string {
  let texto = (nota ?? '').trim();
  if (
    (tipo === 'MERMA' || tipo === 'CONSUMO_PROPIO' || tipo === 'AJUSTE_CONTEO') &&
    texto.length < 3
  ) {
    texto = texto ? `${tipo} ${texto}` : tipo;
  }
  if (texto.length > 200) {
    texto = texto.slice(0, 200);
  }
  return texto;
}

function extraerMensajeErrorServidor(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const obj = body as Record<string, unknown>;
    if (typeof obj.error === 'string' && obj.error.trim()) return obj.error.trim();
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim();
    if (typeof obj.mensaje === 'string' && obj.mensaje.trim()) return obj.mensaje.trim();
  }
  return fallback;
}

async function enviarVentaCola(
  reg: RegistroColaEnvio,
  corteEn: string
): Promise<'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO'> {
  const { venta, items, movimientos } = await leerDatosLocalesVenta(reg.venta_id);
  if (!venta) {
    await quitarRegistroColaEnvio(reg.clave);
    return 'SALTADA';
  }

  const corteMs = Date.parse(corteEn);
  const ventaMs = Date.parse(venta.creado_en);
  if (Number.isFinite(corteMs) && Number.isFinite(ventaMs) && ventaMs <= corteMs) {
    await quitarRegistroColaEnvio(reg.clave);
    await quitarRegistroColaEnvio(claveCola('anular', reg.venta_id));
    return 'SALTADA';
  }

  const precioUnitarioPorProducto = new Map<string, number>();
  for (const vi of items) {
    if (!precioUnitarioPorProducto.has(vi.producto_id)) {
      precioUnitarioPorProducto.set(vi.producto_id, vi.precio_unitario_centavos);
    }
  }

  const movsVenta = movimientos.filter((m) => m.tipo === 'VENTA' && m.venta_id === venta.id);
  if (movsVenta.length > 50) {
    await guardarRegistroColaEnvio({
      ...reg,
      estado: 'rechazada',
      error: 'Venta demasiado grande para enviar',
      intentos: reg.intentos + 1,
    });
    return 'RECHAZADA';
  }

  const payload = {
    id: venta.id,
    creado_en: venta.creado_en,
    moneda_principal_cobro: venta.moneda_principal_cobro,
    es_pago_mixto: venta.es_pago_mixto,
    tasas_snapshot: venta.tasas_snapshot,
    total_cup_centavos: venta.total_cup_centavos,
    vuelto: venta.vuelto ?? null,
    pagos: venta.pagos.map((p) => ({
      id: p.id,
      forma_pago: p.forma_pago,
      moneda: p.moneda,
      importe_recibido_centavos: p.importe_recibido_centavos,
      tasa_usada_cup_centavos: p.tasa_usada_cup_centavos,
      equivalente_cup_centavos: p.equivalente_cup_centavos,
    })),
    items: movsVenta.map((mov) => ({
      producto_id: mov.producto_id,
      cantidad_milesimas: mov.cantidad_milesimas,
      lote: mov.lote,
      moneda_precio_snapshot: mov.moneda,
      subtotal_cup_centavos: mov.importe_cup_centavos,
      precio_unitario_centavos: precioUnitarioPorProducto.get(mov.producto_id) ?? 0,
    })),
  };

  try {
    const resp = await apiFetch('/ventas', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (resp.status === 401) {
      notificarSesionExpirada('Inicia sesión de nuevo para enviar las ventas pendientes');
      return 'NO_AUTORIZADO';
    }

    if (resp.status === 400 || resp.status === 403 || resp.status === 409) {
      const body = (await resp.json().catch(() => null)) as unknown;
      const msg = extraerMensajeErrorServidor(
        body,
        resp.status === 409 ? 'Conflicto al registrar la venta en el servidor.' : 'Venta rechazada por el servidor.'
      );
      await guardarRegistroColaEnvio({
        ...reg,
        estado: 'rechazada',
        error: msg,
        intentos: reg.intentos + 1,
      });
      return 'RECHAZADA';
    }

    if (resp.status === 429 || resp.status >= 500 || !resp.ok) {
      await guardarRegistroColaEnvio({
        ...reg,
        intentos: reg.intentos + 1,
      });
      return 'REINTENTAR';
    }

    const body = (await resp.json().catch(() => null)) as {
      id?: unknown;
      folio?: unknown;
      total?: unknown;
      duplicada?: unknown;
    } | null;

    if (body && typeof body.folio === 'number' && Number.isFinite(body.folio)) {
      await guardarFolioServidor(venta.id, Math.trunc(body.folio));
    }
    await quitarRegistroColaEnvio(reg.clave);
    return 'ENVIADA';
  } catch {
    await guardarRegistroColaEnvio({
      ...reg,
      intentos: reg.intentos + 1,
    });
    return 'REINTENTAR';
  }
}

async function enviarAnulacionCola(
  reg: RegistroColaEnvio
): Promise<'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO'> {
  const ventaPendiente = await leerRegistroColaEnvio(claveCola('venta', reg.venta_id));
  if (ventaPendiente) {
    // La venta aún no se ha enviado con éxito; se mantiene en pausa hasta que salga primero
    return 'SALTADA';
  }

  const folioServidor = await leerFolioServidor(reg.venta_id);
  if (folioServidor === null) {
    // Nunca existió en el servidor (p. ej. anterior al corte); no se envía anulación
    await quitarRegistroColaEnvio(reg.clave);
    return 'SALTADA';
  }

  let motivo = reg.motivo?.trim() ?? '';
  if (!motivo) {
    const { venta } = await leerDatosLocalesVenta(reg.venta_id);
    motivo = venta?.anulacion?.motivo?.trim() || 'Anulada por el dueño';
  }

  try {
    const resp = await apiFetch(`/ventas/${encodeURIComponent(reg.venta_id)}/anular`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ motivo }),
    });

    if (resp.status === 401) {
      notificarSesionExpirada('Inicia sesión de nuevo para enviar las ventas pendientes');
      return 'NO_AUTORIZADO';
    }

    if (resp.status === 409) {
      // Ya estaba anulado en el servidor: cuenta como éxito
      await quitarRegistroColaEnvio(reg.clave);
      return 'ENVIADA';
    }

    if (resp.status === 400 || resp.status === 403 || resp.status === 404) {
      const body = (await resp.json().catch(() => null)) as unknown;
      const msg = extraerMensajeErrorServidor(body, 'No se pudo anular la venta en el servidor.');
      await guardarRegistroColaEnvio({
        ...reg,
        estado: 'rechazada',
        error: msg,
        intentos: reg.intentos + 1,
      });
      return 'RECHAZADA';
    }

    if (resp.status === 429 || resp.status >= 500 || !resp.ok) {
      await guardarRegistroColaEnvio({
        ...reg,
        intentos: reg.intentos + 1,
      });
      return 'REINTENTAR';
    }

    await quitarRegistroColaEnvio(reg.clave);
    return 'ENVIADA';
  } catch {
    await guardarRegistroColaEnvio({
      ...reg,
      intentos: reg.intentos + 1,
    });
    return 'REINTENTAR';
  }
}

async function enviarMovimientoCola(
  reg: RegistroColaEnvio,
  corteEn: string
): Promise<'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO'> {
  const movId = reg.mov_id ?? reg.venta_id;
  const mov = await leerMovimientoLocal(movId);
  if (!mov || !esTipoMovimientoManualSincronizable(mov.tipo)) {
    await quitarRegistroColaEnvio(reg.clave);
    return 'SALTADA';
  }

  const corteMs = Date.parse(corteEn);
  const movMs = Date.parse(mov.creado_en);
  if (Number.isFinite(corteMs) && Number.isFinite(movMs) && movMs <= corteMs) {
    await quitarRegistroColaEnvio(reg.clave);
    await quitarRegistroColaEnvio(claveCola('anular_mov', movId));
    return 'SALTADA';
  }

  const payload: Record<string, unknown> = {
    id: mov.id,
    tipo: mov.tipo,
    producto_id: mov.producto_id,
    cantidad_milesimas: mov.cantidad_milesimas,
    lote: mov.lote,
    fecha_vencimiento: mov.fecha_vencimiento ?? null,
    moneda: mov.moneda,
    importe_centavos: mov.importe_centavos,
    tasa_usada_cup_centavos: mov.tasa_usada_cup_centavos,
    nota: formatearNotaMovimiento(mov.tipo, mov.nota),
    creado_en: mov.creado_en,
  };
  if (mov.tipo === 'AJUSTE_CONTEO') {
    payload.signo = mov.signo;
  }

  try {
    const resp = await apiFetch('/movimientos', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (resp.status === 401) {
      notificarSesionExpirada('Inicia sesión de nuevo para enviar los envíos pendientes');
      return 'NO_AUTORIZADO';
    }

    if (resp.status === 400 || resp.status === 403 || resp.status === 409) {
      const body = (await resp.json().catch(() => null)) as unknown;
      const msg = extraerMensajeErrorServidor(
        body,
        resp.status === 409
          ? 'Conflicto al registrar el movimiento en el servidor.'
          : 'Movimiento rechazado por el servidor.'
      );
      await guardarRegistroColaEnvio({
        ...reg,
        estado: 'rechazada',
        error: msg,
        intentos: reg.intentos + 1,
      });
      return 'RECHAZADA';
    }

    if (resp.status === 429 || resp.status >= 500 || !resp.ok) {
      await guardarRegistroColaEnvio({
        ...reg,
        intentos: reg.intentos + 1,
      });
      return 'REINTENTAR';
    }

    const body = (await resp.json().catch(() => null)) as {
      id?: unknown;
      alertas?: unknown;
      duplicada?: unknown;
      duplicado?: unknown;
    } | null;

    if (body && Array.isArray(body.alertas) && body.alertas.length > 0) {
      await guardarAlertasServidor(mov.id, body.alertas);
    }
    await quitarRegistroColaEnvio(reg.clave);
    return 'ENVIADA';
  } catch {
    await guardarRegistroColaEnvio({
      ...reg,
      intentos: reg.intentos + 1,
    });
    return 'REINTENTAR';
  }
}

async function enviarAnulacionMovCola(
  reg: RegistroColaEnvio,
  corteEn: string
): Promise<'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO'> {
  const movId = reg.mov_id ?? reg.venta_id;
  const movPendiente = await leerRegistroColaEnvio(claveCola('mov', movId));
  if (movPendiente) {
    // El movimiento original aún está en cola; esperar hasta que se envíe primero
    return 'SALTADA';
  }

  const mov = await leerMovimientoLocal(movId);
  if (!mov || mov.tipo === 'VENTA' || mov.tipo === 'REINGRESO_ANULACION') {
    await quitarRegistroColaEnvio(reg.clave);
    return 'SALTADA';
  }

  const corteMs = Date.parse(corteEn);
  const movMs = Date.parse(mov.creado_en);
  if (Number.isFinite(corteMs) && Number.isFinite(movMs) && movMs <= corteMs) {
    // Anterior al corte (nunca se envió al servidor); queda solo local
    await quitarRegistroColaEnvio(reg.clave);
    return 'SALTADA';
  }

  const motivo =
    reg.motivo?.trim() || mov.anulacion?.motivo?.trim() || 'Anulada por el dueño';

  try {
    const resp = await apiFetch(`/movimientos/${encodeURIComponent(movId)}/anular`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ motivo }),
    });

    if (resp.status === 401) {
      notificarSesionExpirada('Inicia sesión de nuevo para enviar los envíos pendientes');
      return 'NO_AUTORIZADO';
    }

    if (resp.status === 409) {
      // Ya estaba anulado en el servidor: cuenta como éxito
      await quitarRegistroColaEnvio(reg.clave);
      return 'ENVIADA';
    }

    if (resp.status === 400 || resp.status === 403 || resp.status === 404) {
      const body = (await resp.json().catch(() => null)) as unknown;
      const msg = extraerMensajeErrorServidor(
        body,
        'No se pudo anular el movimiento en el servidor.'
      );
      await guardarRegistroColaEnvio({
        ...reg,
        estado: 'rechazada',
        error: msg,
        intentos: reg.intentos + 1,
      });
      return 'RECHAZADA';
    }

    if (resp.status === 429 || resp.status >= 500 || !resp.ok) {
      await guardarRegistroColaEnvio({
        ...reg,
        intentos: reg.intentos + 1,
      });
      return 'REINTENTAR';
    }

    await quitarRegistroColaEnvio(reg.clave);
    return 'ENVIADA';
  } catch {
    await guardarRegistroColaEnvio({
      ...reg,
      intentos: reg.intentos + 1,
    });
    return 'REINTENTAR';
  }
}

async function procesarColaEnvio(): Promise<{
  huboCambiosLocales: boolean;
  noAutorizado: boolean;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { huboCambiosLocales: false, noAutorizado: false };
  }
  if (!leerSesionServidor()?.token) {
    return { huboCambiosLocales: false, noAutorizado: false };
  }

  const corteRes = await verificarOCrearCorteDesdeStockSiFalta();
  if (corteRes.noAutorizado) {
    return { huboCambiosLocales: false, noAutorizado: true };
  }
  if (!corteRes.corteEn) {
    return { huboCambiosLocales: false, noAutorizado: false };
  }

  const cola = await listarColaEnvio();
  const pendientes = cola.filter((r) => r.estado === 'pendiente');
  let huboCambiosLocales = false;

  for (const reg of pendientes) {
    let res: 'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO';
    if (reg.tipo === 'venta') {
      res = await enviarVentaCola(reg, corteRes.corteEn);
    } else if (reg.tipo === 'anular') {
      res = await enviarAnulacionCola(reg);
    } else if (reg.tipo === 'mov') {
      res = await enviarMovimientoCola(reg, corteRes.corteEn);
    } else {
      res = await enviarAnulacionMovCola(reg, corteRes.corteEn);
    }

    if (res === 'NO_AUTORIZADO') {
      return { huboCambiosLocales, noAutorizado: true };
    }
    if (res === 'REINTENTAR') {
      break;
    }
    if (res === 'ENVIADA') {
      huboCambiosLocales = true;
    }
  }

  return { huboCambiosLocales, noAutorizado: false };
}

export async function reintentarEnvioRechazado(clave: string): Promise<void> {
  const reg = await leerRegistroColaEnvio(clave);
  if (!reg) return;

  await guardarRegistroColaEnvio({
    ...reg,
    estado: 'pendiente',
    error: null,
  });
  await emitirEstadoSync();

  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (!leerSesionServidor()?.token) return;

  await (colaPush = colaPush
    .catch(() => undefined)
    .then(async () => {
      encolandoSync = true;
      await emitirEstadoSync();
      let huboCambios = false;
      try {
        const res = await procesarColaEnvio();
        huboCambios = res.huboCambiosLocales;
      } finally {
        encolandoSync = false;
        await emitirEstadoSync();
        if (huboCambios) {
          emitirDatosActualizados();
        }
      }
    }));
}

async function bajarCambiosDelServidor(): Promise<{
  ok: boolean;
  noAutorizado: boolean;
  huboCambiosLocales: boolean;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, noAutorizado: false, huboCambiosLocales: false };
  }
  if (!leerSesionServidor()?.token) {
    return { ok: false, noAutorizado: false, huboCambiosLocales: false };
  }

  let huboCambiosLocales = false;

  try {
    const pendientesSet = await obtenerClavesPendientesSet();

    // 1. Bajar configuración global
    const respCfg = await apiFetch('/docs/config/global', {
      method: 'GET',
      cache: 'no-store',
    });

    if (respCfg.status === 401) {
      return { ok: false, noAutorizado: true, huboCambiosLocales };
    }

    if (respCfg.ok) {
      const docCfg = (await respCfg.json().catch(() => null)) as {
        id?: unknown;
        version?: unknown;
        actualizado_en?: unknown;
        data?: unknown;
      } | null;

      if (docCfg && docCfg.data && typeof docCfg.data === 'object') {
        const cfgData = docCfg.data as Record<string, unknown>;
        const cfgVersion =
          typeof docCfg.version === 'number' && Number.isFinite(docCfg.version)
            ? docCfg.version
            : 1;
        const cfgIso =
          typeof docCfg.actualizado_en === 'string' ? docCfg.actualizado_en : null;

        if (!pendientesSet.has(claveDoc('config', 'global'))) {
          await guardarVersionSync({
            clave: claveDoc('config', 'global'),
            tipo: 'config',
            id: 'global',
            version: cfgVersion,
            actualizado_en: cfgIso,
            ultimo_dato: cfgData,
          });
          const cambioCfg = await guardarConfigLocalmente(cfgData);
          if (cambioCfg) huboCambiosLocales = true;
        }
      }
    } else if (respCfg.status !== 404) {
      return { ok: false, noAutorizado: false, huboCambiosLocales };
    }

    // 2. Bajar productos
    const respProds = await apiFetch('/docs/producto', {
      method: 'GET',
      cache: 'no-store',
    });

    if (respProds.status === 401) {
      return { ok: false, noAutorizado: true, huboCambiosLocales };
    }

    if (!respProds.ok) {
      if (respProds.status !== 404) {
        return { ok: false, noAutorizado: false, huboCambiosLocales };
      }
    } else {
      const bodyProds = (await respProds.json().catch(() => null)) as {
        docs?: Array<{
          id?: unknown;
          version?: unknown;
          actualizado_en?: unknown;
          data?: unknown;
        }>;
      } | null;

      const docs = Array.isArray(bodyProds?.docs) ? bodyProds.docs : [];
      const pendientesDespues = await obtenerClavesPendientesSet();

      if (docs.length > 0) {
        const dbApp = await abrirDB();
        const dbSync = await abrirSyncDB();

        const txApp = dbApp.transaction([APP_STORE_PRODUCTOS], 'readwrite');
        const storeApp = txApp.objectStore(APP_STORE_PRODUCTOS);
        const locales = await reqToPromise<Producto[]>(storeApp.getAll());
        const mapaLocales = new Map(locales.map((p) => [p.id, p]));

        const txSync = dbSync.transaction([STORE_VERSIONES], 'readwrite');
        const storeSync = txSync.objectStore(STORE_VERSIONES);

        for (const doc of docs) {
          if (!doc || typeof doc.id !== 'string' || !doc.id) continue;
          if (!doc.data || typeof doc.data !== 'object') continue;
          const prodId = doc.id;
          if (pendientesDespues.has(claveDoc('producto', prodId))) {
            continue;
          }

          const prodData = doc.data as Record<string, unknown>;
          const prodVersion =
            typeof doc.version === 'number' && Number.isFinite(doc.version)
              ? doc.version
              : 1;
          const prodIso =
            typeof doc.actualizado_en === 'string' ? doc.actualizado_en : null;

          storeSync.put({
            clave: claveDoc('producto', prodId),
            tipo: 'producto',
            id: prodId,
            version: prodVersion,
            actualizado_en: prodIso,
            ultimo_dato: prodData,
          } satisfies RegistroVersionSync);

          const actual = mapaLocales.get(prodId);
          const fusionado = fusionarProductoRemoto(prodId, prodData, actual);
          if (!actual || !sonIgualesCanonico(actual, fusionado)) {
            storeApp.put(fusionado);
            mapaLocales.set(prodId, fusionado);
            huboCambiosLocales = true;
          }
        }

        await Promise.all([txDone(txApp), txDone(txSync)]);
      }
    }

    guardarUltimaBajadaEn(new Date().toISOString());
    return { ok: true, noAutorizado: false, huboCambiosLocales };
  } catch {
    return { ok: false, noAutorizado: false, huboCambiosLocales };
  }
}

export function sincronizarConServidor(usuario?: UsuarioSesion | null): Promise<void> {
  if (sincronizandoAhora) {
    return colaPush;
  }

  colaPush = colaPush
    .catch(() => undefined)
    .then(async () => {
      if (!usuario) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await emitirEstadoSync();
        return;
      }
      if (!leerSesionServidor()?.token) {
        await emitirEstadoSync();
        return;
      }

      sincronizandoAhora = true;
      await emitirEstadoSync();

      let huboCambiosTotales = false;
      try {
        const pushRes = await enviarColaPendientes(usuario);
        if (pushRes.huboCambiosLocales) huboCambiosTotales = true;
        if (pushRes.noAutorizado) return;

        const pullRes = await bajarCambiosDelServidor();
        if (pullRes.huboCambiosLocales) huboCambiosTotales = true;
        if (pullRes.noAutorizado) return;

        const ventasRes = await procesarColaEnvio();
        if (ventasRes.huboCambiosLocales) huboCambiosTotales = true;
      } finally {
        sincronizandoAhora = false;
        await emitirEstadoSync();
        if (huboCambiosTotales) {
          emitirDatosActualizados();
        }
      }
    });

  return colaPush;
}

export async function notificarCambioLocalSync(params: {
  tipo: TipoDocSync | TipoColaEnvio;
  ids: string[];
  motivo?: string;
  usuario?: UsuarioSesion | null;
}): Promise<void> {
  const idsUnicos = Array.from(new Set(params.ids.filter(Boolean)));
  if (idsUnicos.length === 0) return;

  if (params.tipo === 'venta') {
    if (!params.usuario && !leerSesionServidor()?.token) return;
    const corteEn = await leerCorteEn();
    const corteMs = corteEn ? Date.parse(corteEn) : NaN;

    let huboEncolado = false;
    for (const ventaId of idsUnicos) {
      const { venta } = await leerDatosLocalesVenta(ventaId);
      if (!venta) continue;
      if (Number.isFinite(corteMs) && Date.parse(venta.creado_en) <= corteMs) {
        continue;
      }
      await guardarRegistroColaEnvio({
        clave: claveCola('venta', ventaId),
        tipo: 'venta',
        venta_id: ventaId,
        creado_en: venta.creado_en,
        estado: 'pendiente',
        error: null,
        intentos: 0,
      });
      huboEncolado = true;
    }

    if (!huboEncolado) return;
    await emitirEstadoSync();

    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!leerSesionServidor()?.token) return;

    colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio();
          huboCambios = res.huboCambiosLocales;
        } finally {
          encolandoSync = false;
          await emitirEstadoSync();
          if (huboCambios) {
            emitirDatosActualizados();
          }
        }
      });
    return;
  }

  if (params.tipo === 'anular') {
    if (!params.usuario && !leerSesionServidor()?.token) return;

    let huboEncolado = false;
    for (const ventaId of idsUnicos) {
      const [folioServidor, ventaEnCola] = await Promise.all([
        leerFolioServidor(ventaId),
        leerRegistroColaEnvio(claveCola('venta', ventaId)),
      ]);
      if (folioServidor === null && !ventaEnCola) {
        continue;
      }
      await guardarRegistroColaEnvio({
        clave: claveCola('anular', ventaId),
        tipo: 'anular',
        venta_id: ventaId,
        creado_en: new Date().toISOString(),
        estado: 'pendiente',
        error: null,
        intentos: 0,
        motivo: params.motivo,
      });
      huboEncolado = true;
    }

    if (!huboEncolado) return;
    await emitirEstadoSync();

    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!leerSesionServidor()?.token) return;

    colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio();
          huboCambios = res.huboCambiosLocales;
        } finally {
          encolandoSync = false;
          await emitirEstadoSync();
          if (huboCambios) {
            emitirDatosActualizados();
          }
        }
      });
    return;
  }

  if (params.tipo === 'mov') {
    if (!params.usuario && !leerSesionServidor()?.token) return;
    const corteEn = await leerCorteEn();
    const corteMs = corteEn ? Date.parse(corteEn) : NaN;

    let huboEncolado = false;
    for (const movId of idsUnicos) {
      const mov = await leerMovimientoLocal(movId);
      if (!mov || !esTipoMovimientoManualSincronizable(mov.tipo)) continue;
      if (Number.isFinite(corteMs) && Date.parse(mov.creado_en) <= corteMs) {
        continue;
      }
      await guardarRegistroColaEnvio({
        clave: claveCola('mov', movId),
        tipo: 'mov',
        venta_id: movId,
        mov_id: movId,
        creado_en: mov.creado_en,
        estado: 'pendiente',
        error: null,
        intentos: 0,
      });
      huboEncolado = true;
    }

    if (!huboEncolado) return;
    await emitirEstadoSync();

    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!leerSesionServidor()?.token) return;

    colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio();
          huboCambios = res.huboCambiosLocales;
        } finally {
          encolandoSync = false;
          await emitirEstadoSync();
          if (huboCambios) {
            emitirDatosActualizados();
          }
        }
      });
    return;
  }

  if (params.tipo === 'anular_mov') {
    if (!params.usuario && !leerSesionServidor()?.token) return;
    const corteEn = await leerCorteEn();
    const corteMs = corteEn ? Date.parse(corteEn) : NaN;

    let huboEncolado = false;
    for (const movId of idsUnicos) {
      const [mov, movEnCola] = await Promise.all([
        leerMovimientoLocal(movId),
        leerRegistroColaEnvio(claveCola('mov', movId)),
      ]);
      if (!mov || mov.tipo === 'VENTA' || mov.tipo === 'REINGRESO_ANULACION') {
        continue;
      }
      if (Number.isFinite(corteMs)) {
        if (Date.parse(mov.creado_en) <= corteMs) {
          continue;
        }
      } else if (!movEnCola) {
        continue;
      }

      await guardarRegistroColaEnvio({
        clave: claveCola('anular_mov', movId),
        tipo: 'anular_mov',
        venta_id: movId,
        mov_id: movId,
        creado_en: mov.anulacion?.anulado_en ?? new Date().toISOString(),
        estado: 'pendiente',
        error: null,
        intentos: 0,
        motivo: params.motivo,
      });
      huboEncolado = true;
    }

    if (!huboEncolado) return;
    await emitirEstadoSync();

    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!leerSesionServidor()?.token) return;

    colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio();
          huboCambios = res.huboCambiosLocales;
        } finally {
          encolandoSync = false;
          await emitirEstadoSync();
          if (huboCambios) {
            emitirDatosActualizados();
          }
        }
      });
    return;
  }

  if (!puedeUsuarioSubir(params.usuario)) return;

  await encolarPendientes(params.tipo, idsUnicos);
  await emitirEstadoSync();

  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (!leerSesionServidor()?.token) return;

  const usuarioActivo = params.usuario;
  colaPush = colaPush
    .catch(() => undefined)
    .then(async () => {
      encolandoSync = true;
      await emitirEstadoSync();
      let huboCambios = false;
      try {
        const res = await enviarColaPendientes(usuarioActivo);
        huboCambios = res.huboCambiosLocales;
      } finally {
        encolandoSync = false;
        await emitirEstadoSync();
        if (huboCambios) {
          emitirDatosActualizados();
        }
      }
    });
}

export async function subirCatalogoInicial(
  usuario: UsuarioSesion,
  onProgreso?: (progreso: ProgresoSubidaCatalogo) => void
): Promise<ResultadoSubidaCatalogo> {
  if (usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede subir el catálogo al servidor.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Necesitas conexión a internet para subir el catálogo.');
  }
  if (!leerSesionServidor()?.token) {
    throw new Error('Tu sesión expiró. Vuelve a entrar.');
  }

  const db = await abrirDB();
  const tx = db.transaction([APP_STORE_CONFIGURACION, APP_STORE_PRODUCTOS], 'readonly');
  const [config, productos] = await Promise.all([
    reqToPromise<Configuracion | undefined>(tx.objectStore(APP_STORE_CONFIGURACION).get('global')),
    reqToPromise<Producto[]>(tx.objectStore(APP_STORE_PRODUCTOS).getAll()),
  ]);

  const tareas: Array<{ tipo: TipoDocSync; id: string; nombre: string }> = [];
  if (config) {
    tareas.push({ tipo: 'config', id: 'global', nombre: 'Configuración y tasas' });
  }
  for (const prod of productos) {
    tareas.push({ tipo: 'producto', id: prod.id, nombre: prod.nombre });
  }

  const total = tareas.length;
  let subidos = 0;
  let yaExistian = 0;
  let errores = 0;
  let huboActualizacionDesdeServidor = false;

  await colaPush.catch(() => undefined);

  sincronizandoAhora = true;
  await emitirEstadoSync();

  try {
    for (let i = 0; i < tareas.length; i++) {
      const t = tareas[i];
      onProgreso?.({
        actual: i + 1,
        total,
        nombreActual: t.nombre,
      });

      const res = await enviarDocumentoAlServidor({
        tipo: t.tipo,
        id: t.id,
        forzarVersionCero: true,
        silenciarAvisoConflicto: true,
      });

      if (res.estado === 'NO_AUTORIZADO') {
        throw new Error('Tu sesión expiró. Vuelve a entrar.');
      }
      if (res.estado === 'PROHIBIDO') {
        throw new Error('No tienes permiso para cambiar esto');
      }
      if (res.estado === 'OK') {
        subidos++;
      } else if (res.estado === 'CONFLICTO') {
        yaExistian++;
        huboActualizacionDesdeServidor = true;
      } else if (res.estado === 'ERROR_RED') {
        errores++;
      }
    }

    if (subidos > 0 || yaExistian > 0) {
      guardarUltimaBajadaEn(new Date().toISOString());
    }
  } finally {
    sincronizandoAhora = false;
    await emitirEstadoSync();
    if (huboActualizacionDesdeServidor) {
      emitirDatosActualizados();
    }
  }

  return { total, subidos, yaExistian, errores };
}

export async function subirInventarioInicial(
  usuario: UsuarioSesion,
  onProgreso?: (progreso: ProgresoSubidaCatalogo) => void
): Promise<ResultadoSubidaCatalogo> {
  if (usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede subir el inventario inicial.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Necesitas conexión a internet para subir el inventario inicial.');
  }
  if (!leerSesionServidor()?.token) {
    throw new Error('Tu sesión expiró. Vuelve a entrar.');
  }

  const db = await abrirDB();
  const tx = db.transaction([APP_STORE_PRODUCTOS, APP_STORE_MOVIMIENTOS_INVENTARIO], 'readonly');
  const [productos, movimientos] = await Promise.all([
    reqToPromise<Producto[]>(tx.objectStore(APP_STORE_PRODUCTOS).getAll()),
    reqToPromise<MovimientoInventario[]>(
      tx.objectStore(APP_STORE_MOVIMIENTOS_INVENTARIO).getAll()
    ),
  ]);

  const nombreProductoPorId = new Map(productos.map((p) => [p.id, p.nombre]));
  const lotesMapa = calcularLotesPorProducto(movimientos);
  const lotesPositivos: Array<{
    producto_id: string;
    lote: string;
    cantidad_milesimas: number;
    fecha_vencimiento: string | null;
    nombreDisplay: string;
  }> = [];

  for (const [productoId, lotes] of lotesMapa.entries()) {
    const nombre = nombreProductoPorId.get(productoId) ?? productoId;
    for (const lote of lotes) {
      if (lote.cantidad_milesimas > 0) {
        lotesPositivos.push({
          producto_id: lote.producto_id,
          lote: lote.lote,
          cantidad_milesimas: lote.cantidad_milesimas,
          fecha_vencimiento: lote.fecha_vencimiento,
          nombreDisplay: `${nombre} (${lote.lote})`,
        });
      }
    }
  }

  const total = lotesPositivos.length;
  let subidos = 0;
  let yaExistian = 0;
  let errores = 0;

  await colaPush.catch(() => undefined);

  sincronizandoAhora = true;
  await emitirEstadoSync();

  try {
    for (let i = 0; i < lotesPositivos.length; i++) {
      const item = lotesPositivos[i];
      onProgreso?.({
        actual: i + 1,
        total,
        nombreActual: item.nombreDisplay,
      });

      const hash = await sha256Hex(`${item.producto_id}|${item.lote}`);
      const movId = `ini-${hash.slice(0, 40)}`;
      const ahoraIso = new Date().toISOString();

      try {
        const resp = await apiFetch('/movimientos', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            id: movId,
            tipo: 'ENTRADA',
            producto_id: item.producto_id,
            cantidad_milesimas: item.cantidad_milesimas,
            lote: item.lote,
            fecha_vencimiento: item.fecha_vencimiento ?? null,
            moneda: 'CUP',
            importe_centavos: 0,
            nota: 'Inventario inicial',
            creado_en: ahoraIso,
          }),
        });

        if (resp.status === 401) {
          throw new Error('Tu sesión expiró. Vuelve a entrar.');
        }
        if (resp.status === 403) {
          throw new Error('No tienes permiso para subir el inventario inicial.');
        }
        if (resp.status === 409) {
          yaExistian++;
          continue;
        }
        if (!resp.ok) {
          errores++;
          continue;
        }

        const body = (await resp.json().catch(() => null)) as {
          duplicado?: unknown;
          duplicada?: unknown;
        } | null;
        if (body && (body.duplicado === true || body.duplicada === true)) {
          yaExistian++;
        } else {
          subidos++;
        }
      } catch (err) {
        if (
          err instanceof Error &&
          (err.message.includes('sesión') || err.message.includes('permiso'))
        ) {
          throw err;
        }
        errores++;
      }
    }

    if (errores === 0) {
      await guardarCorteEn(new Date().toISOString());
      await marcarInventarioInicialSubido();
      emitirDatosActualizados();
    }
  } finally {
    sincronizandoAhora = false;
    await emitirEstadoSync();
  }

  return { total, subidos, yaExistian, errores };
}

// Registrar el manejador en indexedDb.ts sin crear dependencias circulares
registrarHandlerCambioSync(notificarCambioLocalSync);
