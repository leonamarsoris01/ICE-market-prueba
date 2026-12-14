import { generarId } from '../lib/crypto';
import type {
  CambioHistorial,
  Moneda,
  OrigenCambioHistorial,
  RolCambioHistorial,
  TipoCambioHistorial,
  UsuarioSesion,
} from '../types/modelo';

export const HISTORIAL_DB_NAME = 'ice_market_historial';
export const HISTORIAL_DB_VERSION = 1;
const STORE_CAMBIOS = 'cambios';

let historialDbPromise: Promise<IDBDatabase> | null = null;
const avisoListeners = new Set<(mensaje: string) => void>();

export function suscribirAvisoHistorial(listener: (mensaje: string) => void): () => void {
  avisoListeners.add(listener);
  return () => {
    avisoListeners.delete(listener);
  };
}

function emitirAvisoDiscreto(mensaje: string): void {
  for (const listener of avisoListeners) {
    try {
      listener(mensaje);
    } catch {
      // Ignorar errores en listeners de UI
    }
  }
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Error en IndexedDB historial'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Error en transacción de historial'));
    tx.onabort = () => reject(tx.error ?? new Error('Transacción de historial abortada'));
  });
}

function abrirHistorialDB(): Promise<IDBDatabase> {
  if (historialDbPromise) return historialDbPromise;
  historialDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(HISTORIAL_DB_NAME, HISTORIAL_DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CAMBIOS)) {
        const store = db.createObjectStore(STORE_CAMBIOS, { keyPath: 'id' });
        store.createIndex('fecha_hora_iso', 'fecha_hora_iso', { unique: false });
        store.createIndex('tipo', 'tipo', { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      historialDbPromise = null;
      reject(req.error ?? new Error('No se pudo abrir la base de historial'));
    };
  });
  return historialDbPromise;
}

/**
 * Calcula la variación porcentual en décimas de % (enteros, sin flotantes).
 * Ej: 970 -> 1000 devuelve +31 (+3,1%).
 */
export function calcularVariacionPctDecimas(anterior: number, nuevo: number): number | null {
  const ant = Math.trunc(anterior);
  const nvo = Math.trunc(nuevo);
  if (ant <= 0) return null;
  const diff = nvo - ant;
  if (diff === 0) return 0;
  const signo = diff < 0 ? -1 : 1;
  const absDiff = Math.abs(diff);
  return signo * Math.trunc((absDiff * 1000 + Math.trunc(ant / 2)) / ant);
}

export function rolDesdeUsuario(usuario?: UsuarioSesion | null): RolCambioHistorial {
  if (!usuario) return 'Sistema';
  return usuario.rol === 'DUENO' ? 'Dueño' : usuario.rol === 'ADMIN' ? 'Admin' : 'Vendedor';
}

export interface EntradaCambioHistorial {
  fecha_hora_iso?: string;
  tipo: TipoCambioHistorial;
  objeto: string;
  producto_id?: string | null;
  producto_nombre?: string | null;
  valor_anterior: number;
  valor_nuevo: number;
  moneda_anterior?: Moneda | null;
  moneda_nueva?: Moneda | null;
  escala: 'centavos' | 'bp';
  origen: OrigenCambioHistorial;
  rol: RolCambioHistorial;
}

/**
 * Solo agrega registros (append-only) cuando realmente cambió el valor.
 * Si falla, no bloquea ni revierte la operación principal y emite un aviso discreto.
 */
export async function registrarCambiosHistorial(
  entradas: EntradaCambioHistorial[]
): Promise<boolean> {
  const validas = entradas.filter((e) => {
    const cambioValor = Math.trunc(e.valor_anterior) !== Math.trunc(e.valor_nuevo);
    const cambioMoneda = (e.moneda_anterior ?? null) !== (e.moneda_nueva ?? null);
    return cambioValor || cambioMoneda;
  });
  if (validas.length === 0) return true;

  try {
    const db = await abrirHistorialDB();
    const tx = db.transaction([STORE_CAMBIOS], 'readwrite');
    const store = tx.objectStore(STORE_CAMBIOS);
    const ahoraIso = new Date().toISOString();

    for (const e of validas) {
      const ant = Math.trunc(e.valor_anterior);
      const nvo = Math.trunc(e.valor_nuevo);
      const mismaMoneda = (e.moneda_anterior ?? null) === (e.moneda_nueva ?? null);
      const variacion = mismaMoneda ? calcularVariacionPctDecimas(ant, nvo) : null;

      const registro: CambioHistorial = {
        id: generarId(),
        fecha_hora_iso: e.fecha_hora_iso ?? ahoraIso,
        tipo: e.tipo,
        objeto: e.objeto,
        producto_id: e.producto_id ?? null,
        producto_nombre: e.producto_nombre ?? null,
        valor_anterior: ant,
        valor_nuevo: nvo,
        moneda_anterior: e.moneda_anterior ?? null,
        moneda_nueva: e.moneda_nueva ?? null,
        escala: e.escala,
        variacion_pct_decimas: variacion,
        origen: e.origen,
        rol: e.rol,
      };
      store.add(registro);
    }

    await txDone(tx);
    return true;
  } catch (err) {
    console.warn('No se pudo guardar en historial de cambios:', err);
    emitirAvisoDiscreto('El cambio se guardó, pero no se pudo registrar en el historial.');
    return false;
  }
}

export async function cargarHistorialCambios(): Promise<CambioHistorial[]> {
  try {
    const db = await abrirHistorialDB();
    const tx = db.transaction([STORE_CAMBIOS], 'readonly');
    const todos = await reqToPromise<CambioHistorial[]>(tx.objectStore(STORE_CAMBIOS).getAll());
    return todos.sort((a, b) => b.fecha_hora_iso.localeCompare(a.fecha_hora_iso));
  } catch (err) {
    console.warn('No se pudo leer historial de cambios:', err);
    return [];
  }
}

/**
 * Restaura registros desde respaldo sin duplicar IDs existentes ni borrar los ya guardados.
 */
export async function importarHistorialCambiosSinDuplicados(
  registros: unknown
): Promise<void> {
  if (!Array.isArray(registros) || registros.length === 0) return;
  try {
    const db = await abrirHistorialDB();
    const tx = db.transaction([STORE_CAMBIOS], 'readwrite');
    const store = tx.objectStore(STORE_CAMBIOS);
    const keys = await reqToPromise<IDBValidKey[]>(store.getAllKeys());
    const existentes = new Set(keys.map((k) => String(k)));

    for (const raw of registros) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Partial<CambioHistorial>;
      if (
        typeof item.id !== 'string' ||
        !item.id ||
        typeof item.fecha_hora_iso !== 'string' ||
        typeof item.tipo !== 'string' ||
        typeof item.objeto !== 'string'
      ) {
        continue;
      }
      if (existentes.has(item.id)) continue;
      existentes.add(item.id);
      store.add(item as CambioHistorial);
    }

    await txDone(tx);
  } catch (err) {
    console.warn('No se pudo restaurar historial de cambios:', err);
    emitirAvisoDiscreto('El respaldo principal se restauró, pero no se pudo importar el historial.');
  }
}

function agregarSeparadorMilesPunto(enteroStr: string): string {
  return enteroStr.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function formatearNumeroHistorialCentavos(centavos: number): string {
  const entero = Math.trunc(centavos);
  const negativo = entero < 0;
  const abs = Math.abs(entero);
  const unidades = Math.trunc(abs / 100);
  const resto = abs % 100;
  const prefijo = negativo ? '-' : '';
  const unidadesStr = agregarSeparadorMilesPunto(String(unidades));
  if (resto === 0) return `${prefijo}${unidadesStr}`;
  return `${prefijo}${unidadesStr},${String(resto).padStart(2, '0')}`;
}

export function formatearNumeroHistorialBp(bp: number): string {
  const entero = Math.trunc(bp);
  const abs = Math.abs(entero);
  const pct = Math.trunc(abs / 100);
  const resto = abs % 100;
  const prefijo = entero < 0 ? '-' : '';
  if (resto === 0) return `${prefijo}${agregarSeparadorMilesPunto(String(pct))}%`;
  const dec = String(resto).padStart(2, '0').replace(/0+$/, '');
  return `${prefijo}${agregarSeparadorMilesPunto(String(pct))},${dec}%`;
}

export function formatearVariacionPctDecimas(decimas: number | null): string | null {
  if (decimas === null || !Number.isFinite(decimas)) return null;
  const entero = Math.trunc(decimas);
  const signo = entero > 0 ? '+' : entero < 0 ? '-' : '';
  const abs = Math.abs(entero);
  const ent = Math.trunc(abs / 10);
  const dec = abs % 10;
  return `${signo}${agregarSeparadorMilesPunto(String(ent))},${dec}%`;
}

export function formatearFechaHoraDdMmAaaa(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = String(d.getFullYear());
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}
