import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  ChevronUp,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import { registrarVentaRapida, type PagoEntrada } from '../db/indexedDb';
import { calcularStockPorProducto } from '../lib/calculos';
import { leerTurnoActualLocal } from '../lib/sincronizacion';
import {
  calcularSubtotalCupCentavos,
  convertirACupCentavos,
  convertirDesdeCupCentavos,
  formatearCantidad,
  formatearCentavos,
  formatearMoneda,
  formatearNumeroCorto,
  parsearTextoACentavos,
  parsearTextoAMilesimas,
} from '../lib/dinero';
import {
  FORMAS_PAGO,
  MONEDAS,
  type Configuracion,
  type FormaPago,
  type LineaCarrito,
  type Moneda,
  type MovimientoInventario,
  type Producto,
  type TurnoActualLocal,
  type UsuarioSesion,
  type Venta,
} from '../types/modelo';

interface VentaRapidaViewProps {
  configuracion: Configuracion;
  productos: Producto[];
  movimientosInventario: MovimientoInventario[];
  usuario: UsuarioSesion;
  turnoActual?: TurnoActualLocal | null;
  cierrePendiente?: boolean;
  onIrACaja?: () => void;
  onVentaRegistrada: (venta: Venta) => Promise<void>;
}

interface PagoMixtoDraft {
  id: string;
  forma_pago: FormaPago;
  moneda: Moneda;
  montoTexto: string;
}

const BILLETES_RAPIDOS: Record<Moneda, number[]> = {
  CUP: [10000, 20000, 50000, 100000, 200000],
  USD: [500, 1000, 2000, 5000, 10000],
  EUR: [500, 1000, 2000, 5000, 10000],
  MLC: [500, 1000, 2000, 5000, 10000],
};

export const VentaRapidaView: React.FC<VentaRapidaViewProps> = ({
  configuracion,
  productos,
  movimientosInventario,
  usuario,
  turnoActual,
  cierrePendiente = false,
  onIrACaja,
  onVentaRegistrada,
}) => {
  const cajaCerrando = Boolean(cierrePendiente || turnoActual?.estado === 'CERRANDO');
  const sinTurnoAbierto = !turnoActual;
  const bloqueadoPorCaja = cajaCerrando || sinTurnoAbierto;
  const cobroEnCursoRef = useRef(false);
  const [busqueda, setBusqueda] = useState('');
  const [categoriaActiva, setCategoriaActiva] = useState<string>('Todas');
  const [formaPago, setFormaPago] = useState<FormaPago>('EFECTIVO');
  const [monedaPago, setMonedaPago] = useState<Moneda>(configuracion.moneda_principal);
  const [carrito, setCarrito] = useState<Record<string, number>>({});
  const [mostrarDetalle, setMostrarDetalle] = useState(false);

  // Panel de Vuelto / Pago mixto
  const [mostrarPagoAvanzado, setMostrarPagoAvanzado] = useState(false);
  const [modoMixto, setModoMixto] = useState(false);
  const [efectivoTexto, setEfectivoTexto] = useState('');
  const [monedaVuelto, setMonedaVuelto] = useState<Moneda>('CUP');
  const [pagosMixtos, setPagosMixtos] = useState<PagoMixtoDraft[]>([
    { id: 'p1', forma_pago: 'EFECTIVO', moneda: 'USD', montoTexto: '' },
    { id: 'p2', forma_pago: 'TRANSFERENCIA', moneda: 'CUP', montoTexto: '' },
  ]);

  const [cobrando, setCobrando] = useState(false);
  const [errorCobro, setErrorCobro] = useState<string | null>(null);
  const [ultimaVentaToast, setUltimaVentaToast] = useState<Venta | null>(null);

  const stockMapa = useMemo(
    () => calcularStockPorProducto(movimientosInventario),
    [movimientosInventario]
  );

  const productosActivos = useMemo(() => productos.filter((p) => p.activo), [productos]);

  const categorias = useMemo(() => {
    const set = new Set<string>();
    for (const p of productosActivos) {
      if (p.categoria) set.add(p.categoria);
    }
    return ['Todas', ...Array.from(set).sort((a, b) => a.localeCompare(b, 'es'))];
  }, [productosActivos]);

  const productosFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return productosActivos.filter((p) => {
      if (categoriaActiva !== 'Todas' && p.categoria !== categoriaActiva) return false;
      if (!q) return true;
      return (
        p.nombre.toLowerCase().includes(q) ||
        (p.atajo && p.atajo.toLowerCase().includes(q)) ||
        p.categoria.toLowerCase().includes(q)
      );
    });
  }, [productosActivos, categoriaActiva, busqueda]);

  const lineasCarrito: LineaCarrito[] = useMemo(() => {
    const lista: LineaCarrito[] = [];
    for (const [id, cantidad_milesimas] of Object.entries(carrito)) {
      if (cantidad_milesimas <= 0) continue;
      const producto = productosActivos.find((p) => p.id === id);
      if (producto) lista.push({ producto, cantidad_milesimas });
    }
    return lista;
  }, [carrito, productosActivos]);

  const totalCupCentavos = useMemo(() => {
    return lineasCarrito.reduce(
      (acc, linea) =>
        acc +
        calcularSubtotalCupCentavos(
          linea.cantidad_milesimas,
          linea.producto.precio_venta_centavos,
          linea.producto.moneda_precio,
          configuracion.tasas_actuales
        ),
      0
    );
  }, [lineasCarrito, configuracion.tasas_actuales]);

  const totalEnMonedaPago = useMemo(
    () =>
      convertirDesdeCupCentavos(
        totalCupCentavos,
        monedaPago,
        configuracion.tasas_actuales
      ),
    [totalCupCentavos, monedaPago, configuracion.tasas_actuales]
  );

  // Cálculo de pago simple o mixto
  const calculoPago = useMemo(() => {
    if (!modoMixto) {
      const recibido = efectivoTexto.trim()
        ? parsearTextoACentavos(efectivoTexto)
        : totalEnMonedaPago;
      const recibidoCup = efectivoTexto.trim()
        ? convertirACupCentavos(recibido, monedaPago, configuracion.tasas_actuales)
        : totalCupCentavos;
      const difCup = recibidoCup - totalCupCentavos;
      const vueltoCentavos =
        difCup > 2
          ? convertirDesdeCupCentavos(difCup, monedaVuelto, configuracion.tasas_actuales)
          : 0;
      return {
        totalPagadoCup: recibidoCup,
        difCup,
        vueltoCentavos,
      };
    }

    let sumCup = 0;
    for (const pm of pagosMixtos) {
      const val = parsearTextoACentavos(pm.montoTexto);
      if (val > 0) {
        sumCup += convertirACupCentavos(val, pm.moneda, configuracion.tasas_actuales);
      }
    }
    const difCup = sumCup - totalCupCentavos;
    const vueltoCentavos =
      difCup > 2
        ? convertirDesdeCupCentavos(difCup, monedaVuelto, configuracion.tasas_actuales)
        : 0;
    return {
      totalPagadoCup: sumCup,
      difCup,
      vueltoCentavos,
    };
  }, [
    modoMixto,
    efectivoTexto,
    totalEnMonedaPago,
    monedaPago,
    configuracion.tasas_actuales,
    totalCupCentavos,
    monedaVuelto,
    pagosMixtos,
  ]);

  const agregarCantidad = (producto: Producto, deltaMilesimas: number) => {
    setErrorCobro(null);
    const stockActual = stockMapa.get(producto.id) ?? 0;
    setCarrito((prev) => {
      const actual = prev[producto.id] ?? 0;
      const siguiente = actual + deltaMilesimas;
      if (siguiente <= 0) {
        const copia = { ...prev };
        delete copia[producto.id];
        return copia;
      }
      if (!configuracion.permitir_venta_sin_stock && siguiente > stockActual) {
        setErrorCobro(
          `Solo quedan ${formatearCantidad(stockActual, producto.unidad)} de ${producto.nombre}`
        );
        return prev;
      }
      return { ...prev, [producto.id]: siguiente };
    });
  };

  const fijarCantidad = (producto: Producto, milesimas: number) => {
    setErrorCobro(null);
    const stockActual = stockMapa.get(producto.id) ?? 0;
    if (milesimas <= 0) {
      setCarrito((prev) => {
        const copia = { ...prev };
        delete copia[producto.id];
        return copia;
      });
      return;
    }
    if (!configuracion.permitir_venta_sin_stock && milesimas > stockActual) {
      setErrorCobro(`Stock insuficiente para ${producto.nombre}`);
      return;
    }
    setCarrito((prev) => ({ ...prev, [producto.id]: milesimas }));
  };

  const vaciarCarrito = () => {
    setCarrito({});
    setEfectivoTexto('');
    setModoMixto(false);
    setMostrarDetalle(false);
    setMostrarPagoAvanzado(false);
    setErrorCobro(null);
  };

  const manejarCobro = async () => {
    if (cobroEnCursoRef.current || cobrando || lineasCarrito.length === 0) return;
    if (bloqueadoPorCaja) {
      setErrorCobro(
        cajaCerrando
          ? 'Tu caja está cerrándose.'
          : 'Abre tu caja para vender.'
      );
      return;
    }

    let pagosInput: PagoEntrada[] = [];
    if (!modoMixto) {
      const recibido = efectivoTexto.trim()
        ? parsearTextoACentavos(efectivoTexto)
        : totalEnMonedaPago;
      pagosInput = [
        {
          forma_pago: formaPago,
          moneda: monedaPago,
          importe_recibido_centavos: recibido,
        },
      ];
    } else {
      pagosInput = pagosMixtos
        .map((pm) => ({
          forma_pago: pm.forma_pago,
          moneda: pm.moneda,
          importe_recibido_centavos: parsearTextoACentavos(pm.montoTexto),
        }))
        .filter((p) => p.importe_recibido_centavos > 0);
    }

    if (pagosInput.length === 0) {
      setErrorCobro('Ingresa el monto pagado.');
      return;
    }
    if (calculoPago.difCup < -2) {
      setErrorCobro(
        `Faltan ${formatearMoneda(Math.abs(calculoPago.difCup), 'CUP')} para completar el cobro.`
      );
      return;
    }

    cobroEnCursoRef.current = true;
    setCobrando(true);
    setErrorCobro(null);
    try {
      const turnoVigente = await leerTurnoActualLocal(usuario.id);
      if (!turnoVigente || turnoVigente.estado === 'CERRANDO') {
        setErrorCobro(
          turnoVigente?.estado === 'CERRANDO'
            ? 'Tu caja está cerrándose.'
            : 'Abre tu caja para vender.'
        );
        return;
      }

      const venta = await registrarVentaRapida({
        lineas: lineasCarrito,
        pagosInput,
        monedaVuelto: modoMixto ? monedaVuelto : efectivoTexto.trim() ? monedaVuelto : monedaPago,
        usuario,
      });
      setCarrito({});
      setEfectivoTexto('');
      setModoMixto(false);
      setMostrarDetalle(false);
      setMostrarPagoAvanzado(false);
      setPagosMixtos([
        { id: 'p1', forma_pago: 'EFECTIVO', moneda: 'USD', montoTexto: '' },
        { id: 'p2', forma_pago: 'TRANSFERENCIA', moneda: 'CUP', montoTexto: '' },
      ]);
      setUltimaVentaToast(venta);
      await onVentaRegistrada(venta);
      setTimeout(() => {
        setUltimaVentaToast((actual) => (actual?.id === venta.id ? null : actual));
      }, 4500);
    } catch (err) {
      setErrorCobro(err instanceof Error ? err.message : 'No se pudo registrar la venta.');
    } finally {
      cobroEnCursoRef.current = false;
      setCobrando(false);
    }
  };

  const obtenerPrecioEnMonedaPago = (p: Producto) => {
    const cup = calcularSubtotalCupCentavos(
      1000,
      p.precio_venta_centavos,
      p.moneda_precio,
      configuracion.tasas_actuales
    );
    return convertirDesdeCupCentavos(cup, monedaPago, configuracion.tasas_actuales);
  };

  const completarRestanteEnMixto = (idLinea: string) => {
    const linea = pagosMixtos.find((p) => p.id === idLinea);
    if (!linea) return;
    let sumOtrosCup = 0;
    for (const pm of pagosMixtos) {
      if (pm.id === idLinea) continue;
      const val = parsearTextoACentavos(pm.montoTexto);
      if (val > 0) {
        sumOtrosCup += convertirACupCentavos(val, pm.moneda, configuracion.tasas_actuales);
      }
    }
    const faltaCup = Math.max(0, totalCupCentavos - sumOtrosCup);
    const enMoneda = convertirDesdeCupCentavos(
      faltaCup,
      linea.moneda,
      configuracion.tasas_actuales
    );
    setPagosMixtos((prev) =>
      prev.map((pm) =>
        pm.id === idLinea
          ? { ...pm, montoTexto: formatearNumeroCorto(enMoneda, pm.moneda).replace(/,/g, '') }
          : pm
      )
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {ultimaVentaToast && (
        <div
          role="status"
          className="mx-3 mt-2 flex items-center justify-between gap-3 rounded-2xl bg-emerald-600 px-4 py-3 text-white shadow-md shrink-0"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <div className="min-w-0 text-sm">
              <span className="font-bold">Venta #{ultimaVentaToast.folio}</span>
              <span className="mx-1.5 opacity-75">·</span>
              <span className="font-bold tabular-nums">
                {formatearMoneda(ultimaVentaToast.total_cup_centavos, 'CUP')}
              </span>
              {ultimaVentaToast.vuelto && ultimaVentaToast.vuelto.importe_centavos > 0 && (
                <span className="ml-2 text-emerald-100 tabular-nums">
                  (Vuelto:{' '}
                  {formatearMoneda(
                    ultimaVentaToast.vuelto.importe_centavos,
                    ultimaVentaToast.vuelto.moneda
                  )}
                  )
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setUltimaVentaToast(null)}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl hover:bg-emerald-700"
            aria-label="Cerrar aviso"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {bloqueadoPorCaja && (
        <div
          role="status"
          className="mx-3 mt-2 flex items-center justify-between gap-2.5 rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/70 px-3.5 py-2.5 text-amber-950 dark:text-amber-100 shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0 text-xs sm:text-sm font-bold">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <span className="truncate">
              {cajaCerrando ? 'Tu caja está cerrándose' : 'Abre tu caja antes de vender'}
            </span>
          </div>
          {onIrACaja && (
            <button
              type="button"
              onClick={onIrACaja}
              className="min-h-[34px] px-3 rounded-xl bg-amber-800 dark:bg-amber-600 text-xs font-extrabold text-white shrink-0 whitespace-nowrap"
            >
              {sinTurnoAbierto ? 'Abrir caja' : 'Ver caja'}
            </button>
          )}
        </div>
      )}

      {/* Búsqueda rápida y categorías */}
      <div className="px-3 pt-2.5 pb-2 space-y-2 shrink-0">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Buscar producto o atajo (ej. ARZ, pollo)..."
            className="w-full min-h-[48px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-11 pr-11 text-base text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
          />
          {busqueda && (
            <button
              type="button"
              onClick={() => setBusqueda('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Limpiar búsqueda"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {categorias.map((cat) => {
            const activa = categoriaActiva === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoriaActiva(cat)}
                className={`min-h-[40px] px-3.5 rounded-xl text-sm font-semibold transition whitespace-nowrap shrink-0 ${
                  activa
                    ? 'bg-slate-900 text-white dark:bg-emerald-600'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>

      {/* Cuadrícula táctil de productos */}
      <div className="flex-1 overflow-y-auto px-3 pb-3">
        {productosFiltrados.length === 0 ? (
          <div className="mt-10 rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
            <ShoppingBag className="mx-auto h-10 w-10 text-slate-300 dark:text-slate-700" />
            <p className="mt-3 text-base font-semibold text-slate-800 dark:text-slate-200">
              No hay productos que coincidan
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {productosFiltrados.map((producto) => {
              const cantidadEnCarrito = carrito[producto.id] ?? 0;
              const stockActual = stockMapa.get(producto.id) ?? 0;
              const precioMoneda = obtenerPrecioEnMonedaPago(producto);
              const sinStock = stockActual <= 0;
              const stockBajo =
                !sinStock && stockActual <= producto.stock_minimo_milesimas;

              return (
                <div
                  key={producto.id}
                  className={`relative flex flex-col justify-between rounded-2xl border bg-white dark:bg-slate-900 transition ${
                    cantidadEnCarrito > 0
                      ? 'border-emerald-600 ring-1 ring-emerald-600/30 dark:border-emerald-500'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => agregarCantidad(producto, 1000)}
                    className="flex flex-1 flex-col justify-between p-3 text-left transition active:scale-[0.97] min-h-[96px]"
                  >
                    <div className="flex items-start justify-between gap-2 w-full">
                      <span className="text-[15px] font-bold leading-snug text-slate-900 dark:text-white line-clamp-2">
                        {producto.nombre}
                      </span>
                      {cantidadEnCarrito > 0 && (
                        <span className="shrink-0 rounded-lg bg-emerald-600 px-2 py-0.5 text-xs font-bold text-white tabular-nums">
                          {formatearCantidad(cantidadEnCarrito, producto.unidad)}
                        </span>
                      )}
                    </div>

                    <div className="mt-2.5 w-full">
                      <div className="text-lg font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums leading-tight">
                        {formatearMoneda(precioMoneda, monedaPago)}
                        <span className="ml-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                          /{producto.unidad}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        <span
                          className={
                            sinStock
                              ? 'font-semibold text-red-600 dark:text-red-400'
                              : stockBajo
                                ? 'font-semibold text-amber-700 dark:text-amber-400'
                                : ''
                          }
                        >
                          {sinStock
                            ? 'Sin stock'
                            : formatearCantidad(stockActual, producto.unidad)}
                        </span>
                        {producto.atajo && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{producto.atajo}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>

                  {(producto.permite_fraccion || cantidadEnCarrito > 0) && (
                    <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 px-2 py-1.5 gap-1">
                      {cantidadEnCarrito > 0 ? (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              agregarCantidad(
                                producto,
                                producto.permite_fraccion ? -500 : -1000
                              )
                            }
                            className="min-h-[38px] min-w-[40px] flex items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 active:scale-95"
                            aria-label={`Restar ${producto.nombre}`}
                          >
                            <Minus className="h-4 w-4" />
                          </button>
                          <span className="text-xs font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                            {formatearCantidad(cantidadEnCarrito, producto.unidad)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              agregarCantidad(
                                producto,
                                producto.permite_fraccion ? 500 : 1000
                              )
                            }
                            className="min-h-[38px] min-w-[40px] flex items-center justify-center rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400 active:scale-95"
                            aria-label={`Sumar ${producto.nombre}`}
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => agregarCantidad(producto, 500)}
                          className="w-full min-h-[36px] rounded-xl bg-slate-50 dark:bg-slate-800/70 text-xs font-semibold text-slate-700 dark:text-slate-300 active:scale-95"
                        >
                          + ½ {producto.unidad}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Zona inferior de pulgar: Forma de pago + Monedas + Cobro < 10 s */}
      <div className="shrink-0 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 pt-2 pb-2.5 shadow-[0_-4px_16px_rgba(15,23,42,0.06)]">
        {/* Fila rápida: Efectivo/Transferencia + 4 Monedas */}
        <div className="flex items-center gap-1.5">
          <div className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 dark:bg-slate-800 p-1 shrink-0">
            {FORMAS_PAGO.map((fp) => {
              const activa = !modoMixto && formaPago === fp;
              return (
                <button
                  key={fp}
                  type="button"
                  onClick={() => {
                    setModoMixto(false);
                    setFormaPago(fp);
                  }}
                  className={`min-h-[42px] px-2.5 rounded-xl text-xs font-extrabold transition ${
                    activa
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {fp === 'EFECTIVO' ? 'Efectivo' : 'Transf.'}
                </button>
              );
            })}
          </div>

          <div className="flex-1 grid grid-cols-4 gap-1 rounded-2xl bg-slate-100 dark:bg-slate-800 p-1">
            {MONEDAS.map((m) => {
              const activa = !modoMixto && monedaPago === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setModoMixto(false);
                    setMonedaPago(m);
                    setMonedaVuelto(m);
                    setEfectivoTexto('');
                  }}
                  className={`min-h-[42px] rounded-xl text-xs sm:text-sm font-extrabold transition ${
                    activa
                      ? 'bg-slate-900 text-white dark:bg-emerald-600 shadow-xs'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {m}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 px-1 tabular-nums">
          <span>
            {modoMixto
              ? 'Pago mixto activo'
              : monedaPago === 'CUP'
                ? `${formaPago === 'EFECTIVO' ? 'Efectivo' : 'Transferencia'} · CUP`
                : `1 ${monedaPago} = ${formatearCentavos(
                    configuracion.tasas_actuales[monedaPago],
                    false
                  )} CUP`}
          </span>
          {totalCupCentavos > 0 && (
            <span>Total base: {formatearMoneda(totalCupCentavos, 'CUP')}</span>
          )}
        </div>

        {errorCobro && (
          <p className="mt-1.5 rounded-xl bg-red-50 dark:bg-red-950/60 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300">
            {errorCobro}
          </p>
        )}

        {/* Botonera principal de cobro */}
        <div className="mt-2 flex items-stretch gap-2">
          <button
            type="button"
            disabled={lineasCarrito.length === 0}
            onClick={() => setMostrarDetalle(true)}
            className="min-h-[56px] px-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 flex flex-col items-center justify-center disabled:opacity-40 active:scale-[0.97] shrink-0"
            aria-label="Ver detalle del pedido"
          >
            <div className="flex items-center gap-1 text-xs font-bold">
              <ChevronUp className="h-4 w-4" />
              <span className="tabular-nums">{lineasCarrito.length}</span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Detalle</span>
          </button>

          <button
            type="button"
            disabled={lineasCarrito.length === 0 || bloqueadoPorCaja}
            onClick={() => setMostrarPagoAvanzado((v) => !v)}
            className={`min-h-[56px] px-3 rounded-2xl border flex flex-col items-center justify-center disabled:opacity-40 active:scale-[0.97] shrink-0 ${
              mostrarPagoAvanzado || modoMixto || efectivoTexto.trim()
                ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
            }`}
            aria-label="Vuelto y pago mixto"
          >
            {modoMixto ? (
              <ArrowLeftRight className="h-4 w-4" />
            ) : (
              <Banknote className="h-4 w-4" />
            )}
            <span className="text-[11px] font-semibold mt-0.5">Mixto/Vuelto</span>
          </button>

          <button
            type="button"
            disabled={bloqueadoPorCaja || lineasCarrito.length === 0 || cobrando}
            onClick={() => void manejarCobro()}
            className={`flex-1 min-h-[56px] rounded-2xl px-3 font-extrabold text-base sm:text-lg transition flex items-center justify-center tabular-nums ${
              bloqueadoPorCaja || lineasCarrito.length === 0 || cobrando
                ? 'bg-slate-300 dark:bg-slate-800 text-slate-600 dark:text-slate-400 cursor-not-allowed'
                : 'bg-emerald-600 text-white shadow-sm hover:bg-emerald-700 active:scale-[0.98]'
            }`}
          >
            {bloqueadoPorCaja ? (
              <span className="text-sm sm:text-base">
                {cajaCerrando ? 'Tu caja está cerrándose' : 'Abre tu caja para vender'}
              </span>
            ) : lineasCarrito.length === 0 ? (
              <span>Toca productos para vender</span>
            ) : cobrando ? (
              <span>Registrando...</span>
            ) : modoMixto ? (
              <span>Cobrar mixto · {formatearMoneda(totalCupCentavos, 'CUP')}</span>
            ) : (
              <span>Cobrar {formatearMoneda(totalEnMonedaPago, monedaPago)}</span>
            )}
          </button>

          {bloqueadoPorCaja && onIrACaja && (
            <button
              type="button"
              onClick={onIrACaja}
              className="min-h-[56px] px-3.5 rounded-2xl bg-amber-600 hover:bg-amber-700 text-white text-xs sm:text-sm font-extrabold shrink-0 whitespace-nowrap active:scale-[0.98]"
            >
              Ir a Caja
            </button>
          )}
        </div>

        {/* Panel desplegable de Vuelto y Pago Mixto */}
        {mostrarPagoAvanzado && lineasCarrito.length > 0 && (
          <div className="mt-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2.5 max-h-[42dvh] overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              <div className="flex gap-1 rounded-xl bg-slate-200/80 dark:bg-slate-800 p-1">
                <button
                  type="button"
                  onClick={() => setModoMixto(false)}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-bold ${
                    !modoMixto
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Un pago + Vuelto
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setModoMixto(true);
                    setMonedaVuelto('CUP');
                  }}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-bold ${
                    modoMixto
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Pago mixto
                </button>
              </div>

              <span
                className={`text-xs font-extrabold tabular-nums ${
                  calculoPago.difCup >= -2
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {calculoPago.difCup < -2
                  ? `Falta: ${formatearMoneda(Math.abs(calculoPago.difCup), 'CUP')}`
                  : calculoPago.vueltoCentavos > 0
                    ? `Vuelto: ${formatearMoneda(calculoPago.vueltoCentavos, monedaVuelto)}`
                    : 'Monto exacto'}
              </span>
            </div>

            {!modoMixto ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={efectivoTexto}
                    onChange={(e) => setEfectivoTexto(e.target.value)}
                    placeholder={`Recibido en ${monedaPago} (ej. ${formatearNumeroCorto(
                      totalEnMonedaPago,
                      monedaPago
                    )})`}
                    className="flex-1 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm font-bold text-slate-900 dark:text-white tabular-nums"
                  />
                  <select
                    value={monedaVuelto}
                    onChange={(e) => setMonedaVuelto(e.target.value as Moneda)}
                    className="min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs font-bold text-slate-900 dark:text-white"
                    aria-label="Moneda del vuelto"
                  >
                    {MONEDAS.map((m) => (
                      <option key={m} value={m}>
                        Vuelto {m}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  {BILLETES_RAPIDOS[monedaPago].map((billete) => (
                    <button
                      key={billete}
                      type="button"
                      onClick={() =>
                        setEfectivoTexto(
                          formatearNumeroCorto(billete, monedaPago).replace(/,/g, '')
                        )
                      }
                      className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-200 tabular-nums shrink-0"
                    >
                      {formatearNumeroCorto(billete, monedaPago)}
                    </button>
                  ))}
                  {efectivoTexto && (
                    <button
                      type="button"
                      onClick={() => setEfectivoTexto('')}
                      className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 shrink-0"
                    >
                      Exacto
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {pagosMixtos.map((pm) => (
                  <div key={pm.id} className="flex items-center gap-1.5">
                    <select
                      value={pm.forma_pago}
                      onChange={(e) =>
                        setPagosMixtos((prev) =>
                          prev.map((x) =>
                            x.id === pm.id
                              ? { ...x, forma_pago: e.target.value as FormaPago }
                              : x
                          )
                        )
                      }
                      className="min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs font-bold text-slate-900 dark:text-white"
                    >
                      <option value="EFECTIVO">Efectivo</option>
                      <option value="TRANSFERENCIA">Transf.</option>
                    </select>
                    <select
                      value={pm.moneda}
                      onChange={(e) =>
                        setPagosMixtos((prev) =>
                          prev.map((x) =>
                            x.id === pm.id ? { ...x, moneda: e.target.value as Moneda } : x
                          )
                        )
                      }
                      className="min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs font-bold text-slate-900 dark:text-white"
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
                      value={pm.montoTexto}
                      onChange={(e) =>
                        setPagosMixtos((prev) =>
                          prev.map((x) =>
                            x.id === pm.id ? { ...x, montoTexto: e.target.value } : x
                          )
                        )
                      }
                      placeholder="0.00"
                      className="flex-1 min-w-0 min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-sm font-bold tabular-nums text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => completarRestanteEnMixto(pm.id)}
                      className="min-h-[42px] px-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-[11px] font-bold text-slate-800 dark:text-slate-200 shrink-0"
                    >
                      Resto
                    </button>
                  </div>
                ))}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      setPagosMixtos((prev) => [
                        ...prev,
                        {
                          id: `p-${Date.now()}`,
                          forma_pago: 'EFECTIVO',
                          moneda: 'CUP',
                          montoTexto: '',
                        },
                      ])
                    }
                    className="min-h-[38px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    + Otra línea
                  </button>
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="text-slate-500">Vuelto en:</span>
                    <select
                      value={monedaVuelto}
                      onChange={(e) => setMonedaVuelto(e.target.value as Moneda)}
                      className="min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 font-bold text-slate-900 dark:text-white"
                    >
                      {MONEDAS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Sheet detalle del carrito */}
      {mostrarDetalle && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-xs">
          <div className="w-full max-w-xl rounded-t-3xl bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shadow-2xl max-h-[85dvh] flex flex-col">
            <div className="mx-auto my-2.5 h-1.5 w-10 rounded-full bg-slate-300 dark:bg-slate-700" />
            <div className="flex items-center justify-between px-4 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                  Pedido actual
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {lineasCarrito.length} productos ·{' '}
                  {formatearMoneda(totalEnMonedaPago, monedaPago)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={vaciarCarrito}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-xl bg-red-50 dark:bg-red-950/50 text-xs font-bold text-red-700 dark:text-red-300"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>Vaciar</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMostrarDetalle(false)}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
                  aria-label="Cerrar detalle"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 px-4">
              {lineasCarrito.map(({ producto, cantidad_milesimas }) => {
                const subCup = calcularSubtotalCupCentavos(
                  cantidad_milesimas,
                  producto.precio_venta_centavos,
                  producto.moneda_precio,
                  configuracion.tasas_actuales
                );
                const subMoneda = convertirDesdeCupCentavos(
                  subCup,
                  monedaPago,
                  configuracion.tasas_actuales
                );
                const paso = producto.permite_fraccion ? 500 : 1000;

                return (
                  <div key={producto.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-slate-900 dark:text-white truncate">
                        {producto.nombre}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {formatearMoneda(subMoneda, monedaPago)}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => agregarCantidad(producto, -paso)}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                        aria-label={`Disminuir ${producto.nombre}`}
                      >
                        <Minus className="h-4 w-4" />
                      </button>

                      {producto.permite_fraccion ? (
                        <input
                          type="text"
                          inputMode="decimal"
                          value={formatearCantidad(cantidad_milesimas, '').trim()}
                          onChange={(e) => {
                            const val = parsearTextoAMilesimas(e.target.value);
                            if (val > 0) fijarCantidad(producto, val);
                          }}
                          className="w-16 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center text-sm font-bold text-slate-900 dark:text-white tabular-nums"
                          aria-label={`Cantidad de ${producto.nombre}`}
                        />
                      ) : (
                        <span className="w-16 text-center text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                          {formatearCantidad(cantidad_milesimas, producto.unidad)}
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => agregarCantidad(producto, paso)}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300"
                        aria-label={`Aumentar ${producto.nombre}`}
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 pb-safe space-y-2">
              <button
                type="button"
                disabled={bloqueadoPorCaja || cobrando || lineasCarrito.length === 0}
                onClick={() => void manejarCobro()}
                className={`w-full min-h-[56px] rounded-2xl text-base font-extrabold tabular-nums ${
                  bloqueadoPorCaja || cobrando || lineasCarrito.length === 0
                    ? 'bg-slate-300 dark:bg-slate-800 text-slate-600 dark:text-slate-400 cursor-not-allowed'
                    : 'bg-emerald-600 text-white shadow-sm active:scale-[0.98] hover:bg-emerald-700'
                }`}
              >
                {bloqueadoPorCaja
                  ? cajaCerrando
                    ? 'Tu caja está cerrándose'
                    : 'Abre tu caja para vender'
                  : cobrando
                    ? 'Registrando...'
                    : modoMixto
                      ? `Cobrar mixto · ${formatearMoneda(totalCupCentavos, 'CUP')}`
                      : `Cobrar ${formatearMoneda(totalEnMonedaPago, monedaPago)}`}
              </button>
              {bloqueadoPorCaja && onIrACaja && (
                <button
                  type="button"
                  onClick={() => {
                    setMostrarDetalle(false);
                    onIrACaja();
                  }}
                  className="w-full min-h-[44px] rounded-xl bg-amber-600 hover:bg-amber-700 text-sm font-extrabold text-white"
                >
                  Ir a Caja
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
