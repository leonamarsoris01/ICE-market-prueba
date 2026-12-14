import { abrirDB, registrarHandlerCambioSync } from '../db/indexedDb';
import { calcularLotesPorProducto } from './calculos';
import { generarId, sha256Hex } from './crypto';
import { obtenerFechaHoraLocal } from './dinero';
import { leerDesfaseReloj } from './reloj';
import {
  apiFetch,
  leerSesionServidor,
  notificarSesionExpirada,
  sesionServidorVencida,
} from './servidor';
import type {
  Configuracion,
  DatosAnulacion,
  FormaPago,
  Moneda,
  MontosPorMoneda,
  MovimientoInventario,
  MovimientoTurnoCaja,
  PagoVenta,
  Producto,
  RolUsuario,
  TasasDetallePorMoneda,
  TasasSnapshot,
  TipoMovimientoInventario,
  TipoMovimientoTurnoCaja,
  TurnoActualLocal,
  UltimoCierreTurno,
  UnidadMedida,
  UsuarioSesion,
  Venta,
  VentaItem,
  VueltoVenta,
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
const AJUSTE_CORTE_IDS = 'corte_ids_previos';
const AJUSTE_INVENTARIO_INICIAL_SUBIDO = 'inventario_inicial_subido';
const AJUSTE_MOV_SEQ = 'mov_seq';
const AJUSTE_ANUL_SEQ = 'anul_seq';
const AJUSTE_TURNO_ACTUAL_PREFIJO = 'turno_actual:';
const AJUSTE_ULTIMO_CIERRE_PREFIJO = 'ultimo_cierre:';

export type TipoDocSync = 'config' | 'producto';
export type TipoColaEnvio =
  | 'venta'
  | 'anular'
  | 'mov'
  | 'anular_mov'
  | 'abrir_turno'
  | 'mov_caja'
  | 'cerrar_turno';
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
  turno_id?: string;
  usuario_id?: string;
  payload_caja?: Record<string, unknown>;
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
  valor: unknown;
}

export interface EstadoSync {
  sincronizando: boolean;
  pendientes: number;
  ventasPendientes: number;
  movimientosPendientes: number;
  cajaPendientes: number;
  cierreCajaPendiente: boolean;
  enviosRechazados: number;
  ultimaBajadaEn: string | null;
  tieneCorte: boolean;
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

export interface DiferenciaTotalProductoServidor {
  producto_id: string;
  producto_nombre: string;
  unidad: UnidadMedida;
  local_milesimas: number;
  servidor_milesimas: number;
}

export interface DiferenciaStockServidor {
  producto_id: string;
  producto_nombre: string;
  unidad: UnidadMedida;
  lote: string;
  local_milesimas: number;
  servidor_milesimas: number;
}

export interface ResultadoComparacionStock {
  coincide: boolean;
  totalesCoinciden: boolean;
  diferenciasTotales: DiferenciaTotalProductoServidor[];
  diferencias: DiferenciaStockServidor[];
}

let syncDbPromise: Promise<IDBDatabase> | null = null;
let sincronizandoAhora = false;
let encolandoSync = false;
let revisionCajaLocal = 0;
let enviosCajaEnVuelo = 0;
let colaPush: Promise<void> = Promise.resolve();
let bajandoInventarioPromise: Promise<{
  ok: boolean;
  noAutorizado: boolean;
  huboCambiosLocales: boolean;
}> | null = null;
let bajandoVentasPromise: Promise<{
  ok: boolean;
  noAutorizado: boolean;
  huboCambiosLocales: boolean;
}> | null = null;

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

/**
 * El "corte" separa lo que ya cubre el inventario inicial subido (no se reenvía) de lo nuevo (sí se envía).
 * Se decide por IDENTIFICADOR, nunca comparando relojes: así un reloj mal puesto no puede hacer que una
 * venta nueva se descarte. Si el corte es antiguo (sin lista de ids), se calcula una vez con la fecha.
 */
interface InfoCorte {
  corteEn: string | null;
  idsPrevios: Set<string> | null;
}

async function leerIdsPreviosAlCorte(): Promise<Set<string> | null> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readonly');
  const reg = await reqToPromise<RegistroAjusteSync | undefined>(
    tx.objectStore(STORE_AJUSTES).get(AJUSTE_CORTE_IDS)
  );
  if (!reg || !Array.isArray(reg.valor)) return null;
  return new Set((reg.valor as unknown[]).filter((x): x is string => typeof x === 'string'));
}

async function listarIdsLocalesAnterioresA(corteMs: number | null): Promise<string[]> {
  const dbApp = await abrirDB();
  const txApp = dbApp.transaction([APP_STORE_VENTAS, APP_STORE_MOVIMIENTOS_INVENTARIO], 'readonly');
  const [ventas, movs] = await Promise.all([
    reqToPromise<Venta[]>(txApp.objectStore(APP_STORE_VENTAS).getAll()),
    reqToPromise<MovimientoInventario[]>(txApp.objectStore(APP_STORE_MOVIMIENTOS_INVENTARIO).getAll()),
  ]);
  const ids: string[] = [];
  const entra = (creadoEn: string) => {
    if (corteMs === null) return true;
    const ms = Date.parse(creadoEn);
    return Number.isFinite(ms) && ms <= corteMs;
  };
  for (const v of ventas) if (entra(v.creado_en)) ids.push(v.id);
  for (const m of movs) if (entra(m.creado_en)) ids.push(m.id);
  return ids;
}

async function leerInfoCorte(): Promise<InfoCorte> {
  const corteEn = await leerCorteEn();
  if (!corteEn) return { corteEn: null, idsPrevios: null };
  let ids = await leerIdsPreviosAlCorte();
  if (ids === null) {
    // Corte antiguo: se fija una sola vez la lista de ids que ya existían en ese momento
    ids = new Set(await listarIdsLocalesAnterioresA(Date.parse(corteEn)));
    const db = await abrirSyncDB();
    const tx = db.transaction([STORE_AJUSTES], 'readwrite');
    tx.objectStore(STORE_AJUSTES).put({
      clave: AJUSTE_CORTE_IDS,
      valor: Array.from(ids),
    } satisfies RegistroAjusteSync);
    await txDone(tx);
  }
  return { corteEn, idsPrevios: ids };
}

function esPrevioAlCorte(info: InfoCorte, id: string, creadoEn: string): boolean {
  if (!info.corteEn) return false;
  if (info.idsPrevios) return info.idsPrevios.has(id);
  const c = Date.parse(info.corteEn);
  const m = Date.parse(creadoEn);
  return Number.isFinite(c) && Number.isFinite(m) && m <= c;
}

async function depurarColaAnteriorACorte(idsPrevios: Set<string>): Promise<void> {
  if (idsPrevios.size === 0) return;
  const dbSync = await abrirSyncDB();
  const txCola = dbSync.transaction([STORE_COLA_ENVIO], 'readonly');
  const items = await reqToPromise<RegistroColaEnvio[]>(
    txCola.objectStore(STORE_COLA_ENVIO).getAll()
  );
  const clavesABorrar: string[] = [];
  for (const item of items) {
    if (item.tipo === 'venta' || item.tipo === 'anular') {
      if (idsPrevios.has(item.venta_id)) clavesABorrar.push(item.clave);
    } else if (item.tipo === 'mov' || item.tipo === 'anular_mov') {
      if (idsPrevios.has(item.mov_id ?? item.venta_id)) clavesABorrar.push(item.clave);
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

async function guardarCorteEn(iso: string, congelarPrevios: boolean): Promise<void> {
  // congelarPrevios=true: todo lo local existente ya está cubierto por el inventario inicial que se sube.
  // congelarPrevios=false: nada local es "previo"; todo lo pendiente debe enviarse.
  const idsPrevios = congelarPrevios ? await listarIdsLocalesAnterioresA(null) : [];
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readwrite');
  const store = tx.objectStore(STORE_AJUSTES);
  store.put({ clave: AJUSTE_CORTE_EN, valor: iso } satisfies RegistroAjusteSync);
  store.put({ clave: AJUSTE_CORTE_IDS, valor: idsPrevios } satisfies RegistroAjusteSync);
  await txDone(tx);
  await depurarColaAnteriorACorte(new Set(idsPrevios));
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

async function guardarFoliosServidorBatch(
  entries: Array<{ venta_id: string; folio: number }>
): Promise<void> {
  if (entries.length === 0) return;
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_FOLIOS_SERVIDOR], 'readwrite');
  const store = tx.objectStore(STORE_FOLIOS_SERVIDOR);
  const actuales = await reqToPromise<RegistroFolioServidor[]>(store.getAll());
  const folioActualPorId = new Map(actuales.map((r) => [r.venta_id, r.folio]));
  const ahora = new Date().toISOString();

  for (const entry of entries) {
    if (folioActualPorId.get(entry.venta_id) === entry.folio) continue;
    store.put({
      venta_id: entry.venta_id,
      folio: entry.folio,
      actualizado_en: ahora,
    } satisfies RegistroFolioServidor);
    folioActualPorId.set(entry.venta_id, entry.folio);
  }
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

const GRUPO_COLA: Record<TipoColaEnvio, number> = {
  abrir_turno: 0,
  venta: 1,
  mov: 1,
  mov_caja: 1,
  anular: 1,
  anular_mov: 1,
  cerrar_turno: 2,
};

const ORDEN_TIPO_COLA: Record<TipoColaEnvio, number> = {
  abrir_turno: 0,
  venta: 1,
  mov: 2,
  mov_caja: 3,
  anular: 4,
  anular_mov: 5,
  cerrar_turno: 6,
};

function esTipoCajaCola(tipo: TipoColaEnvio): boolean {
  return tipo === 'abrir_turno' || tipo === 'mov_caja' || tipo === 'cerrar_turno';
}

async function listarColaEnvio(): Promise<RegistroColaEnvio[]> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_COLA_ENVIO], 'readonly');
  const lista = await reqToPromise<RegistroColaEnvio[]>(
    tx.objectStore(STORE_COLA_ENVIO).getAll()
  );
  return lista.sort((a, b) => {
    const grp = GRUPO_COLA[a.tipo] - GRUPO_COLA[b.tipo];
    if (grp !== 0) return grp;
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
  cajaPendientes: number;
  cierreCajaPendiente: boolean;
  rechazadas: number;
}> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_COLA_ENVIO], 'readonly');
  const lista = await reqToPromise<RegistroColaEnvio[]>(
    tx.objectStore(STORE_COLA_ENVIO).getAll()
  );
  let ventasPendientes = 0;
  let movimientosPendientes = 0;
  let cajaPendientes = 0;
  let cierreCajaPendiente = false;
  let rechazadas = 0;
  for (const r of lista) {
    if (r.estado === 'rechazada') {
      rechazadas++;
    } else if (r.tipo === 'mov' || r.tipo === 'anular_mov') {
      movimientosPendientes++;
    } else if (esTipoCajaCola(r.tipo)) {
      cajaPendientes++;
      if (r.tipo === 'cerrar_turno') {
        cierreCajaPendiente = true;
      }
    } else {
      ventasPendientes++;
    }
  }
  return {
    ventasPendientes,
    movimientosPendientes,
    cajaPendientes,
    cierreCajaPendiente,
    rechazadas,
  };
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

export function etiquetaTipoMovimientoCajaTurno(tipo: TipoMovimientoTurnoCaja): string {
  switch (tipo) {
    case 'GASTO_NEGOCIO':
      return 'Gasto del negocio';
    case 'PAGO_PROVEEDOR':
      return 'Pago a proveedor';
    case 'ENTRADA_EFECTIVO':
      return 'Entrada de efectivo';
    case 'IMPUESTO':
      return 'Impuesto';
    case 'SALARIO':
      return 'Salario';
    case 'RETIRO_DUENO':
      return 'Retiro del dueño';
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
        if (r.tipo === 'abrir_turno') {
          return {
            entidadId: r.turno_id ?? r.venta_id,
            titulo: 'Caja · Abrir caja',
          };
        }
        if (r.tipo === 'mov_caja') {
          const payload = r.payload_caja ?? {};
          const tipoMov =
            typeof payload.tipo === 'string'
              ? etiquetaTipoMovimientoCajaTurno(payload.tipo as TipoMovimientoTurnoCaja)
              : 'Movimiento de caja';
          const moneda = typeof payload.moneda === 'string' ? payload.moneda : '';
          return {
            entidadId: r.mov_id ?? r.venta_id,
            titulo: moneda ? `Caja · ${tipoMov} (${moneda})` : `Caja · ${tipoMov}`,
          };
        }
        if (r.tipo === 'cerrar_turno') {
          return {
            entidadId: r.turno_id ?? r.venta_id,
            titulo: 'Caja · Cerrar caja',
          };
        }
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
  const [pendientes, colaConteo, corteEn] = await Promise.all([
    contarPendientesSync().catch(() => 0),
    contarColaEnvioPorEstado().catch(() => ({
      ventasPendientes: 0,
      movimientosPendientes: 0,
      cajaPendientes: 0,
      cierreCajaPendiente: false,
      rechazadas: 0,
    })),
    leerCorteEn().catch(() => null),
  ]);
  return {
    sincronizando: sincronizandoAhora || encolandoSync,
    pendientes,
    ventasPendientes: colaConteo.ventasPendientes,
    movimientosPendientes: colaConteo.movimientosPendientes,
    cajaPendientes: colaConteo.cajaPendientes,
    cierreCajaPendiente: colaConteo.cierreCajaPendiente,
    enviosRechazados: colaConteo.rechazadas,
    ultimaBajadaEn: leerUltimaBajadaEn(),
    tieneCorte: Boolean(corteEn),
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
      : localConfig?.redondeo_precio_cup === 1 ||
          localConfig?.redondeo_precio_cup === 5 ||
          localConfig?.redondeo_precio_cup === 10 ||
          localConfig?.redondeo_precio_cup === 50
        ? localConfig.redondeo_precio_cup
        : 5;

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
  const red = configLocal.redondeo_precio_cup;
  const redondeoOk = red === 1 || red === 5 || red === 10 || red === 50 ? red : 5;
  return {
    ...configLocal,
    redondeo_precio_cup: redondeoOk,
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
      const errBody = (await resp.json().catch(() => null)) as {
        error?: unknown;
        mensaje?: unknown;
        message?: unknown;
      } | null;
      const motivo =
        errBody && typeof errBody.error === 'string'
          ? errBody.error
          : errBody && typeof errBody.mensaje === 'string'
            ? errBody.mensaje
            : errBody && typeof errBody.message === 'string'
              ? errBody.message
              : '';
      if (resp.status >= 400 && resp.status < 500) {
        emitirAvisoSync({
          tipo: 'error',
          texto: `El servidor rechazó ${tipo === 'config' ? 'la configuración' : 'un cambio'} (código ${resp.status})${motivo ? `: ${motivo}` : ''}`,
        });
      }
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
      await guardarCorteEn(ahora, false);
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
  corte: InfoCorte
): Promise<'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO'> {
  const { venta, items, movimientos } = await leerDatosLocalesVenta(reg.venta_id);
  if (!venta) {
    await quitarRegistroColaEnvio(reg.clave);
    return 'SALTADA';
  }

  if (esPrevioAlCorte(corte, venta.id, venta.creado_en)) {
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
    ...(leerDesfaseReloj() !== null ? { desfase_reloj_s: leerDesfaseReloj() } : {}),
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
  corte: InfoCorte
): Promise<'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO'> {
  const movId = reg.mov_id ?? reg.venta_id;
  const mov = await leerMovimientoLocal(movId);
  if (!mov || !esTipoMovimientoManualSincronizable(mov.tipo)) {
    await quitarRegistroColaEnvio(reg.clave);
    return 'SALTADA';
  }

  if (esPrevioAlCorte(corte, mov.id, mov.creado_en)) {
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
  if (mov.tipo === 'ENTRADA' && mov.pago_caja) {
    payload.pago = mov.pago_caja;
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
  corte: InfoCorte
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

  if (esPrevioAlCorte(corte, mov.id, mov.creado_en)) {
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

function normalizarMontosPorMonedaSync(raw: unknown): MontosPorMoneda {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  return {
    CUP: enteroSync(obj?.CUP, 0),
    USD: enteroSync(obj?.USD, 0),
    EUR: enteroSync(obj?.EUR, 0),
    MLC: enteroSync(obj?.MLC, 0),
  };
}

function normalizarMontosPorMonedaSiPresente(raw: unknown): MontosPorMoneda | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.CUP !== 'number' &&
    typeof obj.USD !== 'number' &&
    typeof obj.EUR !== 'number' &&
    typeof obj.MLC !== 'number'
  ) {
    return null;
  }
  return normalizarMontosPorMonedaSync(obj);
}

function normalizarTipoMovimientoTurnoSync(raw: unknown): TipoMovimientoTurnoCaja {
  switch (raw) {
    case 'GASTO_NEGOCIO':
    case 'PAGO_PROVEEDOR':
    case 'ENTRADA_EFECTIVO':
    case 'IMPUESTO':
    case 'SALARIO':
    case 'RETIRO_DUENO':
      return raw;
    default:
      return 'GASTO_NEGOCIO';
  }
}

function normalizarMovimientosTurnoSync(rawLista: unknown): MovimientoTurnoCaja[] {
  if (!Array.isArray(rawLista)) return [];
  const res: MovimientoTurnoCaja[] = [];
  for (const item of rawLista) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !obj.id) continue;
    const creadoEn =
      typeof obj.creado_en === 'string' && Number.isFinite(Date.parse(obj.creado_en))
        ? obj.creado_en
        : new Date().toISOString();
    res.push({
      id: obj.id,
      tipo: normalizarTipoMovimientoTurnoSync(obj.tipo),
      moneda: normalizarMonedaSync(obj.moneda),
      importe_centavos: Math.max(0, enteroSync(obj.importe_centavos, 0)),
      nota: typeof obj.nota === 'string' ? obj.nota : '',
      creado_en: creadoEn,
      usuario_id: typeof obj.usuario_id === 'string' ? obj.usuario_id : undefined,
      usuario_nombre: typeof obj.usuario_nombre === 'string' ? obj.usuario_nombre : undefined,
      pendiente_envio: false,
    });
  }
  return res;
}

function normalizarTurnoServidor(
  raw: unknown,
  usuarioId: string
): TurnoActualLocal | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id) return null;

  const abiertoEn =
    typeof obj.abierto_en === 'string' && Number.isFinite(Date.parse(obj.abierto_en))
      ? obj.abierto_en
      : new Date().toISOString();
  const numero =
    typeof obj.numero === 'number' && Number.isFinite(obj.numero)
      ? Math.trunc(obj.numero)
      : null;

  return {
    id: obj.id,
    numero,
    usuario_id:
      typeof obj.usuario_id === 'string' && obj.usuario_id ? obj.usuario_id : usuarioId,
    abierto_en: abiertoEn,
    fondo: normalizarMontosPorMonedaSync(obj.fondo),
    estado: 'ABIERTO',
    movimientos: normalizarMovimientosTurnoSync(obj.movimientos),
    pendiente_envio: false,
  };
}

export async function leerTurnoActualLocal(
  usuarioId?: string | null
): Promise<TurnoActualLocal | null> {
  if (!usuarioId) return null;
  try {
    const db = await abrirSyncDB();
    const tx = db.transaction([STORE_AJUSTES], 'readonly');
    const reg = await reqToPromise<RegistroAjusteSync | undefined>(
      tx.objectStore(STORE_AJUSTES).get(`${AJUSTE_TURNO_ACTUAL_PREFIJO}${usuarioId}`)
    );
    if (!reg || !reg.valor || typeof reg.valor !== 'object') return null;
    const obj = reg.valor as Partial<TurnoActualLocal>;
    if (typeof obj.id !== 'string' || !obj.id) return null;
    return {
      id: obj.id,
      numero:
        typeof obj.numero === 'number' && Number.isFinite(obj.numero)
          ? Math.trunc(obj.numero)
          : null,
      usuario_id: typeof obj.usuario_id === 'string' && obj.usuario_id ? obj.usuario_id : usuarioId,
      abierto_en:
        typeof obj.abierto_en === 'string' && Number.isFinite(Date.parse(obj.abierto_en))
          ? obj.abierto_en
          : new Date().toISOString(),
      fondo: normalizarMontosPorMonedaSync(obj.fondo),
      estado: obj.estado === 'CERRANDO' ? 'CERRANDO' : 'ABIERTO',
      movimientos: Array.isArray(obj.movimientos)
        ? (obj.movimientos as MovimientoTurnoCaja[])
        : [],
      pendiente_envio: Boolean(obj.pendiente_envio),
    };
  } catch {
    return null;
  }
}

async function guardarTurnoActualLocal(
  usuarioId: string,
  turno: TurnoActualLocal | null
): Promise<void> {
  revisionCajaLocal++;
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readwrite');
  const store = tx.objectStore(STORE_AJUSTES);
  const clave = `${AJUSTE_TURNO_ACTUAL_PREFIJO}${usuarioId}`;
  if (!turno) {
    store.delete(clave);
  } else {
    store.put({ clave, valor: turno } satisfies RegistroAjusteSync);
  }
  await txDone(tx);
}

export async function leerUltimoCierreTurno(
  usuarioId?: string | null,
  rol?: RolUsuario | null
): Promise<UltimoCierreTurno | null> {
  if (!usuarioId || (rol !== 'DUENO' && rol !== 'ADMIN')) return null;
  try {
    const db = await abrirSyncDB();
    const tx = db.transaction([STORE_AJUSTES], 'readonly');
    const reg = await reqToPromise<RegistroAjusteSync | undefined>(
      tx.objectStore(STORE_AJUSTES).get(`${AJUSTE_ULTIMO_CIERRE_PREFIJO}${usuarioId}`)
    );
    if (!reg || !reg.valor || typeof reg.valor !== 'object') return null;
    const obj = reg.valor as Partial<UltimoCierreTurno>;
    if (typeof obj.turno_id !== 'string' || !obj.turno_id) return null;
    return {
      turno_id: obj.turno_id,
      turno_numero:
        typeof obj.turno_numero === 'number' && Number.isFinite(obj.turno_numero)
          ? Math.trunc(obj.turno_numero)
          : null,
      usuario_id: typeof obj.usuario_id === 'string' ? obj.usuario_id : usuarioId,
      cerrado_en:
        typeof obj.cerrado_en === 'string' && Number.isFinite(Date.parse(obj.cerrado_en))
          ? obj.cerrado_en
          : new Date().toISOString(),
      nota: typeof obj.nota === 'string' ? obj.nota : '',
      esperado: normalizarMontosPorMonedaSync(obj.esperado),
      contado: normalizarMontosPorMonedaSync(obj.contado),
      diferencia: normalizarMontosPorMonedaSync(obj.diferencia),
    };
  } catch {
    return null;
  }
}

async function guardarUltimoCierreTurno(
  usuarioId: string,
  cierre: UltimoCierreTurno
): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readwrite');
  tx.objectStore(STORE_AJUSTES).put({
    clave: `${AJUSTE_ULTIMO_CIERRE_PREFIJO}${usuarioId}`,
    valor: cierre,
  } satisfies RegistroAjusteSync);
  await txDone(tx);
}

export function tiposMovimientoPermitidosParaRol(
  rol: RolUsuario
): Array<{ id: TipoMovimientoTurnoCaja; label: string; signo: 1 | -1 }> {
  const base: Array<{ id: TipoMovimientoTurnoCaja; label: string; signo: 1 | -1 }> = [
    { id: 'GASTO_NEGOCIO', label: 'Gasto del negocio', signo: -1 },
    { id: 'PAGO_PROVEEDOR', label: 'Pago a proveedor', signo: -1 },
  ];
  if (rol === 'ADMIN') {
    return [
      ...base,
      { id: 'ENTRADA_EFECTIVO', label: 'Entrada de efectivo', signo: 1 },
      { id: 'IMPUESTO', label: 'Impuesto', signo: -1 },
    ];
  }
  if (rol === 'DUENO') {
    return [
      ...base,
      { id: 'ENTRADA_EFECTIVO', label: 'Entrada de efectivo', signo: 1 },
      { id: 'IMPUESTO', label: 'Impuesto', signo: -1 },
      { id: 'SALARIO', label: 'Salario', signo: -1 },
      { id: 'RETIRO_DUENO', label: 'Retiro del dueño', signo: -1 },
    ];
  }
  return base;
}

async function remapeoTurnoIdEnCola(
  oldTurnoId: string,
  newTurnoId: string,
  usuarioId: string
): Promise<void> {
  if (!oldTurnoId || !newTurnoId || oldTurnoId === newTurnoId) return;
  const cola = await listarColaEnvio();
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_COLA_ENVIO], 'readwrite');
  const store = tx.objectStore(STORE_COLA_ENVIO);

  for (const reg of cola) {
    if (reg.usuario_id && reg.usuario_id !== usuarioId) continue;
    if (reg.tipo === 'mov_caja' && reg.turno_id === oldTurnoId) {
      store.put({
        ...reg,
        turno_id: newTurnoId,
      } satisfies RegistroColaEnvio);
    } else if (reg.tipo === 'cerrar_turno' && reg.turno_id === oldTurnoId) {
      store.delete(reg.clave);
      store.put({
        ...reg,
        clave: claveCola('cerrar_turno', newTurnoId),
        venta_id: newTurnoId,
        turno_id: newTurnoId,
      } satisfies RegistroColaEnvio);
    }
  }
  await txDone(tx);
}

async function consultarTurnoActualServidor(): Promise<{
  ok: boolean;
  noAutorizado: boolean;
  rawTurno: unknown;
}> {
  try {
    const resp = await apiFetch('/turnos/actual', {
      method: 'GET',
      cache: 'no-store',
    });
    if (resp.status === 401) {
      notificarSesionExpirada('Tu sesión expiró. Vuelve a entrar.');
      return { ok: false, noAutorizado: true, rawTurno: null };
    }
    if (!resp.ok) {
      return { ok: false, noAutorizado: false, rawTurno: null };
    }
    const body = (await resp.json().catch(() => null)) as { turno?: unknown } | null;
    if (!body || typeof body !== 'object') {
      return { ok: false, noAutorizado: false, rawTurno: null };
    }
    return {
      ok: true,
      noAutorizado: false,
      rawTurno: body.turno ?? null,
    };
  } catch {
    return { ok: false, noAutorizado: false, rawTurno: null };
  }
}

async function consultarTurnoPorIdServidor(turnoId: string): Promise<
  | { status: 'NO_AUTORIZADO' }
  | { status: 'NO_ENCONTRADO' }
  | { status: 'INDETERMINADO' }
  | { status: 'OK'; estado: string; rawTurno: unknown }
> {
  try {
    const resp = await apiFetch(`/turnos/${encodeURIComponent(turnoId)}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (resp.status === 401) {
      notificarSesionExpirada('Tu sesión expiró. Vuelve a entrar.');
      return { status: 'NO_AUTORIZADO' };
    }
    if (resp.status === 404) {
      return { status: 'NO_ENCONTRADO' };
    }
    if (!resp.ok) {
      return { status: 'INDETERMINADO' };
    }
    const body = (await resp.json().catch(() => null)) as unknown;
    if (!body || typeof body !== 'object') {
      return { status: 'INDETERMINADO' };
    }
    const bodyObj = body as Record<string, unknown>;
    const rawTurno =
      bodyObj.turno && typeof bodyObj.turno === 'object' ? bodyObj.turno : bodyObj;
    const turnoObj = rawTurno as Record<string, unknown>;
    const estado =
      typeof turnoObj.estado === 'string' ? turnoObj.estado.trim().toUpperCase() : '';
    if (!estado) {
      return { status: 'INDETERMINADO' };
    }
    return {
      status: 'OK',
      estado,
      rawTurno,
    };
  } catch {
    return { status: 'INDETERMINADO' };
  }
}

async function hayOperacionesCajaEnCurso(usuarioId: string): Promise<boolean> {
  if (encolandoSync || enviosCajaEnVuelo > 0) return true;
  const cola = await listarColaEnvio();
  return cola.some(
    (r) =>
      esTipoCajaCola(r.tipo) &&
      r.estado === 'pendiente' &&
      (!r.usuario_id || r.usuario_id === usuarioId)
  );
}

async function enviarAbrirTurnoCola(
  reg: RegistroColaEnvio,
  usuario: UsuarioSesion | null
): Promise<'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO'> {
  const usuarioId = reg.usuario_id ?? usuario?.id ?? '';
  const payloadObj = reg.payload_caja ?? {};
  const turnoId =
    typeof payloadObj.id === 'string' && payloadObj.id
      ? payloadObj.id
      : reg.turno_id ?? reg.venta_id;
  const fondo = normalizarMontosPorMonedaSync(payloadObj.fondo);

  enviosCajaEnVuelo++;
  revisionCajaLocal++;
  try {
    const resp = await apiFetch('/turnos/abrir', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: turnoId,
        fondo,
      }),
    });

    if (resp.status === 401) {
      notificarSesionExpirada('Inicia sesión de nuevo para sincronizar la caja.');
      return 'NO_AUTORIZADO';
    }

    if (resp.status === 409) {
      const body409 = (await resp.json().catch(() => null)) as {
        turno_id?: unknown;
        detalles?: { turno_id?: unknown };
        turno?: unknown;
      } | null;

      const actualRes = await consultarTurnoActualServidor();
      if (actualRes.noAutorizado) return 'NO_AUTORIZADO';

      const adoptado = actualRes.ok
        ? normalizarTurnoServidor(actualRes.rawTurno, usuarioId)
        : null;

      if (adoptado && usuarioId) {
        const localPrev = await leerTurnoActualLocal(usuarioId);
        const idsServidor = new Set(adoptado.movimientos.map((m) => m.id));
        const movsPendientesLocal = (localPrev?.movimientos ?? []).filter(
          (m) => m.pendiente_envio && !idsServidor.has(m.id)
        );
        const hayCerrarPendiente = Boolean(
          await leerRegistroColaEnvio(claveCola('cerrar_turno', turnoId))
        );

        await remapeoTurnoIdEnCola(turnoId, adoptado.id, usuarioId);
        await guardarTurnoActualLocal(usuarioId, {
          ...adoptado,
          estado: hayCerrarPendiente ? 'CERRANDO' : 'ABIERTO',
          movimientos: [...adoptado.movimientos, ...movsPendientesLocal],
          pendiente_envio: false,
        });
        await quitarRegistroColaEnvio(reg.clave);
        return 'ENVIADA';
      }

      const fallbackTurnoId =
        typeof body409?.turno_id === 'string' && body409.turno_id
          ? body409.turno_id
          : typeof body409?.detalles?.turno_id === 'string' && body409.detalles.turno_id
            ? body409.detalles.turno_id
            : null;

      if (fallbackTurnoId && usuarioId) {
        const localPrev = await leerTurnoActualLocal(usuarioId);
        await remapeoTurnoIdEnCola(turnoId, fallbackTurnoId, usuarioId);
        if (localPrev) {
          await guardarTurnoActualLocal(usuarioId, {
            ...localPrev,
            id: fallbackTurnoId,
            pendiente_envio: false,
          });
        }
        await quitarRegistroColaEnvio(reg.clave);
        return 'ENVIADA';
      }

      await guardarRegistroColaEnvio({
        ...reg,
        intentos: reg.intentos + 1,
      });
      return 'REINTENTAR';
    }

    if (resp.status === 400 || resp.status === 403) {
      const body = (await resp.json().catch(() => null)) as unknown;
      const msg = extraerMensajeErrorServidor(body, 'No se pudo abrir la caja en el servidor.');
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

    const body = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
    const turnoObj =
      body && body.turno && typeof body.turno === 'object'
        ? (body.turno as Record<string, unknown>)
        : body;

    if (usuarioId) {
      const localActual = await leerTurnoActualLocal(usuarioId);
      if (localActual && localActual.id === turnoId) {
        const numeroSrv =
          turnoObj && typeof turnoObj.numero === 'number' && Number.isFinite(turnoObj.numero)
            ? Math.trunc(turnoObj.numero)
            : localActual.numero;
        const abiertoSrv =
          turnoObj &&
          typeof turnoObj.abierto_en === 'string' &&
          Number.isFinite(Date.parse(turnoObj.abierto_en))
            ? turnoObj.abierto_en
            : localActual.abierto_en;
        await guardarTurnoActualLocal(usuarioId, {
          ...localActual,
          numero: numeroSrv,
          abierto_en: abiertoSrv,
          pendiente_envio: false,
        });
      }
    }

    await quitarRegistroColaEnvio(reg.clave);
    return 'ENVIADA';
  } catch {
    await guardarRegistroColaEnvio({
      ...reg,
      intentos: reg.intentos + 1,
    });
    return 'REINTENTAR';
  } finally {
    revisionCajaLocal++;
    enviosCajaEnVuelo = Math.max(0, enviosCajaEnVuelo - 1);
  }
}

async function enviarMovimientoCajaCola(
  reg: RegistroColaEnvio,
  usuario: UsuarioSesion | null
): Promise<'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO'> {
  const usuarioId = reg.usuario_id ?? usuario?.id ?? '';
  const payloadObj = reg.payload_caja ?? {};
  const turnoId = reg.turno_id ?? '';
  const movId = reg.mov_id ?? reg.venta_id;

  if (!turnoId) {
    await quitarRegistroColaEnvio(reg.clave);
    return 'SALTADA';
  }

  const aperturaEnCola = await leerRegistroColaEnvio(claveCola('abrir_turno', turnoId));
  if (aperturaEnCola) {
    return 'SALTADA';
  }

  const bodyEnvio = {
    id: movId,
    tipo: payloadObj.tipo,
    moneda: payloadObj.moneda,
    importe_centavos: enteroSync(payloadObj.importe_centavos, 0),
    nota: typeof payloadObj.nota === 'string' ? payloadObj.nota.trim().slice(0, 200) : '',
  };

  enviosCajaEnVuelo++;
  revisionCajaLocal++;
  try {
    const resp = await apiFetch(`/turnos/${encodeURIComponent(turnoId)}/movimientos`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyEnvio),
    });

    if (resp.status === 401) {
      notificarSesionExpirada('Inicia sesión de nuevo para enviar los movimientos de caja.');
      return 'NO_AUTORIZADO';
    }

    if (resp.status === 400 || resp.status === 403 || resp.status === 404 || resp.status === 409) {
      const body = (await resp.json().catch(() => null)) as unknown;
      const msg = extraerMensajeErrorServidor(
        body,
        'No se pudo registrar el movimiento de caja en el servidor.'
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

    if (usuarioId) {
      const localActual = await leerTurnoActualLocal(usuarioId);
      if (localActual && localActual.id === turnoId) {
        await guardarTurnoActualLocal(usuarioId, {
          ...localActual,
          movimientos: localActual.movimientos.map((m) =>
            m.id === movId ? { ...m, pendiente_envio: false } : m
          ),
        });
      }
    }

    await quitarRegistroColaEnvio(reg.clave);
    return 'ENVIADA';
  } catch {
    await guardarRegistroColaEnvio({
      ...reg,
      intentos: reg.intentos + 1,
    });
    return 'REINTENTAR';
  } finally {
    revisionCajaLocal++;
    enviosCajaEnVuelo = Math.max(0, enviosCajaEnVuelo - 1);
  }
}

function extraerResumenCierreServidor(
  body: unknown,
  turnoId: string,
  turnoNumero: number | null,
  usuarioId: string,
  nota: string
): UltimoCierreTurno | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  const src =
    obj.cierre && typeof obj.cierre === 'object'
      ? (obj.cierre as Record<string, unknown>)
      : obj.resumen && typeof obj.resumen === 'object'
        ? (obj.resumen as Record<string, unknown>)
        : obj;

  const esperado = normalizarMontosPorMonedaSiPresente(src.esperado);
  const contado = normalizarMontosPorMonedaSiPresente(src.contado);
  const diferencia = normalizarMontosPorMonedaSiPresente(src.diferencia);
  if (!esperado || !contado || !diferencia) return null;

  const cerradoEn =
    typeof src.cerrado_en === 'string' && Number.isFinite(Date.parse(src.cerrado_en))
      ? src.cerrado_en
      : new Date().toISOString();

  return {
    turno_id: turnoId,
    turno_numero: turnoNumero,
    usuario_id: usuarioId,
    cerrado_en: cerradoEn,
    nota,
    esperado,
    contado,
    diferencia,
  };
}

async function enviarCerrarTurnoCola(
  reg: RegistroColaEnvio,
  usuario: UsuarioSesion | null
): Promise<'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO'> {
  const usuarioId = reg.usuario_id ?? usuario?.id ?? '';
  const turnoId = reg.turno_id ?? reg.venta_id;
  if (!turnoId) {
    await quitarRegistroColaEnvio(reg.clave);
    return 'SALTADA';
  }

  // Asegurar que no queden ventas ni movimientos de caja pendientes antes del cierre
  const colaActual = await listarColaEnvio();
  const hayPreviosPendientes = colaActual.some((item) => {
    if (item.clave === reg.clave || item.estado !== 'pendiente') return false;
    if (item.tipo === 'abrir_turno' && (item.turno_id ?? item.venta_id) === turnoId) {
      return true;
    }
    if (item.tipo === 'mov_caja' && item.turno_id === turnoId) {
      return true;
    }
    if (item.tipo === 'venta') {
      return true;
    }
    return false;
  });

  if (hayPreviosPendientes) {
    return 'SALTADA';
  }

  const aperturaRechazada = await leerRegistroColaEnvio(claveCola('abrir_turno', turnoId));
  if (aperturaRechazada) {
    return 'SALTADA';
  }

  const payloadObj = reg.payload_caja ?? {};
  const contado = normalizarMontosPorMonedaSync(payloadObj.contado);
  const nota = typeof payloadObj.nota === 'string' ? payloadObj.nota.trim().slice(0, 200) : '';

  const bodyEnvio: Record<string, unknown> = { contado };
  if (nota) {
    bodyEnvio.nota = nota;
  }

  enviosCajaEnVuelo++;
  revisionCajaLocal++;
  try {
    const resp = await apiFetch(`/turnos/${encodeURIComponent(turnoId)}/cerrar`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyEnvio),
    });

    if (resp.status === 401) {
      notificarSesionExpirada('Inicia sesión de nuevo para cerrar la caja en el servidor.');
      return 'NO_AUTORIZADO';
    }

    if (resp.status === 400 || resp.status === 403 || resp.status === 404 || resp.status === 409) {
      const body = (await resp.json().catch(() => null)) as unknown;
      const msg = extraerMensajeErrorServidor(
        body,
        'No se pudo cerrar la caja en el servidor.'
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

    const body = (await resp.json().catch(() => null)) as unknown;
    const localPrev = usuarioId ? await leerTurnoActualLocal(usuarioId) : null;

    if (usuarioId && (usuario?.rol === 'DUENO' || usuario?.rol === 'ADMIN')) {
      const resumen = extraerResumenCierreServidor(
        body,
        turnoId,
        localPrev?.numero ?? null,
        usuarioId,
        nota
      );
      if (resumen) {
        await guardarUltimoCierreTurno(usuarioId, resumen);
      }
    }

    if (usuarioId && localPrev && localPrev.id === turnoId) {
      await guardarTurnoActualLocal(usuarioId, null);
    }

    await quitarRegistroColaEnvio(reg.clave);
    return 'ENVIADA';
  } catch {
    await guardarRegistroColaEnvio({
      ...reg,
      intentos: reg.intentos + 1,
    });
    return 'REINTENTAR';
  } finally {
    revisionCajaLocal++;
    enviosCajaEnVuelo = Math.max(0, enviosCajaEnVuelo - 1);
  }
}

async function procesarColaEnvio(usuario?: UsuarioSesion | null): Promise<{
  huboCambiosLocales: boolean;
  noAutorizado: boolean;
  colaVaciada: boolean;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { huboCambiosLocales: false, noAutorizado: false, colaVaciada: false };
  }
  const sesion = leerSesionServidor();
  if (!sesion?.token) {
    return { huboCambiosLocales: false, noAutorizado: false, colaVaciada: false };
  }
  const usuarioActivo = usuario ?? sesion.usuario;

  const corteRes = await verificarOCrearCorteDesdeStockSiFalta();
  if (corteRes.noAutorizado) {
    return { huboCambiosLocales: false, noAutorizado: true, colaVaciada: false };
  }

  const infoCorte: InfoCorte = corteRes.corteEn
    ? await leerInfoCorte()
    : { corteEn: null, idsPrevios: null };
  const cola = await listarColaEnvio();
  const pendientes = cola.filter((r) => r.estado === 'pendiente');
  let huboCambiosLocales = false;
  let detenidoPorRed = false;
  let huboSaltadaPorCorte = false;

  for (const reg of pendientes) {
    let res: 'ENVIADA' | 'RECHAZADA' | 'SALTADA' | 'REINTENTAR' | 'NO_AUTORIZADO';
    if (reg.tipo === 'venta' || reg.tipo === 'mov' || reg.tipo === 'anular_mov') {
      if (!corteRes.corteEn) {
        huboSaltadaPorCorte = true;
        continue;
      }
      if (reg.tipo === 'venta') {
        res = await enviarVentaCola(reg, infoCorte);
      } else if (reg.tipo === 'mov') {
        res = await enviarMovimientoCola(reg, infoCorte);
      } else {
        res = await enviarAnulacionMovCola(reg, infoCorte);
      }
    } else if (reg.tipo === 'anular') {
      res = await enviarAnulacionCola(reg);
    } else if (reg.tipo === 'abrir_turno') {
      if (reg.usuario_id && usuarioActivo?.id && reg.usuario_id !== usuarioActivo.id) {
        continue;
      }
      res = await enviarAbrirTurnoCola(reg, usuarioActivo);
    } else if (reg.tipo === 'mov_caja') {
      if (reg.usuario_id && usuarioActivo?.id && reg.usuario_id !== usuarioActivo.id) {
        continue;
      }
      res = await enviarMovimientoCajaCola(reg, usuarioActivo);
    } else {
      if (reg.usuario_id && usuarioActivo?.id && reg.usuario_id !== usuarioActivo.id) {
        continue;
      }
      res = await enviarCerrarTurnoCola(reg, usuarioActivo);
    }

    if (res === 'NO_AUTORIZADO') {
      return { huboCambiosLocales, noAutorizado: true, colaVaciada: false };
    }
    if (res === 'REINTENTAR') {
      detenidoPorRed = true;
      break;
    }
    if (res === 'ENVIADA') {
      huboCambiosLocales = true;
    }
  }

  return {
    huboCambiosLocales,
    noAutorizado: false,
    colaVaciada: !detenidoPorRed && !huboSaltadaPorCorte,
  };
}

interface ServidorMovimientoSync {
  seq?: unknown;
  id?: unknown;
  tipo?: unknown;
  signo?: unknown;
  producto_id?: unknown;
  producto_nombre?: unknown;
  cantidad_milesimas?: unknown;
  lote?: unknown;
  fecha_vencimiento?: unknown;
  moneda?: unknown;
  importe_centavos?: unknown;
  tasa_usada_cup_centavos?: unknown;
  importe_cup_centavos?: unknown;
  venta_id?: unknown;
  nota?: unknown;
  creado_en?: unknown;
  fecha?: unknown;
  hora?: unknown;
  usuario_id?: unknown;
  usuario_nombre?: unknown;
}

interface ServidorAnulacionSync {
  seq?: unknown;
  objetivo_tipo?: unknown;
  objetivo_id?: unknown;
  motivo?: unknown;
  usuario_id?: unknown;
  usuario_nombre?: unknown;
  creado_en?: unknown;
}

async function leerMarcadoresInventario(): Promise<{ movSeq: number; anulSeq: number }> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readonly');
  const store = tx.objectStore(STORE_AJUSTES);
  const [movReg, anulReg] = await Promise.all([
    reqToPromise<RegistroAjusteSync | undefined>(store.get(AJUSTE_MOV_SEQ)),
    reqToPromise<RegistroAjusteSync | undefined>(store.get(AJUSTE_ANUL_SEQ)),
  ]);

  const movSeq =
    typeof movReg?.valor === 'number' && Number.isFinite(movReg.valor) && movReg.valor >= 0
      ? Math.trunc(movReg.valor)
      : 0;
  const anulSeq =
    typeof anulReg?.valor === 'number' && Number.isFinite(anulReg.valor) && anulReg.valor >= 0
      ? Math.trunc(anulReg.valor)
      : 0;

  return { movSeq, anulSeq };
}

async function guardarMarcadoresInventario(movSeq: number, anulSeq: number): Promise<void> {
  const db = await abrirSyncDB();
  const tx = db.transaction([STORE_AJUSTES], 'readwrite');
  const store = tx.objectStore(STORE_AJUSTES);
  store.put({
    clave: AJUSTE_MOV_SEQ,
    valor: Math.max(0, Math.trunc(movSeq)),
  } satisfies RegistroAjusteSync);
  store.put({
    clave: AJUSTE_ANUL_SEQ,
    valor: Math.max(0, Math.trunc(anulSeq)),
  } satisfies RegistroAjusteSync);
  await txDone(tx);
}

function normalizarTipoMovimientoSync(raw: unknown): TipoMovimientoInventario | null {
  switch (raw) {
    case 'ENTRADA':
    case 'VENTA':
    case 'MERMA':
    case 'CONSUMO_PROPIO':
    case 'AJUSTE_CONTEO':
    case 'REINGRESO_ANULACION':
      return raw;
    default:
      return null;
  }
}

function normalizarMonedaSync(raw: unknown): Moneda {
  if (raw === 'USD' || raw === 'EUR' || raw === 'MLC' || raw === 'CUP') {
    return raw;
  }
  return 'CUP';
}

function construirMovimientoDesdeServidor(raw: ServidorMovimientoSync): MovimientoInventario | null {
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (typeof raw.producto_id !== 'string' || !raw.producto_id) return null;
  const tipo = normalizarTipoMovimientoSync(raw.tipo);
  if (!tipo) return null;

  const creadoEn =
    typeof raw.creado_en === 'string' && Number.isFinite(Date.parse(raw.creado_en))
      ? raw.creado_en
      : new Date().toISOString();
  const fechaHoraFallback = obtenerFechaHoraLocal(new Date(creadoEn));

  const fecha = typeof raw.fecha === 'string' && raw.fecha ? raw.fecha : fechaHoraFallback.fecha;
  const hora = typeof raw.hora === 'string' && raw.hora ? raw.hora : fechaHoraFallback.hora;

  const signoDefault: 1 | -1 =
    tipo === 'VENTA' || tipo === 'MERMA' || tipo === 'CONSUMO_PROPIO' ? -1 : 1;
  const signo: 1 | -1 = raw.signo === -1 ? -1 : raw.signo === 1 ? 1 : signoDefault;

  const lote =
    typeof raw.lote === 'string' && raw.lote.trim() ? raw.lote.trim() : 'GENERAL';
  const fechaVencimiento =
    typeof raw.fecha_vencimiento === 'string' && raw.fecha_vencimiento.trim()
      ? raw.fecha_vencimiento.trim()
      : null;

  return {
    id: raw.id,
    tipo,
    signo,
    producto_id: raw.producto_id,
    producto_nombre_snapshot:
      typeof raw.producto_nombre === 'string' ? raw.producto_nombre : '',
    cantidad_milesimas:
      typeof raw.cantidad_milesimas === 'number' && Number.isFinite(raw.cantidad_milesimas)
        ? Math.trunc(raw.cantidad_milesimas)
        : 0,
    lote,
    fecha_vencimiento: fechaVencimiento,
    moneda: normalizarMonedaSync(raw.moneda),
    importe_centavos:
      typeof raw.importe_centavos === 'number' && Number.isFinite(raw.importe_centavos)
        ? Math.trunc(raw.importe_centavos)
        : 0,
    tasa_usada_cup_centavos:
      typeof raw.tasa_usada_cup_centavos === 'number' &&
      Number.isFinite(raw.tasa_usada_cup_centavos)
        ? Math.trunc(raw.tasa_usada_cup_centavos)
        : 0,
    importe_cup_centavos:
      typeof raw.importe_cup_centavos === 'number' && Number.isFinite(raw.importe_cup_centavos)
        ? Math.trunc(raw.importe_cup_centavos)
        : 0,
    venta_id: typeof raw.venta_id === 'string' && raw.venta_id ? raw.venta_id : null,
    conteo_id: null,
    nota: typeof raw.nota === 'string' ? raw.nota : '',
    fecha,
    hora,
    creado_en: creadoEn,
    usuario_id: typeof raw.usuario_id === 'string' ? raw.usuario_id : '',
    usuario_nombre: typeof raw.usuario_nombre === 'string' ? raw.usuario_nombre : '',
    estado: 'ACTIVO',
    anulacion: null,
  };
}

async function ejecutarBajadaInventarioDelServidor(): Promise<{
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

  try {
    const { movSeq, anulSeq } = await leerMarcadoresInventario();
    let cursorMov = movSeq;
    let cursorAnul = anulSeq;
    let hayMas = true;

    const todosMovimientos: ServidorMovimientoSync[] = [];
    const todasAnulaciones: ServidorAnulacionSync[] = [];

    while (hayMas) {
      const resp = await apiFetch(
        `/sync/inventario?mov=${encodeURIComponent(String(cursorMov))}&anul=${encodeURIComponent(
          String(cursorAnul)
        )}&limite=300`,
        {
          method: 'GET',
          cache: 'no-store',
        }
      );

      if (resp.status === 401) {
        return { ok: false, noAutorizado: true, huboCambiosLocales: false };
      }
      if (!resp.ok) {
        return { ok: false, noAutorizado: false, huboCambiosLocales: false };
      }

      const body = (await resp.json().catch(() => null)) as {
        movimientos?: unknown;
        anulaciones?: unknown;
        mov_hasta?: unknown;
        anul_hasta?: unknown;
        hay_mas?: unknown;
      } | null;

      if (!body || typeof body !== 'object') {
        return { ok: false, noAutorizado: false, huboCambiosLocales: false };
      }

      const movs = Array.isArray(body.movimientos)
        ? (body.movimientos as ServidorMovimientoSync[])
        : [];
      const anuls = Array.isArray(body.anulaciones)
        ? (body.anulaciones as ServidorAnulacionSync[])
        : [];

      todosMovimientos.push(...movs);
      todasAnulaciones.push(...anuls);

      const siguienteMov =
        typeof body.mov_hasta === 'number' && Number.isFinite(body.mov_hasta)
          ? Math.max(0, Math.trunc(body.mov_hasta))
          : cursorMov;
      const siguienteAnul =
        typeof body.anul_hasta === 'number' && Number.isFinite(body.anul_hasta)
          ? Math.max(0, Math.trunc(body.anul_hasta))
          : cursorAnul;
      const hayMasResp = body.hay_mas === true;

      if (
        hayMasResp &&
        movs.length === 0 &&
        anuls.length === 0 &&
        siguienteMov === cursorMov &&
        siguienteAnul === cursorAnul
      ) {
        cursorMov = siguienteMov;
        cursorAnul = siguienteAnul;
        break;
      }

      cursorMov = siguienteMov;
      cursorAnul = siguienteAnul;
      hayMas = hayMasResp;
    }

    let huboCambiosLocales = false;

    if (todosMovimientos.length > 0 || todasAnulaciones.length > 0) {
      const ajustes = await leerEstadoAjustesSync();
      const inventarioInicialSubido = ajustes.inventario_inicial_subido === true;

      const dbApp = await abrirDB();
      const tx = dbApp.transaction(
        [APP_STORE_MOVIMIENTOS_INVENTARIO, APP_STORE_VENTAS],
        'readwrite'
      );
      const movStore = tx.objectStore(APP_STORE_MOVIMIENTOS_INVENTARIO);
      const ventasStore = tx.objectStore(APP_STORE_VENTAS);

      const [movKeysRaw, ventasExistentes] = await Promise.all([
        reqToPromise<IDBValidKey[]>(movStore.getAllKeys()),
        reqToPromise<Venta[]>(ventasStore.getAll()),
      ]);

      const movIdsExistentes = new Set(movKeysRaw.map((k) => String(k)));
      const ventaLocalesExistentes = new Set(
        ventasExistentes.filter((v) => !v.importada_servidor).map((v) => v.id)
      );

      // 1. Primero aplicar todos los movimientos
      for (const rawMov of todosMovimientos) {
        const mov = construirMovimientoDesdeServidor(rawMov);
        if (!mov) continue;

        if (movIdsExistentes.has(mov.id)) {
          continue;
        }
        if (mov.tipo === 'VENTA' && mov.venta_id && ventaLocalesExistentes.has(mov.venta_id)) {
          continue;
        }
        if (mov.id.startsWith('ini-') && inventarioInicialSubido) {
          continue;
        }

        movStore.put(mov);
        movIdsExistentes.add(mov.id);
        huboCambiosLocales = true;
      }

      // 2. Luego aplicar todas las anulaciones en la misma transacción (idempotente)
      const ventaIdIndex = movStore.index('venta_id');
      for (const rawAnul of todasAnulaciones) {
        if (typeof rawAnul.objetivo_id !== 'string' || !rawAnul.objetivo_id) continue;
        const objetivoTipo =
          rawAnul.objetivo_tipo === 'venta' || rawAnul.objetivo_tipo === 'movimiento'
            ? rawAnul.objetivo_tipo
            : null;
        if (!objetivoTipo) continue;

        const creadoEn =
          typeof rawAnul.creado_en === 'string' &&
          Number.isFinite(Date.parse(rawAnul.creado_en))
            ? rawAnul.creado_en
            : new Date().toISOString();
        const { fecha, hora } = obtenerFechaHoraLocal(new Date(creadoEn));
        const anulacion: DatosAnulacion = {
          motivo: typeof rawAnul.motivo === 'string' ? rawAnul.motivo : '',
          usuario_id: typeof rawAnul.usuario_id === 'string' ? rawAnul.usuario_id : '',
          usuario_nombre:
            typeof rawAnul.usuario_nombre === 'string' ? rawAnul.usuario_nombre : '',
          fecha,
          hora,
          anulado_en: creadoEn,
        };

        if (objetivoTipo === 'movimiento') {
          const movLocal = await reqToPromise<MovimientoInventario | undefined>(
            movStore.get(rawAnul.objetivo_id)
          );
          if (movLocal && movLocal.estado !== 'ANULADO') {
            movStore.put({
              ...movLocal,
              estado: 'ANULADO',
              anulacion,
            } satisfies MovimientoInventario);
            huboCambiosLocales = true;
          }
        } else {
          const movsVenta = await reqToPromise<MovimientoInventario[]>(
            ventaIdIndex.getAll(rawAnul.objetivo_id)
          );
          for (const mov of movsVenta) {
            if (mov.estado !== 'ANULADO') {
              movStore.put({
                ...mov,
                estado: 'ANULADO',
                anulacion,
              } satisfies MovimientoInventario);
              huboCambiosLocales = true;
            }
          }

          const ventaLocal = await reqToPromise<Venta | undefined>(
            ventasStore.get(rawAnul.objetivo_id)
          );
          if (ventaLocal && ventaLocal.estado === 'COMPLETADA') {
            ventasStore.put({
              ...ventaLocal,
              estado: 'ANULADA',
              anulacion,
            } satisfies Venta);
            huboCambiosLocales = true;
          }
        }
      }

      await txDone(tx);
    }

    // Solo avanzar los marcadores después de que la transacción completa termine bien
    if (cursorMov !== movSeq || cursorAnul !== anulSeq) {
      await guardarMarcadoresInventario(cursorMov, cursorAnul);
    }

    return { ok: true, noAutorizado: false, huboCambiosLocales };
  } catch {
    return { ok: false, noAutorizado: false, huboCambiosLocales: false };
  }
}

export function bajarInventarioDelServidor(): Promise<{
  ok: boolean;
  noAutorizado: boolean;
  huboCambiosLocales: boolean;
}> {
  if (bajandoInventarioPromise) {
    return bajandoInventarioPromise;
  }

  bajandoInventarioPromise = ejecutarBajadaInventarioDelServidor().finally(() => {
    bajandoInventarioPromise = null;
  });

  return bajandoInventarioPromise;
}

const LIMITE_BAJADA_VENTAS = 100;

interface ServidorVentaAnulacionSync {
  motivo?: unknown;
  usuario_id?: unknown;
  usuario_nombre?: unknown;
  fecha?: unknown;
  hora?: unknown;
  anulado_en?: unknown;
}

interface ServidorVentaItemSync {
  id?: unknown;
  producto_id?: unknown;
  producto_nombre_snapshot?: unknown;
  unidad_snapshot?: unknown;
  cantidad_milesimas?: unknown;
  moneda_precio_snapshot?: unknown;
  precio_unitario_centavos?: unknown;
  costo_unitario_cup_centavos?: unknown;
  subtotal_cup_centavos?: unknown;
  lote?: unknown;
}

interface ServidorVentaPagoSync {
  id?: unknown;
  forma_pago?: unknown;
  moneda?: unknown;
  importe_recibido_centavos?: unknown;
  tasa_usada_cup_centavos?: unknown;
  equivalente_cup_centavos?: unknown;
}

interface ServidorVentaVueltoSync {
  moneda?: unknown;
  forma_pago?: unknown;
  importe_centavos?: unknown;
  tasa_usada_cup_centavos?: unknown;
  equivalente_cup_centavos?: unknown;
}

interface ServidorVentaSync {
  id?: unknown;
  folio?: unknown;
  creado_en?: unknown;
  fecha?: unknown;
  hora?: unknown;
  usuario_id?: unknown;
  usuario_nombre?: unknown;
  rol?: unknown;
  moneda_principal_cobro?: unknown;
  es_pago_mixto?: unknown;
  pagos?: unknown;
  vuelto?: unknown;
  tasas_snapshot?: unknown;
  total_cup_centavos?: unknown;
  costo_total_cup_centavos?: unknown;
  estado?: unknown;
  anulacion?: unknown;
  items?: unknown;
}

function normalizarUnidadSync(raw: unknown): UnidadMedida {
  switch (raw) {
    case 'unidad':
    case 'libra':
    case 'kg':
    case 'litro':
    case 'caja':
      return raw;
    default:
      return 'unidad';
  }
}

function normalizarFormaPagoSync(raw: unknown): FormaPago {
  return raw === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : 'EFECTIVO';
}

function enteroSync(raw: unknown, defecto = 0): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : defecto;
}

function construirTasasSnapshotSync(raw: unknown): TasasSnapshot {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  return {
    CUP: enteroSync(obj?.CUP, 100) || 100,
    USD: enteroSync(obj?.USD, 0),
    EUR: enteroSync(obj?.EUR, 0),
    MLC: enteroSync(obj?.MLC, 0),
  };
}

function construirDatosAnulacionVentaServidor(
  raw: unknown,
  fechaRespaldoIso: string
): DatosAnulacion {
  const obj =
    raw && typeof raw === 'object' ? (raw as ServidorVentaAnulacionSync) : {};
  const anuladoEn =
    typeof obj.anulado_en === 'string' && Number.isFinite(Date.parse(obj.anulado_en))
      ? obj.anulado_en
      : fechaRespaldoIso;
  const fallback = obtenerFechaHoraLocal(new Date(anuladoEn));

  return {
    motivo: typeof obj.motivo === 'string' ? obj.motivo : '',
    usuario_id: typeof obj.usuario_id === 'string' ? obj.usuario_id : '',
    usuario_nombre: typeof obj.usuario_nombre === 'string' ? obj.usuario_nombre : '',
    fecha: typeof obj.fecha === 'string' && obj.fecha ? obj.fecha : fallback.fecha,
    hora: typeof obj.hora === 'string' && obj.hora ? obj.hora : fallback.hora,
    anulado_en: anuladoEn,
  };
}

function construirVentaImportadaDesdeServidor(
  raw: ServidorVentaSync,
  folioLocal: number
): { venta: Venta; items: VentaItem[] } | null {
  if (typeof raw.id !== 'string' || !raw.id) return null;

  const creadoEn =
    typeof raw.creado_en === 'string' && Number.isFinite(Date.parse(raw.creado_en))
      ? raw.creado_en
      : new Date().toISOString();
  const fallback = obtenerFechaHoraLocal(new Date(creadoEn));
  const fecha = typeof raw.fecha === 'string' && raw.fecha ? raw.fecha : fallback.fecha;
  const hora = typeof raw.hora === 'string' && raw.hora ? raw.hora : fallback.hora;

  const rawPagos = Array.isArray(raw.pagos) ? (raw.pagos as ServidorVentaPagoSync[]) : [];
  const pagos: PagoVenta[] = rawPagos.map((p, idx) => ({
    id: typeof p?.id === 'string' && p.id ? p.id : `${raw.id}-pago-${idx}`,
    forma_pago: normalizarFormaPagoSync(p?.forma_pago),
    moneda: normalizarMonedaSync(p?.moneda),
    importe_recibido_centavos: enteroSync(p?.importe_recibido_centavos, 0),
    tasa_usada_cup_centavos: enteroSync(p?.tasa_usada_cup_centavos, 0),
    equivalente_cup_centavos: enteroSync(p?.equivalente_cup_centavos, 0),
  }));

  let vuelto: VueltoVenta | null = null;
  if (raw.vuelto && typeof raw.vuelto === 'object') {
    const v = raw.vuelto as ServidorVentaVueltoSync;
    vuelto = {
      moneda: normalizarMonedaSync(v.moneda),
      forma_pago: normalizarFormaPagoSync(v.forma_pago),
      importe_centavos: enteroSync(v.importe_centavos, 0),
      tasa_usada_cup_centavos: enteroSync(v.tasa_usada_cup_centavos, 0),
      equivalente_cup_centavos: enteroSync(v.equivalente_cup_centavos, 0),
    };
  }

  const estado: Venta['estado'] = raw.estado === 'ANULADA' ? 'ANULADA' : 'COMPLETADA';
  const anulacion =
    estado === 'ANULADA' || (raw.anulacion && typeof raw.anulacion === 'object')
      ? construirDatosAnulacionVentaServidor(raw.anulacion, creadoEn)
      : null;

  const venta: Venta = {
    id: raw.id,
    folio: folioLocal,
    fecha,
    hora,
    creado_en: creadoEn,
    usuario_id: typeof raw.usuario_id === 'string' ? raw.usuario_id : '',
    usuario_nombre: typeof raw.usuario_nombre === 'string' ? raw.usuario_nombre : '',
    moneda_principal_cobro: normalizarMonedaSync(
      raw.moneda_principal_cobro ?? pagos[0]?.moneda
    ),
    es_pago_mixto:
      typeof raw.es_pago_mixto === 'boolean' ? raw.es_pago_mixto : pagos.length > 1,
    pagos,
    vuelto,
    tasas_snapshot: construirTasasSnapshotSync(raw.tasas_snapshot),
    total_cup_centavos: enteroSync(raw.total_cup_centavos, 0),
    costo_total_cup_centavos: enteroSync(raw.costo_total_cup_centavos, 0),
    estado,
    anulacion,
    importada_servidor: true,
  };

  const rawItems = Array.isArray(raw.items) ? (raw.items as ServidorVentaItemSync[]) : [];
  const items: VentaItem[] = rawItems
    .filter((it) => it && typeof it.producto_id === 'string' && it.producto_id)
    .map((it, idx) => ({
      id: typeof it.id === 'string' && it.id ? it.id : `${raw.id}-item-${idx}`,
      venta_id: raw.id as string,
      producto_id: it.producto_id as string,
      producto_nombre_snapshot:
        typeof it.producto_nombre_snapshot === 'string' ? it.producto_nombre_snapshot : '',
      unidad_snapshot: normalizarUnidadSync(it.unidad_snapshot),
      cantidad_milesimas: enteroSync(it.cantidad_milesimas, 0),
      moneda_precio_snapshot: normalizarMonedaSync(it.moneda_precio_snapshot),
      precio_unitario_centavos: enteroSync(it.precio_unitario_centavos, 0),
      costo_unitario_cup_centavos: enteroSync(it.costo_unitario_cup_centavos, 0),
      subtotal_cup_centavos: enteroSync(it.subtotal_cup_centavos, 0),
    }));

  return { venta, items };
}

async function ejecutarBajadaVentasDelServidor(
  usuario?: UsuarioSesion | null
): Promise<{
  ok: boolean;
  noAutorizado: boolean;
  huboCambiosLocales: boolean;
}> {
  if (!usuario || (usuario.rol !== 'DUENO' && usuario.rol !== 'ADMIN')) {
    return { ok: true, noAutorizado: false, huboCambiosLocales: false };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, noAutorizado: false, huboCambiosLocales: false };
  }
  if (!leerSesionServidor()?.token) {
    return { ok: false, noAutorizado: false, huboCambiosLocales: false };
  }

  let huboCambiosLocales = false;

  try {
    let antes: number | null = null;

    while (true) {
      const ruta =
        antes === null
          ? `/ventas?limite=${LIMITE_BAJADA_VENTAS}`
          : `/ventas?limite=${LIMITE_BAJADA_VENTAS}&antes=${encodeURIComponent(String(antes))}`;

      const resp = await apiFetch(ruta, {
        method: 'GET',
        cache: 'no-store',
      });

      if (resp.status === 401) {
        return { ok: false, noAutorizado: true, huboCambiosLocales };
      }
      if (!resp.ok) {
        return { ok: false, noAutorizado: false, huboCambiosLocales };
      }

      const body = (await resp.json().catch(() => null)) as {
        ventas?: unknown;
      } | null;

      if (!body || !Array.isArray(body.ventas)) {
        return { ok: false, noAutorizado: false, huboCambiosLocales };
      }

      const ventasPagina = body.ventas as ServidorVentaSync[];
      if (ventasPagina.length === 0) {
        break;
      }

      const dbApp = await abrirDB();
      const txApp = dbApp.transaction([APP_STORE_VENTAS, APP_STORE_VENTA_ITEMS], 'readwrite');
      const ventasStore = txApp.objectStore(APP_STORE_VENTAS);
      const itemsStore = txApp.objectStore(APP_STORE_VENTA_ITEMS);

      const ventasExistentes = await reqToPromise<Venta[]>(ventasStore.getAll());
      const ventasPorId = new Map(ventasExistentes.map((v) => [v.id, v]));
      const foliosUsados = new Set(ventasExistentes.map((v) => v.folio));
      let siguienteNegativoLibre = -1;

      const asignarFolioImportadoSinChoque = (folioServidor: number | null): number => {
        if (folioServidor !== null && folioServidor > 0) {
          const candidato = -Math.trunc(folioServidor);
          if (!foliosUsados.has(candidato)) {
            foliosUsados.add(candidato);
            return candidato;
          }
        }
        while (foliosUsados.has(siguienteNegativoLibre)) {
          siguienteNegativoLibre--;
        }
        const elegido = siguienteNegativoLibre;
        foliosUsados.add(elegido);
        siguienteNegativoLibre--;
        return elegido;
      };

      let todasNuevasEnPagina = true;
      let minFolioPagina: number | null = null;
      const foliosARegistrar: Array<{ venta_id: string; folio: number }> = [];

      for (const rawVenta of ventasPagina) {
        if (!rawVenta || typeof rawVenta.id !== 'string' || !rawVenta.id) continue;

        const folioServidor =
          typeof rawVenta.folio === 'number' && Number.isFinite(rawVenta.folio)
            ? Math.trunc(rawVenta.folio)
            : null;
        if (folioServidor !== null) {
          minFolioPagina =
            minFolioPagina === null ? folioServidor : Math.min(minFolioPagina, folioServidor);
        }

        const existente = ventasPorId.get(rawVenta.id);
        if (existente) {
          todasNuevasEnPagina = false;
          if (rawVenta.estado === 'ANULADA' && existente.estado !== 'ANULADA') {
            const anulacion = construirDatosAnulacionVentaServidor(
              rawVenta.anulacion,
              existente.creado_en
            );
            const actualizada: Venta = {
              ...existente,
              estado: 'ANULADA',
              anulacion,
            };
            ventasStore.put(actualizada);
            ventasPorId.set(actualizada.id, actualizada);
            huboCambiosLocales = true;
          }
          if (folioServidor !== null) {
            foliosARegistrar.push({ venta_id: rawVenta.id, folio: folioServidor });
          }
          continue;
        }

        const folioLocal = asignarFolioImportadoSinChoque(folioServidor);
        const construida = construirVentaImportadaDesdeServidor(rawVenta, folioLocal);
        if (!construida) continue;

        ventasStore.put(construida.venta);
        for (const item of construida.items) {
          itemsStore.put(item);
        }
        ventasPorId.set(construida.venta.id, construida.venta);
        if (folioServidor !== null) {
          foliosARegistrar.push({ venta_id: construida.venta.id, folio: folioServidor });
        }
        huboCambiosLocales = true;
      }

      await txDone(txApp);

      if (foliosARegistrar.length > 0) {
        await guardarFoliosServidorBatch(foliosARegistrar);
      }

      if (ventasPagina.length < LIMITE_BAJADA_VENTAS || !todasNuevasEnPagina) {
        break;
      }
      if (minFolioPagina === null || (antes !== null && minFolioPagina >= antes)) {
        break;
      }
      antes = minFolioPagina;
    }

    return { ok: true, noAutorizado: false, huboCambiosLocales };
  } catch {
    return { ok: false, noAutorizado: false, huboCambiosLocales };
  }
}

export function bajarVentasDelServidor(
  usuario?: UsuarioSesion | null
): Promise<{
  ok: boolean;
  noAutorizado: boolean;
  huboCambiosLocales: boolean;
}> {
  if (!usuario || (usuario.rol !== 'DUENO' && usuario.rol !== 'ADMIN')) {
    return Promise.resolve({ ok: true, noAutorizado: false, huboCambiosLocales: false });
  }
  if (bajandoVentasPromise) {
    return bajandoVentasPromise;
  }

  bajandoVentasPromise = ejecutarBajadaVentasDelServidor(usuario).finally(() => {
    bajandoVentasPromise = null;
  });

  return bajandoVentasPromise;
}

export async function reintentarEnvioRechazado(clave: string): Promise<void> {
  const reg = await leerRegistroColaEnvio(clave);
  if (!reg) return;

  if (esTipoCajaCola(reg.tipo)) {
    revisionCajaLocal++;
  }
  await guardarRegistroColaEnvio({
    ...reg,
    estado: 'pendiente',
    error: null,
  });
  await emitirEstadoSync();

  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (!leerSesionServidor()?.token || sesionServidorVencida()) return;

  await (colaPush = colaPush
    .catch(() => undefined)
    .then(async () => {
      encolandoSync = true;
      await emitirEstadoSync();
      let huboCambios = false;
      try {
        const res = await procesarColaEnvio();
        if (res.huboCambiosLocales) huboCambios = true;
        if (!res.noAutorizado && res.colaVaciada) {
          const invRes = await bajarInventarioDelServidor();
          if (invRes.huboCambiosLocales) huboCambios = true;
        }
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

async function reconciliarTurnoConServidor(
  usuario: UsuarioSesion
): Promise<{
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

  // (a) No reconciliar si hay operaciones de caja en cola o en vuelo antes de la petición
  if (await hayOperacionesCajaEnCurso(usuario.id)) {
    return { ok: true, noAutorizado: false, huboCambiosLocales: false };
  }

  const revisionInicio = revisionCajaLocal;
  const turnoLocalInicio = await leerTurnoActualLocal(usuario.id);

  const res = await consultarTurnoActualServidor();
  if (res.noAutorizado) {
    return { ok: false, noAutorizado: true, huboCambiosLocales: false };
  }
  if (!res.ok) {
    return { ok: false, noAutorizado: false, huboCambiosLocales: false };
  }

  // (a) Ignorar respuesta si el estado local o la cola de caja cambiaron mientras la petición estaba en vuelo
  if (
    revisionCajaLocal !== revisionInicio ||
    (await hayOperacionesCajaEnCurso(usuario.id))
  ) {
    return { ok: true, noAutorizado: false, huboCambiosLocales: false };
  }

  const turnoLocal = await leerTurnoActualLocal(usuario.id);
  if (
    turnoLocal?.id !== turnoLocalInicio?.id ||
    turnoLocal?.estado !== turnoLocalInicio?.estado ||
    Boolean(turnoLocal?.pendiente_envio) !== Boolean(turnoLocalInicio?.pendiente_envio)
  ) {
    return { ok: true, noAutorizado: false, huboCambiosLocales: false };
  }

  const turnoServidor = normalizarTurnoServidor(res.rawTurno, usuario.id);

  if (turnoServidor) {
    const idsServidor = new Set(turnoServidor.movimientos.map((m) => m.id));
    const movsLocalesRechazados = (turnoLocal?.movimientos ?? []).filter(
      (m) => m.pendiente_envio && !idsServidor.has(m.id)
    );
    const actualizado: TurnoActualLocal = {
      ...turnoServidor,
      movimientos: [...turnoServidor.movimientos, ...movsLocalesRechazados],
      pendiente_envio: false,
    };

    const igual =
      turnoLocal &&
      turnoLocal.id === actualizado.id &&
      turnoLocal.numero === actualizado.numero &&
      turnoLocal.estado === actualizado.estado &&
      turnoLocal.abierto_en === actualizado.abierto_en &&
      JSON.stringify(turnoLocal.fondo) === JSON.stringify(actualizado.fondo) &&
      JSON.stringify(turnoLocal.movimientos) === JSON.stringify(actualizado.movimientos);

    if (!igual) {
      await guardarTurnoActualLocal(usuario.id, actualizado);
      return { ok: true, noAutorizado: false, huboCambiosLocales: true };
    }
    return { ok: true, noAutorizado: false, huboCambiosLocales: false };
  }

  if (!turnoLocal) {
    return { ok: true, noAutorizado: false, huboCambiosLocales: false };
  }

  // (b) Nunca cerrar ni borrar si la apertura local no ha sido confirmada por el servidor
  const colaActual = await listarColaEnvio();
  const aperturaEnCola = colaActual.some(
    (r) =>
      r.tipo === 'abrir_turno' &&
      (r.turno_id ?? r.venta_id) === turnoLocal.id
  );
  if (turnoLocal.pendiente_envio || aperturaEnCola) {
    return { ok: true, noAutorizado: false, huboCambiosLocales: false };
  }

  // (c) Consultar GET /turnos/<id> antes de asumir que el dueño cerró la caja
  const detalleTurno = await consultarTurnoPorIdServidor(turnoLocal.id);
  if (detalleTurno.status === 'NO_AUTORIZADO') {
    return { ok: false, noAutorizado: true, huboCambiosLocales: false };
  }

  // Re-verificar (a) después de la segunda petición
  if (
    revisionCajaLocal !== revisionInicio ||
    (await hayOperacionesCajaEnCurso(usuario.id))
  ) {
    return { ok: true, noAutorizado: false, huboCambiosLocales: false };
  }

  if (detalleTurno.status === 'OK') {
    if (detalleTurno.estado === 'CERRADO') {
      await guardarTurnoActualLocal(usuario.id, null);
      emitirAvisoSync({
        tipo: 'info',
        texto: 'Tu caja fue cerrada por el dueño',
      });
      return { ok: true, noAutorizado: false, huboCambiosLocales: true };
    }

    if (detalleTurno.estado === 'ABIERTO') {
      const turnoDesdeDetalle = normalizarTurnoServidor(detalleTurno.rawTurno, usuario.id);
      if (turnoDesdeDetalle) {
        const idsSrv = new Set(turnoDesdeDetalle.movimientos.map((m) => m.id));
        const movsPend = turnoLocal.movimientos.filter(
          (m) => m.pendiente_envio && !idsSrv.has(m.id)
        );
        await guardarTurnoActualLocal(usuario.id, {
          ...turnoDesdeDetalle,
          movimientos: [...turnoDesdeDetalle.movimientos, ...movsPend],
          pendiente_envio: false,
        });
        return { ok: true, noAutorizado: false, huboCambiosLocales: true };
      }
      return { ok: true, noAutorizado: false, huboCambiosLocales: false };
    }

    // Estado indeterminado: conservar turno local
    return { ok: true, noAutorizado: false, huboCambiosLocales: false };
  }

  if (detalleTurno.status === 'NO_ENCONTRADO') {
    // 404: conservar el turno local y reintentar la apertura idempotente con el mismo id
    const regApertura: RegistroColaEnvio = {
      clave: claveCola('abrir_turno', turnoLocal.id),
      tipo: 'abrir_turno',
      venta_id: turnoLocal.id,
      turno_id: turnoLocal.id,
      usuario_id: usuario.id,
      payload_caja: {
        id: turnoLocal.id,
        fondo: turnoLocal.fondo,
      },
      creado_en: turnoLocal.abierto_en,
      estado: 'pendiente',
      error: null,
      intentos: 0,
    };
    await guardarTurnoActualLocal(usuario.id, {
      ...turnoLocal,
      pendiente_envio: true,
    });
    await guardarRegistroColaEnvio(regApertura);
    await enviarAbrirTurnoCola(regApertura, usuario);
    return { ok: true, noAutorizado: false, huboCambiosLocales: true };
  }

  // INDETERMINADO (red, 5xx, etc.): conservar turno local sin cambios
  return { ok: false, noAutorizado: false, huboCambiosLocales: false };
}

export async function abrirTurnoCajaLocal(params: {
  usuario: UsuarioSesion;
  fondo: MontosPorMoneda;
}): Promise<TurnoActualLocal> {
  const { usuario } = params;
  const existente = await leerTurnoActualLocal(usuario.id);
  if (existente) {
    return existente;
  }

  revisionCajaLocal++;

  const fondoNormalizado: MontosPorMoneda = {
    CUP: Math.max(0, Math.trunc(params.fondo.CUP || 0)),
    USD: Math.max(0, Math.trunc(params.fondo.USD || 0)),
    EUR: Math.max(0, Math.trunc(params.fondo.EUR || 0)),
    MLC: Math.max(0, Math.trunc(params.fondo.MLC || 0)),
  };

  const turnoId = generarId();
  const ahoraIso = new Date().toISOString();
  const nuevoTurno: TurnoActualLocal = {
    id: turnoId,
    numero: null,
    usuario_id: usuario.id,
    abierto_en: ahoraIso,
    fondo: fondoNormalizado,
    estado: 'ABIERTO',
    movimientos: [],
    pendiente_envio: true,
  };

  await guardarTurnoActualLocal(usuario.id, nuevoTurno);
  await guardarRegistroColaEnvio({
    clave: claveCola('abrir_turno', turnoId),
    tipo: 'abrir_turno',
    venta_id: turnoId,
    turno_id: turnoId,
    usuario_id: usuario.id,
    payload_caja: {
      id: turnoId,
      fondo: fondoNormalizado,
    },
    creado_en: ahoraIso,
    estado: 'pendiente',
    error: null,
    intentos: 0,
  });
  await emitirEstadoSync();

  if (typeof navigator !== 'undefined' && navigator.onLine && leerSesionServidor()?.token) {
    await (colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio(usuario);
          if (res.huboCambiosLocales) huboCambios = true;
        } finally {
          encolandoSync = false;
          await emitirEstadoSync();
          if (huboCambios) {
            emitirDatosActualizados();
          }
        }
      }));
  }

  return (await leerTurnoActualLocal(usuario.id)) ?? nuevoTurno;
}

export async function registrarMovimientoTurnoLocal(params: {
  usuario: UsuarioSesion;
  tipo: TipoMovimientoTurnoCaja;
  moneda: Moneda;
  importeCentavos: number;
  nota: string;
}): Promise<TurnoActualLocal> {
  const { usuario } = params;
  const permitidos = tiposMovimientoPermitidosParaRol(usuario.rol).map((t) => t.id);
  if (!permitidos.includes(params.tipo)) {
    throw new Error('No tienes permiso para registrar este tipo de movimiento.');
  }

  const importe = Math.trunc(params.importeCentavos);
  if (!Number.isFinite(importe) || importe < 1) {
    throw new Error('El importe debe ser mayor que cero.');
  }

  const notaLimpia = params.nota.trim();
  if (notaLimpia.length < 3 || notaLimpia.length > 200) {
    throw new Error('La nota debe tener entre 3 y 200 caracteres.');
  }

  const turno = await leerTurnoActualLocal(usuario.id);
  if (!turno) {
    throw new Error('No hay una caja abierta.');
  }
  if (turno.estado === 'CERRANDO') {
    throw new Error('Tu caja está cerrándose.');
  }

  revisionCajaLocal++;

  const movId = generarId();
  const ahoraIso = new Date().toISOString();
  const nuevoMov: MovimientoTurnoCaja = {
    id: movId,
    tipo: params.tipo,
    moneda: params.moneda,
    importe_centavos: importe,
    nota: notaLimpia,
    creado_en: ahoraIso,
    usuario_id: usuario.id,
    usuario_nombre: usuario.nombre,
    pendiente_envio: true,
  };

  const turnoActualizado: TurnoActualLocal = {
    ...turno,
    movimientos: [...turno.movimientos, nuevoMov],
  };

  await guardarTurnoActualLocal(usuario.id, turnoActualizado);
  await guardarRegistroColaEnvio({
    clave: claveCola('mov_caja', movId),
    tipo: 'mov_caja',
    venta_id: movId,
    mov_id: movId,
    turno_id: turno.id,
    usuario_id: usuario.id,
    payload_caja: {
      id: movId,
      tipo: params.tipo,
      moneda: params.moneda,
      importe_centavos: importe,
      nota: notaLimpia,
    },
    creado_en: ahoraIso,
    estado: 'pendiente',
    error: null,
    intentos: 0,
  });
  await emitirEstadoSync();

  if (typeof navigator !== 'undefined' && navigator.onLine && leerSesionServidor()?.token) {
    await (colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio(usuario);
          if (res.huboCambiosLocales) huboCambios = true;
        } finally {
          encolandoSync = false;
          await emitirEstadoSync();
          if (huboCambios) {
            emitirDatosActualizados();
          }
        }
      }));
  }

  return (await leerTurnoActualLocal(usuario.id)) ?? turnoActualizado;
}

export async function cerrarTurnoCajaLocal(params: {
  usuario: UsuarioSesion;
  contado: MontosPorMoneda;
  nota?: string;
}): Promise<{
  cerradaEnServidor: boolean;
  ultimoCierre: UltimoCierreTurno | null;
}> {
  const { usuario } = params;
  const turno = await leerTurnoActualLocal(usuario.id);
  if (!turno) {
    throw new Error('No hay una caja abierta.');
  }
  if (turno.estado === 'CERRANDO') {
    throw new Error('Tu caja ya está cerrándose.');
  }

  revisionCajaLocal++;

  const contadoNormalizado: MontosPorMoneda = {
    CUP: Math.max(0, Math.trunc(params.contado.CUP || 0)),
    USD: Math.max(0, Math.trunc(params.contado.USD || 0)),
    EUR: Math.max(0, Math.trunc(params.contado.EUR || 0)),
    MLC: Math.max(0, Math.trunc(params.contado.MLC || 0)),
  };
  const notaLimpia = (params.nota ?? '').trim().slice(0, 200);
  const ahoraIso = new Date().toISOString();

  await guardarTurnoActualLocal(usuario.id, {
    ...turno,
    estado: 'CERRANDO',
  });

  await guardarRegistroColaEnvio({
    clave: claveCola('cerrar_turno', turno.id),
    tipo: 'cerrar_turno',
    venta_id: turno.id,
    turno_id: turno.id,
    usuario_id: usuario.id,
    payload_caja: {
      contado: contadoNormalizado,
      nota: notaLimpia,
    },
    creado_en: ahoraIso,
    estado: 'pendiente',
    error: null,
    intentos: 0,
  });
  await emitirEstadoSync();

  if (typeof navigator !== 'undefined' && navigator.onLine && leerSesionServidor()?.token) {
    await (colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio(usuario);
          if (res.huboCambiosLocales) huboCambios = true;
        } finally {
          encolandoSync = false;
          await emitirEstadoSync();
          if (huboCambios) {
            emitirDatosActualizados();
          }
        }
      }));
  }

  const turnoDespues = await leerTurnoActualLocal(usuario.id);
  const cerradaEnServidor = turnoDespues === null;
  const ultimoCierre =
    cerradaEnServidor && (usuario.rol === 'DUENO' || usuario.rol === 'ADMIN')
      ? await leerUltimoCierreTurno(usuario.id, usuario.rol)
      : null;

  return { cerradaEnServidor, ultimoCierre };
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
      if (!leerSesionServidor()?.token || sesionServidorVencida()) {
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

        const ventasRes = await procesarColaEnvio(usuario);
        if (ventasRes.huboCambiosLocales) huboCambiosTotales = true;
        if (ventasRes.noAutorizado) return;

        const turnoRes = await reconciliarTurnoConServidor(usuario);
        if (turnoRes.huboCambiosLocales) huboCambiosTotales = true;
        if (turnoRes.noAutorizado) return;

        const invRes = await bajarInventarioDelServidor();
        if (invRes.huboCambiosLocales) huboCambiosTotales = true;
        if (invRes.noAutorizado) return;

        const ventasBajadaRes = await bajarVentasDelServidor(usuario);
        if (ventasBajadaRes.huboCambiosLocales) huboCambiosTotales = true;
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
    const infoCorte = await leerInfoCorte();

    let huboEncolado = false;
    for (const ventaId of idsUnicos) {
      const { venta } = await leerDatosLocalesVenta(ventaId);
      if (!venta || venta.importada_servidor) continue;
      if (esPrevioAlCorte(infoCorte, venta.id, venta.creado_en)) {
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
    if (!leerSesionServidor()?.token || sesionServidorVencida()) return;

    colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio();
          if (res.huboCambiosLocales) huboCambios = true;
          if (!res.noAutorizado && res.colaVaciada) {
            const invRes = await bajarInventarioDelServidor();
            if (invRes.huboCambiosLocales) huboCambios = true;
          }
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
    if (!leerSesionServidor()?.token || sesionServidorVencida()) return;

    colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio();
          if (res.huboCambiosLocales) huboCambios = true;
          if (!res.noAutorizado && res.colaVaciada) {
            const invRes = await bajarInventarioDelServidor();
            if (invRes.huboCambiosLocales) huboCambios = true;
          }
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
    const infoCorte = await leerInfoCorte();

    let huboEncolado = false;
    for (const movId of idsUnicos) {
      const mov = await leerMovimientoLocal(movId);
      if (!mov || !esTipoMovimientoManualSincronizable(mov.tipo)) continue;
      if (esPrevioAlCorte(infoCorte, mov.id, mov.creado_en)) {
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
    if (!leerSesionServidor()?.token || sesionServidorVencida()) return;

    colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio();
          if (res.huboCambiosLocales) huboCambios = true;
          if (!res.noAutorizado && res.colaVaciada) {
            const invRes = await bajarInventarioDelServidor();
            if (invRes.huboCambiosLocales) huboCambios = true;
          }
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
    const infoCorte = await leerInfoCorte();

    let huboEncolado = false;
    for (const movId of idsUnicos) {
      const [mov, movEnCola] = await Promise.all([
        leerMovimientoLocal(movId),
        leerRegistroColaEnvio(claveCola('mov', movId)),
      ]);
      if (!mov || mov.tipo === 'VENTA' || mov.tipo === 'REINGRESO_ANULACION') {
        continue;
      }
      if (infoCorte.corteEn) {
        if (esPrevioAlCorte(infoCorte, mov.id, mov.creado_en)) {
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
    if (!leerSesionServidor()?.token || sesionServidorVencida()) return;

    colaPush = colaPush
      .catch(() => undefined)
      .then(async () => {
        encolandoSync = true;
        await emitirEstadoSync();
        let huboCambios = false;
        try {
          const res = await procesarColaEnvio();
          if (res.huboCambiosLocales) huboCambios = true;
          if (!res.noAutorizado && res.colaVaciada) {
            const invRes = await bajarInventarioDelServidor();
            if (invRes.huboCambiosLocales) huboCambios = true;
          }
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

  if (params.tipo !== 'config' && params.tipo !== 'producto') return;
  if (!puedeUsuarioSubir(params.usuario)) return;

  await encolarPendientes(params.tipo, idsUnicos);
  await emitirEstadoSync();

  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (!leerSesionServidor()?.token || sesionServidorVencida()) return;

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
  if ((await leerEstadoAjustesSync()).inventario_inicial_subido) {
    throw new Error(
      'El inventario inicial ya se subió desde este dispositivo. Para añadir mercancía usa "Entrada" en Stock.'
    );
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
      await guardarCorteEn(new Date().toISOString(), true);
      await marcarInventarioInicialSubido();
      emitirDatosActualizados();
    }
  } finally {
    sincronizandoAhora = false;
    await emitirEstadoSync();
  }

  return { total, subidos, yaExistian, errores };
}

export async function compararStockConServidor(
  usuario: UsuarioSesion
): Promise<ResultadoComparacionStock> {
  if (usuario.rol !== 'DUENO') {
    throw new Error('Solo el Dueño puede comparar el stock con el servidor.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Necesitas conexión a internet para comparar el stock.');
  }
  if (!leerSesionServidor()?.token) {
    throw new Error('Tu sesión expiró. Vuelve a entrar.');
  }

  const resp = await apiFetch('/stock', {
    method: 'GET',
    cache: 'no-store',
  });

  if (resp.status === 401) {
    throw new Error('Tu sesión expiró. Vuelve a entrar.');
  }
  if (resp.status === 403) {
    throw new Error('No tienes permiso para consultar el stock del servidor.');
  }
  if (!resp.ok) {
    throw new Error('No se pudo consultar el stock del servidor.');
  }

  const body = (await resp.json().catch(() => null)) as
    | {
        stock?: Array<{
          producto_id?: unknown;
          lote?: unknown;
          fecha_vencimiento?: unknown;
          cantidad_milesimas?: unknown;
        }>;
      }
    | Array<{
        producto_id?: unknown;
        lote?: unknown;
        fecha_vencimiento?: unknown;
        cantidad_milesimas?: unknown;
      }>
    | null;

  const filasServidor = Array.isArray(body)
    ? body
    : Array.isArray(body?.stock)
      ? body.stock
      : [];

  const db = await abrirDB();
  const tx = db.transaction([APP_STORE_PRODUCTOS, APP_STORE_MOVIMIENTOS_INVENTARIO], 'readonly');
  const [productos, movimientos] = await Promise.all([
    reqToPromise<Producto[]>(tx.objectStore(APP_STORE_PRODUCTOS).getAll()),
    reqToPromise<MovimientoInventario[]>(
      tx.objectStore(APP_STORE_MOVIMIENTOS_INVENTARIO).getAll()
    ),
  ]);

  const productoPorId = new Map(productos.map((p) => [p.id, p]));

  const localPorLote = new Map<
    string,
    { producto_id: string; lote: string; cantidad_milesimas: number }
  >();
  const localTotalPorProducto = new Map<string, number>();

  for (const mov of movimientos) {
    if (mov.estado !== 'ACTIVO') continue;
    const delta = mov.signo * mov.cantidad_milesimas;
    if (!Number.isFinite(delta) || delta === 0) continue;

    const loteNorm = mov.lote?.trim() || 'GENERAL';
    const clave = `${mov.producto_id}\u0000${loteNorm}`;
    const previo = localPorLote.get(clave);
    localPorLote.set(clave, {
      producto_id: mov.producto_id,
      lote: loteNorm,
      cantidad_milesimas: (previo?.cantidad_milesimas ?? 0) + delta,
    });

    localTotalPorProducto.set(
      mov.producto_id,
      (localTotalPorProducto.get(mov.producto_id) ?? 0) + delta
    );
  }

  const servidorPorLote = new Map<
    string,
    { producto_id: string; lote: string; cantidad_milesimas: number }
  >();
  const servidorTotalPorProducto = new Map<string, number>();

  for (const fila of filasServidor) {
    if (!fila || typeof fila.producto_id !== 'string' || !fila.producto_id) continue;
    const cant =
      typeof fila.cantidad_milesimas === 'number' && Number.isFinite(fila.cantidad_milesimas)
        ? Math.trunc(fila.cantidad_milesimas)
        : 0;
    if (cant === 0) continue;

    const loteNorm =
      typeof fila.lote === 'string' && fila.lote.trim() ? fila.lote.trim() : 'GENERAL';
    const clave = `${fila.producto_id}\u0000${loteNorm}`;
    const previo = servidorPorLote.get(clave);
    servidorPorLote.set(clave, {
      producto_id: fila.producto_id,
      lote: loteNorm,
      cantidad_milesimas: (previo?.cantidad_milesimas ?? 0) + cant,
    });

    servidorTotalPorProducto.set(
      fila.producto_id,
      (servidorTotalPorProducto.get(fila.producto_id) ?? 0) + cant
    );
  }

  const todosProductosIds = new Set<string>([
    ...localTotalPorProducto.keys(),
    ...servidorTotalPorProducto.keys(),
  ]);

  const diferenciasTotales: DiferenciaTotalProductoServidor[] = [];
  for (const productoId of todosProductosIds) {
    const localMilesimas = localTotalPorProducto.get(productoId) ?? 0;
    const servidorMilesimas = servidorTotalPorProducto.get(productoId) ?? 0;
    if (localMilesimas !== servidorMilesimas) {
      const prod = productoPorId.get(productoId);
      diferenciasTotales.push({
        producto_id: productoId,
        producto_nombre: prod?.nombre ?? productoId,
        unidad: prod?.unidad ?? 'unidad',
        local_milesimas: localMilesimas,
        servidor_milesimas: servidorMilesimas,
      });
    }
  }
  diferenciasTotales.sort((a, b) =>
    a.producto_nombre.localeCompare(b.producto_nombre, 'es')
  );

  const todasLasClaves = new Set<string>([
    ...localPorLote.keys(),
    ...servidorPorLote.keys(),
  ]);

  const diferencias: DiferenciaStockServidor[] = [];
  for (const clave of todasLasClaves) {
    const local = localPorLote.get(clave);
    const servidor = servidorPorLote.get(clave);
    const localMilesimas = local?.cantidad_milesimas ?? 0;
    const servidorMilesimas = servidor?.cantidad_milesimas ?? 0;
    if (localMilesimas !== servidorMilesimas) {
      const productoId = local?.producto_id ?? servidor?.producto_id ?? '';
      const lote = local?.lote ?? servidor?.lote ?? 'GENERAL';
      const prod = productoPorId.get(productoId);
      diferencias.push({
        producto_id: productoId,
        producto_nombre: prod?.nombre ?? productoId,
        unidad: prod?.unidad ?? 'unidad',
        lote,
        local_milesimas: localMilesimas,
        servidor_milesimas: servidorMilesimas,
      });
    }
  }

  diferencias.sort((a, b) => {
    const cmpNombre = a.producto_nombre.localeCompare(b.producto_nombre, 'es');
    if (cmpNombre !== 0) return cmpNombre;
    return a.lote.localeCompare(b.lote, 'es');
  });

  const totalesCoinciden = diferenciasTotales.length === 0;
  return {
    coincide: totalesCoinciden && diferencias.length === 0,
    totalesCoinciden,
    diferenciasTotales,
    diferencias,
  };
}

// Registrar el manejador en indexedDb.ts sin crear dependencias circulares
registrarHandlerCambioSync(notificarCambioLocalSync);
