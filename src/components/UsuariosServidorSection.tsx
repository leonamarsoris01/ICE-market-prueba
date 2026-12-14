import { KeyRound, RefreshCw, UserPlus } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/servidor';

interface UsuarioListado {
  id: string;
  nombre: string;
  rol: 'dueno' | 'admin' | 'dependiente';
  activo: number | boolean;
  debe_cambiar_pin: number | boolean;
}

const ETIQUETA_ROL: Record<UsuarioListado['rol'], string> = {
  dueno: 'Dueño',
  admin: 'Admin',
  dependiente: 'Vendedor',
};

const CLASE_INPUT =
  'w-full min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white';

function mensajeDeError(cuerpo: unknown, porDefecto: string): string {
  if (cuerpo && typeof cuerpo === 'object' && 'error' in cuerpo) {
    const e = (cuerpo as { error?: unknown }).error;
    if (typeof e === 'string' && e) return e;
  }
  return porDefecto;
}

/** Usuarios reales del servidor: el Dueño los crea, les restablece el PIN y los activa o desactiva. */
export function UsuariosServidorSection() {
  const [usuarios, setUsuarios] = useState<UsuarioListado[]>([]);
  const [cargando, setCargando] = useState(true);
  const [mensaje, setMensaje] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);
  const [trabajando, setTrabajando] = useState(false);

  const [nombre, setNombre] = useState('');
  const [rol, setRol] = useState<'dependiente' | 'admin'>('dependiente');
  const [pin, setPin] = useState('');

  const [pinEditId, setPinEditId] = useState<string | null>(null);
  const [pinEditValor, setPinEditValor] = useState('');
  const [confirmarId, setConfirmarId] = useState<string | null>(null);
  const enCurso = useRef(false);

  const cargar = useCallback(async () => {
    if (enCurso.current) return;
    enCurso.current = true;
    setCargando(true);
    try {
      const resp = await apiFetch('/users', { cache: 'no-store' });
      const cuerpo = (await resp.json().catch(() => null)) as { usuarios?: UsuarioListado[] } | null;
      if (!resp.ok) {
        setMensaje({ tipo: 'error', texto: mensajeDeError(cuerpo, 'No se pudo leer los usuarios.') });
      } else {
        setUsuarios(Array.isArray(cuerpo?.usuarios) ? cuerpo.usuarios : []);
      }
    } catch {
      setMensaje({ tipo: 'error', texto: 'Sin conexión. Los usuarios se gestionan solo con internet.' });
    } finally {
      enCurso.current = false;
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const enviar = async (ruta: string, metodo: 'POST' | 'PATCH', cuerpo: unknown, okTexto: string) => {
    setTrabajando(true);
    setMensaje(null);
    try {
      const resp = await apiFetch(ruta, {
        method: metodo,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo),
      });
      const datos = await resp.json().catch(() => null);
      if (!resp.ok) {
        setMensaje({ tipo: 'error', texto: mensajeDeError(datos, 'No se pudo completar.') });
        return false;
      }
      setMensaje({ tipo: 'ok', texto: okTexto });
      await cargar();
      return true;
    } catch {
      setMensaje({ tipo: 'error', texto: 'Sin conexión. Inténtalo cuando tengas internet.' });
      return false;
    } finally {
      setTrabajando(false);
    }
  };

  const crear = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = nombre.trim();
    if (n.length < 2) return setMensaje({ tipo: 'error', texto: 'El nombre debe tener al menos 2 letras.' });
    if (!/^\d{6,8}$/.test(pin)) {
      return setMensaje({ tipo: 'error', texto: 'El PIN temporal debe tener de 6 a 8 números.' });
    }
    const ok = await enviar('/users', 'POST', { nombre: n, rol, pin }, `Usuario ${n} creado. Debe cambiar su PIN al entrar por primera vez.`);
    if (ok) {
      setNombre('');
      setPin('');
    }
  };

  const restablecerPin = async (u: UsuarioListado) => {
    if (!/^\d{6,8}$/.test(pinEditValor)) {
      return setMensaje({ tipo: 'error', texto: 'El PIN temporal debe tener de 6 a 8 números.' });
    }
    const ok = await enviar(
      `/users/${u.id}`,
      'PATCH',
      { pin_nuevo: pinEditValor },
      `PIN de ${u.nombre} restablecido. Deberá cambiarlo al entrar y su sesión actual se cerró.`
    );
    if (ok) {
      setPinEditId(null);
      setPinEditValor('');
    }
  };

  const alternarActivo = async (u: UsuarioListado) => {
    const activoAhora = Boolean(u.activo);
    await enviar(
      `/users/${u.id}`,
      'PATCH',
      { activo: !activoAhora },
      activoAhora ? `${u.nombre} desactivado: ya no puede entrar.` : `${u.nombre} activado.`
    );
    setConfirmarId(null);
  };

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
      <div className="flex items-center gap-2">
        <KeyRound className="h-5 w-5 text-slate-700 dark:text-slate-300 shrink-0" />
        <h2 className="flex-1 text-base font-bold text-slate-900 dark:text-white">Usuarios y PIN</h2>
        <button
          type="button"
          onClick={() => void cargar()}
          disabled={cargando}
          aria-label="Actualizar usuarios"
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {mensaje && (
        <p
          role={mensaje.tipo === 'error' ? 'alert' : 'status'}
          className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
            mensaje.tipo === 'ok'
              ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              : 'border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
          }`}
        >
          {mensaje.texto}
        </p>
      )}

      <div className="divide-y divide-slate-100 dark:divide-slate-800">
        {usuarios.map((u) => {
          const esDuenoCuenta = u.rol === 'dueno';
          const activo = Boolean(u.activo);
          return (
            <div key={u.id} className="py-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900 dark:text-white break-words">
                    {u.nombre}{' '}
                    <span className="text-xs font-semibold text-slate-500">· {ETIQUETA_ROL[u.rol]}</span>
                  </p>
                  <p className="text-xs text-slate-500">
                    {activo ? 'Activo' : 'Desactivado'}
                    {Boolean(u.debe_cambiar_pin) && !esDuenoCuenta ? ' · aún no ha cambiado su PIN' : ''}
                  </p>
                </div>
                {!esDuenoCuenta && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={trabajando}
                      onClick={() => {
                        setPinEditId(pinEditId === u.id ? null : u.id);
                        setPinEditValor('');
                        setConfirmarId(null);
                      }}
                      className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap"
                    >
                      Restablecer PIN
                    </button>
                    {confirmarId === u.id ? (
                      <>
                        <button
                          type="button"
                          disabled={trabajando}
                          onClick={() => void alternarActivo(u)}
                          className="min-h-[38px] px-3 rounded-xl bg-red-600 text-xs font-bold text-white whitespace-nowrap disabled:opacity-50"
                        >
                          {activo ? 'Sí, desactivar' : 'Sí, activar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmarId(null)}
                          className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300"
                        >
                          No
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={trabajando}
                        onClick={() => {
                          setConfirmarId(u.id);
                          setPinEditId(null);
                        }}
                        className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap"
                      >
                        {activo ? 'Desactivar' : 'Activar'}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {pinEditId === u.id && (
                <div className="space-y-1.5">
                  <div className="flex gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={8}
                      autoComplete="off"
                      value={pinEditValor}
                      onChange={(e) => setPinEditValor(e.target.value.replace(/\D/g, ''))}
                      placeholder="PIN temporal (6 a 8 números)"
                      className="flex-1 min-w-0 min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm tabular-nums text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      disabled={trabajando}
                      onClick={() => void restablecerPin(u)}
                      className="min-h-[42px] px-4 rounded-xl bg-emerald-600 text-xs font-bold text-white shrink-0 whitespace-nowrap disabled:opacity-50"
                    >
                      Guardar
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    La persona tendrá que cambiarlo al entrar. Si está conectada, se le cierra la sesión.
                  </p>
                </div>
              )}
            </div>
          );
        })}
        {!cargando && usuarios.length === 0 && (
          <p className="py-3 text-xs text-slate-500">No se pudo cargar la lista de usuarios.</p>
        )}
      </div>

      <form onSubmit={crear} className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
        <p className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
          <UserPlus className="h-4 w-4" />
          <span>Agregar usuario</span>
        </p>
        <div className="grid grid-cols-2 gap-2">
          <input
            type="text"
            required
            minLength={2}
            maxLength={40}
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            placeholder="Nombre (ej. María)"
            className={CLASE_INPUT}
          />
          <select
            value={rol}
            onChange={(e) => setRol(e.target.value as 'dependiente' | 'admin')}
            className={`${CLASE_INPUT} font-semibold`}
          >
            <option value="dependiente">Vendedor</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <div className="flex gap-2">
          <input
            type="password"
            required
            inputMode="numeric"
            maxLength={8}
            autoComplete="off"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            placeholder="PIN temporal (6 a 8 números)"
            className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm tabular-nums text-slate-900 dark:text-white"
          />
          <button
            type="submit"
            disabled={trabajando}
            className="min-h-[44px] px-4 rounded-xl bg-slate-900 dark:bg-emerald-600 text-xs font-bold text-white shrink-0 whitespace-nowrap disabled:opacity-50"
          >
            {trabajando ? 'Creando...' : 'Crear'}
          </button>
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Dale el PIN temporal en persona. Al entrar por primera vez, la persona elige el suyo. Evita números repetidos
          (111111) o fáciles (123456).
        </p>
      </form>
    </section>
  );
}
