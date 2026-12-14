import { Ban, ChevronLeft, ChevronRight, Plus, Repeat, RefreshCw, X } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { convertirDesdeCupCentavos, formatearMoneda, parsearTextoACentavos } from '../lib/dinero';
import type { Moneda, TasasSnapshot } from '../types/modelo';
import {
  CATEGORIAS_GASTO,
  ETIQUETA_FRECUENCIA,
  diasEntre,
  etiquetaCategoriaGasto,
  etiquetaMes,
  fechaCorta,
  fechaValida,
  hoyCuba,
  idGastoDePeriodo,
  mesDeGasto,
  nuevoIdGasto,
  nuevoIdPlantilla,
  periodosDePlantilla,
  sumarDias,
  sumarMesTexto,
  type FrecuenciaGasto,
} from '../lib/gastos';
import { apiFetch } from '../lib/servidor';
import type { UsuarioSesion } from '../types/modelo';

interface GastoData {
  id: string;
  desde: string;
  hasta: string;
  categoria: string;
  descripcion: string;
  monto_cup_centavos: number;
  pago?: { moneda: Moneda; via: 'EFECTIVO' | 'TRANSFERENCIA'; importe_centavos: number; fecha?: string };
  registrado_por_nombre?: string;
  registrado_en?: string;
  anulado?: boolean;
  anulado_motivo?: string;
  anulado_por_nombre?: string;
  anulado_en?: string;
}

interface PlantillaData {
  id: string;
  categoria: string;
  descripcion: string;
  monto_cup_centavos: number;
  frecuencia: FrecuenciaGasto;
  desde: string;
  hasta: string | null;
  activo: boolean;
  pago_moneda?: Moneda;
  pago_via?: 'EFECTIVO' | 'TRANSFERENCIA';
  registrado_por_nombre?: string;
}

interface DocServidor<T> {
  id: string;
  version: number;
  data: T;
}

type Repeticion = 'UNA_VEZ' | FrecuenciaGasto;

/** Con qué se pagó: sale de la caja general. 'NINGUNO' = solo se registra, sin descontar dinero. */
const OPCIONES_PAGO: Array<{ valor: string; texto: string }> = [
  { valor: 'CUP|EFECTIVO', texto: 'CUP en efectivo' },
  { valor: 'CUP|TRANSFERENCIA', texto: 'CUP por transferencia' },
  { valor: 'USD|EFECTIVO', texto: 'USD en efectivo' },
  { valor: 'USD|TRANSFERENCIA', texto: 'USD por transferencia' },
  { valor: 'EUR|EFECTIVO', texto: 'EUR en efectivo' },
  { valor: 'EUR|TRANSFERENCIA', texto: 'EUR por transferencia' },
  { valor: 'MLC|EFECTIVO', texto: 'MLC en efectivo' },
  { valor: 'MLC|TRANSFERENCIA', texto: 'MLC por transferencia' },
  { valor: 'NINGUNO', texto: 'No descontar de la caja general' },
];
const ETIQ_VIA_PAGO = { EFECTIVO: 'efectivo', TRANSFERENCIA: 'transferencia' } as const;

const MAX_GENERADOS_POR_VEZ = 60;

const CLASE_INPUT =
  'w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white';

interface GastosViewProps {
  usuario: UsuarioSesion;
}

function mensajeDeError(cuerpo: unknown, porDefecto: string): string {
  if (cuerpo && typeof cuerpo === 'object' && 'error' in cuerpo) {
    const e = (cuerpo as { error?: unknown }).error;
    if (typeof e === 'string' && e) return e;
  }
  return porDefecto;
}

/** El pago de un gasto que genera una plantilla: se convierte a la moneda elegida con la tasa de hoy. */
function pagoDePlantilla(
  p: PlantillaData,
  inicio: string,
  hoy: string,
  tasas: TasasSnapshot | null
): { pago?: NonNullable<GastoData['pago']> } {
  if (!p.pago_moneda || !p.pago_via) return {};
  const importe =
    p.pago_moneda === 'CUP' ? p.monto_cup_centavos : tasas ? convertirDesdeCupCentavos(p.monto_cup_centavos, p.pago_moneda, tasas) : 0;
  if (importe <= 0) return {};
  return { pago: { moneda: p.pago_moneda, via: p.pago_via, importe_centavos: importe, ...(inicio <= hoy ? { fecha: inicio } : {}) } };
}

export function GastosView({ usuario }: GastosViewProps) {
  const esDueno = usuario.rol === 'DUENO';
  const [gastos, setGastos] = useState<Array<DocServidor<GastoData>>>([]);
  const [plantillas, setPlantillas] = useState<Array<DocServidor<PlantillaData>>>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [mes, setMes] = useState(() => hoyCuba().slice(0, 7));

  const [formAbierto, setFormAbierto] = useState(false);
  const [categoria, setCategoria] = useState('alquiler');
  const [descripcion, setDescripcion] = useState('');
  const [montoTexto, setMontoTexto] = useState('');
  const [repeticion, setRepeticion] = useState<Repeticion>('UNA_VEZ');
  const [opcionPago, setOpcionPago] = useState('CUP|EFECTIVO');
  const [montoPagoTexto, setMontoPagoTexto] = useState('');
  const [tasas, setTasas] = useState<TasasSnapshot | null>(null);
  const tasasRef = useRef<TasasSnapshot | null>(null);
  const pagoEditado = useRef(false);
  const [desde, setDesde] = useState(() => hoyCuba());
  const [hasta, setHasta] = useState(() => hoyCuba());
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState<string | null>(null);

  const [anulando, setAnulando] = useState<DocServidor<GastoData> | null>(null);
  const [motivo, setMotivo] = useState('');
  const [errorAnular, setErrorAnular] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const [deteniendo, setDeteniendo] = useState<DocServidor<PlantillaData> | null>(null);

  const cargaEnCurso = useRef(false);

  const cargarTasas = useCallback(async (): Promise<TasasSnapshot | null> => {
    try {
      const resp = await apiFetch('/docs/config/global', { cache: 'no-store' });
      const cuerpo = (await resp.json().catch(() => null)) as { data?: { tasas_actuales?: TasasSnapshot } } | null;
      const t = cuerpo?.data?.tasas_actuales ?? null;
      if (resp.ok && t) {
        tasasRef.current = t;
        setTasas(t);
        return t;
      }
    } catch {
      /* sin tasas: solo se puede pagar en CUP sin escribir el importe */
    }
    return tasasRef.current;
  }, []);

  useEffect(() => {
    void cargarTasas();
  }, [cargarTasas]);

  // Sugerencia del importe en otra moneda, mientras no lo hayas escrito tú.
  useEffect(() => {
    const mon = opcionPago.split('|')[0] as Moneda;
    if (opcionPago === 'NINGUNO' || mon === 'CUP' || !tasas || pagoEditado.current) return;
    const c = convertirDesdeCupCentavos(parsearTextoACentavos(montoTexto), mon, tasas);
    setMontoPagoTexto(c > 0 ? (c / 100).toFixed(2) : '');
  }, [opcionPago, montoTexto, tasas]);

  const leerLista = useCallback(async <T,>(tipo: string): Promise<Array<DocServidor<T>>> => {
    const resp = await apiFetch(`/docs/${tipo}`, { cache: 'no-store' });
    const cuerpo = (await resp.json().catch(() => null)) as { docs?: Array<DocServidor<T>> } | null;
    if (!resp.ok) throw new Error(mensajeDeError(cuerpo, 'No se pudo leer los gastos.'));
    return Array.isArray(cuerpo?.docs) ? cuerpo.docs : [];
  }, []);

  /** Crea los gastos de los períodos que ya empezaron y todavía no existen. Seguro de repetir: id fijo. */
  const generarPendientes = useCallback(
    async (
      lista: Array<DocServidor<PlantillaData>>,
      existentes: Set<string>
    ): Promise<{ creados: number; fallidos: number; quedan: number }> => {
      const hoy = hoyCuba();
      let creados = 0;
      let fallidos = 0;
      let quedan = 0;
      const tasasAhora = lista.some((x) => x.data.pago_moneda && x.data.pago_moneda !== 'CUP') ? await cargarTasas() : tasasRef.current;
      for (const p of lista) {
        if (!p.data.activo) continue;
        const periodos = periodosDePlantilla(
          { frecuencia: p.data.frecuencia, desde: p.data.desde, hasta: p.data.hasta },
          hoy
        );
        for (const per of periodos) {
          const id = idGastoDePeriodo(p.id, per.inicio);
          if (existentes.has(id)) continue;
          if (creados + fallidos >= MAX_GENERADOS_POR_VEZ) {
            quedan++;
            continue;
          }
          const resp = await apiFetch(`/docs/gasto/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              version: 0,
              data: {
                id,
                desde: per.inicio,
                hasta: per.fin,
                categoria: p.data.categoria,
                descripcion: p.data.descripcion,
                monto_cup_centavos: p.data.monto_cup_centavos,
                ...pagoDePlantilla(p.data, per.inicio, hoy, tasasAhora),
              },
            }),
          });
          if (resp.ok) creados++;
          else if (resp.status === 409) existentes.add(id);
          else fallidos++;
        }
      }
      return { creados, fallidos, quedan };
    },
    [cargarTasas]
  );

  const cargar = useCallback(async () => {
    if (cargaEnCurso.current) return;
    cargaEnCurso.current = true;
    setCargando(true);
    setError(null);
    try {
      const [g, pl] = await Promise.all([
        leerLista<GastoData>('gasto'),
        leerLista<PlantillaData>('gasto_recurrente'),
      ]);
      setPlantillas(pl);
      const existentes = new Set(g.map((x) => x.id));
      const res = await generarPendientes(pl, existentes);
      if (res.creados > 0) {
        setGastos(await leerLista<GastoData>('gasto'));
      } else {
        setGastos(g);
      }
      if (res.fallidos > 0) {
        setAviso(`No se pudieron crear ${res.fallidos} gastos repetidos. Vuelve a intentarlo.`);
      } else if (res.quedan > 0) {
        setAviso('Quedan gastos repetidos por crear. Pulsa "Actualizar" para continuar.');
      } else {
        setAviso(null);
      }
    } catch (e) {
      setError(
        e instanceof TypeError
          ? 'Sin conexión. Los gastos se registran y se ven solo con internet.'
          : e instanceof Error
            ? e.message
            : 'No se pudo cargar.'
      );
    } finally {
      cargaEnCurso.current = false;
      setCargando(false);
    }
  }, [generarPendientes, leerLista]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const gastosDelMes = useMemo(
    () =>
      gastos
        .filter((g) => mesDeGasto(g.data.desde) === mes)
        .sort((a, b) => (a.data.desde < b.data.desde ? 1 : a.data.desde > b.data.desde ? -1 : 0)),
    [gastos, mes]
  );

  const totalMes = useMemo(
    () =>
      gastosDelMes.reduce((s, g) => (g.data.anulado ? s : s + g.data.monto_cup_centavos), 0),
    [gastosDelMes]
  );

  const plantillasActivas = plantillas.filter((p) => p.data.activo);

  const abrirForm = () => {
    const hoy = hoyCuba();
    setCategoria('alquiler');
    setDescripcion('');
    setMontoTexto('');
    setRepeticion('UNA_VEZ');
    setDesde(hoy);
    setHasta(hoy);
    setErrorForm(null);
    pagoEditado.current = false;
    setOpcionPago('CUP|EFECTIVO');
    setMontoPagoTexto('');
    setFormAbierto(true);
  };

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorForm(null);
    const desc = descripcion.trim();
    const monto = parsearTextoACentavos(montoTexto);
    if (desc.length < 2) return setErrorForm('Escribe una descripción (mínimo 2 letras).');
    if (monto <= 0) return setErrorForm('Escribe un monto mayor que cero.');
    if (!fechaValida(desde)) return setErrorForm('La fecha de inicio no es válida.');
    if (repeticion === 'UNA_VEZ') {
      if (!fechaValida(hasta) || hasta < desde) {
        return setErrorForm('La fecha final no puede ser anterior a la de inicio.');
      }
      if (diasEntre(desde, hasta) + 1 > 366) return setErrorForm('Un gasto no puede cubrir más de 366 días.');
    }
    let pago: GastoData['pago'] | undefined;
    if (opcionPago !== 'NINGUNO') {
      const [mon, via] = opcionPago.split('|') as [Moneda, 'EFECTIVO' | 'TRANSFERENCIA'];
      if (repeticion === 'UNA_VEZ') {
        const importe = mon === 'CUP' ? monto : parsearTextoACentavos(montoPagoTexto);
        if (importe <= 0) return setErrorForm(`Escribe cuánto pagaste en ${mon}.`);
        pago = { moneda: mon, via, importe_centavos: importe, ...(desde <= hoyCuba() ? { fecha: desde } : {}) };
      }
    }
    setGuardando(true);
    try {
      if (repeticion === 'UNA_VEZ') {
        const id = nuevoIdGasto();
        const resp = await apiFetch(`/docs/gasto/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            version: 0,
            data: { id, desde, hasta, categoria, descripcion: desc, monto_cup_centavos: monto, ...(pago ? { pago } : {}) },
          }),
        });
        if (!resp.ok) {
          const cuerpo = await resp.json().catch(() => null);
          return setErrorForm(mensajeDeError(cuerpo, 'No se pudo guardar el gasto.'));
        }
      } else {
        const id = nuevoIdPlantilla();
        const resp = await apiFetch(`/docs/gasto_recurrente/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            version: 0,
            data: {
              id,
              categoria,
              descripcion: desc,
              monto_cup_centavos: monto,
              frecuencia: repeticion,
              desde,
              hasta: null,
              activo: true,
              ...(opcionPago !== 'NINGUNO' ? { pago_moneda: opcionPago.split('|')[0], pago_via: opcionPago.split('|')[1] } : {}),
            },
          }),
        });
        if (!resp.ok) {
          const cuerpo = await resp.json().catch(() => null);
          return setErrorForm(mensajeDeError(cuerpo, 'No se pudo guardar el gasto repetido.'));
        }
      }
      setFormAbierto(false);
      setMes(desde.slice(0, 7));
      await cargar();
    } catch {
      setErrorForm('Sin conexión. Inténtalo cuando tengas internet.');
    } finally {
      setGuardando(false);
    }
  };

  const detener = async (p: DocServidor<PlantillaData>) => {
    setTrabajando(true);
    try {
      const hoy = hoyCuba();
      const resp = await apiFetch(`/docs/gasto_recurrente/${p.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: p.version,
          data: { ...p.data, activo: false, hasta: hoy < p.data.desde ? p.data.desde : hoy },
        }),
      });
      if (!resp.ok) {
        const cuerpo = await resp.json().catch(() => null);
        setError(mensajeDeError(cuerpo, 'No se pudo detener.'));
      } else {
        await cargar();
      }
      setDeteniendo(null);
    } catch {
      setError('Sin conexión.');
      setDeteniendo(null);
    } finally {
      setTrabajando(false);
    }
  };

  const confirmarAnulacion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!anulando) return;
    const m = motivo.trim();
    if (m.length < 3 || m.length > 200) return setErrorAnular('El motivo debe tener de 3 a 200 letras.');
    setTrabajando(true);
    setErrorAnular(null);
    try {
      const resp = await apiFetch(`/docs/gasto/${anulando.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: anulando.version,
          data: { ...anulando.data, anulado: true, anulado_motivo: m },
        }),
      });
      if (!resp.ok) {
        const cuerpo = await resp.json().catch(() => null);
        return setErrorAnular(mensajeDeError(cuerpo, 'No se pudo anular.'));
      }
      setAnulando(null);
      setMotivo('');
      await cargar();
    } catch {
      setErrorAnular('Sin conexión.');
    } finally {
      setTrabajando(false);
    }
  };

  const mesActual = hoyCuba().slice(0, 7);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={abrirForm}
          className="flex-1 min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white flex items-center justify-center gap-1.5"
        >
          <Plus className="h-4 w-4" /> Registrar gasto
        </button>
        <button
          type="button"
          onClick={() => void cargar()}
          disabled={cargando}
          aria-label="Actualizar"
          className="min-h-[48px] min-w-[48px] rounded-xl border border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-slate-300 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      {aviso && (
        <p role="status" className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
          {aviso}
        </p>
      )}

      {plantillasActivas.length > 0 && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
          <h3 className="text-xs font-extrabold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
            <Repeat className="h-3.5 w-3.5" /> Gastos que se repiten
          </h3>
          {plantillasActivas.map((p) => (
            <div key={p.id} className="flex items-center gap-2 border-t border-slate-100 dark:border-slate-800 pt-2 first:border-0 first:pt-0">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{p.data.descripcion}</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {ETIQUETA_FRECUENCIA[p.data.frecuencia]} · desde {fechaCorta(p.data.desde)} ·{' '}
                  {etiquetaCategoriaGasto(p.data.categoria)}
                  {p.data.pago_moneda && p.data.pago_via ? ` · se paga en ${p.data.pago_moneda} (${ETIQ_VIA_PAGO[p.data.pago_via]})` : ''}
                </p>
              </div>
              <span className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                {formatearMoneda(p.data.monto_cup_centavos, 'CUP')}
              </span>
              <button
                type="button"
                disabled={trabajando}
                onClick={() => setDeteniendo(p)}
                className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-300 disabled:opacity-50"
              >
                Detener
              </button>
            </div>
          ))}
        </section>
      )}

      <div className="flex items-center justify-between rounded-2xl bg-slate-200/75 dark:bg-slate-800/80 p-1">
        <button
          type="button"
          onClick={() => setMes((m) => sumarMesTexto(m, -1))}
          aria-label="Mes anterior"
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-300"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <span className="text-sm font-extrabold capitalize text-slate-900 dark:text-white">{etiquetaMes(mes)}</span>
        <button
          type="button"
          onClick={() => setMes((m) => sumarMesTexto(m, 1))}
          disabled={mes >= mesActual}
          aria-label="Mes siguiente"
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-300 disabled:opacity-30"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex items-center justify-between">
        <span className="text-xs font-bold text-slate-600 dark:text-slate-400">Total del mes (CUP)</span>
        <span className="text-lg font-extrabold tabular-nums text-slate-900 dark:text-white">
          {formatearMoneda(totalMes, 'CUP')}
        </span>
      </div>

      {!cargando && gastosDelMes.length === 0 && !error && (
        <p className="text-center text-xs text-slate-500 dark:text-slate-400 py-6">No hay gastos en este mes.</p>
      )}

      <ul className="space-y-2">
        {gastosDelMes.map((g) => {
          const anulado = g.data.anulado === true;
          const generado = g.id.startsWith('rec-');
          return (
            <li
              key={g.id}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3"
            >
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p
                    className={`text-sm font-bold text-slate-900 dark:text-white ${anulado ? 'line-through opacity-60' : ''}`}
                  >
                    {g.data.descripcion}
                    {generado && (
                      <span className="ml-1.5 align-middle text-[10px] font-bold rounded-md bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-300 px-1.5 py-0.5">
                        Repetido
                      </span>
                    )}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {etiquetaCategoriaGasto(g.data.categoria)} ·{' '}
                    {g.data.desde === g.data.hasta
                      ? fechaCorta(g.data.desde)
                      : `${fechaCorta(g.data.desde)} al ${fechaCorta(g.data.hasta)}`}
                    {g.data.registrado_por_nombre ? ` · ${g.data.registrado_por_nombre}` : ''}
                  </p>
                </div>
                <span
                  className={`text-sm font-extrabold tabular-nums text-slate-900 dark:text-white ${anulado ? 'line-through opacity-60' : ''}`}
                >
                  {formatearMoneda(g.data.monto_cup_centavos, 'CUP')}
                </span>
              </div>
              {g.data.pago && (
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Pagado con {formatearMoneda(g.data.pago.importe_centavos, g.data.pago.moneda)} · {ETIQ_VIA_PAGO[g.data.pago.via]}
                </p>
              )}
              {anulado ? (
                <p className="mt-1.5 text-[11px] font-semibold text-red-700 dark:text-red-400">
                  Anulado por {g.data.anulado_por_nombre ?? '—'}: {g.data.anulado_motivo}
                </p>
              ) : (
                esDueno && (
                  <button
                    type="button"
                    onClick={() => {
                      setAnulando(g);
                      setMotivo('');
                      setErrorAnular(null);
                    }}
                    className="mt-2 min-h-[34px] px-2.5 rounded-lg border border-red-300 dark:border-red-900 text-[11px] font-bold text-red-700 dark:text-red-400 inline-flex items-center gap-1"
                  >
                    <Ban className="h-3 w-3" /> Anular
                  </button>
                )
              )}
            </li>
          );
        })}
      </ul>

      {formAbierto && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs"
        >
          <form
            onSubmit={guardar}
            className="w-full max-w-md max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">Registrar gasto</h3>
              <button
                type="button"
                onClick={() => setFormAbierto(false)}
                aria-label="Cerrar"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label htmlFor="g-cat" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Categoría
              </label>
              <select id="g-cat" value={categoria} onChange={(e) => setCategoria(e.target.value)} className={CLASE_INPUT}>
                {CATEGORIAS_GASTO.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="g-desc" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Descripción
              </label>
              <input
                id="g-desc"
                type="text"
                required
                minLength={2}
                maxLength={200}
                value={descripcion}
                onChange={(e) => setDescripcion(e.target.value)}
                placeholder="Ej. Alquiler del local"
                className={CLASE_INPUT}
              />
            </div>

            <div>
              <label htmlFor="g-monto" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Monto en CUP{repeticion !== 'UNA_VEZ' ? ' (cada vez)' : ''}
              </label>
              <input
                id="g-monto"
                type="text"
                inputMode="decimal"
                required
                value={montoTexto}
                onChange={(e) => setMontoTexto(e.target.value)}
                placeholder="0.00"
                className={`${CLASE_INPUT} text-base font-bold tabular-nums`}
              />
            </div>

            <div>
              <label htmlFor="g-pago" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                ¿Con qué lo pagaste?
              </label>
              <select
                id="g-pago"
                value={opcionPago}
                onChange={(e) => {
                  const v = e.target.value;
                  setOpcionPago(v);
                  pagoEditado.current = false;
                }}
                className={CLASE_INPUT}
              >
                {OPCIONES_PAGO.map((o) => (
                  <option key={o.valor} value={o.valor}>
                    {o.texto}
                  </option>
                ))}
              </select>
              {opcionPago !== 'NINGUNO' && opcionPago.split('|')[0] !== 'CUP' && repeticion === 'UNA_VEZ' && (
                <input
                  type="text"
                  inputMode="decimal"
                  value={montoPagoTexto}
                  onChange={(e) => {
                    pagoEditado.current = true;
                    setMontoPagoTexto(e.target.value);
                  }}
                  placeholder={`Cuánto pagaste en ${opcionPago.split('|')[0]}`}
                  aria-label={`Importe pagado en ${opcionPago.split('|')[0]}`}
                  className={`${CLASE_INPUT} mt-1.5 tabular-nums`}
                />
              )}
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {opcionPago === 'NINGUNO'
                  ? 'Solo queda registrado: no baja el dinero de la caja general.'
                  : repeticion !== 'UNA_VEZ'
                    ? 'Cada vez que toque, saldrá de la caja general (si es en otra moneda, se convierte con la tasa de ese día).'
                    : 'Este dinero sale de la caja general.'}
              </p>
            </div>

            <div>
              <span className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">¿Se repite?</span>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['UNA_VEZ', 'Una sola vez'],
                    ['diario', 'Cada día'],
                    ['semanal', 'Cada semana'],
                    ['mensual', 'Cada mes'],
                  ] as Array<[Repeticion, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setRepeticion(id)}
                    className={`min-h-[42px] rounded-xl text-xs font-bold border transition ${
                      repeticion === id
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className={repeticion === 'UNA_VEZ' ? 'grid grid-cols-2 gap-2' : ''}>
              <div>
                <label htmlFor="g-desde" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {repeticion === 'UNA_VEZ' ? 'Desde' : 'Empieza el'}
                </label>
                <input
                  id="g-desde"
                  type="date"
                  required
                  value={desde}
                  onChange={(e) => {
                    setDesde(e.target.value);
                    if (hasta < e.target.value) setHasta(e.target.value);
                  }}
                  className={CLASE_INPUT}
                />
              </div>
              {repeticion === 'UNA_VEZ' && (
                <div>
                  <label htmlFor="g-hasta" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Hasta
                  </label>
                  <input
                    id="g-hasta"
                    type="date"
                    required
                    min={desde}
                    max={sumarDias(desde, 365)}
                    value={hasta}
                    onChange={(e) => setHasta(e.target.value)}
                    className={CLASE_INPUT}
                  />
                </div>
              )}
            </div>

            {repeticion !== 'UNA_VEZ' && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                La app crea un gasto nuevo por cada {repeticion === 'diario' ? 'día' : repeticion === 'semanal' ? 'semana' : 'mes'},
                desde la fecha de inicio. Para dejar de repetirlo pulsa "Detener". Si cambia el monto, detén este y crea otro.
              </p>
            )}

            {errorForm && <p className="text-xs font-semibold text-red-600 dark:text-red-400">{errorForm}</p>}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={guardando}
                onClick={() => setFormAbierto(false)}
                className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={guardando}
                className="flex-1 min-h-[48px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white disabled:opacity-50"
              >
                {guardando ? 'Guardando...' : 'Guardar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {deteniendo && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-3.5">
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">Dejar de repetir</h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              «{deteniendo.data.descripcion}» ya no se creará más. Los gastos ya creados se quedan.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={trabajando}
                onClick={() => setDeteniendo(null)}
                className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={trabajando}
                onClick={() => void detener(deteniendo)}
                className="flex-1 min-h-[48px] rounded-xl bg-amber-600 text-sm font-extrabold text-white disabled:opacity-50"
              >
                {trabajando ? 'Deteniendo...' : 'Detener'}
              </button>
            </div>
          </div>
        </div>
      )}

      {anulando && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs"
        >
          <form
            onSubmit={confirmarAnulacion}
            className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-3.5"
          >
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">Anular gasto</h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {anulando.data.descripcion} · {formatearMoneda(anulando.data.monto_cup_centavos, 'CUP')}. Un gasto anulado no se puede reactivar.
            </p>
            <div>
              <label htmlFor="g-motivo" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Motivo (3 a 200 letras)
              </label>
              <input
                id="g-motivo"
                type="text"
                required
                minLength={3}
                maxLength={200}
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                className={CLASE_INPUT}
              />
            </div>
            {errorAnular && <p className="text-xs font-semibold text-red-600 dark:text-red-400">{errorAnular}</p>}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={trabajando}
                onClick={() => setAnulando(null)}
                className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={trabajando}
                className="flex-1 min-h-[48px] rounded-xl bg-red-600 text-sm font-extrabold text-white disabled:opacity-50"
              >
                {trabajando ? 'Anulando...' : 'Anular'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
