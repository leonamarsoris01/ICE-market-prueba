import { Sparkles, Trophy } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatearMoneda } from '../lib/dinero';
import { obtenerMiMeta, type MiMetaSemanal } from '../lib/sueldos';

interface MetaSemanalBannerProps {
  usuarioId: string;
  /** Cambia cuando hay una venta nueva o una sincronización, para volver a leer el avance. */
  refrescarClave: number;
}

const CHISPAS = Array.from({ length: 16 }, (_, i) => {
  const ang = (i / 16) * Math.PI * 2;
  const radio = 70 + (i % 3) * 28;
  return {
    dx: `${Math.round(Math.cos(ang) * radio)}px`,
    dy: `${Math.round(Math.sin(ang) * radio)}px`,
    color: ['#facc15', '#34d399', '#38bdf8', '#f472b6'][i % 4],
    retraso: `${(i % 4) * 0.06}s`,
  };
});

function frase(pct: number): string {
  if (pct >= 100) return '¡Meta lograda!';
  if (pct >= 75) return '¡Casi la tienes!';
  if (pct >= 50) return '¡Ya pasaste la mitad!';
  if (pct >= 25) return '¡Buen arranque!';
  return '¡Vamos con todo!';
}

function leerFlag(clave: string): boolean {
  try {
    return localStorage.getItem(clave) === '1';
  } catch {
    return false;
  }
}
function guardarFlag(clave: string): void {
  try {
    localStorage.setItem(clave, '1');
  } catch {
    /* sin almacenamiento: se celebra de nuevo, no pasa nada */
  }
}

/** Barra de la meta semanal: solo lo vendido frente a la meta (nunca costos, ganancia ni bono). */
export function MetaSemanalBanner({ usuarioId, refrescarClave }: MetaSemanalBannerProps) {
  const [meta, setMeta] = useState<MiMetaSemanal | null>(null);
  const [celebrando, setCelebrando] = useState(false);
  const enCurso = useRef(false);
  const temporizador = useRef<number | null>(null);

  const repetir = useRef(false);

  const cargar = useCallback(async () => {
    // Si ya hay una consulta en curso, se pide otra apenas termine (no se pierde ningún aviso).
    if (enCurso.current) {
      repetir.current = true;
      return;
    }
    enCurso.current = true;
    try {
      setMeta(await obtenerMiMeta());
    } catch {
      /* sin conexión: se queda con el último avance conocido */
    } finally {
      enCurso.current = false;
      if (repetir.current) {
        repetir.current = false;
        void cargar();
      }
    }
  }, []);

  // Al registrar o sincronizar una venta: consulta ya y otra vez unos segundos después,
  // porque la venta puede tardar en llegar al servidor.
  useEffect(() => {
    void cargar();
    const t1 = window.setTimeout(() => void cargar(), 2500);
    const t2 = window.setTimeout(() => void cargar(), 7000);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [cargar, refrescarClave]);

  useEffect(() => {
    const cada = window.setInterval(() => {
      if (document.visibilityState === 'visible') void cargar();
    }, 90_000);
    const alVolver = () => void cargar();
    window.addEventListener('online', alVolver);
    return () => {
      window.clearInterval(cada);
      window.removeEventListener('online', alVolver);
    };
  }, [cargar]);

  const configurado = meta?.configurado === true;
  const metaCentavos = meta?.meta_cup_centavos ?? 0;
  const vendido = meta?.vendido_cup_centavos ?? 0;
  const pctReal = metaCentavos > 0 ? Math.floor((vendido * 100) / metaCentavos) : vendido > 0 ? 100 : 0;
  const pct = Math.min(100, pctReal);
  const lograda = configurado && pctReal >= 100;
  const claveLogro = meta ? `ice_meta_lograda_${usuarioId}_${meta.semana_desde}` : '';

  useEffect(() => {
    if (!lograda || !claveLogro || leerFlag(claveLogro)) return;
    guardarFlag(claveLogro);
    setCelebrando(true);
    temporizador.current = window.setTimeout(() => setCelebrando(false), 6000);
  }, [lograda, claveLogro]);

  useEffect(
    () => () => {
      if (temporizador.current) window.clearTimeout(temporizador.current);
    },
    []
  );

  if (!configurado) return null;

  return (
    <>
      <section
        aria-label="Meta de la semana"
        className="shrink-0 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2"
      >
        <div className="mx-auto max-w-2xl">
          <div className="flex items-center justify-between gap-2 mb-1">
            <p className="flex items-center gap-1.5 text-xs font-extrabold text-slate-800 dark:text-slate-100">
              <button
                type="button"
                disabled={!lograda}
                aria-label="Ver el logro otra vez"
                onClick={() => {
                  setCelebrando(true);
                  if (temporizador.current) window.clearTimeout(temporizador.current);
                  temporizador.current = window.setTimeout(() => setCelebrando(false), 6000);
                }}
                className="inline-flex"
              >
                <Trophy
                  className={`h-4 w-4 ${lograda ? 'text-yellow-500 meta-pulso rounded-full' : 'text-slate-400 dark:text-slate-500'}`}
                />
              </button>
              Meta de la semana · <span className={lograda ? 'text-yellow-600 dark:text-yellow-400' : 'text-emerald-700 dark:text-emerald-400'}>{frase(pctReal)}</span>
            </p>
            <span className="text-xs font-black tabular-nums text-slate-900 dark:text-white">{pctReal}%</span>
          </div>

          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-label="Avance de la meta semanal"
            className="relative h-3.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800 ring-1 ring-inset ring-black/5"
          >
            <div
              className={`meta-brillo relative h-full overflow-hidden rounded-full transition-[width] duration-1000 ease-out ${
                lograda
                  ? 'bg-gradient-to-r from-yellow-400 via-amber-400 to-orange-400'
                  : 'bg-gradient-to-r from-sky-400 via-emerald-400 to-emerald-500'
              }`}
              style={{ width: `${pct}%` }}
            />
            {[25, 50, 75].map((m) => (
              <span
                key={m}
                aria-hidden="true"
                className="absolute top-0 h-full w-px bg-white/70 dark:bg-slate-950/60"
                style={{ left: `${m}%` }}
              />
            ))}
          </div>

          <p className="mt-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
            Llevas {formatearMoneda(vendido, 'CUP')} de {formatearMoneda(metaCentavos, 'CUP')}
          </p>
        </div>
      </section>

      {celebrando && (
        <div
          role="status"
          aria-live="polite"
          onClick={() => setCelebrando(false)}
          className="fixed inset-x-0 top-20 z-[60] flex justify-center px-4 pointer-events-none"
        >
          <div className="meta-aparece pointer-events-auto relative w-full max-w-xs rounded-3xl border border-yellow-300/70 bg-gradient-to-b from-yellow-50 to-amber-100 dark:from-yellow-950 dark:to-amber-900 px-5 py-5 text-center shadow-2xl">
            <div className="absolute left-1/2 top-12 h-0 w-0" aria-hidden="true">
              {CHISPAS.map((c, i) => (
                <span
                  key={i}
                  className="meta-chispa absolute h-2 w-2 rounded-full"
                  style={{ background: c.color, animationDelay: c.retraso, ['--dx' as string]: c.dx, ['--dy' as string]: c.dy }}
                />
              ))}
            </div>
            <div className="meta-trofeo mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-yellow-400 text-white shadow-lg shadow-yellow-500/40">
              <Trophy className="h-9 w-9" />
            </div>
            <p className="mt-3 flex items-center justify-center gap-1 text-[11px] font-black tracking-widest text-amber-700 dark:text-amber-300">
              <Sparkles className="h-3.5 w-3.5" /> LOGRO DESBLOQUEADO <Sparkles className="h-3.5 w-3.5" />
            </p>
            <p className="mt-1 text-lg font-black text-slate-900 dark:text-white">¡Meta semanal alcanzada!</p>
            <p className="mt-0.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
              Superaste tu meta de ventas de esta semana. ¡Sigue así!
            </p>
          </div>
        </div>
      )}
    </>
  );
}
