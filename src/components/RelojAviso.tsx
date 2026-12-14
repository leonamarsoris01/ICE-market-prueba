import { useEffect, useState } from 'react';
import { leerDesfaseReloj, relojDesajustado, suscribirDesfaseReloj } from '../lib/reloj';

function describir(s: number): string {
  const a = Math.abs(s);
  const t = a >= 86400 ? `${Math.round(a / 86400)} día(s)` : a >= 3600 ? `${Math.round(a / 3600)} hora(s)` : `${Math.round(a / 60)} minuto(s)`;
  return `${t} ${s > 0 ? 'adelantada' : 'atrasada'}`;
}

/** Aviso para quien tenga la hora del teléfono mal puesta (las ventas quedarían en el día equivocado). */
export function RelojAviso() {
  const [, setN] = useState(0);
  useEffect(() => suscribirDesfaseReloj(() => setN((n) => n + 1)), []);
  const d = leerDesfaseReloj();
  if (d === null || !relojDesajustado()) return null;
  return (
    <div role="alert" className="bg-red-600 text-white text-xs sm:text-sm px-4 py-2 text-center font-semibold">
      La hora de este dispositivo está mal ({describir(d)}). Actívala en modo automático: si no, tus ventas se anotan en el día equivocado y el Dueño recibe un aviso.
    </div>
  );
}
