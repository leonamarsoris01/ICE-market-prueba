/**
 * Control de la hora del teléfono. El servidor manda su hora en cada respuesta (X-Hora-Servidor);
 * si la del teléfono difiere más de 5 minutos, se avisa y cada venta viaja marcada con el desfase.
 */
const CLAVE = 'ice_desfase_reloj_v1';
export const UMBRAL_DESFASE_S = 300;
const EVENTO = 'ice-desfase-reloj';

let desfaseS: number | null = null;

try {
  const g = localStorage.getItem(CLAVE);
  if (g !== null && Number.isFinite(Number(g))) desfaseS = Math.trunc(Number(g));
} catch {
  /* sin almacenamiento: solo en memoria */
}

/** Segundos que el reloj del teléfono va adelantado (+) o atrasado (−) respecto al servidor; null = no medido. */
export function leerDesfaseReloj(): number | null {
  return desfaseS;
}

export function relojDesajustado(): boolean {
  return desfaseS !== null && Math.abs(desfaseS) > UMBRAL_DESFASE_S;
}

/** Calcula el desfase con la cabecera de una respuesta del servidor. */
export function registrarHoraServidor(cabecera: string | null): void {
  if (!cabecera) return;
  const servidor = Date.parse(cabecera);
  if (!Number.isFinite(servidor)) return;
  const nuevo = Math.round((Date.now() - servidor) / 1000);
  if (nuevo === desfaseS) return;
  const cambioEstado = relojDesajustado() !== (Math.abs(nuevo) > UMBRAL_DESFASE_S);
  desfaseS = nuevo;
  try {
    localStorage.setItem(CLAVE, String(nuevo));
  } catch {
    /* ignorar */
  }
  if (cambioEstado || Math.abs(nuevo) > UMBRAL_DESFASE_S) {
    try {
      window.dispatchEvent(new Event(EVENTO));
    } catch {
      /* ignorar */
    }
  }
}

export function suscribirDesfaseReloj(cb: () => void): () => void {
  window.addEventListener(EVENTO, cb);
  return () => window.removeEventListener(EVENTO, cb);
}
