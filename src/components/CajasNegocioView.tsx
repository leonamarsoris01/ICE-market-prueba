import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  LockKeyhole,
  RefreshCw,
  User,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOnlineStatus } from '../hooks/usePWA';
import { formatearMoneda, parsearTextoACentavos } from '../lib/dinero';
import { apiFetch } from '../lib/servidor';
import { etiquetaTipoMovimientoCajaTurno } from '../lib/sincronizacion';
import {
  MONEDAS,
  type Moneda,
  type MontosPorMoneda,
  type TipoMovimientoTurnoCaja,
  type UsuarioSesion,
} from '../types/modelo';

interface CajasNegocioViewProps {
  usuario: UsuarioSesion;
  onRefrescarTurnoLocal?: () => Promise<void>;
}

type EstadoTurnoServidor = 'ABIERTO' | 'CERRADO';

interface TurnoResumenServidor {
  id: string;
  numero: number;
  usuario_id: string;
  usuario_nombre: string;
  rol: string;
  abierto_en: string;
  fecha: string;
  estado: EstadoTurnoServidor;
  fondo: MontosPorMoneda;
  cerrado_en: string | null;
  contado: MontosPorMoneda | null;
  nota_cierre: string | null;
  esperado_al_cerrar: MontosPorMoneda | null;
  diferencia: MontosPorMoneda | null;
  con_diferencia: boolean;
}

interface MovimientoCajaServidor {
  id: string;
  tipo: string;
  signo: number;
  moneda: Moneda;
  importe_centavos: number;
  nota: string;
  creado_en: string;
  usuario_nombre: string;
  estado: 'ACTIVO' | 'ANULADO';
  anulacion_motivo: string | null;
}

interface DesgloseMonedaServidor {
  fondo: number;
  cobros: number;
  vueltos: number;
  entradas: number;
  salidas: number;
}

interface CalculoActualServidor {
  por_moneda: Record<Moneda, DesgloseMonedaServidor>;
  esperado: MontosPorMoneda;
  ventas: {
    cantidad: number;
    total_cup_centavos: number;
    transferencias_cup_centavos: number;
  };
}

interface VentaTurnoServidor {
  folio: number;
  total_cup_centavos: number;
  creado_en: string;
  estado: string;
}

interface TurnoDetalleServidor extends TurnoResumenServidor {
  movimientos: MovimientoCajaServidor[];
  calculo_actual: CalculoActualServidor;
  ventas: VentaTurnoServidor[];
}

interface ResultadoCierreServidor {
  esperado: MontosPorMoneda;
  contado: MontosPorMoneda;
  diferencia: MontosPorMoneda;
}

const LIMITE_PAGINA = 30;

const MONTOS_CEROS: MontosPorMoneda = { CUP: 0, USD: 0, EUR: 0, MLC: 0 };

const MONTOS_TEXTO_CEROS: Record<Moneda, string> = {
  CUP: '0',
  USD: '0',
  EUR: '0',
  MLC: '0',
};

const TIPOS_MOVIMIENTO_CONOCIDOS = new Set<string>([
  'GASTO_NEGOCIO',
  'PAGO_PROVEEDOR',
  'ENTRADA_EFECTIVO',
  'IMPUESTO',
  'SALARIO',
  'RETIRO_DUENO',
]);

function normalizarMontos(raw: unknown): MontosPorMoneda {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    CUP: typeof obj.CUP === 'number' && Number.isFinite(obj.CUP) ? Math.trunc(obj.CUP) : 0,
    USD: typeof obj.USD === 'number' && Number.isFinite(obj.USD) ? Math.trunc(obj.USD) : 0,
    EUR: typeof obj.EUR === 'number' && Number.isFinite(obj.EUR) ? Math.trunc(obj.EUR) : 0,
    MLC: typeof obj.MLC === 'number' && Number.isFinite(obj.MLC) ? Math.trunc(obj.MLC) : 0,
  };
}

function normalizarMontosOpcional(raw: unknown): MontosPorMoneda | null {
  if (!raw || typeof raw !== 'object') return null;
  return normalizarMontos(raw);
}

function normalizarTurnoResumen(raw: Record<string, unknown>): TurnoResumenServidor {
  const estadoRaw = typeof raw.estado === 'string' ? raw.estado.toUpperCase() : 'CERRADO';
  return {
    id: String(raw.id ?? ''),
    numero: typeof raw.numero === 'number' ? raw.numero : Number(raw.numero ?? 0),
    usuario_id: String(raw.usuario_id ?? ''),
    usuario_nombre:
      typeof raw.usuario_nombre === 'string' && raw.usuario_nombre.trim()
        ? raw.usuario_nombre.trim()
        : 'Usuario',
    rol: typeof raw.rol === 'string' ? raw.rol : '',
    abierto_en: typeof raw.abierto_en === 'string' ? raw.abierto_en : '',
    fecha: typeof raw.fecha === 'string' ? raw.fecha : '',
    estado: estadoRaw === 'ABIERTO' ? 'ABIERTO' : 'CERRADO',
    fondo: normalizarMontos(raw.fondo),
    cerrado_en: typeof raw.cerrado_en === 'string' ? raw.cerrado_en : null,
    contado: normalizarMontosOpcional(raw.contado),
    nota_cierre: typeof raw.nota_cierre === 'string' ? raw.nota_cierre : null,
    esperado_al_cerrar: normalizarMontosOpcional(raw.esperado_al_cerrar),
    diferencia: normalizarMontosOpcional(raw.diferencia),
    con_diferencia: Boolean(raw.con_diferencia),
  };
}

function normalizarCalculoActual(raw: unknown): CalculoActualServidor {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const porMonedaRaw =
    obj.por_moneda && typeof obj.por_moneda === 'object'
      ? (obj.por_moneda as Record<string, unknown>)
      : {};
  const ventasRaw =
    obj.ventas && typeof obj.ventas === 'object'
      ? (obj.ventas as Record<string, unknown>)
      : {};

  const por_moneda = {} as Record<Moneda, DesgloseMonedaServidor>;
  for (const m of MONEDAS) {
    const item =
      porMonedaRaw[m] && typeof porMonedaRaw[m] === 'object'
        ? (porMonedaRaw[m] as Record<string, unknown>)
        : {};
    por_moneda[m] = {
      fondo: typeof item.fondo === 'number' ? Math.trunc(item.fondo) : 0,
      cobros: typeof item.cobros === 'number' ? Math.trunc(item.cobros) : 0,
      vueltos: typeof item.vueltos === 'number' ? Math.trunc(item.vueltos) : 0,
      entradas: typeof item.entradas === 'number' ? Math.trunc(item.entradas) : 0,
      salidas: typeof item.salidas === 'number' ? Math.trunc(item.salidas) : 0,
    };
  }

  return {
    por_moneda,
    esperado: normalizarMontos(obj.esperado),
    ventas: {
      cantidad: typeof ventasRaw.cantidad === 'number' ? Math.trunc(ventasRaw.cantidad) : 0,
      total_cup_centavos:
        typeof ventasRaw.total_cup_centavos === 'number'
          ? Math.trunc(ventasRaw.total_cup_centavos)
          : 0,
      transferencias_cup_centavos:
        typeof ventasRaw.transferencias_cup_centavos === 'number'
          ? Math.trunc(ventasRaw.transferencias_cup_centavos)
          : 0,
    },
  };
}

function normalizarTurnoDetalle(raw: Record<string, unknown>): TurnoDetalleServidor {
  const baseObj =
    raw.turno && typeof raw.turno === 'object'
      ? (raw.turno as Record<string, unknown>)
      : raw;
  const resumen = normalizarTurnoResumen(baseObj);
  const movsRaw = Array.isArray(raw.movimientos)
    ? raw.movimientos
    : Array.isArray(baseObj.movimientos)
      ? baseObj.movimientos
      : [];
  const ventasRaw = Array.isArray(raw.ventas)
    ? raw.ventas
    : Array.isArray(baseObj.ventas)
      ? baseObj.ventas
      : [];
  const calcRaw = raw.calculo_actual ?? baseObj.calculo_actual;

  const movimientos: MovimientoCajaServidor[] = movsRaw.map((item) => {
    const m = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const monedaRaw = typeof m.moneda === 'string' ? m.moneda.toUpperCase() : 'CUP';
    const moneda: Moneda = MONEDAS.includes(monedaRaw as Moneda) ? (monedaRaw as Moneda) : 'CUP';
    const tipo = typeof m.tipo === 'string' ? m.tipo : '';
    const signo =
      typeof m.signo === 'number'
        ? m.signo
        : tipo === 'ENTRADA_EFECTIVO'
          ? 1
          : -1;
    const estadoRaw = typeof m.estado === 'string' ? m.estado.toUpperCase() : 'ACTIVO';
    return {
      id: String(m.id ?? ''),
      tipo,
      signo,
      moneda,
      importe_centavos:
        typeof m.importe_centavos === 'number' ? Math.trunc(m.importe_centavos) : 0,
      nota: typeof m.nota === 'string' ? m.nota : '',
      creado_en: typeof m.creado_en === 'string' ? m.creado_en : '',
      usuario_nombre:
        typeof m.usuario_nombre === 'string' ? m.usuario_nombre : '',
      estado: estadoRaw === 'ANULADO' ? 'ANULADO' : 'ACTIVO',
      anulacion_motivo:
        typeof m.anulacion_motivo === 'string' ? m.anulacion_motivo : null,
    };
  });

  const ventas: VentaTurnoServidor[] = ventasRaw.map((item) => {
    const v = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    return {
      folio: typeof v.folio === 'number' ? v.folio : Number(v.folio ?? 0),
      total_cup_centavos:
        typeof v.total_cup_centavos === 'number' ? Math.trunc(v.total_cup_centavos) : 0,
      creado_en: typeof v.creado_en === 'string' ? v.creado_en : '',
      estado: typeof v.estado === 'string' ? v.estado : 'COMPLETADA',
    };
  });

  return {
    ...resumen,
    movimientos,
    calculo_actual: normalizarCalculoActual(calcRaw),
    ventas,
  };
}

function etiquetaRolServidor(rol: string): string {
  switch (rol.trim().toLowerCase()) {
    case 'dueno':
    case 'dueño':
      return 'Dueño';
    case 'admin':
      return 'Admin';
    case 'dependiente':
    case 'vendedor':
      return 'Dependiente';
    default:
      return rol;
  }
}

function etiquetaTipoMovimientoServidor(tipo: string): string {
  if (TIPOS_MOVIMIENTO_CONOCIDOS.has(tipo)) {
    return etiquetaTipoMovimientoCajaTurno(tipo as TipoMovimientoTurnoCaja);
  }
  if (!tipo) return 'Movimiento';
  return tipo.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

function formatearHoraCorta(iso: string | null): string {
  if (!iso) return '--:--';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '--:--';
  return new Date(ms).toLocaleTimeString('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatearFechaCorta(fecha: string, isoFallback?: string | null): string {
  const fuente = fecha || (isoFallback ? isoFallback.slice(0, 10) : '');
  if (!fuente) return '—';
  const partes = fuente.split('-');
  if (partes.length === 3) {
    return `${partes[2]}/${partes[1]}/${partes[0]}`;
  }
  return fuente;
}

async function extraerErrorRespuesta(resp: Response, fallback: string): Promise<string> {
  const body = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
  if (body) {
    if (typeof body.error === 'string' && body.error.trim()) return body.error.trim();
    if (typeof body.message === 'string' && body.message.trim()) return body.message.trim();
  }
  if (resp.status === 403) return 'No tienes permiso para realizar esta acción.';
  if (resp.status === 404) return 'No se encontró la caja en el servidor.';
  return `${fallback} (${resp.status})`;
}

function parsearMontosNoNegativos(
  textos: Record<Moneda, string>
): { ok: true; montos: MontosPorMoneda } | { ok: false; error: string } {
  const resultado: MontosPorMoneda = { ...MONTOS_CEROS };
  for (const m of MONEDAS) {
    const raw = (textos[m] ?? '').trim();
    if (!raw) {
      resultado[m] = 0;
      continue;
    }
    const valor = parsearTextoACentavos(raw);
    if (!Number.isFinite(valor) || valor < 0) {
      return {
        ok: false,
        error: `El importe en ${m} debe ser mayor o igual a 0.`,
      };
    }
    resultado[m] = Math.trunc(valor);
  }
  return { ok: true, montos: resultado };
}

export const CajasNegocioView: React.FC<CajasNegocioViewProps> = ({
  usuario,
  onRefrescarTurnoLocal,
}) => {
  const isOnline = useOnlineStatus();
  const esDueno = usuario.rol === 'DUENO';

  // Lista y filtros
  const [turnos, setTurnos] = useState<TurnoResumenServidor[]>([]);
  const [cargandoLista, setCargandoLista] = useState(false);
  const [cargandoMas, setCargandoMas] = useState(false);
  const [hayMas, setHayMas] = useState(false);
  const [ultimoNumeroPagina, setUltimoNumeroPagina] = useState<number | null>(null);
  const [usuariosVistos, setUsuariosVistos] = useState<Array<{ id: string; nombre: string }>>([]);

  const [filtroUsuarioId, setFiltroUsuarioId] = useState('');
  const [filtroDesde, setFiltroDesde] = useState('');
  const [filtroHasta, setFiltroHasta] = useState('');

  // Error y estado offline
  const [sinConexion, setSinConexion] = useState(!isOnline);
  const [errorLista, setErrorLista] = useState<string | null>(null);

  // Detalle de turno seleccionado
  const [turnoSeleccionadoId, setTurnoSeleccionadoId] = useState<string | null>(null);
  const [detalle, setDetalle] = useState<TurnoDetalleServidor | null>(null);
  const [cargandoDetalle, setCargandoDetalle] = useState(false);
  const [errorDetalle, setErrorDetalle] = useState<string | null>(null);
  const [mostrarVentasDetalle, setMostrarVentasDetalle] = useState(false);

  // Anular movimiento (solo DUENO)
  const [movimientoAAnular, setMovimientoAAnular] = useState<MovimientoCajaServidor | null>(null);
  const [motivoAnulacion, setMotivoAnulacion] = useState('');
  const [errorAnulacion, setErrorAnulacion] = useState<string | null>(null);
  const [procesandoAnulacion, setProcesandoAnulacion] = useState(false);

  // Cerrar caja ajena (solo DUENO)
  const [modalCerrarAjena, setModalCerrarAjena] = useState(false);
  const [confirmandoCierreAjeno, setConfirmandoCierreAjeno] = useState(false);
  const [contadoTextoAjena, setContadoTextoAjena] = useState<Record<Moneda, string>>({
    ...MONTOS_TEXTO_CEROS,
  });
  const [notaCierreAjena, setNotaCierreAjena] = useState('');
  const [errorCierreAjena, setErrorCierreAjena] = useState<string | null>(null);
  const [procesandoCierreAjena, setProcesandoCierreAjena] = useState(false);
  const [resultadoCierreAjeno, setResultadoCierreAjeno] =
    useState<ResultadoCierreServidor | null>(null);

  const reqListaSeq = useRef(0);
  const reqDetalleSeq = useRef(0);

  const registrarUsuariosDesdeTurnos = useCallback((lista: TurnoResumenServidor[]) => {
    setUsuariosVistos((prev) => {
      const mapa = new Map<string, string>();
      for (const u of prev) {
        mapa.set(u.id, u.nombre);
      }
      let cambio = false;
      for (const t of lista) {
        if (t.usuario_id && !mapa.has(t.usuario_id)) {
          mapa.set(t.usuario_id, t.usuario_nombre);
          cambio = true;
        }
      }
      if (!cambio) return prev;
      return Array.from(mapa.entries())
        .map(([id, nombre]) => ({ id, nombre }))
        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    });
  }, []);

  const cargarTurnos = useCallback(
    async (opts?: { antes?: number; anexar?: boolean }) => {
      const anexar = Boolean(opts?.anexar);
      if (!navigator.onLine) {
        setSinConexion(true);
        setErrorLista(null);
        return;
      }

      const seq = ++reqListaSeq.current;
      setSinConexion(false);
      setErrorLista(null);
      if (anexar) {
        setCargandoMas(true);
      } else {
        setCargandoLista(true);
      }

      try {
        const params = new URLSearchParams();
        params.set('limite', String(LIMITE_PAGINA));
        if (typeof opts?.antes === 'number') {
          params.set('antes', String(opts.antes));
        }
        if (filtroUsuarioId) {
          params.set('usuario_id', filtroUsuarioId);
        }
        if (filtroDesde) {
          params.set('desde', filtroDesde);
        }
        if (filtroHasta) {
          params.set('hasta', filtroHasta);
        }

        const resp = await apiFetch(`/turnos?${params.toString()}`);
        if (seq !== reqListaSeq.current) return;

        if (!resp.ok) {
          setErrorLista(await extraerErrorRespuesta(resp, 'No se pudieron cargar las cajas'));
          return;
        }

        const data = (await resp.json().catch(() => null)) as { turnos?: unknown } | null;
        const listaRaw = Array.isArray(data?.turnos) ? data.turnos : [];
        const lista = listaRaw
          .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
          .map(normalizarTurnoResumen);

        registrarUsuariosDesdeTurnos(lista);

        if (anexar) {
          setTurnos((prev) => {
            const ids = new Set(prev.map((x) => x.id));
            const nuevos = lista.filter((x) => !ids.has(x.id));
            return [...prev, ...nuevos];
          });
        } else {
          setTurnos(lista);
        }

        const minNum = lista.reduce<number | null>(
          (min, t) => (min === null || t.numero < min ? t.numero : min),
          null
        );
        if (anexar) {
          setUltimoNumeroPagina((prev) => {
            if (minNum === null) return prev;
            if (prev === null) return minNum;
            return Math.min(prev, minNum);
          });
        } else {
          setUltimoNumeroPagina(minNum);
        }

        setHayMas(lista.length >= LIMITE_PAGINA);
      } catch {
        if (seq !== reqListaSeq.current) return;
        if (!navigator.onLine) {
          setSinConexion(true);
        } else {
          setSinConexion(true);
        }
      } finally {
        if (seq === reqListaSeq.current) {
          setCargandoLista(false);
          setCargandoMas(false);
        }
      }
    },
    [filtroUsuarioId, filtroDesde, filtroHasta, registrarUsuariosDesdeTurnos]
  );

  const cargarDetalleTurno = useCallback(async (turnoId: string) => {
    if (!navigator.onLine) {
      setSinConexion(true);
      setErrorDetalle(null);
      return;
    }

    const seq = ++reqDetalleSeq.current;
    setSinConexion(false);
    setErrorDetalle(null);
    setCargandoDetalle(true);

    try {
      const resp = await apiFetch(`/turnos/${encodeURIComponent(turnoId)}`);
      if (seq !== reqDetalleSeq.current) return;

      if (!resp.ok) {
        setErrorDetalle(
          await extraerErrorRespuesta(resp, 'No se pudo cargar el detalle de la caja')
        );
        return;
      }

      const data = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
      if (!data) {
        setErrorDetalle('Respuesta inválida del servidor.');
        return;
      }

      const detalleNorm = normalizarTurnoDetalle(data);
      setDetalle(detalleNorm);
    } catch {
      if (seq !== reqDetalleSeq.current) return;
      setSinConexion(true);
    } finally {
      if (seq === reqDetalleSeq.current) {
        setCargandoDetalle(false);
      }
    }
  }, []);

  // Cargar al entrar o al cambiar filtros
  useEffect(() => {
    void cargarTurnos();
  }, [cargarTurnos]);

  // Reflejar cambios de conectividad en el estado sinConexion
  useEffect(() => {
    if (!isOnline) {
      setSinConexion(true);
    }
  }, [isOnline]);

  // Ordenar: cajas abiertas arriba, luego cerradas, manteniendo orden descendente por numero
  const turnosOrdenados = useMemo(() => {
    return [...turnos].sort((a, b) => {
      if (a.estado !== b.estado) {
        return a.estado === 'ABIERTO' ? -1 : 1;
      }
      return b.numero - a.numero;
    });
  }, [turnos]);

  const hayFiltrosActivos = Boolean(filtroUsuarioId || filtroDesde || filtroHasta);

  const abrirDetalle = (turnoId: string) => {
    setTurnoSeleccionadoId(turnoId);
    setDetalle(null);
    setErrorDetalle(null);
    setMostrarVentasDetalle(false);
    setResultadoCierreAjeno(null);
    void cargarDetalleTurno(turnoId);
  };

  const volverALista = () => {
    setTurnoSeleccionadoId(null);
    setDetalle(null);
    setErrorDetalle(null);
    setResultadoCierreAjeno(null);
    setMovimientoAAnular(null);
    setModalCerrarAjena(false);
    void cargarTurnos();
  };

  const manejarReintentarConexion = () => {
    if (turnoSeleccionadoId) {
      void cargarDetalleTurno(turnoSeleccionadoId);
    } else {
      void cargarTurnos();
    }
  };

  // Anular movimiento (solo DUENO)
  const abrirModalAnular = (mov: MovimientoCajaServidor) => {
    if (!esDueno) return;
    setMovimientoAAnular(mov);
    setMotivoAnulacion('');
    setErrorAnulacion(null);
  };

  const confirmarAnulacionMovimiento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!esDueno || !movimientoAAnular || procesandoAnulacion) return;

    const motivo = motivoAnulacion.trim();
    if (motivo.length < 3 || motivo.length > 200) {
      setErrorAnulacion('El motivo debe tener entre 3 y 200 caracteres.');
      return;
    }

    if (!navigator.onLine) {
      setErrorAnulacion('Necesitas conexión para anular este movimiento.');
      return;
    }

    setProcesandoAnulacion(true);
    setErrorAnulacion(null);
    try {
      const resp = await apiFetch(
        `/caja/${encodeURIComponent(movimientoAAnular.id)}/anular`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ motivo }),
        }
      );

      if (!resp.ok) {
        setErrorAnulacion(
          await extraerErrorRespuesta(resp, 'No se pudo anular el movimiento')
        );
        return;
      }

      setMovimientoAAnular(null);
      setMotivoAnulacion('');
      if (turnoSeleccionadoId) {
        await Promise.all([cargarDetalleTurno(turnoSeleccionadoId), cargarTurnos()]);
      }
      if (onRefrescarTurnoLocal) {
        await onRefrescarTurnoLocal();
      }
    } catch {
      setErrorAnulacion('No se pudo conectar con el servidor para anular el movimiento.');
    } finally {
      setProcesandoAnulacion(false);
    }
  };

  // Cerrar caja ajena (solo DUENO)
  const abrirModalCerrarAjena = () => {
    if (!esDueno) return;
    setContadoTextoAjena({ ...MONTOS_TEXTO_CEROS });
    setNotaCierreAjena('');
    setErrorCierreAjena(null);
    setConfirmandoCierreAjeno(false);
    setModalCerrarAjena(true);
  };

  const solicitarConfirmacionCierreAjeno = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorCierreAjena(null);
    const parsed = parsearMontosNoNegativos(contadoTextoAjena);
    if (!parsed.ok) {
      setErrorCierreAjena(parsed.error);
      return;
    }
    if (notaCierreAjena.trim().length > 200) {
      setErrorCierreAjena('La nota no puede pasar de 200 caracteres.');
      return;
    }
    setConfirmandoCierreAjeno(true);
  };

  const ejecutarCierreAjeno = async () => {
    if (!esDueno || !detalle || procesandoCierreAjena) return;
    const parsed = parsearMontosNoNegativos(contadoTextoAjena);
    if (!parsed.ok) {
      setErrorCierreAjena(parsed.error);
      setConfirmandoCierreAjeno(false);
      return;
    }

    if (!navigator.onLine) {
      setErrorCierreAjena('Necesitas conexión para cerrar esta caja.');
      setConfirmandoCierreAjeno(false);
      return;
    }

    setProcesandoCierreAjena(true);
    setErrorCierreAjena(null);
    try {
      const resp = await apiFetch(
        `/turnos/${encodeURIComponent(detalle.id)}/cerrar`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contado: parsed.montos,
            nota: notaCierreAjena.trim().slice(0, 200),
          }),
        }
      );

      if (!resp.ok) {
        setErrorCierreAjena(await extraerErrorRespuesta(resp, 'No se pudo cerrar la caja'));
        setConfirmandoCierreAjeno(false);
        return;
      }

      const data = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
      const esperadoRes = normalizarMontos(data?.esperado);
      const contadoRes = normalizarMontos(data?.contado ?? parsed.montos);
      const diferenciaRes = data?.diferencia
        ? normalizarMontos(data.diferencia)
        : {
            CUP: contadoRes.CUP - esperadoRes.CUP,
            USD: contadoRes.USD - esperadoRes.USD,
            EUR: contadoRes.EUR - esperadoRes.EUR,
            MLC: contadoRes.MLC - esperadoRes.MLC,
          };

      setModalCerrarAjena(false);
      setConfirmandoCierreAjeno(false);
      setResultadoCierreAjeno({
        esperado: esperadoRes,
        contado: contadoRes,
        diferencia: diferenciaRes,
      });

      await Promise.all([cargarDetalleTurno(detalle.id), cargarTurnos()]);
    } catch {
      setErrorCierreAjena('No se pudo conectar con el servidor para cerrar la caja.');
      setConfirmandoCierreAjeno(false);
    } finally {
      setProcesandoCierreAjena(false);
    }
  };

  // Vista sin conexión
  if (sinConexion) {
    return (
      <div className="space-y-3">
        {turnoSeleccionadoId && (
          <button
            type="button"
            onClick={volverALista}
            className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Volver a cajas</span>
          </button>
        )}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-3">
          <div className="mx-auto h-12 w-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 flex items-center justify-center">
            <WifiOff className="h-6 w-6" />
          </div>
          <p className="text-sm font-bold text-slate-900 dark:text-white">
            Necesitas conexión para ver las cajas del negocio
          </p>
          <button
            type="button"
            onClick={manejarReintentarConexion}
            className="min-h-[44px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-sm font-extrabold text-white inline-flex items-center gap-2"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Reintentar</span>
          </button>
        </div>
      </div>
    );
  }

  // Vista de detalle de una caja
  if (turnoSeleccionadoId) {
    const puedeCerrarAjena =
      esDueno &&
      detalle !== null &&
      detalle.estado === 'ABIERTO' &&
      detalle.usuario_id !== usuario.id;

    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={volverALista}
            className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Volver</span>
          </button>
          <button
            type="button"
            disabled={cargandoDetalle}
            onClick={() => void cargarDetalleTurno(turnoSeleccionadoId)}
            className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${cargandoDetalle ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>
        </div>

        {errorDetalle && (
          <div
            role="alert"
            className="rounded-2xl bg-red-600 px-3.5 py-3 text-xs font-semibold text-white flex items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span className="break-words">{errorDetalle}</span>
            </div>
            <button
              type="button"
              onClick={() => void cargarDetalleTurno(turnoSeleccionadoId)}
              className="px-2.5 py-1 rounded-lg bg-white/20 font-bold shrink-0"
            >
              Reintentar
            </button>
          </div>
        )}

        {cargandoDetalle && !detalle ? (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-xs font-semibold text-slate-500">
            Cargando detalle de caja...
          </div>
        ) : detalle ? (
          <>
            {/* Cabecera del turno */}
            <section
              className={`rounded-2xl border p-4 space-y-3 ${
                detalle.estado === 'ABIERTO'
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Wallet className="h-4 w-4 text-emerald-600 shrink-0" />
                      <span>Caja #{detalle.numero}</span>
                    </h2>
                    {detalle.estado === 'ABIERTO' ? (
                      <span className="rounded-lg bg-emerald-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                        Abierta
                      </span>
                    ) : (
                      <span className="rounded-lg bg-slate-200 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-bold text-slate-700 dark:text-slate-300">
                        Cerrada
                      </span>
                    )}
                    {detalle.estado === 'CERRADO' && (
                      <span
                        className={`rounded-lg px-2 py-0.5 text-[11px] font-extrabold ${
                          detalle.con_diferencia
                            ? 'bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300'
                            : 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                        }`}
                      >
                        {detalle.con_diferencia ? 'Con diferencia' : 'Cuadra'}
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 mt-1">
                    {detalle.usuario_nombre}
                    {detalle.rol ? ` · ${etiquetaRolServidor(detalle.rol)}` : ''}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                    Abierta: {formatearFechaCorta(detalle.fecha, detalle.abierto_en)}{' '}
                    {formatearHoraCorta(detalle.abierto_en)}
                    {detalle.cerrado_en
                      ? ` · Cerrada: ${formatearHoraCorta(detalle.cerrado_en)}`
                      : ''}
                  </p>
                </div>
              </div>

              {puedeCerrarAjena && (
                <button
                  type="button"
                  onClick={abrirModalCerrarAjena}
                  className="w-full min-h-[46px] rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 px-4 text-sm font-extrabold text-white inline-flex items-center justify-center gap-2"
                >
                  <LockKeyhole className="h-4 w-4" />
                  <span>Cerrar esta caja</span>
                </button>
              )}
            </section>

            {/* Resultado inmediato al cerrar caja ajena */}
            {resultadoCierreAjeno && (
              <section
                role="status"
                className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-4 space-y-2.5"
              >
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300">
                  <CheckCircle2 className="h-5 w-5 shrink-0" />
                  <h3 className="text-sm font-extrabold">Caja cerrada · Resultado del arqueo</h3>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {MONEDAS.map((m) => {
                    const esp = resultadoCierreAjeno.esperado[m];
                    const cont = resultadoCierreAjeno.contado[m];
                    const dif = resultadoCierreAjeno.diferencia[m];
                    const colorDif =
                      dif < 0
                        ? 'text-red-600 dark:text-red-400'
                        : dif > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-600 dark:text-slate-300';
                    const textoDif =
                      dif < 0
                        ? `Faltante ${formatearMoneda(dif, m)}`
                        : dif > 0
                          ? `Sobrante +${formatearMoneda(dif, m)}`
                          : 'Cuadra (0)';
                    return (
                      <div
                        key={m}
                        className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-white dark:bg-slate-900 p-2.5 text-xs tabular-nums space-y-0.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-extrabold text-slate-900 dark:text-white">{m}</span>
                          <span className={`font-extrabold ${colorDif}`}>{textoDif}</span>
                        </div>
                        <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                          <span>Esperado:</span>
                          <span className="font-semibold">{formatearMoneda(esp, m)}</span>
                        </div>
                        <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                          <span>Contado:</span>
                          <span className="font-semibold">{formatearMoneda(cont, m)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Fondo inicial */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
              <h3 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                Fondo inicial
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {MONEDAS.map((m) => (
                  <div
                    key={m}
                    className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 px-3 py-2 tabular-nums"
                  >
                    <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">{m}</p>
                    <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                      {formatearMoneda(detalle.fondo[m], m)}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* Resumen de ventas */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Resumen de ventas
                </h3>
                {detalle.ventas.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMostrarVentasDetalle((v) => !v)}
                    className="text-xs font-bold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1"
                  >
                    <span>
                      {mostrarVentasDetalle ? 'Ocultar lista' : `Ver ventas (${detalle.ventas.length})`}
                    </span>
                    {mostrarVentasDetalle ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-2 tabular-nums">
                <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 px-3 py-2">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">
                    Ventas
                  </p>
                  <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                    {detalle.calculo_actual.ventas.cantidad}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 px-3 py-2">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">
                    Total CUP
                  </p>
                  <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                    {formatearMoneda(detalle.calculo_actual.ventas.total_cup_centavos, 'CUP')}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 px-3 py-2">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">
                    Transferencias
                  </p>
                  <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                    {formatearMoneda(
                      detalle.calculo_actual.ventas.transferencias_cup_centavos,
                      'CUP'
                    )}
                  </p>
                </div>
              </div>

              {mostrarVentasDetalle && detalle.ventas.length > 0 && (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 pt-1">
                  {detalle.ventas.map((v, idx) => (
                    <div
                      key={`${v.folio}-${idx}`}
                      className="py-2 flex items-center justify-between gap-2 text-xs tabular-nums"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-bold text-slate-900 dark:text-white">
                          #{v.folio}
                        </span>
                        <span className="text-slate-400">{formatearHoraCorta(v.creado_en)}</span>
                        {v.estado === 'ANULADA' && (
                          <span className="rounded bg-red-100 dark:bg-red-950/70 px-1.5 py-0.5 text-[10px] font-bold text-red-700 dark:text-red-300">
                            ANULADA
                          </span>
                        )}
                      </div>
                      <span
                        className={`font-bold ${
                          v.estado === 'ANULADA'
                            ? 'line-through text-slate-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {formatearMoneda(v.total_cup_centavos, 'CUP')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Cuadro por moneda (esperado y flujo) */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Cuadro de efectivo por moneda
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {MONEDAS.map((m) => {
                  const desglose = detalle.calculo_actual.por_moneda[m];
                  const esperado = detalle.calculo_actual.esperado[m];
                  return (
                    <div
                      key={m}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-1 text-xs tabular-nums"
                    >
                      <div className="flex items-center justify-between pb-1 border-b border-slate-200/80 dark:border-slate-800">
                        <span className="font-extrabold text-slate-900 dark:text-white">{m}</span>
                        <span className="font-extrabold text-emerald-700 dark:text-emerald-400">
                          Esperado: {formatearMoneda(esperado, m)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                        <span>Fondo:</span>
                        <span className="font-semibold">{formatearMoneda(desglose.fondo, m)}</span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                        <span>Cobros efectivo:</span>
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          +{formatearMoneda(desglose.cobros, m)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                        <span>Vueltos:</span>
                        <span className="font-semibold text-red-600 dark:text-red-400">
                          -{formatearMoneda(desglose.vueltos, m)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                        <span>Entradas:</span>
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          +{formatearMoneda(desglose.entradas, m)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                        <span>Salidas:</span>
                        <span className="font-semibold text-red-600 dark:text-red-400">
                          -{formatearMoneda(desglose.salidas, m)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Comparativa de cierre si está cerrada */}
            {detalle.estado === 'CERRADO' && (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Arqueo de cierre
                  </h3>
                  {detalle.nota_cierre && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 break-words">
                      Nota de cierre: {detalle.nota_cierre}
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {MONEDAS.map((m) => {
                    const esp =
                      detalle.esperado_al_cerrar?.[m] ?? detalle.calculo_actual.esperado[m];
                    const cont = detalle.contado?.[m] ?? 0;
                    const dif = detalle.diferencia?.[m] ?? cont - esp;
                    const colorDif =
                      dif < 0
                        ? 'text-red-600 dark:text-red-400'
                        : dif > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-600 dark:text-slate-300';
                    const textoDif =
                      dif < 0
                        ? `Faltante ${formatearMoneda(dif, m)}`
                        : dif > 0
                          ? `Sobrante +${formatearMoneda(dif, m)}`
                          : 'Cuadra (0)';
                    return (
                      <div
                        key={m}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-1 text-xs tabular-nums"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-extrabold text-slate-900 dark:text-white">{m}</span>
                          <span className={`font-extrabold ${colorDif}`}>{textoDif}</span>
                        </div>
                        <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                          <span>Esperado:</span>
                          <span className="font-semibold">{formatearMoneda(esp, m)}</span>
                        </div>
                        <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                          <span>Contado:</span>
                          <span className="font-semibold">{formatearMoneda(cont, m)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Movimientos de caja */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Movimientos de caja ({detalle.movimientos.length})
              </h3>
              {detalle.movimientos.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No hubo movimientos manuales en esta caja.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {detalle.movimientos.map((m) => {
                    const esEntrada = m.signo > 0;
                    const estaAnulado = m.estado === 'ANULADO';
                    return (
                      <div
                        key={m.id}
                        className={`py-3 flex items-start justify-between gap-3 ${
                          estaAnulado ? 'opacity-65' : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`text-xs font-extrabold text-slate-900 dark:text-white ${
                                estaAnulado ? 'line-through' : ''
                              }`}
                            >
                              {etiquetaTipoMovimientoServidor(m.tipo)}
                            </span>
                            {estaAnulado && (
                              <span className="rounded-md bg-red-100 dark:bg-red-950/70 px-1.5 py-0.5 text-[10px] font-extrabold text-red-700 dark:text-red-300">
                                ANULADO
                              </span>
                            )}
                          </div>
                          {m.nota && (
                            <p
                              className={`text-xs text-slate-600 dark:text-slate-300 mt-0.5 break-words ${
                                estaAnulado ? 'line-through' : ''
                              }`}
                            >
                              {m.nota}
                            </p>
                          )}
                          {estaAnulado && m.anulacion_motivo && (
                            <p className="text-[11px] font-semibold text-red-600 dark:text-red-400 mt-0.5 break-words">
                              Motivo: {m.anulacion_motivo}
                            </p>
                          )}
                          <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                            {formatearHoraCorta(m.creado_en)}
                            {m.usuario_nombre ? ` · ${m.usuario_nombre}` : ''}
                          </p>
                        </div>

                        <div className="flex flex-col items-end gap-1.5 shrink-0">
                          <span
                            className={`text-sm font-extrabold tabular-nums ${
                              estaAnulado
                                ? 'line-through text-slate-400'
                                : esEntrada
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {esEntrada ? '+' : '-'}
                            {formatearMoneda(m.importe_centavos, m.moneda)}
                          </span>

                          {esDueno && !estaAnulado && (
                            <button
                              type="button"
                              onClick={() => abrirModalAnular(m)}
                              className="min-h-[32px] px-2.5 rounded-lg border border-red-300 dark:border-red-900/80 text-[11px] font-bold text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center gap-1"
                            >
                              <Ban className="h-3 w-3" />
                              <span>Anular</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ) : null}

        {/* Modal Anular movimiento (solo DUENO) */}
        {esDueno && movimientoAAnular && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs"
          >
            <form
              onSubmit={confirmarAnulacionMovimiento}
              className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-3.5"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Anular movimiento de caja
                </h3>
                <button
                  type="button"
                  disabled={procesandoAnulacion}
                  onClick={() => setMovimientoAAnular(null)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Cerrar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-0.5">
                <p className="font-bold text-slate-900 dark:text-white">
                  {etiquetaTipoMovimientoServidor(movimientoAAnular.tipo)} ·{' '}
                  {formatearMoneda(movimientoAAnular.importe_centavos, movimientoAAnular.moneda)}
                </p>
                {movimientoAAnular.nota && (
                  <p className="text-slate-600 dark:text-slate-300 break-words">
                    {movimientoAAnular.nota}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="motivo-anulacion-caja"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Motivo de anulación (3 a 200 caracteres)
                </label>
                <input
                  id="motivo-anulacion-caja"
                  type="text"
                  required
                  minLength={3}
                  maxLength={200}
                  value={motivoAnulacion}
                  onChange={(e) => setMotivoAnulacion(e.target.value)}
                  placeholder="Ej. Error de importe o registro duplicado"
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
                />
              </div>

              {errorAnulacion && (
                <p className="text-xs font-semibold text-red-600 dark:text-red-400">
                  {errorAnulacion}
                </p>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  disabled={procesandoAnulacion}
                  onClick={() => setMovimientoAAnular(null)}
                  className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={procesandoAnulacion}
                  className="flex-1 min-h-[48px] rounded-xl bg-red-600 text-sm font-extrabold text-white disabled:opacity-50"
                >
                  {procesandoAnulacion ? 'Anulando...' : 'Confirmar anulación'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Modal Cerrar caja de otro usuario (solo DUENO) */}
        {esDueno && modalCerrarAjena && detalle && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs"
          >
            <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Cerrar caja #{detalle.numero} ({detalle.usuario_nombre})
                </h3>
                <button
                  type="button"
                  disabled={procesandoCierreAjena}
                  onClick={() => setModalCerrarAjena(false)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Cerrar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {!confirmandoCierreAjeno ? (
                <form onSubmit={solicitarConfirmacionCierreAjeno} className="space-y-3.5">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Indica el efectivo contado en caja por cada moneda.
                  </p>

                  <div className="grid grid-cols-2 gap-2.5">
                    {MONEDAS.map((m) => (
                      <div key={m} className="space-y-1">
                        <label
                          htmlFor={`contado-ajena-${m}`}
                          className="block text-xs font-bold text-slate-700 dark:text-slate-300"
                        >
                          Efectivo contado {m}
                        </label>
                        <input
                          id={`contado-ajena-${m}`}
                          type="text"
                          inputMode="decimal"
                          value={contadoTextoAjena[m]}
                          onChange={(e) =>
                            setContadoTextoAjena((prev) => ({ ...prev, [m]: e.target.value }))
                          }
                          placeholder="0"
                          className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-base font-bold tabular-nums text-slate-900 dark:text-white"
                        />
                      </div>
                    ))}
                  </div>

                  <div>
                    <label
                      htmlFor="nota-cierre-ajena"
                      className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Nota (opcional, máx. 200 caracteres)
                    </label>
                    <input
                      id="nota-cierre-ajena"
                      type="text"
                      maxLength={200}
                      value={notaCierreAjena}
                      onChange={(e) => setNotaCierreAjena(e.target.value)}
                      placeholder="Observación de cierre"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
                    />
                  </div>

                  {errorCierreAjena && (
                    <p className="text-xs font-semibold text-red-600 dark:text-red-400">
                      {errorCierreAjena}
                    </p>
                  )}

                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      disabled={procesandoCierreAjena}
                      onClick={() => setModalCerrarAjena(false)}
                      className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={procesandoCierreAjena}
                      className="flex-1 min-h-[48px] rounded-xl bg-slate-900 dark:bg-emerald-600 text-sm font-extrabold text-white"
                    >
                      Continuar
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm font-bold text-slate-900 dark:text-white">
                    ¿Cerrar la caja #{detalle.numero} de {detalle.usuario_nombre}? No podrás deshacerlo.
                  </p>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 grid grid-cols-2 gap-2 text-xs tabular-nums">
                    {MONEDAS.map((m) => {
                      const c = Math.max(0, parsearTextoACentavos(contadoTextoAjena[m] || '0'));
                      return (
                        <div key={m} className="flex items-center justify-between">
                          <span className="text-slate-500 font-bold">{m}:</span>
                          <span className="font-extrabold text-slate-900 dark:text-white">
                            {formatearMoneda(c, m)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {notaCierreAjena.trim() && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 break-words">
                      Nota: {notaCierreAjena.trim()}
                    </p>
                  )}
                  {errorCierreAjena && (
                    <p className="text-xs font-semibold text-red-600 dark:text-red-400">
                      {errorCierreAjena}
                    </p>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={procesandoCierreAjena}
                      onClick={() => setConfirmandoCierreAjeno(false)}
                      className="flex-1 min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
                    >
                      Volver
                    </button>
                    <button
                      type="button"
                      disabled={procesandoCierreAjena}
                      onClick={() => void ejecutarCierreAjeno()}
                      className="flex-1 min-h-[48px] rounded-xl bg-red-600 text-sm font-extrabold text-white disabled:opacity-50"
                    >
                      {procesandoCierreAjena ? 'Cerrando...' : 'Sí, cerrar caja'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Vista principal de lista
  return (
    <div className="space-y-3">
      {/* Cabecera y botón Actualizar */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
            Cajas del negocio
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Turnos en el servidor ({turnosOrdenados.length}
            {hayMas ? '+' : ''})
          </p>
        </div>
        <button
          type="button"
          disabled={cargandoLista}
          onClick={() => void cargarTurnos()}
          className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${cargandoLista ? 'animate-spin' : ''}`} />
          <span>Actualizar</span>
        </button>
      </div>

      {/* Filtros: usuario y rango de fechas */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div>
            <label
              htmlFor="filtro-caja-usuario"
              className="flex items-center gap-1 text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1"
            >
              <User className="h-3 w-3" />
              <span>Usuario</span>
            </label>
            <select
              id="filtro-caja-usuario"
              value={filtroUsuarioId}
              onChange={(e) => setFiltroUsuarioId(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs font-bold text-slate-900 dark:text-white"
            >
              <option value="">Todos los usuarios</option>
              {usuariosVistos.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.nombre}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="filtro-caja-desde"
              className="flex items-center gap-1 text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1"
            >
              <Calendar className="h-3 w-3" />
              <span>Desde</span>
            </label>
            <input
              id="filtro-caja-desde"
              type="date"
              value={filtroDesde}
              onChange={(e) => setFiltroDesde(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs font-semibold text-slate-900 dark:text-white"
            />
          </div>

          <div>
            <label
              htmlFor="filtro-caja-hasta"
              className="flex items-center gap-1 text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1"
            >
              <Calendar className="h-3 w-3" />
              <span>Hasta</span>
            </label>
            <input
              id="filtro-caja-hasta"
              type="date"
              value={filtroHasta}
              onChange={(e) => setFiltroHasta(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs font-semibold text-slate-900 dark:text-white"
            />
          </div>
        </div>

        {hayFiltrosActivos && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                setFiltroUsuarioId('');
                setFiltroDesde('');
                setFiltroHasta('');
              }}
              className="text-xs font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 underline"
            >
              Limpiar filtros
            </button>
          </div>
        )}
      </section>

      {errorLista && (
        <div
          role="alert"
          className="rounded-2xl bg-red-600 px-3.5 py-3 text-xs font-semibold text-white flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="break-words">{errorLista}</span>
          </div>
          <button
            type="button"
            onClick={() => void cargarTurnos()}
            className="px-2.5 py-1 rounded-lg bg-white/20 font-bold shrink-0"
          >
            Reintentar
          </button>
        </div>
      )}

      {/* Lista de turnos */}
      {cargandoLista && turnosOrdenados.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-xs font-semibold text-slate-500">
          Cargando cajas...
        </div>
      ) : turnosOrdenados.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
          No hay cajas para mostrar con los filtros seleccionados.
        </div>
      ) : (
        <div className="space-y-2">
          {turnosOrdenados.map((t) => {
            const estaAbierta = t.estado === 'ABIERTO';
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => abrirDetalle(t.id)}
                className={`w-full text-left rounded-2xl border p-3.5 transition active:scale-[0.99] ${
                  estaAbierta
                    ? 'border-emerald-400 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/30 shadow-xs'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
                        Caja #{t.numero}
                      </span>
                      {estaAbierta ? (
                        <span className="rounded-lg bg-emerald-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                          Abierta
                        </span>
                      ) : (
                        <span className="rounded-lg bg-slate-200 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-bold text-slate-700 dark:text-slate-300">
                          Cerrada
                        </span>
                      )}
                    </div>
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 mt-1 truncate">
                      {t.usuario_nombre}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      {formatearFechaCorta(t.fecha, t.abierto_en)} ·{' '}
                      {formatearHoraCorta(t.abierto_en)}
                      {t.cerrado_en ? ` – ${formatearHoraCorta(t.cerrado_en)}` : ''}
                    </p>
                  </div>

                  {!estaAbierta && (
                    <span
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold shrink-0 ${
                        t.con_diferencia
                          ? 'bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300'
                          : 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                      }`}
                    >
                      {t.con_diferencia ? 'Con diferencia' : 'Cuadra'}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Paginación */}
      {hayMas && ultimoNumeroPagina !== null && (
        <button
          type="button"
          disabled={cargandoMas}
          onClick={() => void cargarTurnos({ antes: ultimoNumeroPagina, anexar: true })}
          className="w-full min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-extrabold text-slate-700 dark:text-slate-200 disabled:opacity-50"
        >
          {cargandoMas ? 'Cargando más...' : 'Cargar más'}
        </button>
      )}
    </div>
  );
};
