import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../lib/servidor';
import { hoyCuba, sumarDias } from '../lib/gastos';

interface VentaAviso {
  id: string;
  folio: number;
  fecha: string;
  hora: string;
  usuario_nombre: string;
  alertas?: string[];
}

const CLAVE_VISTAS = 'ice_avisos_reloj_vistos_v1';

function leerVistas(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(CLAVE_VISTAS) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Para Dueño/Admin: ventas de los últimos 7 días que llegaron de un dispositivo con la hora mal. */
export function AvisosRelojDueno() {
  const [ventas, setVentas] = useState<VentaAviso[]>([]);
  const [vistas, setVistas] = useState<string[]>(leerVistas);
  const [abierto, setAbierto] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const desde = sumarDias(hoyCuba(), -7);
      const resp = await apiFetch(`/ventas?limite=200&desde=${desde}`);
      if (!resp.ok) return;
      const body = (await resp.json()) as { ventas?: VentaAviso[] };
      setVentas((body.ventas ?? []).filter((v) => Array.isArray(v.alertas) && v.alertas.includes('reloj_desajustado')));
    } catch {
      /* sin conexión: se vuelve a intentar luego */
    }
  }, []);

  useEffect(() => {
    void cargar();
    const t = setInterval(() => void cargar(), 5 * 60_000);
    return () => clearInterval(t);
  }, [cargar]);

  const nuevas = ventas.filter((v) => !vistas.includes(v.id));
  if (nuevas.length === 0) return null;

  const descartar = () => {
    const todas = Array.from(new Set([...vistas, ...nuevas.map((v) => v.id)])).slice(-500);
    setVistas(todas);
    try {
      localStorage.setItem(CLAVE_VISTAS, JSON.stringify(todas));
    } catch {
      /* ignorar */
    }
  };

  const quienes = Array.from(new Set(nuevas.map((v) => v.usuario_nombre))).join(', ');
  return (
    <div role="alert" className="bg-amber-100 text-amber-950 border-b border-amber-300 px-4 py-2 text-xs sm:text-sm">
      <div className="flex items-center justify-between gap-3">
        <p className="font-semibold">
          {nuevas.length} venta(s) llegaron de un teléfono con la hora mal ({quienes}). Pueden estar en el día o la semana equivocada.
        </p>
        <div className="flex gap-2 shrink-0">
          <button type="button" onClick={() => setAbierto((a) => !a)} className="underline">
            {abierto ? 'Ocultar' : 'Ver'}
          </button>
          <button type="button" onClick={descartar} className="underline">
            Entendido
          </button>
        </div>
      </div>
      {abierto && (
        <ul className="mt-1 space-y-0.5">
          {nuevas.map((v) => (
            <li key={v.id} className="tabular-nums">
              Venta #{v.folio} · {v.usuario_nombre} · anotada {v.fecha} {v.hora}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
