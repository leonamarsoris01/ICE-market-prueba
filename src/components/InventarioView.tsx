import {
  AlertTriangle,
  Ban,
  CalendarClock,
  ClipboardCheck,
  Edit3,
  PackagePlus,
  Plus,
  Search,
  X,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  alternarEstadoProducto,
  anularMovimientoInventario,
  guardarProducto,
  registrarConteoFisico,
  registrarMovimientoInventario,
} from '../db/indexedDb';
import {
  calcularDiferenciaCostoCupCentavos,
  calcularLotesNegativosPorProducto,
  calcularLotesPorProducto,
  calcularStockPorProducto,
} from '../lib/calculos';
import {
  convertirACupCentavos,
  convertirEntreMonedas,
  formatearCantidad,
  formatearCentavos,
  formatearMoneda,
  obtenerFechaHoraLocal,
  parsearTextoACentavos,
  parsearTextoAMilesimas,
} from '../lib/dinero';
import {
  MONEDAS,
  UNIDADES_MEDIDA,
  type Configuracion,
  type ConteoFisico,
  type Moneda,
  type MovimientoInventario,
  type Producto,
  type UnidadMedida,
  type UsuarioSesion,
} from '../types/modelo';

interface InventarioViewProps {
  configuracion: Configuracion;
  productos: Producto[];
  movimientos: MovimientoInventario[];
  conteos: ConteoFisico[];
  usuario: UsuarioSesion;
  onRefrescar: () => Promise<void>;
}

export const InventarioView: React.FC<InventarioViewProps> = ({
  configuracion,
  productos,
  movimientos,
  conteos,
  usuario,
  onRefrescar,
}) => {
  const { fecha: hoy } = obtenerFechaHoraLocal();
  const [subTab, setSubTab] = useState<'PRODUCTOS' | 'KARDEX' | 'CONTEO' | 'ALERTAS'>(
    'PRODUCTOS'
  );
  const [busqueda, setBusqueda] = useState('');
  const [mostrarInactivos, setMostrarInactivos] = useState(false);

  // Modal Producto
  const [editandoProd, setEditandoProd] = useState<Producto | 'NUEVO' | null>(null);
  // El Admin solo cambia costos y precios; crear, renombrar, desactivar y anular es del Dueño.
  const esAdmin = usuario.rol === 'ADMIN';
  const [nombre, setNombre] = useState('');
  const [atajo, setAtajo] = useState('');
  const [categoria, setCategoria] = useState('General');
  const [unidad, setUnidad] = useState<UnidadMedida>('unidad');
  const [unidadesPorCaja, setUnidadesPorCaja] = useState('1');
  const [permiteFraccion, setPermiteFraccion] = useState(false);
  const [monedaPrecio, setMonedaPrecio] = useState<Moneda>('CUP');
  const [precioTexto, setPrecioTexto] = useState('');
  const [monedaCosto, setMonedaCosto] = useState<Moneda>('CUP');
  const [costoTexto, setCostoTexto] = useState('');
  const [gastosUnidadTexto, setGastosUnidadTexto] = useState('0');
  const [stockMinTexto, setStockMinTexto] = useState('5');
  const [entradaInicialTexto, setEntradaInicialTexto] = useState('');
  const [loteInicial, setLoteInicial] = useState('');
  const [vencimientoInicial, setVencimientoInicial] = useState('');

  // Modal Movimiento
  const [movProd, setMovProd] = useState<Producto | null>(null);
  const [movTipo, setMovTipo] = useState<'ENTRADA' | 'MERMA' | 'CONSUMO_PROPIO'>('ENTRADA');
  const [movCantidadTexto, setMovCantidadTexto] = useState('');
  const [movLote, setMovLote] = useState('');
  const [movVencimiento, setMovVencimiento] = useState('');
  const [movMoneda, setMovMoneda] = useState<Moneda>('CUP');
  const [movImporteTexto, setMovImporteTexto] = useState('');
  const [movPago, setMovPago] = useState('EFECTIVO');
  const [movPagoMoneda, setMovPagoMoneda] = useState<Moneda>('CUP');
  const [movPagoTexto, setMovPagoTexto] = useState('');
  const movPagoEditado = useRef(false);

  // Sugerencia del importe pagado (en la moneda de pago) mientras no lo hayas escrito tú.
  useEffect(() => {
    if (movPagoEditado.current) return;
    const base = parsearTextoACentavos(movImporteTexto);
    if (base <= 0) {
      setMovPagoTexto('');
      return;
    }
    const c = convertirEntreMonedas(base, movMoneda, movPagoMoneda, configuracion.tasas_actuales);
    setMovPagoTexto(c > 0 ? (c / 100).toFixed(2) : '');
  }, [movImporteTexto, movMoneda, movPagoMoneda, configuracion.tasas_actuales]);
  const [movNota, setMovNota] = useState('');

  // Conteo físico
  const [conteoProdId, setConteoProdId] = useState<string>(productos[0]?.id ?? '');
  const [conteoTexto, setConteoTexto] = useState('');
  const [conteoNota, setConteoNota] = useState('');

  // Anular Movimiento
  const [movAAnular, setMovAAnular] = useState<MovimientoInventario | null>(null);
  const [motivoAnulacion, setMotivoAnulacion] = useState('');

  const [errorForm, setErrorForm] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const stockMapa = useMemo(() => calcularStockPorProducto(movimientos), [movimientos]);
  const lotesMapa = useMemo(
    () =>
      calcularLotesPorProducto(
        movimientos,
        configuracion.dias_alerta_vencimiento,
        hoy
      ),
    [movimientos, configuracion.dias_alerta_vencimiento, hoy]
  );
  const lotesNegativosMapa = useMemo(
    () => calcularLotesNegativosPorProducto(movimientos),
    [movimientos]
  );

  const alertas = useMemo(() => {
    const stockBajo: Array<{ producto: Producto; stock: number }> = [];
    const lotesAlerta: Array<{
      producto: Producto;
      lote: string;
      fecha_vencimiento: string;
      cantidad: number;
      estado: 'VENCIDO' | 'POR_VENCER';
    }> = [];

    for (const p of productos) {
      if (!p.activo) continue;
      const stock = stockMapa.get(p.id) ?? 0;
      if (stock <= p.stock_minimo_milesimas) {
        stockBajo.push({ producto: p, stock });
      }
      const lotes = lotesMapa.get(p.id) ?? [];
      for (const l of lotes) {
        if (
          l.fecha_vencimiento &&
          (l.estado_vencimiento === 'VENCIDO' || l.estado_vencimiento === 'POR_VENCER')
        ) {
          lotesAlerta.push({
            producto: p,
            lote: l.lote,
            fecha_vencimiento: l.fecha_vencimiento,
            cantidad: l.cantidad_milesimas,
            estado: l.estado_vencimiento,
          });
        }
      }
    }
    return {
      stockBajo,
      lotesAlerta,
      total: stockBajo.length + lotesAlerta.length,
    };
  }, [productos, stockMapa, lotesMapa]);

  const productosFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return productos.filter((p) => {
      if (!mostrarInactivos && !p.activo) return false;
      if (!q) return true;
      return (
        p.nombre.toLowerCase().includes(q) ||
        (p.atajo && p.atajo.toLowerCase().includes(q)) ||
        p.categoria.toLowerCase().includes(q)
      );
    });
  }, [productos, busqueda, mostrarInactivos]);

  // Preview conteo físico
  const productoConteo = useMemo(
    () => productos.find((p) => p.id === conteoProdId) ?? productos[0],
    [productos, conteoProdId]
  );
  const conteoPreview = useMemo(() => {
    if (!productoConteo) return null;
    const esperado = stockMapa.get(productoConteo.id) ?? 0;
    const contado = conteoTexto.trim() ? parsearTextoAMilesimas(conteoTexto) : esperado;
    const diferencia = contado - esperado;
    const { diferenciaCupCentavos } = calcularDiferenciaCostoCupCentavos(
      diferencia,
      productoConteo,
      configuracion.tasas_actuales
    );
    return { esperado, contado, diferencia, diferenciaCupCentavos };
  }, [productoConteo, conteoTexto, stockMapa, configuracion.tasas_actuales]);

  const abrirNuevoProducto = () => {
    setEditandoProd('NUEVO');
    setNombre('');
    setAtajo('');
    setCategoria('General');
    setUnidad('unidad');
    setUnidadesPorCaja('1');
    setPermiteFraccion(false);
    setMonedaPrecio('CUP');
    setPrecioTexto('');
    setMonedaCosto('CUP');
    setCostoTexto('');
    setGastosUnidadTexto('0');
    setStockMinTexto('5');
    setEntradaInicialTexto('');
    setLoteInicial(`L-${hoy.replace(/-/g, '')}`);
    setVencimientoInicial('');
    setErrorForm(null);
  };

  const abrirEditarProducto = (p: Producto) => {
    setEditandoProd(p);
    setNombre(p.nombre);
    setAtajo(p.atajo ?? '');
    setCategoria(p.categoria);
    setUnidad(p.unidad);
    setUnidadesPorCaja(String(p.unidades_por_caja));
    setPermiteFraccion(p.permite_fraccion);
    setMonedaPrecio(p.moneda_precio);
    setPrecioTexto(formatearCentavos(p.precio_venta_centavos).replace(/,/g, ''));
    setMonedaCosto(p.moneda_costo);
    setCostoTexto(formatearCentavos(p.costo_reposicion_centavos).replace(/,/g, ''));
    setGastosUnidadTexto(
      formatearCentavos(p.gastos_por_unidad_cup_centavos ?? 0).replace(/,/g, '')
    );
    setStockMinTexto(formatearCantidad(p.stock_minimo_milesimas, '').trim());
    setEntradaInicialTexto('');
    setErrorForm(null);
  };

  const enviarProducto = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editandoProd || guardando) return;
    setGuardando(true);
    setErrorForm(null);
    try {
      const precioCentavos = parsearTextoACentavos(precioTexto);
      const costoCentavos = parsearTextoACentavos(costoTexto);
      if (precioCentavos <= 0) throw new Error('El precio de venta debe ser mayor que cero.');

      const cantInicial = entradaInicialTexto.trim()
        ? parsearTextoAMilesimas(entradaInicialTexto)
        : 0;

      const gastosUnidadCentavos = gastosUnidadTexto.trim()
        ? Math.max(0, parsearTextoACentavos(gastosUnidadTexto))
        : 0;

      await guardarProducto({
        id: editandoProd === 'NUEVO' ? undefined : editandoProd.id,
        nombre,
        atajo: atajo || null,
        categoria,
        unidad,
        unidades_por_caja: parseInt(unidadesPorCaja || '1', 10) || 1,
        permite_fraccion: permiteFraccion,
        moneda_costo: monedaCosto,
        costo_reposicion_centavos: costoCentavos,
        gastos_por_unidad_cup_centavos: gastosUnidadCentavos,
        moneda_precio: monedaPrecio,
        precio_venta_centavos: precioCentavos,
        stock_minimo_milesimas: parsearTextoAMilesimas(stockMinTexto),
        entrada_inicial:
          editandoProd === 'NUEVO' && cantInicial > 0
            ? {
                cantidad_milesimas: cantInicial,
                lote: loteInicial || null,
                fecha_vencimiento: vencimientoInicial || null,
              }
            : undefined,
        usuario,
      });
      setEditandoProd(null);
      await onRefrescar();
    } catch (err) {
      setErrorForm(err instanceof Error ? err.message : 'Error al guardar producto.');
    } finally {
      setGuardando(false);
    }
  };

  const abrirMovimiento = (p: Producto) => {
    setMovProd(p);
    setMovTipo('ENTRADA');
    setMovCantidadTexto('');
    setMovLote(`L-${hoy.replace(/-/g, '')}`);
    setMovVencimiento('');
    setMovMoneda(p.moneda_costo);
    setMovImporteTexto('');
    setMovPago('EFECTIVO');
    setMovPagoMoneda(p.moneda_costo);
    setMovPagoTexto('');
    movPagoEditado.current = false;
    setMovNota('');
    setErrorForm(null);
  };

  const enviarMovimiento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movProd || guardando) return;
    setGuardando(true);
    setErrorForm(null);
    try {
      const cant = parsearTextoAMilesimas(movCantidadTexto);
      const importe = parsearTextoACentavos(movImporteTexto);
      let pagoCaja: { moneda: Moneda; via: 'EFECTIVO' | 'TRANSFERENCIA'; importe_centavos: number } | null = null;
      if (movTipo === 'ENTRADA' && importe > 0 && movPago !== 'NINGUNO') {
        const pagado = parsearTextoACentavos(movPagoTexto);
        if (pagado <= 0) throw new Error(`Escribe cuánto pagaste en ${movPagoMoneda}, o elige "No descontar de la caja general".`);
        pagoCaja = { moneda: movPagoMoneda, via: movPago as 'EFECTIVO' | 'TRANSFERENCIA', importe_centavos: pagado };
      }
      await registrarMovimientoInventario({
        productoId: movProd.id,
        tipo: movTipo,
        cantidadMilesimas: cant,
        lote: movLote || null,
        fechaVencimiento: movVencimiento || null,
        moneda: movMoneda,
        importeCentavos: importe,
        pagoCaja,
        nota: movNota,
        usuario,
      });
      setMovProd(null);
      await onRefrescar();
    } catch (err) {
      setErrorForm(err instanceof Error ? err.message : 'Error al registrar movimiento.');
    } finally {
      setGuardando(false);
    }
  };

  const enviarConteo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productoConteo || guardando) return;
    setGuardando(true);
    setErrorForm(null);
    try {
      const contado = parsearTextoAMilesimas(conteoTexto);
      await registrarConteoFisico({
        productoId: productoConteo.id,
        contadoMilesimas: contado,
        nota: conteoNota,
        usuario,
      });
      setConteoTexto('');
      setConteoNota('');
      await onRefrescar();
    } catch (err) {
      setErrorForm(err instanceof Error ? err.message : 'Error al guardar conteo.');
    } finally {
      setGuardando(false);
    }
  };

  const confirmarAnularMov = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movAAnular || guardando) return;
    setGuardando(true);
    setErrorForm(null);
    try {
      await anularMovimientoInventario({
        movimientoId: movAAnular.id,
        motivo: motivoAnulacion,
        usuario,
      });
      setMovAAnular(null);
      setMotivoAnulacion('');
      await onRefrescar();
    } catch (err) {
      setErrorForm(err instanceof Error ? err.message : 'No se pudo anular.');
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Navegación interna de Stock */}
      <div className="px-3 pt-3 pb-2 space-y-2 shrink-0 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
            {(
              [
                ['PRODUCTOS', 'Productos'],
                ['KARDEX', 'Movimientos'],
                ['CONTEO', 'Conteo'],
                ['ALERTAS', `Alertas (${alertas.total})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSubTab(id);
                  setErrorForm(null);
                }}
                className={`min-h-[38px] px-3 rounded-lg text-xs font-bold whitespace-nowrap ${
                  subTab === id
                    ? 'bg-slate-900 text-white dark:bg-emerald-600'
                    : id === 'ALERTAS' && alertas.total > 0
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {subTab === 'PRODUCTOS' && !esAdmin && (
            <button
              type="button"
              onClick={abrirNuevoProducto}
              className="min-h-[42px] inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 text-xs font-bold text-white shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>Nuevo</span>
            </button>
          )}
        </div>

        {subTab === 'PRODUCTOS' && (
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                placeholder="Buscar producto..."
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 text-sm text-slate-900 dark:text-white"
              />
            </div>
            <button
              type="button"
              onClick={() => setMostrarInactivos((v) => !v)}
              className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold whitespace-nowrap ${
                mostrarInactivos
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-emerald-600 dark:bg-emerald-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {mostrarInactivos ? 'Solo activos' : 'Ver inactivos'}
            </button>
          </div>
        )}
      </div>

      {/* Contenido por sub-pestaña */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-2.5 pb-6">
        {subTab === 'PRODUCTOS' && productosFiltrados.length === 0 && (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-sm text-slate-500 dark:text-slate-400">
            {productos.length === 0
              ? 'No hay productos registrados todavía.'
              : 'No hay productos que coincidan con la búsqueda.'}
          </div>
        )}
        {subTab === 'PRODUCTOS' &&
          productosFiltrados.map((p) => {
            const stock = stockMapa.get(p.id) ?? 0;
            const lotes = lotesMapa.get(p.id) ?? [];
            const lotesNegativos = lotesNegativosMapa.get(p.id) ?? [];
            const precioCup = convertirACupCentavos(
              p.precio_venta_centavos,
              p.moneda_precio,
              configuracion.tasas_actuales
            );
            const costoCup = convertirACupCentavos(
              p.costo_reposicion_centavos,
              p.moneda_costo,
              configuracion.tasas_actuales
            );
            const stockBajo = stock <= p.stock_minimo_milesimas;

            return (
              <div
                key={p.id}
                className={`rounded-2xl border bg-white dark:bg-slate-900 p-3.5 ${
                  !p.activo
                    ? 'border-slate-200 dark:border-slate-800 opacity-60'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-bold text-slate-900 dark:text-white truncate">
                      {p.nombre}
                      {!p.activo && (
                        <span className="ml-2 text-xs font-normal text-slate-500">(Inactivo)</span>
                      )}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      {p.categoria} · {p.unidad}
                      {p.unidades_por_caja > 1 ? ` (${p.unidades_por_caja} u/caja)` : ''} · Venta:{' '}
                      {formatearMoneda(p.precio_venta_centavos, p.moneda_precio)} · Repos.:{' '}
                      {formatearMoneda(p.costo_reposicion_centavos, p.moneda_costo)}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p
                      className={`text-sm font-extrabold tabular-nums inline-flex items-center gap-1 ${
                        stockBajo
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {stockBajo && <AlertTriangle className="h-3.5 w-3.5" />}
                      {formatearCantidad(stock, p.unidad)}
                    </p>
                    <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      Margen: {formatearMoneda(precioCup - costoCup, 'CUP')}
                    </p>
                  </div>
                </div>

                {(lotes.length > 0 || lotesNegativos.length > 0) && (
                  <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                    {lotes.map((l) => (
                      <div
                        key={`${l.lote}-${l.fecha_vencimiento ?? 'sin'}`}
                        className="flex items-center justify-between text-xs tabular-nums"
                      >
                        <span className="text-slate-600 dark:text-slate-300">
                          Lote {l.lote}
                          {l.fecha_vencimiento ? ` · Vence ${l.fecha_vencimiento}` : ' · Sin vencimiento'}
                        </span>
                        <span
                          className={`font-bold ${
                            l.estado_vencimiento === 'VENCIDO'
                              ? 'text-red-600 dark:text-red-400'
                              : l.estado_vencimiento === 'POR_VENCER'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {formatearCantidad(l.cantidad_milesimas, p.unidad)}
                        </span>
                      </div>
                    ))}
                    {lotesNegativos.map((l) => (
                      <div
                        key={`neg-${l.lote}`}
                        className="flex items-center justify-between text-xs tabular-nums"
                      >
                        <span className="text-red-600 dark:text-red-400">
                          Lote {l.lote} · Saldo negativo
                        </span>
                        <span className="font-bold text-red-600 dark:text-red-400">
                          {formatearCantidad(l.cantidad_milesimas, p.unidad)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => abrirMovimiento(p)}
                    className="flex-1 min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-xs font-bold text-emerald-800 dark:text-emerald-300"
                  >
                    <PackagePlus className="h-4 w-4" />
                    <span>Entrada / Merma / Consumo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => abrirEditarProducto(p)}
                    className="min-h-[42px] px-3 inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    <Edit3 className="h-4 w-4" />
                    <span>Editar</span>
                  </button>
                  {!esAdmin && (
                  <button
                    type="button"
                    onClick={() =>
                      void alternarEstadoProducto({
                        productoId: p.id,
                        activo: !p.activo,
                        usuario,
                      }).then(onRefrescar)
                    }
                    className="min-h-[42px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300"
                  >
                    {p.activo ? 'Desact.' : 'Activar'}
                  </button>
                  )}
                </div>
              </div>
            );
          })}

        {subTab === 'KARDEX' &&
          movimientos.map((m) => {
            const anulado = m.estado === 'ANULADO';
            const esManual = !m.venta_id && !m.conteo_id;
            return (
              <div
                key={m.id}
                className={`rounded-2xl border bg-white dark:bg-slate-900 p-3.5 ${
                  anulado
                    ? 'border-red-200 dark:border-red-900/60 opacity-75'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                      <span>{m.producto_nombre_snapshot}</span>
                      <span className="text-xs font-semibold text-slate-500">· {m.tipo}</span>
                      {anulado && (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-red-600">
                          <Ban className="h-3.5 w-3.5" /> ANULADO
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      {m.fecha} {m.hora} · {m.usuario_nombre}
                      {m.lote ? ` · Lote ${m.lote}` : ''}
                      {m.fecha_vencimiento ? ` (Vence ${m.fecha_vencimiento})` : ''}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{m.nota}</p>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <p
                      className={`text-sm font-extrabold ${
                        m.signo > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {m.signo > 0 ? '+' : '-'}
                      {formatearCantidad(m.cantidad_milesimas, '')}
                    </p>
                    <p className="text-xs text-slate-500">
                      {formatearMoneda(m.importe_centavos, m.moneda)}
                    </p>
                  </div>
                </div>
                {m.anulacion ? (
                  <p className="mt-2 text-xs text-red-700 dark:text-red-400">
                    Anulado por {m.anulacion.usuario_nombre}: {m.anulacion.motivo}
                  </p>
                ) : (
                  esManual && !esAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setMovAAnular(m);
                        setMotivoAnulacion('');
                        setErrorForm(null);
                      }}
                      className="mt-2 min-h-[38px] px-3 rounded-xl border border-red-200 dark:border-red-900 text-xs font-bold text-red-700 dark:text-red-300"
                    >
                      Anular movimiento
                    </button>
                  )
                )}
              </div>
            );
          })}

        {subTab === 'CONTEO' && (
          <div className="space-y-3">
            <form
              onSubmit={enviarConteo}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
            >
              <div className="flex items-center gap-2">
                <ClipboardCheck className="h-5 w-5 text-emerald-600" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Conteo físico de inventario
                </h3>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Producto
                </label>
                <select
                  value={productoConteo?.id ?? ''}
                  onChange={(e) => {
                    setConteoProdId(e.target.value);
                    setConteoTexto('');
                  }}
                  disabled={productos.length === 0}
                  className="w-full min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-semibold text-slate-900 dark:text-white disabled:opacity-50"
                >
                  {productos.length === 0 ? (
                    <option value="">Sin productos disponibles</option>
                  ) : (
                    productos.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nombre} ({p.unidad})
                      </option>
                    ))
                  )}
                </select>
              </div>

              {productoConteo && conteoPreview && (
                <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 dark:bg-slate-950 p-3 text-center tabular-nums">
                  <div>
                    <p className="text-[11px] text-slate-500">Esperado</p>
                    <p className="text-sm font-bold text-slate-900 dark:text-white">
                      {formatearCantidad(conteoPreview.esperado, productoConteo.unidad)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Diferencia</p>
                    <p
                      className={`text-sm font-bold ${
                        conteoPreview.diferencia === 0
                          ? 'text-slate-700 dark:text-slate-300'
                          : conteoPreview.diferencia > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {conteoPreview.diferencia > 0 ? '+' : ''}
                      {formatearCantidad(conteoPreview.diferencia, productoConteo.unidad)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Diferencia en CUP</p>
                    <p
                      className={`text-sm font-extrabold ${
                        conteoPreview.diferenciaCupCentavos === 0
                          ? 'text-slate-700 dark:text-slate-300'
                          : conteoPreview.diferenciaCupCentavos > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {formatearMoneda(conteoPreview.diferenciaCupCentavos, 'CUP')}
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Cantidad contada ({productoConteo?.unidad ?? ''}) *
                  </label>
                  <input
                    type="text"
                    required
                    inputMode="decimal"
                    value={conteoTexto}
                    onChange={(e) => setConteoTexto(e.target.value)}
                    placeholder="Ej. 45.5"
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Nota
                  </label>
                  <input
                    type="text"
                    value={conteoNota}
                    onChange={(e) => setConteoNota(e.target.value)}
                    placeholder="Conteo semanal"
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {errorForm && (
                <p className="text-xs font-semibold text-red-600 dark:text-red-400">
                  {errorForm}
                </p>
              )}

              <button
                type="submit"
                disabled={guardando || !productoConteo}
                className="w-full min-h-[50px] rounded-xl bg-emerald-600 text-sm font-extrabold text-white disabled:opacity-50"
              >
                {guardando ? 'Ajustando...' : 'Registrar conteo y ajustar stock'}
              </button>
            </form>

            {conteos.length > 0 && (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  Historial de conteos físicos
                </h4>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {conteos.map((c) => (
                    <div key={c.id} className="py-2 flex items-center justify-between text-xs tabular-nums">
                      <div>
                        <p className="font-bold text-slate-900 dark:text-white">
                          {c.producto_nombre_snapshot}
                        </p>
                        <p className="text-slate-500">
                          {c.fecha} {c.hora} · Esp. {formatearCantidad(c.esperado_milesimas, c.unidad_snapshot)} → Cont.{' '}
                          {formatearCantidad(c.contado_milesimas, c.unidad_snapshot)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p
                          className={`font-extrabold ${
                            c.diferencia_cup_centavos < 0
                              ? 'text-red-600 dark:text-red-400'
                              : c.diferencia_cup_centavos > 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-slate-600'
                          }`}
                        >
                          {formatearMoneda(c.diferencia_cup_centavos, 'CUP')}
                        </p>
                        <p className="text-slate-400">{c.usuario_nombre}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {subTab === 'ALERTAS' && (
          <div className="space-y-3">
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
              <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
                <AlertTriangle className="h-5 w-5" />
                <h3 className="text-sm font-bold">
                  Stock bajo ({alertas.stockBajo.length})
                </h3>
              </div>
              {alertas.stockBajo.length === 0 ? (
                <p className="text-xs text-slate-500">Todos los productos tienen stock suficiente.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {alertas.stockBajo.map(({ producto, stock }) => (
                    <div
                      key={producto.id}
                      className="py-2 flex items-center justify-between text-xs tabular-nums"
                    >
                      <div>
                        <p className="font-bold text-slate-900 dark:text-white">{producto.nombre}</p>
                        <p className="text-slate-500">
                          Mínimo: {formatearCantidad(producto.stock_minimo_milesimas, producto.unidad)}
                        </p>
                      </div>
                      <span className="font-extrabold text-amber-700 dark:text-amber-400">
                        Actual: {formatearCantidad(stock, producto.unidad)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
              <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
                <CalendarClock className="h-5 w-5" />
                <h3 className="text-sm font-bold">
                  Vencimientos por lote ({alertas.lotesAlerta.length})
                </h3>
              </div>
              {alertas.lotesAlerta.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Sin lotes vencidos ni por vencer en los próximos {configuracion.dias_alerta_vencimiento} días.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {alertas.lotesAlerta.map((item) => (
                    <div
                      key={`${item.producto.id}-${item.lote}-${item.fecha_vencimiento}`}
                      className="py-2 flex items-center justify-between text-xs tabular-nums"
                    >
                      <div>
                        <p className="font-bold text-slate-900 dark:text-white">
                          {item.producto.nombre} · Lote {item.lote}
                        </p>
                        <p className="text-slate-500">
                          Cantidad: {formatearCantidad(item.cantidad, item.producto.unidad)}
                        </p>
                      </div>
                      <span
                        className={`font-extrabold ${
                          item.estado === 'VENCIDO'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {item.estado === 'VENCIDO' ? 'VENCIDO ' : 'Vence '}
                        {item.fecha_vencimiento}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Modal Producto */}
      {editandoProd && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs">
          <form
            onSubmit={enviarProducto}
            className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 max-h-[90dvh] overflow-y-auto space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                {editandoProd === 'NUEVO' ? 'Nuevo producto' : 'Editar producto'}
              </h3>
              <button
                type="button"
                onClick={() => setEditandoProd(null)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {esAdmin && (
              <p className="rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Como Admin puedes cambiar precio, costo y gastos por unidad. El resto lo cambia el Dueño.
              </p>
            )}

            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Nombre *
                </label>
                <input
                  type="text"
                  required
                  value={nombre}
                  disabled={esAdmin}
                  onChange={(e) => setNombre(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Atajo
                </label>
                <input
                  type="text"
                  maxLength={6}
                  value={atajo}
                  disabled={esAdmin}
                  onChange={(e) => setAtajo(e.target.value)}
                  placeholder="ARZ"
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm uppercase text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Categoría
                </label>
                <input
                  type="text"
                  value={categoria}
                  disabled={esAdmin}
                  onChange={(e) => setCategoria(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Unidad
                </label>
                <select
                  value={unidad}
                  disabled={esAdmin}
                  onChange={(e) => {
                    const u = e.target.value as UnidadMedida;
                    setUnidad(u);
                    setPermiteFraccion(u === 'libra' || u === 'kg' || u === 'litro');
                  }}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-sm text-slate-900 dark:text-white"
                >
                  {UNIDADES_MEDIDA.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Unid./caja
                </label>
                <input
                  type="number"
                  min={1}
                  value={unidadesPorCaja}
                  disabled={esAdmin}
                  onChange={(e) => setUnidadesPorCaja(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <label className="flex items-center gap-2.5 min-h-[38px] text-sm text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={permiteFraccion}
                disabled={esAdmin}
                onChange={(e) => setPermiteFraccion(e.target.checked)}
                className="h-5 w-5 rounded accent-emerald-600"
              />
              <span>Permite fracciones (ej. ½ {unidad})</span>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Precio venta *
                </label>
                <div className="flex gap-1">
                  <select
                    value={monedaPrecio}
                    onChange={(e) => setMonedaPrecio(e.target.value as Moneda)}
                    className="min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-bold text-slate-900 dark:text-white"
                  >
                    {MONEDAS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    inputMode="decimal"
                    value={precioTexto}
                    onChange={(e) => setPrecioTexto(e.target.value)}
                    placeholder="240.00"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Costo reposición
                </label>
                <div className="flex gap-1">
                  <select
                    value={monedaCosto}
                    onChange={(e) => setMonedaCosto(e.target.value as Moneda)}
                    className="min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-bold text-slate-900 dark:text-white"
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
                    value={costoTexto}
                    onChange={(e) => setCostoTexto(e.target.value)}
                    placeholder="185.00"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Gastos por unidad (CUP)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={gastosUnidadTexto}
                  onChange={(e) => setGastosUnidadTexto(e.target.value)}
                  placeholder="0.00"
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Stock mínimo ({unidad})
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={stockMinTexto}
                  disabled={esAdmin}
                  onChange={(e) => setStockMinTexto(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                />
              </div>
            </div>

            {editandoProd === 'NUEVO' && (
              <div className="rounded-xl bg-slate-50 dark:bg-slate-950 p-3 space-y-2 border border-slate-200 dark:border-slate-800">
                <p className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Entrada inicial opcional (se registra como movimiento de entrada)
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={entradaInicialTexto}
                    onChange={(e) => setEntradaInicialTexto(e.target.value)}
                    placeholder={`Cant. (${unidad})`}
                    className="min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs font-bold tabular-nums text-slate-900 dark:text-white"
                  />
                  <input
                    type="text"
                    value={loteInicial}
                    onChange={(e) => setLoteInicial(e.target.value)}
                    placeholder="Lote"
                    className="min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="date"
                    value={vencimientoInicial}
                    onChange={(e) => setVencimientoInicial(e.target.value)}
                    className="min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            )}

            {errorForm && (
              <p className="text-xs font-semibold text-red-600 dark:text-red-400">{errorForm}</p>
            )}

            <button
              type="submit"
              disabled={guardando}
              className="w-full min-h-[52px] rounded-2xl bg-emerald-600 text-sm font-extrabold text-white"
            >
              {guardando ? 'Guardando...' : 'Guardar producto'}
            </button>
          </form>
        </div>
      )}

      {/* Modal Movimiento Entrada / Merma / Consumo propio */}
      {movProd && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 backdrop-blur-xs">
          <form
            onSubmit={enviarMovimiento}
            className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                Movimiento: {movProd.nombre}
              </h3>
              <button
                type="button"
                onClick={() => setMovProd(null)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  ['ENTRADA', 'Entrada'],
                  ['MERMA', 'Merma'],
                  ['CONSUMO_PROPIO', 'Consumo propio'],
                ] as const
              ).map(([tipo, label]) => (
                <button
                  key={tipo}
                  type="button"
                  onClick={() => setMovTipo(tipo)}
                  className={`min-h-[44px] rounded-xl text-xs font-bold ${
                    movTipo === tipo
                      ? 'bg-slate-900 text-white dark:bg-emerald-600'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Cantidad ({movProd.unidad}) *
                </label>
                <input
                  type="text"
                  required
                  inputMode="decimal"
                  value={movCantidadTexto}
                  onChange={(e) => setMovCantidadTexto(e.target.value)}
                  placeholder="10"
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Importe total
                </label>
                <div className="flex gap-1">
                  <select
                    value={movMoneda}
                    onChange={(e) => setMovMoneda(e.target.value as Moneda)}
                    className="min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-bold text-slate-900 dark:text-white"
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
                    value={movImporteTexto}
                    onChange={(e) => setMovImporteTexto(e.target.value)}
                    placeholder="0.00"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            </div>

            {movTipo === 'ENTRADA' && parsearTextoACentavos(movImporteTexto) > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-2.5 space-y-1.5">
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">¿Cómo pagaste esta compra?</label>
                <div className="grid grid-cols-3 gap-1.5">
                  <select
                    aria-label="Vía de pago"
                    value={movPago}
                    onChange={(e) => setMovPago(e.target.value)}
                    className="col-span-2 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-bold text-slate-900 dark:text-white"
                  >
                    <option value="EFECTIVO">En efectivo</option>
                    <option value="TRANSFERENCIA">Por transferencia</option>
                    <option value="NINGUNO">No descontar de la caja general</option>
                  </select>
                  {movPago !== 'NINGUNO' && (
                    <select
                      aria-label="Moneda del pago"
                      value={movPagoMoneda}
                      onChange={(e) => {
                        movPagoEditado.current = false;
                        setMovPagoMoneda(e.target.value as Moneda);
                      }}
                      className="min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-bold text-slate-900 dark:text-white"
                    >
                      {MONEDAS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                {movPago !== 'NINGUNO' && (
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Importe pagado"
                    value={movPagoTexto}
                    onChange={(e) => {
                      movPagoEditado.current = true;
                      setMovPagoTexto(e.target.value);
                    }}
                    placeholder={`Cuánto pagaste en ${movPagoMoneda}`}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                  />
                )}
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {movPago === 'NINGUNO'
                    ? 'Solo queda registrada la entrada: el dinero no baja de la caja general.'
                    : 'Este dinero sale de la caja general (el Dueño la ve en Caja → General).'}
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Código de lote
                </label>
                <input
                  type="text"
                  value={movLote}
                  onChange={(e) => setMovLote(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Fecha vencimiento
                </label>
                <input
                  type="date"
                  value={movVencimiento}
                  onChange={(e) => setMovVencimiento(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-sm text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                Nota / Detalle
              </label>
              <input
                type="text"
                value={movNota}
                onChange={(e) => setMovNota(e.target.value)}
                placeholder="Compra proveedor / producto dañado / consumo casa"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>

            {errorForm && (
              <p className="text-xs font-semibold text-red-600 dark:text-red-400">{errorForm}</p>
            )}

            <button
              type="submit"
              disabled={guardando}
              className="w-full min-h-[52px] rounded-2xl bg-emerald-600 text-sm font-extrabold text-white"
            >
              {guardando ? 'Registrando...' : 'Guardar movimiento'}
            </button>
          </form>
        </div>
      )}

      {/* Modal Anular Movimiento */}
      {movAAnular && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <form
            onSubmit={confirmarAnularMov}
            className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
          >
            <h3 className="text-lg font-bold text-red-600 dark:text-red-400">
              Anular movimiento de {movAAnular.producto_nombre_snapshot}
            </h3>
            <input
              type="text"
              required
              value={motivoAnulacion}
              onChange={(e) => setMotivoAnulacion(e.target.value)}
              placeholder="Motivo de anulación *"
              className="w-full min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white"
            />
            {errorForm && (
              <p className="text-xs font-semibold text-red-600 dark:text-red-400">{errorForm}</p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMovAAnular(null)}
                className="flex-1 min-h-[48px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={procesandoOrSaving(guardando)}
                className="flex-1 min-h-[48px] rounded-xl bg-red-600 text-sm font-bold text-white"
              >
                Anular
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

function procesandoOrSaving(v: boolean) {
  return v;
}
