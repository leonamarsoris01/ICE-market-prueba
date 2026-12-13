import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CloudUpload,
  Download,
  FileSpreadsheet,
  KeyRound,
  RefreshCw,
  Tag,
  Trash2,
  Upload,
  UserPlus,
  Wallet,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  actualizarConfiguracionPreciosSugeridos,
  actualizarConfiguracionYTasas,
  anularMovimientoCaja,
  aprobarPreciosProductos,
  borrarProductosDeEjemplo,
  cambiarPinOEstadoUsuario,
  exportarInventarioCSV,
  exportarRespaldoJSON,
  exportarVentasCSV,
  filtrarProductosDeEjemploBorrables,
  guardarUsuario,
  importarRespaldoJSON,
  registrarCierreCaja,
  registrarMovimientoCaja,
} from '../db/indexedDb';
import { calcularSaldoCaja } from '../lib/caja';
import {
  formatearCantidad,
  formatearCentavos,
  formatearMoneda,
  obtenerFechaHoraLocal,
  parsearTextoACentavos,
} from '../lib/dinero';
import {
  formatearFechaHoraTasa,
  MONEDAS_DIVISA,
  obtenerEstadoTasaMoneda,
  validarTasaNumericaPositivaCentavos,
} from '../lib/eltoque';
import {
  evaluarProductoPrecioSugerido,
  formatearBpAPorcentaje,
  obtenerParametrosPrecios,
  parsearPorcentajeABp,
  type EvaluacionProductoPrecio,
  type PasoRedondeoCup,
} from '../lib/preciosSugeridos';
import {
  compararStockConServidor,
  leerEstadoAjustesSync,
  listarEnviosRechazados,
  reintentarEnvioRechazado,
  subirCatalogoInicial,
  subirInventarioInicial,
  suscribirDatosActualizadosSync,
  suscribirEstadoSync,
  type EnvioRechazadoInfo,
  type EstadoAjustesSync,
  type ProgresoSubidaCatalogo,
  type ResultadoComparacionStock,
  type ResultadoSubidaCatalogo,
} from '../lib/sincronizacion';
import {
  MONEDAS,
  type CambioHistorial,
  type Configuracion,
  type HistorialTasa,
  type Moneda,
  type MovimientoCaja,
  type Producto,
  type RolUsuario,
  type TasasSnapshot,
  type TipoMovimientoCaja,
  type Usuario,
  type UsuarioSesion,
  type Venta,
  type VentaItem,
} from '../types/modelo';
import { HistorialCambiosSection } from './HistorialCambiosSection';

interface AjustesRespaldoViewProps {
  configuracion: Configuracion;
  historialTasas: HistorialTasa[];
  historialCambios: CambioHistorial[];
  usuarios: Usuario[];
  ventas: Venta[];
  movimientosCaja: MovimientoCaja[];
  productos: Producto[];
  ventaItems: VentaItem[];
  usuario: UsuarioSesion;
  alertaRespaldo24h: boolean;
  actualizandoTasas: boolean;
  onActualizarTasaAhora: () => Promise<void>;
  enfocarManualNonce?: number;
  onRefrescar: () => Promise<void>;
}

const TIPOS_MOVIMIENTO_AJUSTES: Array<{
  id: Extract<TipoMovimientoCaja, 'FONDO_INICIAL' | 'INGRESO' | 'EGRESO' | 'RETIRO_DUENO'>;
  label: string;
}> = [
  { id: 'FONDO_INICIAL', label: 'Fondo' },
  { id: 'INGRESO', label: 'Ingreso' },
  { id: 'EGRESO', label: 'Gasto/Pago' },
  { id: 'RETIRO_DUENO', label: 'Retiro del dueño' },
];

function etiquetaTipoMovimientoCaja(m: MovimientoCaja): string {
  switch (m.tipo) {
    case 'FONDO_INICIAL':
      return 'Fondo';
    case 'INGRESO':
      return 'Ingreso';
    case 'EGRESO':
      return 'Gasto/Pago';
    case 'RETIRO_DUENO':
      return 'Retiro del dueño';
    case 'CIERRE':
      return 'Cierre';
    case 'APERTURA':
      return 'Apertura';
    case 'ADICION':
      return 'Adición';
    case 'EXTRACCION':
      return m.tipo_extraccion === 'RETIRO_DUENO' ? 'Retiro del dueño' : 'Gasto/Pago';
  }
}

function esSalidaCaja(m: MovimientoCaja): boolean {
  return m.tipo === 'EGRESO' || m.tipo === 'RETIRO_DUENO' || m.tipo === 'EXTRACCION';
}

function descargarArchivo(nombre: string, contenido: string, tipoMime: string) {
  const blob = new Blob([contenido], { type: tipoMime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const AjustesRespaldoView: React.FC<AjustesRespaldoViewProps> = ({
  configuracion,
  historialTasas,
  historialCambios,
  usuarios,
  ventas,
  movimientosCaja,
  productos,
  ventaItems,
  usuario,
  alertaRespaldo24h,
  actualizandoTasas,
  onActualizarTasaAhora,
  enfocarManualNonce = 0,
  onRefrescar,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tasasFormRef = useRef<HTMLFormElement | null>(null);

  const [nombreMercado, setNombreMercado] = useState(configuracion.nombre_mercado);
  const [permitirSinStock, setPermitirSinStock] = useState(configuracion.permitir_venta_sin_stock);
  const [diasAlerta, setDiasAlerta] = useState(String(configuracion.dias_alerta_vencimiento));
  const [tasaUsd, setTasaUsd] = useState(
    formatearCentavos(configuracion.tasas_actuales.USD, false).replace(/,/g, '')
  );
  const [tasaEur, setTasaEur] = useState(
    formatearCentavos(configuracion.tasas_actuales.EUR, false).replace(/,/g, '')
  );
  const [tasaMlc, setTasaMlc] = useState(
    formatearCentavos(configuracion.tasas_actuales.MLC, false).replace(/,/g, '')
  );

  // Movimientos de caja y cierre por moneda
  const [tipoMovCaja, setTipoMovCaja] = useState<
    Extract<TipoMovimientoCaja, 'FONDO_INICIAL' | 'INGRESO' | 'EGRESO' | 'RETIRO_DUENO'>
  >('FONDO_INICIAL');
  const [monedaMovCaja, setMonedaMovCaja] = useState<Moneda>('CUP');
  const [importeMovCaja, setImporteMovCaja] = useState('');
  const [motivoMovCaja, setMotivoMovCaja] = useState('');
  const [contadosTexto, setContadosTexto] = useState<Record<Moneda, string>>({
    CUP: '',
    USD: '',
    EUR: '',
    MLC: '',
  });
  const [confirmCierre, setConfirmCierre] = useState<{
    moneda: Moneda;
    esperado: number;
    contado: number;
    diferencia: number;
  } | null>(null);
  const [anulacionPrompt, setAnulacionPrompt] = useState<{
    movimiento: MovimientoCaja;
    motivo: string;
    error: string | null;
  } | null>(null);

  // Borrar productos de ejemplo (doble confirmación)
  const [pasoBorrarEjemplo, setPasoBorrarEjemplo] = useState<null | 1 | 2>(null);

  const [confirmCambioTasa15, setConfirmCambioTasa15] = useState<{
    tasasNuevas: TasasSnapshot;
    nombreMercado: string;
    permitirSinStock: boolean;
    diasAlerta: number;
    cambiosGrandes: Array<{
      moneda: 'USD' | 'EUR' | 'MLC';
      anterior: number;
      nueva: number;
    }>;
  } | null>(null);

  // Precios sugeridos
  const paramsPreciosInicial = obtenerParametrosPrecios(configuracion);
  const [impuestoTexto, setImpuestoTexto] = useState(
    formatearBpAPorcentaje(paramsPreciosInicial.impuesto_ventas_bp)
  );
  const [margenTexto, setMargenTexto] = useState(
    formatearBpAPorcentaje(paramsPreciosInicial.margen_deseado_bp)
  );
  const [umbralTexto, setUmbralTexto] = useState(
    formatearBpAPorcentaje(paramsPreciosInicial.umbral_aviso_tasa_bp)
  );
  const [redondeoCup, setRedondeoCup] = useState<PasoRedondeoCup>(
    paramsPreciosInicial.redondeo_precio_cup
  );

  // Usuarios
  const [nuevoNombre, setNuevoNombre] = useState('');
  const [nuevoRol, setNuevoRol] = useState<RolUsuario>('VENDEDOR');
  const [nuevoPin, setNuevoPin] = useState('');
  const [pinEditId, setPinEditId] = useState<string | null>(null);
  const [pinEditValor, setPinEditValor] = useState('');

  const [mensaje, setMensaje] = useState<{ tipo: 'ok' | 'err'; texto: string } | null>(null);
  const [procesando, setProcesando] = useState(false);
  const [subiendoCatalogo, setSubiendoCatalogo] = useState(false);
  const [progresoSubida, setProgresoSubida] = useState<ProgresoSubidaCatalogo | null>(null);
  const [resumenSubida, setResumenSubida] = useState<ResultadoSubidaCatalogo | null>(null);
  const [confirmSubirInventario, setConfirmSubirInventario] = useState(false);
  const [subiendoInventario, setSubiendoInventario] = useState(false);
  const [progresoInventario, setProgresoInventario] = useState<ProgresoSubidaCatalogo | null>(null);
  const [resumenInventario, setResumenInventario] = useState<ResultadoSubidaCatalogo | null>(null);
  const [estadoAjustesSync, setEstadoAjustesSync] = useState<EstadoAjustesSync>({
    corte_en: null,
    inventario_inicial_subido: false,
  });
  const [enviosRechazados, setEnviosRechazados] = useState<EnvioRechazadoInfo[]>([]);
  const [reintentandoClave, setReintentandoClave] = useState<string | null>(null);
  const [comparandoStock, setComparandoStock] = useState(false);
  const [resultadoComparacionStock, setResultadoComparacionStock] =
    useState<ResultadoComparacionStock | null>(null);

  useEffect(() => {
    let activo = true;
    const cargarSyncExtra = async () => {
      const [ajustes, rechazados] = await Promise.all([
        leerEstadoAjustesSync(),
        listarEnviosRechazados(),
      ]);
      if (!activo) return;
      setEstadoAjustesSync(ajustes);
      setEnviosRechazados(rechazados);
    };
    void cargarSyncExtra();
    const unsubEstado = suscribirEstadoSync(() => {
      void cargarSyncExtra();
    });
    const unsubDatos = suscribirDatosActualizadosSync(() => {
      void cargarSyncExtra();
    });
    return () => {
      activo = false;
      unsubEstado();
      unsubDatos();
    };
  }, []);

  useEffect(() => {
    setTasaUsd(formatearCentavos(configuracion.tasas_actuales.USD, false).replace(/,/g, ''));
    setTasaEur(formatearCentavos(configuracion.tasas_actuales.EUR, false).replace(/,/g, ''));
    setTasaMlc(formatearCentavos(configuracion.tasas_actuales.MLC, false).replace(/,/g, ''));
  }, [
    configuracion.tasas_actuales.USD,
    configuracion.tasas_actuales.EUR,
    configuracion.tasas_actuales.MLC,
  ]);

  useEffect(() => {
    if (enfocarManualNonce > 0) {
      tasasFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [enfocarManualNonce]);

  const saldosPorMoneda = useMemo(
    () =>
      MONEDAS.map((moneda) => calcularSaldoCaja(moneda, ventas, movimientosCaja)).filter(
        (s) => s.hayActividad
      ),
    [ventas, movimientosCaja]
  );

  const productosEjemploBorrables = useMemo(
    () => filtrarProductosDeEjemploBorrables(productos, ventaItems),
    [productos, ventaItems]
  );

  const evaluacionesPrecios = useMemo(
    () => productos.filter((p) => p.activo).map((p) => evaluarProductoPrecioSugerido(p, configuracion)),
    [productos, configuracion]
  );

  const productosPorAprobar = useMemo(
    () => evaluacionesPrecios.filter((ev) => ev.aplica && ev.requiereAprobacion),
    [evaluacionesPrecios]
  );

  const productosNoAplican = useMemo(
    () => evaluacionesPrecios.filter((ev) => !ev.aplica),
    [evaluacionesPrecios]
  );

  const ultimasAprobaciones = useMemo(
    () =>
      productos
        .filter((p) => p.precio_aprobado_en && p.precio_aprobado_por_nombre)
        .sort((a, b) => (b.precio_aprobado_en ?? '').localeCompare(a.precio_aprobado_en ?? ''))
        .slice(0, 6),
    [productos]
  );

  const detallesTasas = useMemo(
    () => MONEDAS_DIVISA.map((m) => obtenerEstadoTasaMoneda(configuracion, m)),
    [configuracion]
  );

  const paramsPreciosGuardados = obtenerParametrosPrecios(configuracion);
  const reglasPreciosValidas =
    paramsPreciosGuardados.impuesto_ventas_bp + paramsPreciosGuardados.margen_deseado_bp < 10000;

  const mostrarOk = (texto: string) => setMensaje({ tipo: 'ok', texto });
  const mostrarErr = (err: unknown) =>
    setMensaje({
      tipo: 'err',
      texto: err instanceof Error ? err.message : 'Ocurrió un error.',
    });

  const parsearTasaInput = (texto: string, moneda: 'USD' | 'EUR' | 'MLC'): number => {
    const limpio = texto.trim().replace(',', '.');
    if (!limpio || !/^\d+(\.\d{1,2})?$/.test(limpio)) {
      throw new Error(`La tasa para ${moneda} debe ser un número válido mayor que cero.`);
    }
    const centavos = parsearTextoACentavos(limpio);
    return validarTasaNumericaPositivaCentavos(centavos, moneda);
  };

  const detectarCambiosMayores15 = (tasasNuevas: TasasSnapshot) => {
    const lista: Array<{ moneda: 'USD' | 'EUR' | 'MLC'; anterior: number; nueva: number }> = [];
    for (const m of ['USD', 'EUR', 'MLC'] as const) {
      const anterior = configuracion.tasas_actuales[m];
      const nueva = tasasNuevas[m];
      if (anterior > 0 && Math.abs(nueva - anterior) * 100 > anterior * 15) {
        lista.push({ moneda: m, anterior, nueva });
      }
    }
    return lista;
  };

  const aplicarGuardadoTasas = async (params: {
    tasas: TasasSnapshot;
    nombreMercado: string;
    permitirSinStock: boolean;
    diasAlerta: number;
    marcarTasaActualizada: boolean;
    forzarManualTodas?: boolean;
    mensajeExito: string;
  }) => {
    await actualizarConfiguracionYTasas({
      nombre_mercado: params.nombreMercado,
      permitir_venta_sin_stock: params.permitirSinStock,
      dias_alerta_vencimiento: params.diasAlerta,
      tasas: params.tasas,
      marcarTasaActualizada: params.marcarTasaActualizada,
      forzarManualTodas: params.forzarManualTodas,
      usuario,
    });
    setTasaUsd(formatearCentavos(params.tasas.USD, false).replace(/,/g, ''));
    setTasaEur(formatearCentavos(params.tasas.EUR, false).replace(/,/g, ''));
    setTasaMlc(formatearCentavos(params.tasas.MLC, false).replace(/,/g, ''));
    await onRefrescar();
    mostrarOk(params.mensajeExito);
  };

  const guardarTasasYNegocio = async (e: React.FormEvent) => {
    e.preventDefault();
    setMensaje(null);
    try {
      const tasasNuevas: TasasSnapshot = {
        CUP: 100,
        USD: parsearTasaInput(tasaUsd, 'USD'),
        EUR: parsearTasaInput(tasaEur, 'EUR'),
        MLC: parsearTasaInput(tasaMlc, 'MLC'),
      };
      const diasParsed = parseInt(diasAlerta || '15', 10) || 15;
      const cambiosGrandes = detectarCambiosMayores15(tasasNuevas);
      if (cambiosGrandes.length > 0) {
        setConfirmCambioTasa15({
          tasasNuevas,
          nombreMercado,
          permitirSinStock,
          diasAlerta: diasParsed,
          cambiosGrandes,
        });
        return;
      }

      const cambioSoloNegocio =
        tasasNuevas.USD === configuracion.tasas_actuales.USD &&
        tasasNuevas.EUR === configuracion.tasas_actuales.EUR &&
        tasasNuevas.MLC === configuracion.tasas_actuales.MLC &&
        (nombreMercado.trim() !== configuracion.nombre_mercado ||
          permitirSinStock !== configuracion.permitir_venta_sin_stock ||
          diasParsed !== configuracion.dias_alerta_vencimiento);

      setProcesando(true);
      await aplicarGuardadoTasas({
        tasas: tasasNuevas,
        nombreMercado,
        permitirSinStock,
        diasAlerta: diasParsed,
        marcarTasaActualizada: !cambioSoloNegocio,
        forzarManualTodas: !cambioSoloNegocio,
        mensajeExito: cambioSoloNegocio
          ? 'Ajustes del mercado guardados.'
          : 'Tasas manuales guardadas. Las operaciones anteriores no se alteran.',
      });
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const confirmarGuardarTasaMayor15 = async () => {
    if (!confirmCambioTasa15) return;
    setProcesando(true);
    setMensaje(null);
    try {
      await aplicarGuardadoTasas({
        tasas: confirmCambioTasa15.tasasNuevas,
        nombreMercado: confirmCambioTasa15.nombreMercado,
        permitirSinStock: confirmCambioTasa15.permitirSinStock,
        diasAlerta: confirmCambioTasa15.diasAlerta,
        marcarTasaActualizada: true,
        forzarManualTodas: true,
        mensajeExito: 'Tasas manuales y ajustes guardados tras confirmar variación >15%.',
      });
      setConfirmCambioTasa15(null);
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const guardarReglasPrecios = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcesando(true);
    setMensaje(null);
    try {
      const impBp = parsearPorcentajeABp(impuestoTexto);
      const marBp = parsearPorcentajeABp(margenTexto);
      const umbBp = parsearPorcentajeABp(umbralTexto);
      if (impBp < 0 || marBp < 0 || umbBp < 0) {
        throw new Error('Los porcentajes no pueden ser negativos.');
      }
      if (impBp + marBp >= 10000) {
        throw new Error('La suma de impuestos y margen debe ser menor que 100%.');
      }
      await actualizarConfiguracionPreciosSugeridos({
        impuesto_ventas_bp: impBp,
        margen_deseado_bp: marBp,
        umbral_aviso_tasa_bp: umbBp,
        redondeo_precio_cup: redondeoCup,
        usuario,
      });
      await onRefrescar();
      mostrarOk('Reglas de precios sugeridos guardadas.');
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const aprobarListaPrecios = async (evaluaciones: EvaluacionProductoPrecio[]) => {
    const validas = evaluaciones.filter(
      (ev) =>
        ev.aplica &&
        !ev.error &&
        ev.precioSugeridoCentavos > 0 &&
        ev.tasaActualCosto > 0
    );
    if (validas.length === 0) {
      mostrarErr(new Error('No hay productos válidos sin error para aprobar.'));
      return;
    }
    setProcesando(true);
    setMensaje(null);
    try {
      const cantidad = await aprobarPreciosProductos({
        aprobaciones: validas.map((ev) => ({
          productoId: ev.producto.id,
          precioAprobadoCentavos: ev.precioSugeridoCentavos,
          tasaReferenciaCupCentavos: ev.tasaActualCosto,
          monedaCosto: ev.producto.moneda_costo,
        })),
        usuario,
      });
      await onRefrescar();
      mostrarOk(
        cantidad === 1
          ? `Precio aprobado para "${validas[0].producto.nombre}". Las ventas anteriores no cambian.`
          : `Se aprobaron ${cantidad} precios. Las ventas anteriores no cambian.`
      );
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const enviarMovimientoCaja = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcesando(true);
    setMensaje(null);
    try {
      const importeCentavos = parsearTextoACentavos(importeMovCaja);
      await registrarMovimientoCaja({
        tipo: tipoMovCaja,
        moneda: monedaMovCaja,
        formaPago: 'EFECTIVO',
        importeCentavos,
        motivo: motivoMovCaja,
        usuario,
      });
      setImporteMovCaja('');
      setMotivoMovCaja('');
      await onRefrescar();
      mostrarOk('Movimiento de caja registrado.');
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const prepararCierreMoneda = (moneda: Moneda, esperado: number) => {
    setMensaje(null);
    const raw = contadosTexto[moneda].trim();
    if (!raw) {
      mostrarErr(new Error(`Escribe el total contado en ${moneda} (puede ser 0).`));
      return;
    }
    const contado = parsearTextoACentavos(raw);
    if (contado < 0) {
      mostrarErr(new Error('El total contado no puede ser negativo.'));
      return;
    }
    setConfirmCierre({
      moneda,
      esperado,
      contado,
      diferencia: contado - esperado,
    });
  };

  const ejecutarCierreMoneda = async () => {
    if (!confirmCierre) return;
    setProcesando(true);
    setMensaje(null);
    try {
      const res = await registrarCierreCaja({
        moneda: confirmCierre.moneda,
        contadoCentavos: confirmCierre.contado,
        usuario,
      });
      setContadosTexto((prev) => ({ ...prev, [confirmCierre.moneda]: '' }));
      const monedaCerrada = confirmCierre.moneda;
      setConfirmCierre(null);
      await onRefrescar();
      const difTxt =
        res.diferencia === 0
          ? 'Cuadra exacto'
          : res.diferencia < 0
            ? `FALTANTE ${formatearMoneda(Math.abs(res.diferencia), monedaCerrada)}`
            : `SOBRANTE ${formatearMoneda(res.diferencia, monedaCerrada)}`;
      mostrarOk(`Cierre ${monedaCerrada} guardado (${difTxt}).`);
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const confirmarAnulacionMovimiento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!anulacionPrompt) return;
    const motivoLimpio = anulacionPrompt.motivo.trim();
    if (!motivoLimpio) {
      setAnulacionPrompt({
        ...anulacionPrompt,
        error: 'El motivo es obligatorio para anular.',
      });
      return;
    }
    setProcesando(true);
    setMensaje(null);
    try {
      await anularMovimientoCaja({
        movimientoId: anulacionPrompt.movimiento.id,
        motivo: motivoLimpio,
        usuario,
      });
      setAnulacionPrompt(null);
      await onRefrescar();
      mostrarOk('Movimiento de caja anulado.');
    } catch (err) {
      setAnulacionPrompt({
        ...anulacionPrompt,
        error: err instanceof Error ? err.message : 'No se pudo anular el movimiento.',
      });
    } finally {
      setProcesando(false);
    }
  };

  const confirmarBorrarEjemplo = async () => {
    setProcesando(true);
    setMensaje(null);
    try {
      const eliminados = await borrarProductosDeEjemplo(usuario);
      setPasoBorrarEjemplo(null);
      await onRefrescar();
      mostrarOk(
        eliminados.length > 0
          ? `Se eliminaron ${eliminados.length} productos de ejemplo y su stock inicial.`
          : 'No había productos de ejemplo sin editar ni vender para borrar.'
      );
    } catch (err) {
      setPasoBorrarEjemplo(null);
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const manejarExportarJSON = async () => {
    setProcesando(true);
    try {
      const json = await exportarRespaldoJSON(usuario);
      const { fecha, hora } = obtenerFechaHoraLocal();
      descargarArchivo(
        `respaldo-bodega-${fecha}_${hora.replace(/:/g, '-')}.json`,
        json,
        'application/json;charset=utf-8'
      );
      await onRefrescar();
      mostrarOk('Respaldo completo descargado en este teléfono.');
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const manejarImportarJSON = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProcesando(true);
    setMensaje(null);
    try {
      const texto = await file.text();
      await importarRespaldoJSON(texto, usuario);
      await onRefrescar();
      mostrarOk('Respaldo restaurado correctamente.');
    } catch (err) {
      mostrarErr(err);
    } finally {
      e.target.value = '';
      setProcesando(false);
    }
  };

  const manejarExportarCSV = async (tipo: 'ventas' | 'inventario') => {
    setProcesando(true);
    try {
      const { fecha } = obtenerFechaHoraLocal();
      const csv =
        tipo === 'ventas'
          ? await exportarVentasCSV(usuario)
          : await exportarInventarioCSV(usuario);
      descargarArchivo(`${tipo}-bodega-${fecha}.csv`, csv, 'text/csv;charset=utf-8');
      await onRefrescar();
      mostrarOk(`Archivo CSV de ${tipo} descargado.`);
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const enviarNuevoUsuario = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcesando(true);
    setMensaje(null);
    try {
      await guardarUsuario({
        nombre: nuevoNombre,
        rol: nuevoRol,
        pin: nuevoPin,
        autor: usuario,
      });
      setNuevoNombre('');
      setNuevoPin('');
      await onRefrescar();
      mostrarOk('Usuario creado correctamente.');
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const enviarCambioPin = async (usuarioId: string) => {
    setProcesando(true);
    setMensaje(null);
    try {
      await cambiarPinOEstadoUsuario({
        usuarioId,
        nuevoPin: pinEditValor,
        autor: usuario,
      });
      setPinEditId(null);
      setPinEditValor('');
      await onRefrescar();
      mostrarOk('PIN actualizado.');
    } catch (err) {
      mostrarErr(err);
    } finally {
      setProcesando(false);
    }
  };

  const manejarSubirCatalogo = async () => {
    setSubiendoCatalogo(true);
    setProgresoSubida(null);
    setResumenSubida(null);
    setMensaje(null);
    try {
      const res = await subirCatalogoInicial(usuario, (prog) => {
        setProgresoSubida(prog);
      });
      setResumenSubida(res);
      await onRefrescar();
      mostrarOk(
        `Catálogo procesado: ${res.subidos} subidos, ${res.yaExistian} ya existían.`
      );
    } catch (err) {
      mostrarErr(err);
    } finally {
      setSubiendoCatalogo(false);
    }
  };

  const manejarConfirmarSubirInventario = async () => {
    setConfirmSubirInventario(false);
    setSubiendoInventario(true);
    setProgresoInventario(null);
    setResumenInventario(null);
    setMensaje(null);
    try {
      const res = await subirInventarioInicial(usuario, (prog) => {
        setProgresoInventario(prog);
      });
      setResumenInventario(res);
      const ajustes = await leerEstadoAjustesSync();
      setEstadoAjustesSync(ajustes);
      await onRefrescar();
      if (res.errores === 0) {
        mostrarOk(
          `Inventario inicial listo: ${res.subidos} subidos, ${res.yaExistian} ya existían.`
        );
      } else {
        mostrarErr(
          new Error(
            `Inventario inicial con ${res.errores} errores de red. Puedes volver a intentarlo.`
          )
        );
      }
    } catch (err) {
      mostrarErr(err);
    } finally {
      setSubiendoInventario(false);
    }
  };

  const manejarReintentarEnvio = async (clave: string) => {
    setReintentandoClave(clave);
    setMensaje(null);
    try {
      await reintentarEnvioRechazado(clave);
      const rechazados = await listarEnviosRechazados();
      setEnviosRechazados(rechazados);
      await onRefrescar();
      const sigueRechazado = rechazados.some((r) => r.clave === clave);
      if (!sigueRechazado) {
        mostrarOk('Reintento enviado al servidor.');
      }
    } catch (err) {
      mostrarErr(err);
    } finally {
      setReintentandoClave(null);
    }
  };

  const manejarCompararStock = async () => {
    setComparandoStock(true);
    setResultadoComparacionStock(null);
    setMensaje(null);
    try {
      const res = await compararStockConServidor(usuario);
      setResultadoComparacionStock(res);
    } catch (err) {
      mostrarErr(err);
    } finally {
      setComparandoStock(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden px-3 py-3 space-y-4 pb-8">
      {mensaje && (
        <div
          className={`rounded-2xl p-3.5 text-sm font-semibold flex items-center gap-2 ${
            mensaje.tipo === 'ok' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'
          }`}
        >
          {mensaje.tipo === 'ok' ? (
            <CheckCircle2 className="h-5 w-5 shrink-0" />
          ) : (
            <AlertTriangle className="h-5 w-5 shrink-0" />
          )}
          <span>{mensaje.texto}</span>
        </div>
      )}

      {/* Movimientos de caja y cierre por moneda */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex items-start gap-2">
          <Wallet className="h-5 w-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Movimientos de caja
            </h2>
            <p className="text-xs font-medium text-amber-700 dark:text-amber-400 mt-0.5">
              Se supone que todas las ventas se cobraron en efectivo
            </p>
          </div>
        </div>

        {/* Saldos y cierre por moneda con actividad */}
        {saldosPorMoneda.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {saldosPorMoneda.map((s) => (
              <div
                key={s.moneda}
                className="min-w-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 space-y-3"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Saldo esperado · {s.moneda}
                  </span>
                  <span className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums break-words max-w-full">
                    {formatearMoneda(s.esperado, s.moneda)}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs border-t border-slate-200 dark:border-slate-800 pt-2">
                  <div className="flex justify-between gap-1 min-w-0">
                    <span className="text-slate-500 truncate">Base</span>
                    <span className="font-semibold tabular-nums shrink-0 text-slate-800 dark:text-slate-200">
                      {formatearCentavos(s.base)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-1 min-w-0">
                    <span className="text-slate-500 truncate">Fondo/Ingresos</span>
                    <span className="font-semibold tabular-nums shrink-0 text-emerald-700 dark:text-emerald-400">
                      {s.fondoEIngresos >= 0 ? '+' : ''}
                      {formatearCentavos(s.fondoEIngresos)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-1 min-w-0">
                    <span className="text-slate-500 truncate">Ventas</span>
                    <span className="font-semibold tabular-nums shrink-0 text-emerald-700 dark:text-emerald-400">
                      {s.ventas >= 0 ? '+' : ''}
                      {formatearCentavos(s.ventas)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-1 min-w-0">
                    <span className="text-slate-500 truncate">Gastos</span>
                    <span className="font-semibold tabular-nums shrink-0 text-red-600 dark:text-red-400">
                      -{formatearCentavos(s.egresos)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-1 min-w-0 col-span-2">
                    <span className="text-slate-500 truncate">Retiros del dueño</span>
                    <span className="font-semibold tabular-nums shrink-0 text-amber-700 dark:text-amber-400">
                      -{formatearCentavos(s.retirosDueno)}
                    </span>
                  </div>
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
                  Último cierre:{' '}
                  {s.ultimoCierre
                    ? new Date(s.ultimoCierre).toLocaleString('es-ES')
                    : 'Sin cierres anteriores'}
                </p>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={contadosTexto[s.moneda]}
                    onChange={(e) =>
                      setContadosTexto((prev) => ({ ...prev, [s.moneda]: e.target.value }))
                    }
                    placeholder={`Total contado (${s.moneda})`}
                    aria-label={`Total contado en ${s.moneda}`}
                    className="w-full sm:w-auto flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={procesando}
                    onClick={() => prepararCierreMoneda(s.moneda, s.esperado)}
                    className="w-full sm:w-auto min-h-[44px] px-3.5 rounded-xl bg-slate-900 dark:bg-emerald-600 text-xs font-bold text-white shrink-0 whitespace-nowrap"
                  >
                    Cerrar y contar
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Aún no hay movimientos ni ventas registradas en caja.
          </p>
        )}

        {/* Formulario de movimiento */}
        <form
          onSubmit={(e) => void enviarMovimientoCaja(e)}
          className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3"
        >
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {TIPOS_MOVIMIENTO_AJUSTES.map((t) => {
              const activo = tipoMovCaja === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTipoMovCaja(t.id)}
                  className={`min-w-0 min-h-[44px] rounded-xl border px-2 text-xs font-bold text-center leading-tight transition ${
                    activo
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            El retiro del dueño NO es un gasto del negocio.
          </p>

          <div className="grid grid-cols-3 gap-2">
            <select
              value={monedaMovCaja}
              onChange={(e) => setMonedaMovCaja(e.target.value as Moneda)}
              aria-label="Moneda del movimiento"
              className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold text-slate-900 dark:text-white"
            >
              {MONEDAS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <input
              type="text"
              inputMode="decimal"
              required
              value={importeMovCaja}
              onChange={(e) => setImporteMovCaja(e.target.value)}
              placeholder="Importe"
              aria-label="Importe del movimiento"
              className="col-span-2 w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
            />
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              required
              value={motivoMovCaja}
              onChange={(e) => setMotivoMovCaja(e.target.value)}
              placeholder="Motivo (obligatorio)"
              aria-label="Motivo del movimiento"
              className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
            />
            <button
              type="submit"
              disabled={procesando}
              className="min-h-[44px] px-4 rounded-xl bg-emerald-600 text-xs font-bold text-white shrink-0 whitespace-nowrap"
            >
              Registrar
            </button>
          </div>
        </form>

        {/* Historial reciente de movimientos */}
        {movimientosCaja.length > 0 && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
              Últimos movimientos de caja
            </p>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
              {movimientosCaja.slice(0, 20).map((m) => {
                const anulado = m.estado === 'ANULADO';
                const esCierre = m.tipo === 'CIERRE';
                const salida = esSalidaCaja(m);
                return (
                  <div
                    key={m.id}
                    className={`py-2 flex items-start justify-between gap-2 ${
                      anulado ? 'opacity-60' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 dark:text-white">
                        <span>{etiquetaTipoMovimientoCaja(m)}</span>
                        <span className="mx-1 text-slate-400">·</span>
                        <span
                          className={`tabular-nums ${
                            esCierre
                              ? 'text-slate-900 dark:text-white'
                              : salida
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {esCierre ? '' : salida ? '-' : '+'}
                          {formatearMoneda(m.importe_centavos, m.moneda)}
                        </span>
                        {anulado && (
                          <span className="ml-1.5 text-[11px] font-bold text-red-600 dark:text-red-400">
                            (ANULADO)
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 break-words">
                        {m.motivo}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {m.fecha} {m.hora} · {m.usuario_nombre}
                        {anulado && m.anulacion ? ` · Anulado: ${m.anulacion.motivo}` : ''}
                      </p>
                    </div>
                    {!anulado && !esCierre && (
                      <button
                        type="button"
                        disabled={procesando}
                        onClick={() =>
                          setAnulacionPrompt({ movimiento: m, motivo: '', error: null })
                        }
                        className="min-h-[36px] px-2.5 rounded-lg border border-red-200 dark:border-red-900 text-xs font-bold text-red-600 dark:text-red-400 shrink-0"
                      >
                        Anular
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Respaldo y CSV */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Respaldo en archivo y CSV
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {configuracion.ultimo_respaldo_en
                ? `Último respaldo: ${new Date(configuracion.ultimo_respaldo_en).toLocaleString('es-ES')}`
                : 'Aún no se ha guardado un respaldo completo.'}
            </p>
          </div>
          {alertaRespaldo24h && (
            <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-4 w-4" /> +24h
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            disabled={procesando}
            onClick={() => void manejarExportarJSON()}
            className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-bold text-white"
          >
            <Download className="h-4 w-4" />
            <span>Exportar respaldo (.json)</span>
          </button>

          <button
            type="button"
            disabled={procesando}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-4 text-sm font-bold text-slate-800 dark:text-slate-100"
          >
            <Upload className="h-4 w-4" />
            <span>Importar respaldo (.json)</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void manejarImportarJSON(e)}
            className="hidden"
          />

          <button
            type="button"
            disabled={procesando}
            onClick={() => void manejarExportarCSV('ventas')}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 px-4 text-xs font-bold text-slate-700 dark:text-slate-200"
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>Exportar Ventas (.csv)</span>
          </button>

          <button
            type="button"
            disabled={procesando}
            onClick={() => void manejarExportarCSV('inventario')}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 px-4 text-xs font-bold text-slate-700 dark:text-slate-200"
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>Exportar Inventario (.csv)</span>
          </button>
        </div>
      </section>

      {/* Primera subida al servidor (solo Dueño) */}
      {usuario.rol === 'DUENO' && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-start gap-2">
            <CloudUpload className="h-5 w-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Sincronización inicial con servidor
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Envía la configuración, los productos y el inventario inicial a la nube compartida sin sobrescribir lo que ya exista.
              </p>
              {estadoAjustesSync.corte_en && (
                <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 mt-1">
                  Punto de corte activo desde{' '}
                  {new Date(estadoAjustesSync.corte_en).toLocaleString('es-ES')}
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              disabled={procesando || subiendoCatalogo || subiendoInventario}
              onClick={() => void manejarSubirCatalogo()}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 dark:bg-emerald-600 px-4 text-sm font-bold text-white disabled:opacity-50"
            >
              <CloudUpload className="h-4 w-4" />
              <span>
                {subiendoCatalogo && progresoSubida
                  ? `Subiendo ${progresoSubida.actual} de ${progresoSubida.total}...`
                  : 'Subir catálogo al servidor'}
              </span>
            </button>

            <button
              type="button"
              disabled={procesando || subiendoCatalogo || subiendoInventario}
              onClick={() => setConfirmSubirInventario(true)}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-4 text-sm font-bold text-slate-800 dark:text-slate-100 disabled:opacity-50"
            >
              <Upload className="h-4 w-4" />
              <span>
                {subiendoInventario && progresoInventario
                  ? `Subiendo ${progresoInventario.actual} de ${progresoInventario.total}...`
                  : 'Subir inventario inicial'}
              </span>
            </button>
          </div>

          {subiendoCatalogo && progresoSubida && (
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300 tabular-nums">
              Catálogo: {progresoSubida.actual} de {progresoSubida.total} · {progresoSubida.nombreActual}
            </p>
          )}

          {subiendoInventario && progresoInventario && (
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300 tabular-nums">
              Inventario: {progresoInventario.actual} de {progresoInventario.total} · {progresoInventario.nombreActual}
            </p>
          )}

          {resumenSubida && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-xs space-y-1 tabular-nums">
              <p className="font-bold text-slate-800 dark:text-slate-200">
                Resumen catálogo ({resumenSubida.total} documentos):
              </p>
              <p className="text-emerald-700 dark:text-emerald-400 font-semibold">
                Subidos nuevos: {resumenSubida.subidos}
              </p>
              <p className="text-slate-600 dark:text-slate-300 font-semibold">
                Ya existían en el servidor: {resumenSubida.yaExistian}
              </p>
              {resumenSubida.errores > 0 && (
                <p className="text-red-600 dark:text-red-400 font-semibold">
                  Con error de red: {resumenSubida.errores}
                </p>
              )}
            </div>
          )}

          {resumenInventario && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-xs space-y-1 tabular-nums">
              <p className="font-bold text-slate-800 dark:text-slate-200">
                Resumen inventario inicial ({resumenInventario.total} lotes):
              </p>
              <p className="text-emerald-700 dark:text-emerald-400 font-semibold">
                Subidos: {resumenInventario.subidos}
              </p>
              <p className="text-slate-600 dark:text-slate-300 font-semibold">
                Ya existían: {resumenInventario.yaExistian}
              </p>
              {resumenInventario.errores > 0 && (
                <p className="text-red-600 dark:text-red-400 font-semibold">
                  Con error: {resumenInventario.errores}
                </p>
              )}
            </div>
          )}

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            <button
              type="button"
              disabled={
                procesando || subiendoCatalogo || subiendoInventario || comparandoStock
              }
              onClick={() => void manejarCompararStock()}
              className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${comparandoStock ? 'animate-spin' : ''}`} />
              <span>
                {comparandoStock ? 'Comparando stock...' : 'Comparar stock con el servidor'}
              </span>
            </button>

            {resultadoComparacionStock && (
              <div
                className={`rounded-xl border p-3 text-xs space-y-2 ${
                  resultadoComparacionStock.coincide
                    ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30'
                    : 'border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30'
                }`}
              >
                {resultadoComparacionStock.coincide ? (
                  <p className="font-bold text-emerald-700 dark:text-emerald-400">
                    Coincide ✔
                  </p>
                ) : (
                  <>
                    {resultadoComparacionStock.totalesCoinciden ? (
                      <p className="font-bold text-amber-800 dark:text-amber-300">
                        Totales iguales, pero el reparto por lote difiere
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        <p className="font-bold text-amber-800 dark:text-amber-300">
                          Diferencias en el total por producto (
                          {resultadoComparacionStock.diferenciasTotales.length}):
                        </p>
                        <div className="divide-y divide-amber-200/80 dark:divide-amber-900/70 max-h-52 overflow-y-auto">
                          {resultadoComparacionStock.diferenciasTotales.map((diff) => (
                            <div
                              key={diff.producto_id}
                              className="py-1.5 flex flex-wrap items-center justify-between gap-2"
                            >
                              <p className="font-bold text-slate-900 dark:text-white truncate min-w-0">
                                {diff.producto_nombre}
                              </p>
                              <div className="text-right tabular-nums shrink-0">
                                <p className="text-slate-800 dark:text-slate-200 font-semibold">
                                  Local: {formatearCantidad(diff.local_milesimas, diff.unidad)}
                                </p>
                                <p className="text-amber-800 dark:text-amber-300 font-semibold">
                                  Servidor:{' '}
                                  {formatearCantidad(diff.servidor_milesimas, diff.unidad)}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {resultadoComparacionStock.diferencias.length > 0 && (
                      <div className="pt-2 border-t border-amber-200/80 dark:border-amber-900/70 space-y-1.5">
                        <p className="font-bold text-amber-800 dark:text-amber-300">
                          Diferencias por lote ({resultadoComparacionStock.diferencias.length}):
                        </p>
                        <div className="divide-y divide-amber-200/80 dark:divide-amber-900/70 max-h-64 overflow-y-auto">
                          {resultadoComparacionStock.diferencias.map((diff) => (
                            <div
                              key={`${diff.producto_id}::${diff.lote}`}
                              className="py-1.5 flex flex-wrap items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-slate-900 dark:text-white truncate">
                                  {diff.producto_nombre}
                                </p>
                                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                                  Lote: {diff.lote}
                                </p>
                              </div>
                              <div className="text-right tabular-nums shrink-0">
                                <p className="text-slate-800 dark:text-slate-200 font-semibold">
                                  Local: {formatearCantidad(diff.local_milesimas, diff.unidad)}
                                </p>
                                <p className="text-amber-800 dark:text-amber-300 font-semibold">
                                  Servidor:{' '}
                                  {formatearCantidad(diff.servidor_milesimas, diff.unidad)}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Envíos con problema */}
      {enviosRechazados.length > 0 && (
        <section className="rounded-2xl border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Envíos con problema ({enviosRechazados.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Estas operaciones siguen guardadas en el teléfono, pero el servidor las rechazó.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {enviosRechazados.map((item) => (
              <div
                key={item.clave}
                className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white tabular-nums">
                    {item.titulo}
                  </p>
                  <p className="text-xs text-red-700 dark:text-red-300 break-words mt-0.5">
                    {item.error}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={procesando || reintentandoClave === item.clave}
                  onClick={() => void manejarReintentarEnvio(item.clave)}
                  className="min-h-[40px] px-3 rounded-xl bg-slate-900 dark:bg-emerald-600 text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${reintentandoClave === item.clave ? 'animate-spin' : ''}`}
                  />
                  <span>Reintentar</span>
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Tasas y negocio */}
      <form
        ref={tasasFormRef}
        onSubmit={guardarTasasYNegocio}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
      >
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Tasas de cambio (en CUP) y alertas
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Solo aplican a ventas nuevas. Nunca alteran operaciones pasadas ni precios ya aprobados.
          </p>
        </div>

        {/* Estado actual de cada tasa: valor, fuente y fecha/hora */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {detallesTasas.map((est) => (
              <div
                key={est.moneda}
                className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-0.5"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-extrabold text-slate-500 dark:text-slate-400">
                    {est.moneda}
                  </span>
                  <span
                    className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${
                      est.fuente === 'elTOQUE'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                        : est.fuente === 'Manual'
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                          : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {est.fuente ?? 'Sin fuente'}
                  </span>
                </div>
                <p className="text-base font-extrabold text-slate-900 dark:text-white tabular-nums">
                  {formatearCentavos(est.valorCentavos, false)} CUP
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {est.actualizadoEn ? formatearFechaHoraTasa(est.actualizadoEn) : 'sin fecha'}
                </p>
              </div>
            ))}
          </div>

          <button
            type="button"
            disabled={actualizandoTasas || procesando}
            onClick={() => void onActualizarTasaAhora()}
            className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-bold text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${actualizandoTasas ? 'animate-spin' : ''}`} />
            <span>{actualizandoTasas ? 'Actualizando tasa...' : 'Actualizar tasa ahora'}</span>
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-2 min-w-0">
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
              Nombre del mercado
            </label>
            <input
              type="text"
              value={nombreMercado}
              onChange={(e) => setNombreMercado(e.target.value)}
              className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div className="min-w-0">
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1 truncate">
              Días vencim.
            </label>
            <input
              type="number"
              min={1}
              value={diasAlerta}
              onChange={(e) => setDiasAlerta(e.target.value)}
              className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
            Tasa manual (respaldo)
          </p>
          <div className="grid grid-cols-3 gap-2">
            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1 truncate">
                1 USD (CUP)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={tasaUsd}
                onChange={(e) => setTasaUsd(e.target.value)}
                className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
              />
            </div>
            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1 truncate">
                1 EUR (CUP)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={tasaEur}
                onChange={(e) => setTasaEur(e.target.value)}
                className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
              />
            </div>
            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1 truncate">
                1 MLC (CUP)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={tasaMlc}
                onChange={(e) => setTasaMlc(e.target.value)}
                className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
              />
            </div>
          </div>
        </div>

        <label className="flex items-center gap-2.5 min-h-[40px] text-sm text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={permitirSinStock}
            onChange={(e) => setPermitirSinStock(e.target.checked)}
            className="h-5 w-5 rounded accent-emerald-600"
          />
          <span>Permitir venta rápida aunque el stock llegue a cero</span>
        </label>

        <button
          type="submit"
          disabled={procesando}
          className="w-full min-h-[48px] rounded-xl bg-slate-900 dark:bg-slate-800 border border-slate-700 text-sm font-bold text-white"
        >
          Guardar tasas manuales y ajustes
        </button>

        {historialTasas.length > 0 && (
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
              Últimos cambios de tasa
            </p>
            {historialTasas.slice(0, 4).map((h) => (
              <p
                key={h.id}
                className="text-xs text-slate-600 dark:text-slate-300 tabular-nums"
              >
                {h.fecha} {h.hora} · {h.moneda}:{' '}
                {formatearCentavos(h.tasa_anterior_cup_centavos, false)} →{' '}
                {formatearCentavos(h.tasa_nueva_cup_centavos, false)} CUP ({h.usuario_nombre})
              </p>
            ))}
          </div>
        )}
      </form>

      {/* Precios sugeridos y Precios por aprobar (nunca cambian solos) */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex items-start gap-2">
          <Tag className="h-5 w-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Precios sugeridos y aprobación
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Los precios nunca cambian solos. Solo aplican a productos que cobran en CUP.
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void guardarReglasPrecios(e)} className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1 truncate">
                Impuestos %
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={impuestoTexto}
                onChange={(e) => setImpuestoTexto(e.target.value)}
                className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
              />
            </div>
            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1 truncate">
                Margen %
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={margenTexto}
                onChange={(e) => setMargenTexto(e.target.value)}
                className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
              />
            </div>
            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1 truncate">
                Umbral %
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={umbralTexto}
                onChange={(e) => setUmbralTexto(e.target.value)}
                className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div>
            <p className="text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
              Redondeo hacia arriba (CUP)
            </p>
            <div className="grid grid-cols-4 gap-2">
              {([1, 5, 10, 50] as const).map((paso) => (
                <button
                  key={paso}
                  type="button"
                  onClick={() => setRedondeoCup(paso)}
                  className={`min-w-0 min-h-[42px] rounded-xl border text-xs font-bold tabular-nums ${
                    redondeoCup === paso
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {paso} CUP
                </button>
              ))}
            </div>
          </div>

          <button
            type="submit"
            disabled={procesando}
            className="w-full min-h-[44px] rounded-xl bg-slate-900 dark:bg-emerald-600 text-xs font-bold text-white"
          >
            Guardar reglas de precios
          </button>
        </form>

        {!reglasPreciosValidas && (
          <div className="rounded-xl bg-red-600 text-white p-3 text-xs font-bold">
            Error en reglas guardadas: impuestos + margen es 100% o más. Corrige y guarda antes de aprobar precios.
          </div>
        )}

        {/* Lista de Precios por aprobar */}
        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Precios por aprobar ({productosPorAprobar.length})
            </h3>
            {productosPorAprobar.some((ev) => !ev.error) && (
              <button
                type="button"
                disabled={procesando || !reglasPreciosValidas}
                onClick={() => void aprobarListaPrecios(productosPorAprobar)}
                className="min-h-[38px] px-3 rounded-xl bg-emerald-600 text-xs font-bold text-white shrink-0 whitespace-nowrap disabled:opacity-40"
              >
                Aprobar todos ({productosPorAprobar.filter((ev) => !ev.error).length})
              </button>
            )}
          </div>

          {productosPorAprobar.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Todos los productos en CUP tienen su precio y referencia al día.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {productosPorAprobar.map((ev) => (
                <div
                  key={ev.producto.id}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-slate-900 dark:text-white break-words">
                      {ev.producto.nombre}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {ev.motivo === 'SIN_REFERENCIA'
                        ? 'Primer uso · fijar tasa base'
                        : ev.motivo === 'CAMBIO_COSTO'
                          ? 'Cambió costo, moneda o gasto'
                          : `Tasa ${ev.producto.moneda_costo} varió > ${formatearBpAPorcentaje(paramsPreciosGuardados.umbral_aviso_tasa_bp)}%`}
                    </p>
                    {ev.error ? (
                      <p className="text-xs font-bold text-red-600 dark:text-red-400 mt-0.5">
                        {ev.error}
                      </p>
                    ) : (
                      <p className="text-xs font-bold tabular-nums text-slate-800 dark:text-slate-200 mt-0.5">
                        {formatearMoneda(ev.producto.precio_venta_centavos, 'CUP')} →{' '}
                        <span className="text-emerald-700 dark:text-emerald-400">
                          {formatearMoneda(ev.precioSugeridoCentavos, 'CUP')}
                        </span>
                        <span className="ml-1.5 text-[11px] font-normal text-slate-500">
                          (Costo {formatearMoneda(ev.costoCupCentavos, 'CUP')})
                        </span>
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={procesando || !!ev.error || !reglasPreciosValidas}
                    onClick={() => void aprobarListaPrecios([ev])}
                    className="min-h-[38px] px-3 inline-flex items-center gap-1 rounded-xl bg-emerald-600 text-xs font-bold text-white shrink-0 whitespace-nowrap disabled:opacity-40"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>Aprobar</span>
                  </button>
                </div>
              ))}
            </div>
          )}

          {productosNoAplican.length > 0 && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
                Productos con precio distinto de CUP (no aplica)
              </p>
              {productosNoAplican.map((ev) => (
                <p
                  key={ev.producto.id}
                  className="text-xs text-slate-600 dark:text-slate-300 flex justify-between gap-2"
                >
                  <span className="truncate">{ev.producto.nombre}</span>
                  <span className="shrink-0 font-semibold text-slate-500">
                    {ev.producto.moneda_precio} · no aplica
                  </span>
                </p>
              ))}
            </div>
          )}

          {ultimasAprobaciones.length > 0 && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
                Últimas aprobaciones de precio
              </p>
              {ultimasAprobaciones.map((p) => (
                <p key={p.id} className="text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                  {p.nombre}: {formatearMoneda(p.precio_venta_centavos, p.moneda_precio)} ·{' '}
                  {p.precio_aprobado_por_nombre} (
                  {p.precio_aprobado_en
                    ? new Date(p.precio_aprobado_en).toLocaleString('es-ES')
                    : ''}
                  )
                </p>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Usuarios y PINs (solo Dueño, legado local) */}
      {usuario.rol === 'DUENO' && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-slate-700 dark:text-slate-300" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Usuarios y control por PIN
            </h2>
          </div>

          <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/50 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
            Los usuarios ahora se crean en la consola del servidor
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {usuarios.map((u) => (
              <div key={u.id} className="py-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900 dark:text-white break-words">
                      {u.nombre}{' '}
                      <span className="text-xs font-semibold text-slate-500">
                        · {u.rol === 'DUENO' ? 'Dueño' : 'Vendedor'}
                      </span>
                    </p>
                    <p className="text-xs text-slate-500">{u.activo ? 'Activo' : 'Desactivado'}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setPinEditId(pinEditId === u.id ? null : u.id);
                        setPinEditValor('');
                      }}
                      className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap"
                    >
                      Cambiar PIN
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void cambiarPinOEstadoUsuario({
                          usuarioId: u.id,
                          activo: !u.activo,
                          autor: usuario,
                        })
                          .then(onRefrescar)
                          .catch(mostrarErr)
                      }
                      className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap"
                    >
                      {u.activo ? 'Desactivar' : 'Activar'}
                    </button>
                  </div>
                </div>

                {pinEditId === u.id && (
                  <div className="flex gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      value={pinEditValor}
                      onChange={(e) => setPinEditValor(e.target.value)}
                      placeholder="Nuevo PIN (4-6 dígitos)"
                      className="flex-1 min-w-0 min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm tabular-nums text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => void enviarCambioPin(u.id)}
                      className="min-h-[42px] px-4 rounded-xl bg-emerald-600 text-xs font-bold text-white shrink-0 whitespace-nowrap"
                    >
                      Guardar PIN
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>

          <form
            onSubmit={enviarNuevoUsuario}
            className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5"
          >
            <p className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <UserPlus className="h-4 w-4" />
              <span>Agregar usuario</span>
            </p>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                value={nuevoNombre}
                onChange={(e) => setNuevoNombre(e.target.value)}
                placeholder="Nombre (ej. María)"
                className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
              />
              <select
                value={nuevoRol}
                onChange={(e) => setNuevoRol(e.target.value as RolUsuario)}
                className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-semibold text-slate-900 dark:text-white"
              >
                <option value="VENDEDOR">Vendedor</option>
                <option value="DUENO">Dueño</option>
              </select>
            </div>
            <div className="flex gap-2">
              <input
                type="password"
                required
                inputMode="numeric"
                maxLength={6}
                value={nuevoPin}
                onChange={(e) => setNuevoPin(e.target.value)}
                placeholder="PIN (4 a 6 dígitos)"
                className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm tabular-nums text-slate-900 dark:text-white"
              />
              <button
                type="submit"
                disabled={procesando}
                className="min-h-[44px] px-4 rounded-xl bg-slate-900 dark:bg-emerald-600 text-xs font-bold text-white shrink-0 whitespace-nowrap"
              >
                Crear
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Historial de cambios (solo Dueño) */}
      {usuario.rol === 'DUENO' && (
        <HistorialCambiosSection historial={historialCambios} />
      )}

      {/* Datos de ejemplo (solo Dueño) */}
      {usuario.rol === 'DUENO' && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
          <div className="flex items-start gap-2">
            <Trash2 className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Datos de ejemplo
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Elimina solo los productos iniciales que no hayas editado ni vendido, junto con su stock inicial. No toca usuarios, ventas reales ni caja.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={procesando || productosEjemploBorrables.length === 0}
            onClick={() => setPasoBorrarEjemplo(1)}
            className="w-full min-h-[48px] rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-sm font-bold text-red-700 dark:text-red-300 disabled:opacity-40"
          >
            {productosEjemploBorrables.length > 0
              ? `Borrar productos de ejemplo (${productosEjemploBorrables.length})`
              : 'No quedan productos de ejemplo por borrar'}
          </button>
        </section>
      )}

      {/* Modal de confirmación de cierre de caja */}
      {confirmCierre && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xl">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Confirmar cierre · {confirmCierre.moneda}
            </h3>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 p-3 space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500">Esperado:</span>
                <span className="font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatearMoneda(confirmCierre.esperado, confirmCierre.moneda)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Contado:</span>
                <span className="font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatearMoneda(confirmCierre.contado, confirmCierre.moneda)}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-200 dark:border-slate-800 pt-1.5">
                <span className="font-bold text-slate-700 dark:text-slate-200">
                  {confirmCierre.diferencia === 0
                    ? 'Cuadra:'
                    : confirmCierre.diferencia < 0
                      ? 'FALTANTE:'
                      : 'SOBRANTE:'}
                </span>
                <span
                  className={`font-extrabold tabular-nums ${
                    confirmCierre.diferencia === 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : confirmCierre.diferencia < 0
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {formatearMoneda(Math.abs(confirmCierre.diferencia), confirmCierre.moneda)}
                </span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={procesando}
                onClick={() => setConfirmCierre(null)}
                className="min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={procesando}
                onClick={() => void ejecutarCierreMoneda()}
                className="min-h-[46px] rounded-xl bg-emerald-600 text-xs font-bold text-white"
              >
                Confirmar cierre
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de motivo para anular movimiento de caja */}
      {anulacionPrompt && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <form
            onSubmit={(e) => void confirmarAnulacionMovimiento(e)}
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xl"
          >
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Anular movimiento de caja
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {etiquetaTipoMovimientoCaja(anulacionPrompt.movimiento)} ·{' '}
              {formatearMoneda(
                anulacionPrompt.movimiento.importe_centavos,
                anulacionPrompt.movimiento.moneda
              )}{' '}
              ({anulacionPrompt.movimiento.motivo})
            </p>
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Motivo de la anulación
              </label>
              <input
                type="text"
                autoFocus
                value={anulacionPrompt.motivo}
                onChange={(e) =>
                  setAnulacionPrompt({
                    ...anulacionPrompt,
                    motivo: e.target.value,
                    error: null,
                  })
                }
                placeholder="Escribe por qué se anula"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
              />
              {anulacionPrompt.error && (
                <p className="mt-1 text-xs font-semibold text-red-600 dark:text-red-400">
                  {anulacionPrompt.error}
                </p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={procesando}
                onClick={() => setAnulacionPrompt(null)}
                className="min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={procesando}
                className="min-h-[46px] rounded-xl bg-red-600 text-xs font-bold text-white"
              >
                Anular movimiento
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal de doble confirmación para borrar productos de ejemplo */}
      {pasoBorrarEjemplo !== null && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xl">
            {pasoBorrarEjemplo === 1 ? (
              <>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Productos de ejemplo a borrar ({productosEjemploBorrables.length})
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Se borrarán únicamente estos productos iniciales sin editar ni ventas, junto con su stock inicial:
                </p>
                <ul className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {productosEjemploBorrables.map((p) => (
                    <li key={p.id} className="px-3 py-2 flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900 dark:text-white">{p.nombre}</span>
                      <span className="text-slate-500">
                        {p.categoria} · {p.unidad}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  No se tocarán productos creados o editados por ti, productos con ventas, usuarios, ventas reales ni caja.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPasoBorrarEjemplo(null)}
                    className="min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => setPasoBorrarEjemplo(2)}
                    className="min-h-[46px] rounded-xl bg-red-600 text-xs font-bold text-white"
                  >
                    Continuar
                  </button>
                </div>
              </>
            ) : (
              <>
                <h3 className="text-base font-bold text-red-600 dark:text-red-400">
                  Segunda confirmación
                </h3>
                <p className="text-sm text-slate-700 dark:text-slate-200">
                  ¿Confirmas borrar definitivamente los {productosEjemploBorrables.length} productos de ejemplo listados y su stock inicial?
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={procesando}
                    onClick={() => setPasoBorrarEjemplo(null)}
                    className="min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={procesando}
                    onClick={() => void confirmarBorrarEjemplo()}
                    className="min-h-[46px] rounded-xl bg-red-600 text-xs font-bold text-white"
                  >
                    Sí, borrar ejemplo
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {/* Modal de confirmación cuando una tasa cambia >15% */}
      {confirmCambioTasa15 && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xl">
            <h3 className="text-base font-bold text-amber-700 dark:text-amber-400">
              Confirmar cambio de tasa (&gt;15%)
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Las siguientes tasas cambian más de 15% respecto a la tasa anterior:
            </p>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 p-3 space-y-1.5 text-xs tabular-nums">
              {confirmCambioTasa15.cambiosGrandes.map((c) => {
                const pct = Math.trunc(
                  (Math.abs(c.nueva - c.anterior) * 100 + Math.trunc(c.anterior / 2)) /
                    c.anterior
                );
                return (
                  <div key={c.moneda} className="flex justify-between gap-2">
                    <span className="font-bold text-slate-800 dark:text-slate-200">
                      {c.moneda} ({pct}%):
                    </span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {formatearCentavos(c.anterior, false)} → {formatearCentavos(c.nueva, false)} CUP
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={procesando}
                onClick={() => setConfirmCambioTasa15(null)}
                className="min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={procesando}
                onClick={() => void confirmarGuardarTasaMayor15()}
                className="min-h-[46px] rounded-xl bg-amber-600 text-xs font-bold text-white"
              >
                Confirmar cambio
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal de confirmación para subir inventario inicial */}
      {confirmSubirInventario && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xl">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Subir inventario inicial
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Esto fija el punto de partida del stock en el servidor. Las ventas anteriores a este momento no se enviarán.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmSubirInventario(false)}
                className="min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void manejarConfirmarSubirInventario()}
                className="min-h-[46px] rounded-xl bg-slate-900 dark:bg-emerald-600 text-xs font-bold text-white"
              >
                Confirmar y subir
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
