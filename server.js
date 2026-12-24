require('dotenv').config();
process.env.TZ = 'America/Argentina/Buenos_Aires';
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

// ── Zona Horaria GMT-3 (Argentina) ───────────────────────────────────────────
const TIMEZONE_ARG = 'America/Argentina/Buenos_Aires';

function getFechaLocalHoy() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: TIMEZONE_ARG,
        year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
}

// Si falta JWT_SECRET se deriva de la clave de Supabase: nunca usar un valor fijo escrito en el
// código, porque cualquiera que lo lea podría fabricar una sesión de administrador.
const JWT_SECRET = process.env.JWT_SECRET || (process.env.SUPABASE_KEY
    ? crypto.createHash('sha256').update('registrador-jwt:' + process.env.SUPABASE_KEY.trim()).digest('hex')
    : null);
if (!JWT_SECRET) throw new Error('Falta configurar JWT_SECRET.');
const JWT_EXPIRES_IN = '8h'; // La sesión dura 8 horas
const USUARIO_ADMIN = 'npanadisi';
const OPCIONES_COOKIE = { httpOnly: true, sameSite: 'Lax', secure: !!process.env.VERCEL };

// ── Sesión y permisos ────────────────────────────────────────────────────────
// Cambia cuando cambia la contraseña: así las sesiones abiertas con la anterior dejan de servir.
function versionClave(usuario) {
    return crypto.createHash('sha256').update(usuario.password || '').digest('hex').slice(0, 16);
}

function buscarUsuario(usuarios, username) {
    const buscado = String(username || '').trim().toLowerCase();
    return usuarios.find(u => (u.username || '').toLowerCase() === buscado);
}

// Los enlaces que abre el navegador van al login; las llamadas de la app reciben JSON.
function pedirLogin(req, res) {
    if (req.method === 'GET' && req.accepts(['json', 'html']) === 'html') {
        return res.redirect(`/login/${normalizarMarca(req.query.marca)}`);
    }
    return res.status(401).json({ success: false, error: 'Tu sesión venció o no iniciaste sesión.' });
}

// Exige una sesión válida de un usuario que siga existiendo. Deja en req.usuario sus datos actuales.
async function autenticar(req, res, next) {
    const cookie = (req.headers.cookie || '').match(/(?:^|;\s*)token=([^;]+)/);
    const bearer = (req.headers.authorization || '').match(/^Bearer (.+)$/);
    let sesion;
    try {
        sesion = jwt.verify((cookie || bearer || [])[1] || '', JWT_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
        return pedirLogin(req, res);
    }

    try {
        const usuario = buscarUsuario(await obtenerUsuarios(), sesion.username);
        if (!usuario || sesion.clave !== versionClave(usuario)) return pedirLogin(req, res);
        req.usuario = usuario;
        req.marcaSesion = normalizarMarca(sesion.marca);
        req.esAdmin = usuario.username.toLowerCase() === USUARIO_ADMIN;
    } catch (err) {
        console.error('No se pudo validar la sesión:', err.message);
        return res.status(503).json({ success: false, error: 'No se pudo validar la sesión. Probá de nuevo.' });
    }
    next();
}

function soloAdmin(req, res, next) {
    if (!req.esAdmin) return res.status(403).json({ success: false, error: 'Acción reservada al administrador.' });
    next();
}

function permisosEnMarca(req, marca) {
    const config = req.usuario[marca];
    return config && config.habilitado ? (config.permisos || {}) : null;
}

// Exige al menos uno de los permisos en la marca del pedido o producto (sin permisos: alcanza con
// tener la marca habilitada). Deja la marca verificada en req.marca: las rutas deben usar sólo esa.
function exigir(permisos, marcaDe = req => normalizarMarca((req.body && req.body.marca) || req.query.marca || req.marcaSesion)) {
    return async (req, res, next) => {
        try {
            const marca = await marcaDe(req);
            if (!marca) return res.status(404).json({ success: false, error: 'No encontrado.' });
            const propios = permisosEnMarca(req, marca);
            if (!req.esAdmin && (!propios || (permisos.length > 0 && !permisos.some(p => propios[p])))) {
                return res.status(403).json({ success: false, error: 'No tenés permiso para esta acción.' });
            }
            req.marca = marca;
            next();
        } catch (err) {
            res.status(500).json({ success: false, error: err.message });
        }
    };
}

async function marcaDeProducto(id) {
    if (!/^\d+$/.test(String(id))) return null;
    const { data, error } = await supabase.from('productos').select('marca').eq('id', id).maybeSingle();
    if (error) throw error;
    return data && ['panatech', 'incanto'].includes(data.marca) ? data.marca : null;
}

// La tabla de órdenes también guarda registros internos viejos: sólo se aceptan pedidos reales.
async function marcaDeOrden(id) {
    if (!/^\d+$/.test(String(id))) return null;
    const { data, error } = await supabase.from('ordenes').select('numero_orden').eq('id', id).maybeSingle();
    if (error) throw error;
    const partes = data && /^#(PAN|INC)-\d+$/.exec(data.numero_orden || '');
    return partes ? (partes[1] === 'INC' ? 'incanto' : 'panatech') : null;
}

// Evita que un pedido de una marca mueva stock de la otra.
async function verificarProductosDeMarca(productos, marca) {
    const ids = [...new Set((Array.isArray(productos) ? productos : []).map(p => p.id))];
    if (ids.length === 0) return;
    const { data, error } = await supabase.from('productos').select('id, marca').in('id', ids);
    if (error) throw error;
    if (data.length !== ids.length || data.some(p => p.marca !== marca)) {
        throw new Error('El pedido tiene productos que no son de esta marca.');
    }
}

const {
    generarReporteVentasAvanzado,
    exportarCatalogoStockExcel,
    procesarImportacionStockExcel
} = require('./excelService');
const { generarHTMLPresentacion } = require('./reportePresentacionService');
const {
    sincronizarProductosMarca,
    obtenerMetadataMarca,
    guardarMetadataMarca,
    fetchAllDbProductsByBrand
} = require('./panatechScraperService');
const { traerTodo, normalizarMarca, prefijoOrden, soloPedidosDeMarca, leerConfig, guardarConfig } = require('./dbHelpers');
const { enviarStockPendiente } = require('./tiendanubeStock');

const app = express();

// Toda la API exige sesión, incluso las rutas que se agreguen después. Va antes de leer el cuerpo.
app.use('/api', (req, res, next) => req.path === '/logout' ? next() : autenticar(req, res, next));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

app.use(express.static(path.join(__dirname, 'public')));

// 📱 Rutas directas para Service Worker y Manifest PWA
app.get('/sw.js', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});

app.get('/manifest.json', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'manifest.json'));
});

// Conexión Supabase
const supabaseUrl = process.env.SUPABASE_URL ? process.env.SUPABASE_URL.trim() : '';
const supabaseKey = process.env.SUPABASE_KEY ? process.env.SUPABASE_KEY.trim() : '';
const supabase = createClient(supabaseUrl, supabaseKey);

// Configuración por defecto de usuarios y permisos (Todas las contraseñas están hasheadas con bcrypt)
const USUARIOS_DEFAULT = [
    {
        username: 'npanadisi',
        password: process.env.ADMIN_INITIAL_PASSWORD_HASH || '$2b$10$18JvyzbISXUVHknHYh5KwOsFvK77b57yhAOt8fBnE5FvhmH5aCeE2',
        panatech: {
            habilitado: true,
            permisos: { nueva_orden: true, busqueda: true, stock: true, informes: true }
        },
        incanto: {
            habilitado: true,
            permisos: { nueva_orden: true, busqueda: true, stock: true, informes: true }
        }
    },
    {
        username: 'bprimo',
        password: '$2b$10$lpBX.ltBreNNO1s7Isa63eHi39egPTYMhNWX0KBV3Y3mEx3CIIFVC',
        panatech: {
            habilitado: true,
            permisos: { nueva_orden: true, busqueda: true, stock: true, informes: false }
        },
        incanto: {
            habilitado: true,
            permisos: { nueva_orden: true, busqueda: true, stock: true, informes: true }
        }
    },
    {
        username: 'mpanadisi',
        password: '$2b$10$b5./qo3Cl9JMYEdKBzwcPu6yS/NhxrgTpHZx/GtS/533vraimCf5G',
        panatech: {
            habilitado: true,
            permisos: { nueva_orden: true, busqueda: true, stock: true, informes: false }
        },
        incanto: {
            habilitado: false,
            permisos: { nueva_orden: false, busqueda: false, stock: false, informes: false }
        }
    },
    {
        username: 'jpanadisi',
        password: '$2b$10$ltTbOY1ont1UQ6lklXicTe5cE9giotPR6zInlAQzecz/AWYJzz2kC',
        panatech: {
            habilitado: true,
            permisos: { nueva_orden: true, busqueda: true, stock: true, informes: false }
        },
        incanto: {
            habilitado: false,
            permisos: { nueva_orden: false, busqueda: false, stock: false, informes: false }
        }
    },
    {
        username: 'rprimo',
        password: '$2b$10$Y6.wL7H/5rwao0F9yS1kbeq2JFq5tIQOGCrKI5g6pyfJibwsI15/i',
        panatech: {
            habilitado: false,
            permisos: { nueva_orden: false, busqueda: false, stock: false, informes: false }
        },
        incanto: {
            habilitado: true,
            permisos: { nueva_orden: false, busqueda: false, stock: false, informes: false }
        }
    }
];

// Helper para obtener y persistir usuarios en Supabase (en registro de configuración)
let usuariosCache = null;
let ultimaCargaUsuarios = 0;

async function obtenerUsuarios() {
    const ahora = Date.now();
    // Cache de 15 segundos para optimizar rendimiento
    if (usuariosCache && ahora - ultimaCargaUsuarios < 15000) {
        return usuariosCache;
    }

    let guardados;
    try {
        guardados = await leerConfig(supabase, 'usuarios');
    } catch (err) {
        console.error(err.message);
        // Ante una falla de lectura se usa la última lista conocida, pero nunca se guarda nada encima.
        if (usuariosCache) return usuariosCache;
        throw err;
    }

    if (Array.isArray(guardados) && guardados.length > 0) {
        // Auto-migración defensiva: asegurar que toda contraseña quede hasheada
        let requireReSave = false;
        for (const u of guardados) {
            if (u.password && !u.password.startsWith('$2a$') && !u.password.startsWith('$2b$')) {
                u.password = bcrypt.hashSync(u.password, 10);
                requireReSave = true;
            }
        }
        if (requireReSave) await guardarUsuarios(guardados);
        usuariosCache = guardados;
        ultimaCargaUsuarios = ahora;
        return usuariosCache;
    }

    // Primera instalación: todavía no hay usuarios guardados
    if (!await guardarUsuarios(USUARIOS_DEFAULT)) throw new Error('No se pudieron inicializar los usuarios.');
    return usuariosCache;
}

async function guardarUsuarios(listaUsuarios) {
    try {
        await guardarConfig(supabase, 'usuarios', listaUsuarios);
        usuariosCache = listaUsuarios;
        ultimaCargaUsuarios = Date.now();
        return true;
    } catch (err) {
        console.error(err.message);
        usuariosCache = null; // la lista en memoria pudo quedar modificada sin guardarse
        return false;
    }
}

app.get('/', (req, res) => {
    res.send(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
        <link rel="icon" type="image/png" href="/logos/favicon.png">
        <link rel="manifest" href="/manifest.json">
        <title>Selección de Emprendimiento - Registrador</title>
        <script src="https://cdn.tailwindcss.com"></script>
        <style>
            @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap');
            body { font-family: 'Plus Jakarta Sans', sans-serif; }
        </style>
    </head>
    <body class="bg-slate-950 text-white min-h-screen flex items-center justify-center p-4">
        <div class="bg-slate-900/90 p-6 sm:p-8 rounded-3xl shadow-2xl border border-slate-800 w-full max-w-md text-center space-y-6 backdrop-blur">
            <div>
                <span class="text-xs uppercase tracking-widest font-bold text-slate-400 bg-slate-800/80 px-3 py-1 rounded-full border border-slate-700">Sistema de Ventas</span>
                <h1 class="text-2xl sm:text-3xl font-black tracking-wide text-white mt-3">Seleccionar Emprendimiento</h1>
                <p class="text-xs text-slate-400 mt-1">Elegí la marca para gestionar pedidos y stock</p>
            </div>
            
            <div class="grid grid-cols-2 gap-3 sm:gap-4 pt-1">
                <!-- Tarjeta Panatech -->
                <a href="/login/panatech" class="flex flex-col items-center justify-center bg-slate-800/70 hover:bg-slate-800 p-5 rounded-2xl border border-sky-500/30 hover:border-sky-400 transition-all transform hover:-translate-y-1 shadow-lg group active:scale-95">
                    <div class="w-16 h-16 sm:w-20 sm:h-20 bg-slate-900 rounded-2xl p-2 border border-slate-700/60 flex items-center justify-center shadow-inner group-hover:scale-105 transition">
                        <img src="/logos/panatech.png" alt="Panatech" class="max-w-full max-h-full object-contain" onerror="this.src='https://cdn-icons-png.flaticon.com/512/891/891462.png'">
                    </div>
                    <span class="mt-3 text-sm sm:text-base font-extrabold text-sky-400 tracking-wider">PANATECH</span>
                    <span class="text-[10px] text-slate-400 font-medium">Tecnología y Bazar</span>
                </a>

                <!-- Tarjeta Incanto -->
                <a href="/login/incanto" class="flex flex-col items-center justify-center bg-slate-800/70 hover:bg-slate-800 p-5 rounded-2xl border border-rose-500/30 hover:border-rose-400 transition-all transform hover:-translate-y-1 shadow-lg group active:scale-95">
                    <div class="w-16 h-16 sm:w-20 sm:h-20 bg-slate-900 rounded-2xl p-2 border border-slate-700/60 flex items-center justify-center shadow-inner group-hover:scale-105 transition">
                        <img src="/logos/incanto.png" alt="Incanto" class="max-w-full max-h-full object-contain" onerror="this.src='https://cdn-icons-png.flaticon.com/512/3050/3050239.png'">
                    </div>
                    <span class="mt-3 text-sm sm:text-base font-extrabold text-rose-400 tracking-wider">INCANTO</span>
                    <span class="text-[10px] text-slate-400 font-medium">Cosmética y Belleza</span>
                </a>
            </div>
            
            <div class="text-[10px] text-slate-500 border-t border-slate-800/80 pt-3">
                Panatech & Incanto • Registrador Oficial de Ventas
            </div>
        </div>
        
        <script>
            if ('serviceWorker' in navigator) {
                navigator.serviceWorker.register('/sw.js').catch(() => {});
            }
        </script>
    </body>
    </html>
    `);
});

function renderLogin(res, marca, errorMsg = null) {
    const brand = marca.toLowerCase();
    const esPanatech = brand === 'panatech';
    const colorBg = esPanatech ? 'bg-sky-600 hover:bg-sky-500' : 'bg-rose-600 hover:bg-rose-500';
    const colorTexto = esPanatech ? 'text-sky-400' : 'text-rose-400';
    const titulo = esPanatech ? 'PANATECH' : 'INCANTO';
    const logoImg = esPanatech ? '/logos/panatech.png' : '/logos/incanto.png';

    res.send(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <link rel="icon" type="image/png" href="/logos/favicon.png">
        <link rel="manifest" href="/manifest.json">
        <title>Login - ${titulo}</title>
        <script src="https://cdn.tailwindcss.com"></script>
    </head>
    <body class="bg-slate-900 text-white min-h-screen flex items-center justify-center p-4">
        <div class="bg-slate-800 p-8 rounded-2xl shadow-2xl border border-slate-700 w-full max-w-sm text-center space-y-5">
            <img src="${logoImg}" alt="${titulo}" class="w-16 h-16 mx-auto object-contain" onerror="this.style.display='none'">
            <h2 class="text-2xl font-extrabold tracking-wider ${colorTexto}">${titulo}</h2>
            <p class="text-xs text-slate-400">Ingresá tus credenciales de acceso</p>

            ${errorMsg ? `
                <div class="bg-red-500/20 border border-red-500/50 text-red-300 text-xs py-2.5 px-3 rounded-lg font-medium animate-pulse">
                    ⚠️ ${errorMsg}
                </div>
            ` : ''}

            <form action="/login/${brand}" method="POST" class="space-y-3">
                <input type="text" name="usuario" placeholder="Usuario" required autocomplete="username" class="w-full bg-slate-900 border border-slate-700 rounded-lg p-3 text-center text-white focus:outline-none focus:border-slate-500">
                <input type="password" name="password" placeholder="Contraseña" required autocomplete="current-password" class="w-full bg-slate-900 border border-slate-700 rounded-lg p-3 text-center text-white focus:outline-none focus:border-slate-500">
                <button type="submit" class="w-full ${colorBg} font-bold py-3 rounded-lg shadow-lg transition">Ingresar</button>
            </form>
            
            <a href="/" class="block text-xs text-slate-500 hover:underline pt-2">← Volver al inicio</a>
        </div>
    </body>
    </html>
    `);
}

app.get('/login/:marca', (req, res) => renderLogin(res, normalizarMarca(req.params.marca)));

app.post('/login/:marca', async (req, res) => {
    const marca = normalizarMarca(req.params.marca);
    const { usuario, password } = req.body;
    const userTarget = (usuario || '').trim().toLowerCase();

    try {
        const usuarios = await obtenerUsuarios();
        const usuarioEncontrado = buscarUsuario(usuarios, userTarget);

        let passwordValido = false;
        if (usuarioEncontrado && usuarioEncontrado.password) {
            if (usuarioEncontrado.password.startsWith('$2a$') || usuarioEncontrado.password.startsWith('$2b$')) {
                passwordValido = bcrypt.compareSync(password, usuarioEncontrado.password);
            } else {
                passwordValido = (usuarioEncontrado.password === password);
                if (passwordValido) {
                    usuarioEncontrado.password = bcrypt.hashSync(password, 10);
                    await guardarUsuarios(usuarios);
                }
            }
        }

        if (passwordValido) {
            const configMarca = usuarioEncontrado[marca];
            if (configMarca && configMarca.habilitado) {
                // ── Generar JWT con datos del usuario ──────────────────────
                // Los permisos no van en el token: se consultan en cada pedido, así un cambio rige enseguida
                const payload = {
                    username: usuarioEncontrado.username,
                    marca,
                    clave: versionClave(usuarioEncontrado)
                };
                const token = jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });

                // Cookie HttpOnly: el JS del frontend NO puede leerla/robarla
                res.cookie('token', token, {
                    ...OPCIONES_COOKIE,
                    maxAge: 8 * 60 * 60 * 1000 // 8 horas en ms
                });

                // Ya no exponemos el usuario en la URL
                return res.redirect(`/app.html?marca=${marca}`);
            } else {
                return renderLogin(res, marca, `No tenés permisos para ingresar al emprendimiento ${marca.toUpperCase()}`);
            }
        }

        renderLogin(res, marca, 'Usuario o contraseña incorrectos');
    } catch (err) {
        renderLogin(res, marca, 'Error al procesar el inicio de sesión');
    }
});

// ── Endpoint: datos y permisos vigentes del usuario actual ───────────────────
app.get(['/api/me', '/api/permisos/mis-permisos'], (req, res) => {
    const permisos = permisosEnMarca(req, req.marcaSesion);
    res.json({
        username: req.usuario.username,
        marca: req.marcaSesion,
        habilitado: !!permisos,
        permisos: permisos || {},
        esAdmin: req.esAdmin
    });
});

// ── Endpoint: cerrar sesión ───────────────────────────────────────────────────
app.post('/api/logout', (req, res) => {
    res.clearCookie('token', OPCIONES_COOKIE);
    res.json({ success: true });
});

// API Métricas de Hoy (Mini-Dashboard)
app.get('/api/metricas/hoy', exigir([]), async (req, res) => {
    const marcaTarget = req.marca;

    // Fecha actual en hora local GMT-3 (Argentina)
    const hoyStr = getFechaLocalHoy();

    try {
        const { data: ordenesHoy, error } = await soloPedidosDeMarca(supabase
            .from('ordenes')
            .select('id, total, estado, modo_entrega, costo_envio, fecha'), marcaTarget)
            .gte('fecha', hoyStr);

        if (error) throw error;

        const totalVentas = (ordenesHoy || [])
            .filter(o => o.estado !== 'Cancelado')
            .reduce((acc, o) => acc + (parseFloat(o.total) || 0), 0);

        const cantOrdenes = (ordenesHoy || []).length;

        // Envíos pendientes (no finalizados ni cancelados)
        const { count: enviosPendientes } = await soloPedidosDeMarca(supabase
            .from('ordenes')
            .select('*', { count: 'exact', head: true }), marcaTarget)
            .eq('modo_entrega', 'Envio')
            .neq('estado', 'Finalizado')
            .neq('estado', 'Cancelado');

        res.json({
            totalVentas,
            cantOrdenes,
            enviosPendientes: enviosPendientes || 0
        });
    } catch (err) {
        res.json({ totalVentas: 0, cantOrdenes: 0, enviosPendientes: 0 });
    }
});

// API Catálogo Completo de Productos (con imágenes, filtros y stock para Panatech e Incanto)
app.get('/api/productos/catalogo', exigir(['stock']), async (req, res) => {
    const { q, stock_filter, sort } = req.query;
    const marcaTarget = req.marca;

    try {
        let items = [];
        if (q && q.trim().length > 0) {
            const termino = q.trim();
            const { data, error } = await supabase
                .from('productos')
                .select('*')
                .eq('marca', marcaTarget)
                .or(`nombre.ilike.%${termino}%,codigo_sku.ilike.%${termino}%,variante.ilike.%${termino}%`)
                .limit(2000);
            if (error) throw error;
            items = data || [];
        } else {
            items = await fetchAllDbProductsByBrand(supabase, marcaTarget);
        }

        // Enriquecer con metadatos de tienda web tanto en Panatech como en Incanto
        let metadata = {};
        if (marcaTarget === 'panatech' || marcaTarget === 'incanto') {
            metadata = await obtenerMetadataMarca(supabase, marcaTarget);
        }

        let productosEnriquecidos = items.map(p => {
            const meta = metadata[p.id] || null;
            return {
                ...p,
                imagen_url: meta && meta.imagen_url ? meta.imagen_url : '/img/no-image.svg',
                url_tienda: meta ? meta.url_tienda : null,
                precio_lista: meta ? (meta.precio_lista || p.precio) : p.precio,
                precio_efectivo: p.precio,
                synced_web: !!(meta && meta.synced_web),
                es_duplicado: !!(meta && meta.es_duplicado)
            };
        });

        // Unificar productos por nombre y variante para evitar duplicados en la vista sin colapsar variantes legítimas
        const unificadosMap = new Map();
        for (const p of productosEnriquecidos) {
            const norm = (p.nombre || '').toLowerCase().trim();
            const varNorm = (p.variante && p.variante.toLowerCase() !== 'única' && p.variante.toLowerCase() !== 'unica')
                ? p.variante.toLowerCase().trim()
                : '';
            const key = varNorm ? `${norm}___${varNorm}` : norm;
            if (!unificadosMap.has(key)) {
                unificadosMap.set(key, p);
            } else {
                const existente = unificadosMap.get(key);
                // Preferir el que está sincronizado con web y tiene foto, o el que tiene mayor stock
                const nuevoMejor = (p.synced_web && !existente.synced_web) || (p.stock > existente.stock && p.synced_web === existente.synced_web);
                if (nuevoMejor) {
                    unificadosMap.set(key, p);
                }
            }
        }
        productosEnriquecidos = Array.from(unificadosMap.values());

        // Filtrado por stock
        if (stock_filter === 'con_stock') {
            productosEnriquecidos = productosEnriquecidos.filter(p => p.stock > 0);
        } else if (stock_filter === 'sin_stock') {
            productosEnriquecidos = productosEnriquecidos.filter(p => p.stock === 0);
        } else if (stock_filter === 'web') {
            productosEnriquecidos = productosEnriquecidos.filter(p => p.synced_web);
        } else if (stock_filter === 'manual') {
            productosEnriquecidos = productosEnriquecidos.filter(p => !p.synced_web);
        }

        // Ordenamiento
        if (sort === 'precio_asc') {
            productosEnriquecidos.sort((a, b) => a.precio - b.precio);
        } else if (sort === 'precio_desc') {
            productosEnriquecidos.sort((a, b) => b.precio - a.precio);
        } else if (sort === 'stock_desc') {
            productosEnriquecidos.sort((a, b) => b.stock - a.stock);
        } else if (sort === 'stock_asc') {
            productosEnriquecidos.sort((a, b) => a.stock - b.stock);
        } else {
            // Nombre A-Z por defecto
            productosEnriquecidos.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { sensitivity: 'base' }));
        }

        res.json({
            success: true,
            productos: productosEnriquecidos,
            total: productosEnriquecidos.length,
            syncInfo: metadata._info || null
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// API Sincronizar catálogo desde la tienda online (Panatech o Incanto)
app.post('/api/productos/sync-web', exigir(['stock']), async (req, res) => {
    const marcaTarget = req.marca;
    try {
        const resultado = await sincronizarProductosMarca(supabase, marcaTarget);
        res.json(resultado);
    } catch (err) {
        console.error(`Error al sincronizar ${marcaTarget} con web:`, err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Alias retrocompatible para Panatech
app.post('/api/panatech/sync-web', exigir(['stock']), async (req, res) => {
    const marcaTarget = req.marca;
    try {
        const resultado = await sincronizarProductosMarca(supabase, marcaTarget);
        res.json(resultado);
    } catch (err) {
        console.error('Error al sincronizar con web:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// API Info de última sincronización
app.get('/api/panatech/sync-info', exigir(['stock']), async (req, res) => {
    const marcaTarget = req.marca;
    try {
        const metadata = await obtenerMetadataMarca(supabase, marcaTarget);
        res.json({ success: true, info: metadata._info || null });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// API Exportar Catálogo de Productos y Stock a Excel
app.get('/api/productos/exportar-excel', exigir(['stock']), async (req, res) => {
    const marcaTarget = req.marca;
    try {
        const dbProducts = await fetchAllDbProductsByBrand(supabase, marcaTarget);
        dbProducts.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es', { sensitivity: 'base' }));

        const metadata = await obtenerMetadataMarca(supabase, marcaTarget);
        const productosEnriquecidos = (dbProducts || []).map(p => {
            const meta = metadata[p.id] || {};
            return {
                ...p,
                imagen_url: meta.imagen_url || '/img/no-image.svg',
                url_tienda: meta.url_tienda || '',
                precio_lista: meta.precio_lista || 0,
                synced_web: !!meta.synced_web,
                variante: p.variante || meta.variante || 'Única'
            };
        });

        const workbook = await exportarCatalogoStockExcel(productosEnriquecidos, marcaTarget);
        const fechaStr = getFechaLocalHoy();
        const filename = `Stock_${marcaTarget.toUpperCase()}_${fechaStr}.xlsx`;

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

        await workbook.xlsx.write(res);
        res.end();
    } catch (err) {
        console.error('Error al exportar stock a Excel:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// API Importar Catálogo de Productos y Stock desde Excel
app.post('/api/productos/importar-excel', exigir(['stock']), async (req, res) => {
    const { base64 } = req.body;
    const marcaTarget = req.marca;
    if (!base64) {
        return res.status(400).json({ success: false, error: 'No se envió el archivo Excel (base64 requerido).' });
    }

    try {
        const buffer = Buffer.from(base64, 'base64');
        const resultado = await procesarImportacionStockExcel(buffer, marcaTarget, supabase);
        res.json(resultado);
    } catch (err) {
        console.error('Error al importar stock desde Excel:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// API Buscar Productos (Optimizada con filtro DB y stock)
app.get('/api/productos/buscar', exigir(['nueva_orden', 'stock']), async (req, res) => {
    const { q } = req.query;
    const marcaTarget = req.marca;

    try {
        let query = supabase
            .from('productos')
            .select('*')
            .eq('marca', marcaTarget);

        if (q && q.trim().length > 0) {
            const termino = q.trim();
            query = query.or(`nombre.ilike.%${termino}%,codigo_sku.ilike.%${termino}%,variante.ilike.%${termino}%`);
        }

        const { data, error } = await query.order('nombre', { ascending: true }).limit(20);

        if (error) throw error;

        let items = data || [];
        if (marcaTarget === 'panatech' || marcaTarget === 'incanto') {
            const metadata = await obtenerMetadataMarca(supabase, marcaTarget);
            items = items.map(p => ({
                ...p,
                imagen_url: metadata[p.id]?.imagen_url || '/img/no-image.svg'
            }));
        }

        res.json(items);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// API Modificar Nombre, Precio, Stock, Variante e Imagen
app.put('/api/productos/:id/stock', exigir(['stock'], req => marcaDeProducto(req.params.id)), async (req, res) => {
    const { id } = req.params;
    const { nombre, precio, stock, variante, imagen_url } = req.body;

    try {
        const updateData = {};
        if (nombre !== undefined && nombre.trim() !== '') updateData.nombre = nombre.trim();
        if (precio !== undefined) updateData.precio = parseFloat(precio);
        if (stock !== undefined) updateData.stock = parseInt(stock);
        if (variante !== undefined) updateData.variante = variante.trim() || 'Única';

        if (Object.keys(updateData).length > 0) {
            const { data, error } = await supabase
                .from('productos')
                .update(updateData)
                .eq('id', id);

            if (error) throw error;
        }

        // Si se actualizó imagen_url, persistir en metadata de la marca del producto
        if (imagen_url !== undefined) {
            const { data: prod } = await supabase.from('productos').select('marca').eq('id', id).single();
            if (prod && prod.marca) {
                const metadata = await obtenerMetadataMarca(supabase, prod.marca, { fresca: true });
                if (!metadata[id]) metadata[id] = {};
                metadata[id].imagen_url = imagen_url.trim() || '/img/no-image.svg';
                if (variante !== undefined) metadata[id].variante = variante.trim() || 'Única';
                metadata[id].ultima_modificacion = new Date().toISOString();
                await guardarMetadataMarca(supabase, metadata, prod.marca);
            }
        }

        res.json({ success: true, mensaje: 'Producto actualizado correctamente.' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// API Unificar dos productos (traslada historial de ventas, opcionalmente stock, y elimina el absorbido)
app.post('/api/productos/unificar', exigir(['stock'], req => marcaDeProducto(req.body.idConservar)), async (req, res) => {
    const { idConservar, idEliminar, sumarStock } = req.body;

    if (!idConservar || !idEliminar) {
        return res.status(400).json({ success: false, error: 'Debes especificar el producto a conservar y el producto a unificar/eliminar.' });
    }

    if (String(idConservar) === String(idEliminar)) {
        return res.status(400).json({ success: false, error: 'No puedes unificar un producto consigo mismo.' });
    }

    try {
        // 1. Obtener ambos productos
        const { data: prods, error: fetchErr } = await supabase
            .from('productos')
            .select('*')
            .in('id', [idConservar, idEliminar]);

        if (fetchErr) throw fetchErr;

        const prodConservar = prods.find(p => String(p.id) === String(idConservar));
        const prodEliminar = prods.find(p => String(p.id) === String(idEliminar));

        if (!prodConservar || !prodEliminar) {
            return res.status(404).json({ success: false, error: 'Uno o ambos productos no fueron encontrados en la base de datos.' });
        }

        // 2. Trasladar ventas, sumar stock y borrar el absorbido en una sola operación
        const { data: nuevoStock, error: unificarErr } = await supabase.rpc('unificar_productos', {
            p_conservar: prodConservar.id,
            p_eliminar: prodEliminar.id,
            p_sumar_stock: !!sumarStock
        });
        if (unificarErr) throw unificarErr;

        // 3. Trasladar metadata si el conservado no tenía y el eliminado sí
        if (prodConservar.marca === 'panatech' || prodConservar.marca === 'incanto') {
            const marcaProd = prodConservar.marca;
            const metadata = await obtenerMetadataMarca(supabase, marcaProd, { fresca: true });
            const metaEliminado = metadata[prodEliminar.id];
            const metaConservar = metadata[prodConservar.id];

            if (metaEliminado && (!metaConservar || !metaConservar.synced_web)) {
                metadata[prodConservar.id] = {
                    ...metaEliminado,
                    synced_web: metaEliminado.synced_web,
                    ultima_sync: new Date().toISOString()
                };
            }
            delete metadata[prodEliminar.id];
            await guardarMetadataMarca(supabase, metadata, marcaProd);
        }

        res.json({
            success: true,
            mensaje: `¡Productos unificados con éxito! El historial de "${prodEliminar.nombre}" fue trasladado a "${prodConservar.nombre}".`,
            productoConservado: {
                ...prodConservar,
                stock: nuevoStock
            }
        });
    } catch (err) {
        console.error('Error al unificar productos:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// API Eliminar Producto del Catálogo
app.delete('/api/productos/:id', exigir(['stock'], req => marcaDeProducto(req.params.id)), async (req, res) => {
    const { id } = req.params;
    try {
        // Verificar si está referenciado en órdenes históricas
        const { data: details, error: checkErr } = await supabase
            .from('orden_detalles')
            .select('id')
            .eq('producto_id', id)
            .limit(1);

        if (checkErr) throw checkErr;

        if (details && details.length > 0) {
            // Producto en órdenes históricas: dejar en stock 0 para no romper ventas pasadas
            await supabase
                .from('productos')
                .update({ stock: 0 })
                .eq('id', id);

            return res.json({ 
                success: true, 
                esReferenciado: true,
                mensaje: 'El producto está asociado a ventas históricas; se ha puesto su stock en 0.' 
            });
        }

        const { error } = await supabase
            .from('productos')
            .delete()
            .eq('id', id);

        if (error) throw error;
        res.json({ success: true, esReferenciado: false, mensaje: 'Producto eliminado del catálogo correctamente.' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// API Crear Producto Manual
app.post('/api/productos/manual', exigir(['nueva_orden', 'stock']), async (req, res) => {
    const { nombre, variante, precio, stock } = req.body;
    try {
        const codigo_sku = `MAN-${Date.now().toString().slice(-6)}`;
        const { data, error } = await supabase.from('productos').insert([{
            codigo_sku, 
            nombre, 
            variante: variante || 'Única', 
            precio: parseFloat(precio) || 0, 
            stock: Number.isNaN(parseInt(stock)) ? 10 : Math.max(0, parseInt(stock)),
            marca: req.marca
        }]).select().single();

        if (error) return res.status(400).json({ success: false, error: error.message });
        res.json({ success: true, producto: data });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Helpers para persistir el estado de pago del envío (Producto abonado / Abonado total)
function procesarObservacionesParaGuardar(observaciones = '', pago_envio = null) {
    let texto = (observaciones || '').replace(/\s*\[PAGO_ENVIO:[^\]]+\]\s*/g, '').trim();
    if (pago_envio === 'PRODUCTO_ABONADO' || pago_envio === 'ABONADO_TOTAL') {
        texto = texto ? `${texto} [PAGO_ENVIO:${pago_envio}]` : `[PAGO_ENVIO:${pago_envio}]`;
    }
    return texto;
}

function procesarOrdenParaRespuesta(orden, metadata = null) {
    if (!orden) return orden;
    let pago_envio = null;
    let obs = orden.observaciones || '';

    if (obs.includes('[PAGO_ENVIO:ABONADO_TOTAL]')) {
        pago_envio = 'ABONADO_TOTAL';
        obs = obs.replace(/\[PAGO_ENVIO:ABONADO_TOTAL\]/g, '').trim();
    } else if (obs.includes('[PAGO_ENVIO:PRODUCTO_ABONADO]')) {
        pago_envio = 'PRODUCTO_ABONADO';
        obs = obs.replace(/\[PAGO_ENVIO:PRODUCTO_ABONADO\]/g, '').trim();
    }
    orden.pago_envio = pago_envio;
    orden.observaciones = obs;

    if (metadata && Array.isArray(orden.orden_detalles)) {
        for (const det of orden.orden_detalles) {
            if (det.productos) {
                det.productos.imagen_url = metadata[det.producto_id]?.imagen_url || '/img/no-image.svg';
            }
        }
    }

    return orden;
}

// API Últimas Órdenes (Incluye orden_detalles y productos para acciones rápidas)
app.get('/api/ordenes/ultimas', exigir(['busqueda']), async (req, res) => {
    const { limite } = req.query;
    const marcaTarget = req.marca;
    const limitNum = parseInt(limite) || 20;

    try {
        const { data, error } = await soloPedidosDeMarca(supabase
            .from('ordenes')
            .select(`*, orden_detalles(*, productos(*))`), marcaTarget)
            .order('id', { ascending: false })
            .limit(limitNum);

        if (error) throw error;
        const metadata = await obtenerMetadataMarca(supabase, marcaTarget);
        res.json((data || []).map(o => procesarOrdenParaRespuesta(o, metadata)));
    } catch (err) {
        res.json([]);
    }
});

// Avisa a la tienda online los cambios de stock de un pedido. Nunca hace fallar el pedido.
async function avisarStockWeb(ordenId, marca) {
    try {
        const metadata = await obtenerMetadataMarca(supabase, marca, { fresca: true });
        return await enviarStockPendiente(supabase, marca, metadata, ordenId);
    } catch (err) {
        console.error('Error al avisar stock a la tienda:', err.message);
        return { enviados: 0, pendientes: 0, revisar: 0, error: err.message };
    }
}

function datosOrdenDesdeBody(body) {
    const { fecha, vendedor, cliente_nombre, cliente_telefono, observaciones, modo_entrega, cadete, direccion_envio, costo_envio, horario_envio, productos, total, estado, metodo_pago, pago_envio } = body;
    return {
        fecha, vendedor, cliente_nombre, cliente_telefono, modo_entrega, cadete, direccion_envio, horario_envio, total, estado, metodo_pago,
        costo_envio: costo_envio || 0,
        observaciones: procesarObservacionesParaGuardar(observaciones, pago_envio),
        productos: Array.isArray(productos) ? productos.map(p => ({ id: p.id, cantidad: p.cantidad, precio: p.precio })) : null
    };
}

// API Crear Orden
app.post('/api/ordenes', exigir(['nueva_orden']), async (req, res) => {
    const marcaTarget = req.marca;
    try {
        const datos = datosOrdenDesdeBody(req.body);
        await verificarProductosDeMarca(datos.productos, marcaTarget);
        datos.fecha = datos.fecha || getFechaLocalHoy();
        const { data, error } = await supabase.rpc('guardar_orden', { p_datos: datos, p_prefijo: prefijoOrden(marcaTarget) });
        if (error) throw error;

        const stockWeb = await avisarStockWeb(data.id, marcaTarget);
        res.json({ success: true, numero_orden: data.numero_orden, id: data.id, pago_envio: req.body.pago_envio, stockWeb });
    } catch (err) {
        console.error('Error al crear orden:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// API Buscar Orden
app.get('/api/ordenes/buscar/:num', exigir(['nueva_orden', 'busqueda']), async (req, res) => {
    const num = req.params.num.trim().toUpperCase();
    const formattedNum = num.startsWith('#') ? num : `#${num}`;
    
    const marcaTarget = req.marca;

    if (!formattedNum.startsWith(`#${prefijoOrden(marcaTarget)}-`) || formattedNum.startsWith('#INC-MAY-')) {
        return res.status(403).json({ error: `Ese número no corresponde a un pedido de ${marcaTarget === 'incanto' ? 'Incanto' : 'Panatech'}.` });
    }

    const { data: orden, error } = await supabase
        .from('ordenes')
        .select(`*, orden_detalles(*, productos(*))`)
        .eq('numero_orden', formattedNum)
        .single();

    if (error || !orden) return res.status(404).json({ error: 'Orden no encontrada.' });
    const metadata = await obtenerMetadataMarca(supabase, marcaTarget);
    res.json(procesarOrdenParaRespuesta(orden, metadata));
});

// API Búsqueda Avanzada de Órdenes (Filtros múltiples: texto, estado, vendedor, fecha, modo)
app.get('/api/ordenes/avanzada', exigir(['busqueda']), async (req, res) => {
    const { q, estado, vendedor, fechaDesde, fechaHasta, modo_entrega, limite } = req.query;
    const marcaTarget = req.marca;
    const limitNum = parseInt(limite) || 50;

    try {
        let query = soloPedidosDeMarca(supabase
            .from('ordenes')
            .select(`*, orden_detalles(*, productos(*))`), marcaTarget);

        if (q && q.trim()) {
            const termino = q.trim();
            // Buscar por número de orden, cliente o teléfono
            query = query.or(`numero_orden.ilike.%${termino}%,cliente_nombre.ilike.%${termino}%,cliente_telefono.ilike.%${termino}%`);
        }

        if (estado && estado !== 'TODOS') {
            if (estado === 'ENVIOS_PENDIENTES') {
                query = query
                    .eq('modo_entrega', 'Envio')
                    .neq('estado', 'Finalizado')
                    .neq('estado', 'Cancelado');
            } else {
                query = query.eq('estado', estado);
            }
        }

        if (vendedor && vendedor.trim()) {
            query = query.ilike('vendedor', `%${vendedor.trim()}%`);
        }

        if (modo_entrega && modo_entrega !== 'TODOS') {
            query = query.eq('modo_entrega', modo_entrega);
        }

        if (fechaDesde) {
            query = query.gte('fecha', fechaDesde);
        }

        if (fechaHasta) {
            query = query.lte('fecha', fechaHasta);
        }

        const { data, error } = await query
            .order('id', { ascending: false })
            .limit(limitNum);

        if (error) throw error;
        const metadata = await obtenerMetadataMarca(supabase, marcaTarget);
        res.json((data || []).map(o => procesarOrdenParaRespuesta(o, metadata)));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// API Actualización Rápida de Estado (Iniciado -> Abonado -> Preparado -> Finalizado -> Cancelado)
app.patch('/api/ordenes/:id/estado', exigir(['busqueda'], req => marcaDeOrden(req.params.id)), async (req, res) => {
    const { id } = req.params;
    const { estado } = req.body;

    try {
        const { error } = await supabase.rpc('cambiar_estado_orden', { p_id: id, p_estado: estado });
        if (error) throw error;

        const stockWeb = await avisarStockWeb(id, req.marca);
        res.json({ success: true, mensaje: `Estado actualizado a ${estado}`, stockWeb });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// API Actualizar Orden Completa
app.put('/api/ordenes/:id', exigir(['nueva_orden'], req => marcaDeOrden(req.params.id)), async (req, res) => {
    const { id } = req.params;
    try {
        const datos = datosOrdenDesdeBody(req.body);
        await verificarProductosDeMarca(datos.productos, req.marca);
        const { error } = await supabase.rpc('guardar_orden', { p_datos: datos, p_id: id });
        if (error) throw error;

        const stockWeb = await avisarStockWeb(id, req.marca);
        res.json({ success: true, mensaje: 'Orden y productos actualizados correctamente.', stockWeb });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================

// Listar todos los usuarios (Solo admin)
app.get('/api/usuarios', soloAdmin, async (req, res) => {
    try {
        const usuarios = await obtenerUsuarios();
        // Ocultar contraseñas y hashes de la respuesta de la API
        const sanitizados = usuarios.map(u => ({
            username: u.username,
            password: '', // nunca exponer el hash
            tienePassword: !!u.password,
            panatech: u.panatech,
            incanto: u.incanto
        }));
        res.json(sanitizados);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Guardar / Crear / Modificar usuario (Solo admin)
app.post('/api/usuarios', soloAdmin, async (req, res) => {
    const { usuario } = req.body;

    if (!usuario || !usuario.username) {
        return res.status(400).json({ error: 'El nombre de usuario es obligatorio.' });
    }

    try {
        const usuarios = await obtenerUsuarios();
        const usernameNormalizado = usuario.username.trim().toLowerCase();
        
        const idx = usuarios.findIndex(u => (u.username || '').toLowerCase() === usernameNormalizado);

        let passwordHashFinal = '';
        if (usuario.password && usuario.password.trim() !== '') {
            // Se ingresó una nueva contraseña: la hasheamos con bcrypt
            passwordHashFinal = bcrypt.hashSync(usuario.password.trim(), 10);
        } else if (idx >= 0 && usuarios[idx].password) {
            // Editando usuario existente sin cambiar contraseña: se mantiene el hash actual
            passwordHashFinal = usuarios[idx].password;
        } else {
            return res.status(400).json({ error: 'La contraseña es obligatoria para nuevos usuarios.' });
        }

        const usuarioAguardar = {
            username: usuario.username.trim(),
            password: passwordHashFinal,
            panatech: {
                habilitado: !!(usuario.panatech && usuario.panatech.habilitado),
                permisos: {
                    nueva_orden: !!(usuario.panatech?.permisos?.nueva_orden),
                    busqueda: !!(usuario.panatech?.permisos?.busqueda),
                    stock: !!(usuario.panatech?.permisos?.stock),
                    informes: !!(usuario.panatech?.permisos?.informes)
                }
            },
            incanto: {
                habilitado: !!(usuario.incanto && usuario.incanto.habilitado),
                permisos: {
                    nueva_orden: !!(usuario.incanto?.permisos?.nueva_orden),
                    busqueda: !!(usuario.incanto?.permisos?.busqueda),
                    stock: !!(usuario.incanto?.permisos?.stock),
                    informes: !!(usuario.incanto?.permisos?.informes)
                }
            }
        };

        if (idx >= 0) {
            usuarios[idx] = usuarioAguardar;
        } else {
            usuarios.push(usuarioAguardar);
        }

        const ok = await guardarUsuarios(usuarios);
        if (!ok) throw new Error('Error al guardar en base de datos');

        res.json({
            success: true,
            usuario: {
                ...usuarioAguardar,
                password: '',
                tienePassword: true
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Eliminar usuario (Solo admin)
app.delete('/api/usuarios/:username', soloAdmin, async (req, res) => {
    const { username } = req.params;

    if ((username || '').toLowerCase().trim() === USUARIO_ADMIN) {
        return res.status(400).json({ error: 'No es posible eliminar al usuario administrador npanadisi.' });
    }

    try {
        let usuarios = await obtenerUsuarios();
        usuarios = usuarios.filter(u => (u.username || '').toLowerCase() !== (username || '').toLowerCase().trim());

        const ok = await guardarUsuarios(usuarios);
        if (!ok) throw new Error('Error al actualizar lista de usuarios');

        res.json({ success: true, mensaje: 'Usuario eliminado exitosamente' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Las fechas de la URL terminan dentro del HTML y del nombre del archivo: sólo se acepta AAAA-MM-DD
function fechaValida(valor) {
    return /^\d{4}-\d{2}-\d{2}$/.test(valor || '') ? valor : '';
}

function traerOrdenesPeriodo(marca, desde, hasta) {
    return traerTodo(() => {
        let query = soloPedidosDeMarca(supabase.from('ordenes').select(`*, orden_detalles(*, productos(*))`), marca);
        if (desde) query = query.gte('fecha', desde);
        if (hasta) query = query.lte('fecha', hasta);
        return query.order('id', { ascending: true });
    });
}

// Ruta Presentación Ejecutiva y Generador de PDF
app.get('/reporte-presentacion', autenticar, async (req, res) => {
    const desde = fechaValida(req.query.desde);
    const hasta = fechaValida(req.query.hasta);
    const marcaTarget = normalizarMarca(req.query.marca || req.marcaSesion);
    const usuarioTarget = req.usuario.username;

    if (!req.esAdmin && !permisosEnMarca(req, marcaTarget)?.informes) {
        return res.status(403).send(`
            <!DOCTYPE html>
            <html lang="es">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Acceso Restringido - Informes</title>
                <script src="https://cdn.tailwindcss.com"></script>
            </head>
            <body class="bg-slate-900 text-white min-h-screen flex items-center justify-center p-4">
                <div class="bg-slate-800 p-8 rounded-2xl shadow-2xl border border-slate-700 max-w-sm text-center space-y-4">
                    <div class="text-4xl">🚫</div>
                    <h1 class="text-xl font-bold text-rose-400">Acceso Restringido</h1>
                    <p class="text-xs text-slate-300">
                        No tenés permisos para visualizar los informes de <b class="uppercase">${marcaTarget}</b>.
                    </p>
                    <a href="/app.html?marca=${marcaTarget}" class="inline-block bg-slate-700 hover:bg-slate-600 text-white font-bold text-xs py-2.5 px-4 rounded-xl transition">
                        ← Volver al Registrador
                    </a>
                </div>
            </body>
            </html>
        `);
    }

    try {
        const ordenes = await traerOrdenesPeriodo(marcaTarget, desde, hasta);

        const html = generarHTMLPresentacion(ordenes || [], marcaTarget, desde, hasta, usuarioTarget);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
    } catch (err) {
        res.status(500).send(`Error al generar presentación: ${err.message}`);
    }
});

// API Exportar EXCEL Avanzado con Dashboard, KPIs, Rankings y Análisis Profundo
app.get('/api/ordenes/exportar', exigir(['informes']), async (req, res) => {
    const desde = fechaValida(req.query.desde);
    const hasta = fechaValida(req.query.hasta);
    const marcaTarget = req.marca;

    try {
        const ordenes = await traerOrdenesPeriodo(marcaTarget, desde, hasta);

        const workbook = await generarReporteVentasAvanzado(ordenes || [], marcaTarget, desde, hasta);

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=informe_ventas_${marcaTarget}_${desde || 'inicio'}_al_${hasta || 'hoy'}.xlsx`);

        await workbook.xlsx.write(res);
        res.end();
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

const PORT = process.env.PORT || 3000;

if (process.env.NODE_ENV !== 'production' || !process.env.VERCEL) {
    app.listen(PORT, () => console.log(`🚀 Servidor corriendo en puerto ${PORT}`));
}

module.exports = app;