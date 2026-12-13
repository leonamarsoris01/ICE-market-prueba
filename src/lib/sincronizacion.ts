import { abrirDB, registrarHandlerCambioSync } from '../db/indexedDb';
import type {
  Configuracion,
  Moneda,
  Producto,
  TasasDetallePorMoneda,
  UnidadMedida,
  UsuarioSesion,
} from '../types/modelo';
import { apiFetch, leerSesionServidor } from './servidor';

export const SYNC_DB_NAME = 'ice_market_sync';
export const SYNC_DB_VERSION = 1;

const STORE_VERSIONES = 'versiones';
const STORE_PENDIENTES = 'pendientes';
const STORAGE_ULTIMA_BAJADA_KEY = 'ice_sync_ultima_bajada_v1';

const APP_STORE_CONFIGURACION = 'configuracion';
const APP_STORE_PRODUCTOS = 'productos';

export type TipoDocSync = 'config' | 'producto';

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

export interface EstadoSync {
  sincronizando: boolean;
  pendientes: number;
  ultimaBajadaEn: string | null;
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

export async function obtenerEstadoSync(): Promise<EstadoSync> {
  const pendientes = await contarPendientesSync().catch(() => 0);
  return {
    sincronizando: sincronizandoAhora || encolandoSync,
    pendientes,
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
  tipo: TipoDocSync;
  ids: string[];
  usuario?: UsuarioSesion | null;
}): Promise<void> {
  if (!puedeUsuarioSubir(params.usuario)) return;
  const idsUnicos = Array.from(new Set(params.ids.filter(Boolean)));
  if (idsUnicos.length === 0) return;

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

// Registrar el manejador en indexedDb.ts sin crear dependencias circulares
registrarHandlerCambioSync(notificarCambioLocalSync);
