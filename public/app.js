let carrito = [];
let params = new URLSearchParams(window.location.search);
if (!params.get('marca')) {
    window.location.href = '/';
}
let MARCA_ACTUAL = (params.get('marca') || '').toLowerCase();
// USUARIO_ACTUAL se carga desde el JWT via /api/me (no desde la URL)
let USUARIO_ACTUAL = 'cargando...';
let ultimasOrdenesMemoria = [];
let html5QrCodeScanner = null;
let ultimaOrdenGuardada = null;

// ==========================================
// CONFIGURACIÓN DE FECHA Y HORA (GMT-3 ARGENTINA)
// ==========================================
const TIMEZONE_ARG = 'America/Argentina/Buenos_Aires';

function getFechaLocalHoy() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: TIMEZONE_ARG,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date());
}

function getPrimerDiaMesLocal() {
    const ahora = new Date();
    const partes = new Intl.DateTimeFormat('es-AR', {
        timeZone: TIMEZONE_ARG,
        year: 'numeric',
        month: '2-digit'
    }).formatToParts(ahora);
    const year = partes.find(p => p.type === 'year').value;
    const month = partes.find(p => p.type === 'month').value;
    return `${year}-${month}-01`;
}

// ==========================================
// SESIÓN VENCIDA
// ==========================================
// Si el servidor responde 401 no se recarga la página, para no perder el pedido que se está cargando.
const fetchOriginal = window.fetch.bind(window);
window.fetch = async (...args) => {
    const res = await fetchOriginal(...args);
    if (res.status === 401) mostrarSesionVencida();
    return res;
};

function mostrarSesionVencida() {
    if (document.getElementById('avisoSesionVencida')) return;
    const aviso = document.createElement('div');
    aviso.id = 'avisoSesionVencida';
    aviso.style.zIndex = 100;
    aviso.className = 'fixed inset-0 bg-black/80 flex items-center justify-center p-4';
    aviso.innerHTML = `
        <div class="bg-slate-800 border border-slate-700 p-6 rounded-2xl max-w-sm w-full text-center space-y-4">
            <h3 class="text-base font-bold text-white">Tu sesión venció</h3>
            <p class="text-xs text-slate-300">Ingresá de nuevo en la pestaña que se abre, volvé acá y repetí la última acción. No se pierde lo que estabas cargando.</p>
            <a href="/login/${MARCA_ACTUAL === 'incanto' ? 'incanto' : 'panatech'}" target="_blank" class="block bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs py-3 rounded-xl">Ingresar</a>
            <button type="button" class="w-full bg-slate-700 hover:bg-slate-600 text-slate-200 font-bold text-xs py-3 rounded-xl">Ya ingresé, continuar</button>
        </div>`;
    aviso.querySelector('button').onclick = () => aviso.remove();
    document.body.appendChild(aviso);
}

// ==========================================
// INICIALIZACIÓN
// ==========================================
document.addEventListener('DOMContentLoaded', async () => {
    // Primero verificar sesión JWT — redirigir al login si no hay token válido
    try {
        const meRes = await fetchOriginal('/api/me');
        if (!meRes.ok) {
            // Sin sesión válida → redirigir al login de la marca
            window.location.href = `/login/${MARCA_ACTUAL}`;
            return;
        }
        const meData = await meRes.json();
        USUARIO_ACTUAL = meData.username || 'vendedor';
        ES_ADMIN = !!meData.esAdmin;
        PERMISOS_ACTUALES = meData.permisos || {};

        // Si el JWT es de otra marca, redirigir al login correcto
        if (meData.marca && meData.marca !== MARCA_ACTUAL) {
            window.location.href = `/login/${MARCA_ACTUAL}`;
            return;
        }
    } catch (err) {
        window.location.href = `/login/${MARCA_ACTUAL}`;
        return;
    }

    configurarMarcaUI();
    document.getElementById('fecha').value = getFechaLocalHoy();
    document.getElementById('vendedor').value = USUARIO_ACTUAL;
    cargarUltimasOrdenes();
    cargarMetricasHoy();
    actualizarColorEstado('Iniciado');

    // Inicializar fechas por defecto del modal de exportación (GMT-3)
    const hoyStr = getFechaLocalHoy();
    const primerDiaMes = getPrimerDiaMesLocal();
    if (document.getElementById('exportFechaInicio')) document.getElementById('exportFechaInicio').value = primerDiaMes;
    if (document.getElementById('exportFechaFin')) document.getElementById('exportFechaFin').value = hoyStr;
});

// ==========================================
// SISTEMA DE NOTIFICACIONES TOAST (Reemplaza alert)
// ==========================================
function showToast(mensaje, tipo = 'success') {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'pointer-events-auto flex items-center gap-2.5 p-3 rounded-xl shadow-2xl text-xs font-semibold text-white border toast-animate-in';

    let icon = '✅';
    let bgBorder = 'bg-slate-900/95 border-emerald-500/80 text-emerald-300';

    if (tipo === 'error') {
        icon = '❌';
        bgBorder = 'bg-slate-900/95 border-rose-500/80 text-rose-300';
    } else if (tipo === 'warning') {
        icon = '⚠️';
        bgBorder = 'bg-slate-900/95 border-amber-500/80 text-amber-300';
    } else if (tipo === 'info') {
        icon = 'ℹ️';
        bgBorder = 'bg-slate-900/95 border-sky-500/80 text-sky-300';
    }

    toast.className += ` ${bgBorder}`;
    toast.innerHTML = `
        <span class="text-base">${icon}</span>
        <span class="flex-1">${mensaje}</span>
    `;

    container.appendChild(toast);

    setTimeout(() => {
        toast.classList.remove('toast-animate-in');
        toast.classList.add('toast-animate-out');
        setTimeout(() => toast.remove(), 220);
    }, 3200);
}

// ==========================================
// Almacenamiento local de permisos del usuario actual
let PERMISOS_ACTUALES = {
    nueva_orden: false,
    busqueda: false,
    stock: false,
    informes: false
};
let ES_ADMIN = false;

// ==========================================
// CONFIGURACIÓN DE MARCA Y PERMISOS UI
// ==========================================
async function configurarMarcaUI() {
    const esIncanto = MARCA_ACTUAL === 'incanto';
    const logoImg = document.getElementById('brandLogo');
    const title = document.getElementById('brandTitle');
    const submitBtn = document.getElementById('submitBtn');
    const buscarBtn = document.getElementById('buscarBtn');
    const panelTitle = document.getElementById('panelUltimosTitle');
    const agregarLabel = document.getElementById('agregarProdLabel');

    const logoImgMob = document.getElementById('brandLogoMobile');
    const titleMob = document.getElementById('brandTitleMobile');

    if (esIncanto) {
        if (logoImg) logoImg.src = '/logos/incanto.png';
        if (logoImgMob) logoImgMob.src = '/logos/incanto.png';
        if (title) {
            title.textContent = 'INCANTO';
            title.className = 'text-xl font-black tracking-wider text-rose-500 leading-tight truncate';
        }
        if (titleMob) {
            titleMob.textContent = 'INCANTO';
            titleMob.className = 'md:hidden text-base font-black tracking-wider text-rose-500 leading-none';
        }
        if (submitBtn) submitBtn.className = 'flex-1 sm:flex-none bg-rose-600 hover:bg-rose-500 font-bold py-2.5 px-6 rounded-lg text-white shadow-lg transition text-center text-xs';
        if (buscarBtn) buscarBtn.className = 'bg-rose-600 hover:bg-rose-500 px-4 py-1.5 rounded-lg text-xs font-bold text-white transition shadow';
        if (panelTitle) panelTitle.className = 'text-xs font-bold tracking-wider text-rose-400 uppercase';
        if (agregarLabel) agregarLabel.className = 'block text-xs font-semibold text-rose-400 uppercase tracking-wider';
    } else {
        if (logoImg) logoImg.src = '/logos/panatech.png';
        if (logoImgMob) logoImgMob.src = '/logos/panatech.png';
        if (title) {
            title.textContent = 'PANATECH';
            title.className = 'text-xl font-black tracking-wider text-sky-400 leading-tight truncate';
        }
        if (titleMob) {
            titleMob.textContent = 'PANATECH';
            titleMob.className = 'md:hidden text-base font-black tracking-wider text-sky-400 leading-none';
        }
    }

    // Cargar permisos del servidor para este usuario y marca
    await cargarPermisosUsuario();
}

async function cargarPermisosUsuario() {
    try {
        // Los permisos vienen del JWT — el backend los devuelve sin necesitar ?usuario=
        const res = await fetch(`/api/permisos/mis-permisos`);
        if (res.ok) {
            const data = await res.json();
            PERMISOS_ACTUALES = data.permisos || {};
            ES_ADMIN = !!data.esAdmin;
            USUARIO_ACTUAL = data.username || USUARIO_ACTUAL;
        } else if (ES_ADMIN) {
            PERMISOS_ACTUALES = { nueva_orden: true, busqueda: true, stock: true, informes: true };
        }
    } catch (err) {
        console.error('Error al cargar permisos:', err);
        if (ES_ADMIN) {
            PERMISOS_ACTUALES = { nueva_orden: true, busqueda: true, stock: true, informes: true };
        }
    }

    aplicarPermisosEnUI();

    // Mostrar nombre de usuario en el sidebar
    const labelUsuario = document.getElementById('sideNavUsuarioLabel');
    if (labelUsuario) labelUsuario.textContent = USUARIO_ACTUAL;
}

// ── Cerrar sesión ────────────────────────────────────────────────────────────
async function cerrarSesion() {
    try {
        await fetch('/api/logout', { method: 'POST' });
    } catch (_) {}
    window.location.href = `/login/${MARCA_ACTUAL}`;
}

function aplicarPermisosEnUI() {
    const puedeNueva = ES_ADMIN || !!PERMISOS_ACTUALES.nueva_orden;
    const puedeBusqueda = ES_ADMIN || !!PERMISOS_ACTUALES.busqueda;
    const puedeStock = ES_ADMIN || !!PERMISOS_ACTUALES.stock;
    const puedeInformes = ES_ADMIN || !!PERMISOS_ACTUALES.informes;

    // 1. Botón de Nueva Orden
    const sideNavNueva = document.getElementById('sideNavNueva');
    const bottomNavNueva = document.getElementById('bottomNavNueva');
    if (sideNavNueva) sideNavNueva.style.display = puedeNueva ? 'flex' : 'none';
    if (bottomNavNueva) bottomNavNueva.style.display = puedeNueva ? 'flex' : 'none';

    // 2. Botón de Búsqueda
    const sideNavBusqueda = document.getElementById('sideNavBusqueda');
    const bottomNavBusqueda = document.getElementById('bottomNavBusqueda');
    if (sideNavBusqueda) sideNavBusqueda.style.display = puedeBusqueda ? 'flex' : 'none';
    if (bottomNavBusqueda) bottomNavBusqueda.style.display = puedeBusqueda ? 'flex' : 'none';

    // 3. Botón de Stock / Precios
    const sideStockBtn = document.getElementById('sideNavStock') || document.querySelector('aside button[onclick*="abrirModalStock"]');
    const bottomStockBtn = document.getElementById('bottomNavStock') || document.querySelector('nav button[onclick*="abrirModalStock"]');
    if (sideStockBtn) sideStockBtn.style.display = puedeStock ? 'flex' : 'none';
    if (bottomStockBtn) bottomStockBtn.style.display = puedeStock ? 'flex' : 'none';

    // 4. Botón de Informes
    const btnInformes = document.getElementById('btnMenuInformes');
    const bottomNavInformes = document.getElementById('bottomNavInformes');
    if (btnInformes) {
        if (puedeInformes) btnInformes.classList.remove('hidden');
        else btnInformes.classList.add('hidden');
    }
    if (bottomNavInformes) {
        if (puedeInformes) bottomNavInformes.classList.remove('hidden');
        else bottomNavInformes.classList.add('hidden');
    }

    // 5. Botón de Menú Usuarios (SOLO para npanadisi)
    const btnMenuUsuarios = document.getElementById('btnMenuUsuarios');
    const bottomNavUsuarios = document.getElementById('bottomNavUsuarios');
    if (btnMenuUsuarios) {
        if (ES_ADMIN) btnMenuUsuarios.classList.remove('hidden');
        else btnMenuUsuarios.classList.add('hidden');
    }
    if (bottomNavUsuarios) {
        if (ES_ADMIN) bottomNavUsuarios.classList.remove('hidden');
        else bottomNavUsuarios.classList.add('hidden');
    }

    // Lógica de redirección de sección inicial según permisos:
    if (!puedeNueva && SECCION_ACTUAL === 'nueva') {
        cambiarSeccion('nueva');
    }
}

function usuarioTienePermisoInformes() {
    return ES_ADMIN || !!PERMISOS_ACTUALES.informes;
}

// ==========================================
// MINI-DASHBOARD DE MÉTRICAS DIARIAS
// ==========================================
async function cargarMetricasHoy() {
    try {
        const res = await fetch(`/api/metricas/hoy?marca=${MARCA_ACTUAL}`);
        const data = await res.json();

        const elVentas = document.getElementById('kpiVentasHoy');
        const elOrdenes = document.getElementById('kpiOrdenesHoy');
        const elEnvios = document.getElementById('kpiEnviosPendientes');

        if (elVentas) elVentas.textContent = `$${(parseFloat(data.totalVentas) || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        if (elOrdenes) elOrdenes.textContent = data.cantOrdenes || 0;
        if (elEnvios) elEnvios.textContent = data.enviosPendientes || 0;
    } catch (err) {
        console.error('Error al cargar métricas del día:', err);
    }
}

// ==========================================
// UTILIDADES (Debounce & Formateo)
// ==========================================
function escapeHtml(texto) {
    if (!texto) return '';
    return String(texto)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function debounce(func, wait) {
    let timeout;
    return function(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), wait);
    };
}

function actualizarColorEstado(valor) {
    const select = document.getElementById('estado_pedido');
    if (!select) return;

    select.className = "w-full rounded-lg p-2 text-xs font-bold focus:outline-none transition-colors border ";
    
    if (valor === 'Iniciado') {
        select.className += "bg-amber-950/80 border-amber-700 text-amber-300";
    } else if (valor === 'Abonado') {
        select.className += "bg-blue-950/80 border-blue-700 text-blue-300";
    } else if (valor === 'Preparado') {
        select.className += "bg-purple-950/80 border-purple-700 text-purple-300";
    } else if (valor === 'Finalizado') {
        select.className += "bg-emerald-950/80 border-emerald-700 text-emerald-300";
    } else if (valor === 'Cancelado') {
        select.className += "bg-rose-950/80 border-rose-700 text-rose-300";
    }
}

function toggleEnvioFields() {
    const modo = document.getElementById('modo_entrega').value;
    const envioFields = document.getElementById('envioFields');
    if (modo === 'Envio') {
        envioFields.classList.remove('hidden');
    } else {
        envioFields.classList.add('hidden');
        document.getElementById('costo_envio').value = 0;
        const chkP = document.getElementById('chk_prod_abonado');
        const chkT = document.getElementById('chk_abonado_total');
        if (chkP) chkP.checked = false;
        if (chkT) chkT.checked = false;
        calcularTotal();
    }
}

function seleccionarPagoEnvio(idSeleccionado) {
    const chkProd = document.getElementById('chk_prod_abonado');
    const chkTotal = document.getElementById('chk_abonado_total');

    if (idSeleccionado === 'chk_prod_abonado' && chkProd.checked) {
        chkTotal.checked = false;
    } else if (idSeleccionado === 'chk_abonado_total' && chkTotal.checked) {
        chkProd.checked = false;
        const estSelect = document.getElementById('estado_pedido');
        if (estSelect && estSelect.value === 'Iniciado') {
            estSelect.value = 'Abonado';
            actualizarColorEstado('Abonado');
        }
    }
}

function formatearFechaVista(fechaRaw) {
    if (!fechaRaw) return 'S/D';
    const fechaLimpia = fechaRaw.split('T')[0];
    const partes = fechaLimpia.split('-');
    if (partes.length === 3) {
        return `${partes[2]}/${partes[1]}/${partes[0]}`;
    }
    return fechaLimpia;
}

// ==========================================
// WHATSAPP CLIENTE & CADETE
// ==========================================
function abrirWhatsAppCliente() {
    const rawTel = document.getElementById('cliente_telefono').value;
    if (!rawTel || rawTel.trim() === '') {
        showToast('Ingresá un número de teléfono primero.', 'warning');
        return;
    }

    let numLimpio = rawTel.replace(/\D/g, '');
    if (!numLimpio.startsWith('54')) {
        numLimpio = '54' + numLimpio;
    }

    window.open(`https://wa.me/${numLimpio}`, '_blank');
}

function enviarWhatsappCadete() {
    const cliente = document.getElementById('cliente_nombre').value || 'Sin especificar';
    const direccion = document.getElementById('direccion_envio').value || 'Sin especificar';
    const horario = document.getElementById('horario_envio').value || 'Sin especificar';
    const telefono = document.getElementById('cliente_telefono').value || 'Sin especificar';
    const metodoPago = document.getElementById('metodo_pago').value || 'Sin especificar';
    const observaciones = document.getElementById('observaciones').value || 'Sin observaciones';
    
    const subtotal = carrito.reduce((acc, item) => acc + (item.precio * item.cantidad), 0);
    const costoEnvio = parseFloat(document.getElementById('costo_envio').value) || 0;
    const totalPedido = subtotal + costoEnvio;

    let estadoPagoTexto = "";
    const chkTotal = document.getElementById('chk_abonado_total');
    const chkProd = document.getElementById('chk_prod_abonado');

    if (chkTotal && chkTotal.checked) {
        estadoPagoTexto = " (ABONADO EL TOTAL)";
    } else if (chkProd && chkProd.checked) {
        estadoPagoTexto = " (PRODUCTO ABONADO, COBRAR SOLO ENVÍO)";
    }

    const mensaje = `🛵 *--- Nuevo envio ---*\n` +
                    `👤 *Nombre Cliente:* ${cliente}\n` +
                    `📍 *Direccion Envio:* ${direccion}\n` +
                    `🕒 *Horario:* ${horario}\n` +
                    `📞 *Telefono Cliente:* ${telefono}\n` +
                    `💳 *Metodo de Pago:* ${metodoPago}${estadoPagoTexto}\n` +
                    `📝 *Observaciones:* ${observaciones}\n` +
                    `💰 *TOTAL PEDIDO:* $${totalPedido.toFixed(2)} ($${costoEnvio.toFixed(2)} Costo Envio)`;

    const cadeteInput = document.getElementById('cadete').value.trim();
    let numCadeteLimpio = cadeteInput.replace(/\D/g, '');

    if (numCadeteLimpio.length >= 8) {
        if (!numCadeteLimpio.startsWith('54')) {
            numCadeteLimpio = '54' + numCadeteLimpio;
        }
        window.open(`https://wa.me/${numCadeteLimpio}?text=${encodeURIComponent(mensaje)}`, '_blank');
    } else {
        window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(mensaje)}`, '_blank');
    }
}

// ==========================================
// BÚSQUEDA DE PRODUCTOS CON DEBOUNCE Y STOCK
// ==========================================
let PRODUCTOS_BUSQUEDA_ACTUAL = [];
const onProdSearchInput = debounce((val) => buscarProductos(val), 250);

async function buscarProductos(query) {
    const resDiv = document.getElementById('prodResults');
    if (!query || query.trim().length === 0) {
        resDiv.classList.add('hidden');
        return;
    }

    try {
        const res = await fetch(`/api/productos/buscar?q=${encodeURIComponent(query)}&marca=${MARCA_ACTUAL}`);
        const productos = await res.json();
        PRODUCTOS_BUSQUEDA_ACTUAL = Array.isArray(productos) ? productos : [];

        if (!PRODUCTOS_BUSQUEDA_ACTUAL || PRODUCTOS_BUSQUEDA_ACTUAL.length === 0) {
            resDiv.innerHTML = '<div class="p-3 text-xs text-slate-400 italic text-center">No se encontraron productos</div>';
        } else {
            resDiv.innerHTML = PRODUCTOS_BUSQUEDA_ACTUAL.map((p, idx) => {
                const stockNum = parseInt(p.stock) || 0;
                let stockBadge = `<span class="text-[10px] text-slate-400">Stock: ${stockNum}</span>`;
                if (stockNum <= 0) {
                    stockBadge = `<span class="text-[9px] bg-rose-950/80 text-rose-300 border border-rose-800 px-1.5 py-0.5 rounded font-bold">❌ Sin stock</span>`;
                } else if (stockNum <= 2) {
                    stockBadge = `<span class="text-[9px] bg-amber-950/80 text-amber-300 border border-amber-800 px-1.5 py-0.5 rounded font-bold">⚠️ Poco stock: ${stockNum}</span>`;
                }

                const tieneImg = p.imagen_url && p.imagen_url !== '/img/no-image.svg' && !p.imagen_url.includes('no-image');
                const imgHtml = tieneImg
                    ? `<img src="${p.imagen_url}" alt="${escapeHtml(p.nombre)}" loading="lazy" onerror="this.onerror=null;this.src='/img/no-image.svg';" class="w-10 h-10 rounded-lg object-contain bg-slate-950 border border-slate-700 shrink-0 p-0.5 shadow">`
                    : `<div class="w-10 h-10 rounded-lg bg-slate-900 border border-slate-700/80 flex items-center justify-center text-slate-500 text-xs shrink-0 shadow">📷</div>`;

                const tieneVar = p.variante && p.variante.trim() !== '' && p.variante.toLowerCase() !== 'única' && p.variante.toLowerCase() !== 'unica';
                const varBadge = tieneVar
                    ? `<span class="bg-indigo-950/90 text-indigo-300 border border-indigo-700/80 px-1.5 py-0.5 rounded text-[10px] font-bold flex items-center gap-1 shadow-sm">🎨 ${escapeHtml(p.variante)}</span>`
                    : `<span class="text-[10px] text-slate-400">Var: ${escapeHtml(p.variante || 'N/A')}</span>`;

                return `
                <div onclick="seleccionarProductoPorIndex(${idx})" class="p-2.5 hover:bg-slate-700/80 cursor-pointer border-b border-slate-700/50 last:border-b-0 flex items-center justify-between gap-3 transition">
                    <div class="flex items-center gap-3 min-w-0">
                        ${imgHtml}
                        <div class="min-w-0">
                            <div class="text-xs font-bold text-white truncate" title="${escapeHtml(p.nombre)}">${escapeHtml(p.nombre)}</div>
                            <div class="flex items-center gap-2 mt-0.5 flex-wrap">
                                ${varBadge}
                                ${p.codigo_sku ? `<span class="text-[10px] text-slate-400 font-mono">${escapeHtml(p.codigo_sku)}</span><span class="text-slate-500 text-[10px]">•</span>` : ''}
                                ${stockBadge}
                            </div>
                        </div>
                    </div>
                    <div class="text-right shrink-0">
                        <div class="text-xs font-extrabold text-emerald-400">$${parseFloat(p.precio).toFixed(2)}</div>
                    </div>
                </div>
            `;
            }).join('');
        }
        resDiv.classList.remove('hidden');
    } catch (err) {
        console.error(err);
    }
}

function seleccionarProductoPorIndex(idx) {
    const p = PRODUCTOS_BUSQUEDA_ACTUAL[idx];
    if (p) seleccionarProducto(p);
}

function seleccionarProducto(p) {
    const existe = carrito.find(item => item.id === p.id);
    if (existe) {
        existe.cantidad += 1;
        showToast(`Sumado: ${p.nombre} (x${existe.cantidad})`, 'info');
    } else {
        carrito.push({
            id: p.id,
            nombre: p.nombre,
            variante: p.variante,
            codigo_sku: p.codigo_sku || '',
            imagen_url: p.imagen_url || '/img/no-image.svg',
            precio: parseFloat(p.precio),
            cantidad: 1
        });
        const detalleVar = (p.variante && p.variante !== 'Única') ? ` (${p.variante})` : '';
        showToast(`Agregado: ${p.nombre}${detalleVar}`, 'success');
    }
    document.getElementById('prodSearch').value = '';
    document.getElementById('prodResults').classList.add('hidden');
    renderCarrito();
}

function renderCarrito() {
    const container = document.getElementById('carritoContainer');
    if (carrito.length === 0) {
        container.innerHTML = '<p class="text-xs text-slate-500 italic py-1">No hay productos seleccionados.</p>';
        calcularTotal();
        return;
    }

    container.innerHTML = carrito.map((item, index) => {
        const tieneImg = item.imagen_url && item.imagen_url !== '/img/no-image.svg' && !item.imagen_url.includes('no-image');
        const imgHtml = tieneImg
            ? `<img src="${item.imagen_url}" alt="${escapeHtml(item.nombre)}" loading="lazy" onerror="this.onerror=null;this.src='/img/no-image.svg';" class="w-11 h-11 rounded-lg object-contain bg-slate-950 border border-slate-700/80 shrink-0 p-0.5 shadow">`
            : `<div class="w-11 h-11 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-center text-slate-600 text-xs shrink-0 shadow">📷</div>`;

        const tieneVar = item.variante && item.variante.trim() !== '' && item.variante.toLowerCase() !== 'única' && item.variante.toLowerCase() !== 'unica';
        const varBadge = tieneVar
            ? `<span class="bg-indigo-950/80 text-indigo-300 border border-indigo-700/60 px-1.5 py-0.5 rounded text-[10px] font-bold flex items-center gap-1 shadow-sm">🎨 ${escapeHtml(item.variante)}</span>`
            : (item.variante ? `<span class="text-[10px] text-slate-400">Var: ${escapeHtml(item.variante)}</span>` : '');

        return `
        <div class="flex items-center justify-between bg-slate-900/90 p-2.5 rounded-xl border border-slate-700/80 text-xs gap-3 transition hover:border-slate-600 shadow-sm">
            <div class="flex items-center gap-3 min-w-0 flex-1">
                ${imgHtml}
                <div class="min-w-0 flex-1">
                    <div class="font-bold text-white truncate" title="${escapeHtml(item.nombre)}">${escapeHtml(item.nombre)}</div>
                    <div class="flex items-center gap-2 mt-0.5 flex-wrap">
                        ${varBadge}
                        ${item.codigo_sku ? `<span class="text-[10px] text-slate-400 font-mono">${escapeHtml(item.codigo_sku)}</span>` : ''}
                        <span class="text-[10px] text-slate-400 font-medium">($${parseFloat(item.precio).toFixed(2)} c/u)</span>
                    </div>
                </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                <input type="number" min="1" value="${item.cantidad}" onchange="cambiarCantidad(${index}, this.value)" class="w-12 bg-slate-800 border border-slate-600 rounded px-1.5 py-1 text-center font-bold text-white focus:outline-none focus:border-amber-500">
                <div class="font-extrabold text-emerald-400 w-20 text-right">$${(item.precio * item.cantidad).toFixed(2)}</div>
                <button type="button" onclick="eliminarDelCarrito(${index})" class="text-rose-400 hover:text-rose-300 font-bold p-1 hover:bg-rose-950/40 rounded transition" title="Quitar">✕</button>
            </div>
        </div>
        `;
    }).join('');

    calcularTotal();
}

function cambiarCantidad(index, val) {
    const c = parseInt(val);
    if (c > 0) {
        carrito[index].cantidad = c;
        renderCarrito();
    }
}

function eliminarDelCarrito(index) {
    carrito.splice(index, 1);
    renderCarrito();
}

function calcularTotal() {
    const subtotal = carrito.reduce((acc, item) => acc + (item.precio * item.cantidad), 0);
    const costoEnvio = parseFloat(document.getElementById('costo_envio').value) || 0;
    const total = subtotal + costoEnvio;
    document.getElementById('totalLabel').textContent = `$${total.toFixed(2)}`;
}

// ==========================================
// GUARDAR Y GESTIONAR ÓRDENES
// ==========================================
async function guardarOrden(e) {
    e.preventDefault();

    if (carrito.length === 0) {
        showToast('Debes agregar al menos un producto al pedido.', 'warning');
        return;
    }

    const ordenId = document.getElementById('ordenId').value;
    const subtotal = carrito.reduce((acc, item) => acc + (item.precio * item.cantidad), 0);
    const costoEnvio = parseFloat(document.getElementById('costo_envio').value) || 0;

    let pago_envio = null;
    if (document.getElementById('chk_abonado_total')?.checked) {
        pago_envio = 'ABONADO_TOTAL';
    } else if (document.getElementById('chk_prod_abonado')?.checked) {
        pago_envio = 'PRODUCTO_ABONADO';
    }

    const payload = {
        fecha: document.getElementById('fecha').value,
        vendedor: document.getElementById('vendedor').value,
        cliente_nombre: document.getElementById('cliente_nombre').value,
        cliente_telefono: document.getElementById('cliente_telefono').value,
        observaciones: document.getElementById('observaciones').value,
        modo_entrega: document.getElementById('modo_entrega').value,
        cadete: document.getElementById('cadete').value,
        direccion_envio: document.getElementById('direccion_envio').value,
        costo_envio: costoEnvio,
        horario_envio: document.getElementById('horario_envio').value,
        estado: document.getElementById('estado_pedido').value,
        metodo_pago: document.getElementById('metodo_pago').value,
        productos: carrito,
        total: subtotal + costoEnvio,
        marca: MARCA_ACTUAL,
        pago_envio: pago_envio
    };

    try {
        let url = '/api/ordenes';
        let method = 'POST';

        if (ordenId) {
            url = `/api/ordenes/${ordenId}`;
            method = 'PUT';
        }

        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await res.json();

        if (data.success) {
            avisarEstadoStockWeb(data.stockWeb);
            if (!ordenId) {
                document.getElementById('modalNumOrden').textContent = data.numero_orden;
                ultimaOrdenGuardada = { ...payload, numero_orden: data.numero_orden };
                document.getElementById('modalExito').classList.remove('hidden');
                showToast(`¡Orden ${data.numero_orden} registrada con éxito!`, 'success');
            } else {
                showToast('Orden actualizada correctamente.', 'success');
            }
            limpiarFormulario();
            cargarUltimasOrdenes();
            cargarMetricasHoy();
        } else {
            showToast('Error: ' + (data.error || 'No se pudo guardar la orden.'), 'error');
        }
    } catch (err) {
        showToast('Error al conectar con el servidor.', 'error');
    }
}

async function buscarOrden() {
    const input = document.getElementById('buscarOrdenInput').value;
    if (!input) return;

    try {
        const res = await fetch(`/api/ordenes/buscar/${encodeURIComponent(input)}?marca=${MARCA_ACTUAL}`);
        const data = await res.json();

        if (res.status === 403) {
            showToast(data.error, 'error');
            return;
        }

        if (!res.ok || !data) {
            showToast('Orden no encontrada.', 'warning');
            return;
        }

        document.getElementById('ordenId').value = data.id;
        
        if (data.fecha) {
            const fechaLimpia = data.fecha.split('T')[0];
            document.getElementById('fecha').value = fechaLimpia;
        }

        document.getElementById('vendedor').value = data.vendedor || USUARIO_ACTUAL;
        document.getElementById('cliente_nombre').value = data.cliente_nombre || '';
        document.getElementById('cliente_telefono').value = data.cliente_telefono || '';
        document.getElementById('observaciones').value = data.observaciones || '';
        document.getElementById('modo_entrega').value = data.modo_entrega || 'Retiro';
        document.getElementById('cadete').value = data.cadete || '';
        document.getElementById('direccion_envio').value = data.direccion_envio || '';
        document.getElementById('costo_envio').value = data.costo_envio || 0;
        document.getElementById('horario_envio').value = data.horario_envio || '';
        
        const est = data.estado || 'Iniciado';
        document.getElementById('estado_pedido').value = est;
        actualizarColorEstado(est);

        document.getElementById('metodo_pago').value = data.metodo_pago || 'Sin especificar';

        const submitBtn = document.getElementById('submitBtn');
        if (submitBtn) {
            submitBtn.textContent = 'Actualizar Orden';
        }

        toggleEnvioFields();

        // Restaurar estado de pago de envío
        const chkProd = document.getElementById('chk_prod_abonado');
        const chkTotal = document.getElementById('chk_abonado_total');
        if (chkProd) chkProd.checked = (data.pago_envio === 'PRODUCTO_ABONADO');
        if (chkTotal) chkTotal.checked = (data.pago_envio === 'ABONADO_TOTAL');

        carrito = (data.orden_detalles || []).map(d => {
            const prodLocal = (typeof CATALOGO_PRODUCTOS !== 'undefined' && Array.isArray(CATALOGO_PRODUCTOS)) ? CATALOGO_PRODUCTOS.find(p => p.id === d.producto_id) : null;
            return {
                id: d.producto_id,
                nombre: (d.productos && d.productos.nombre) ? d.productos.nombre : 'Producto',
                variante: d.productos ? d.productos.variante : '',
                codigo_sku: d.productos ? (d.productos.codigo_sku || '') : (prodLocal?.codigo_sku || ''),
                imagen_url: (d.productos && d.productos.imagen_url) || prodLocal?.imagen_url || '/img/no-image.svg',
                precio: parseFloat(d.precio_unitario),
                cantidad: d.cantidad
            };
        });

        renderCarrito();
        showToast(`Orden ${data.numero_orden} cargada en formulario.`, 'info');
    } catch (err) {
        showToast('Error al buscar la orden.', 'error');
    }
}

// ==========================================
// LISTADO DE ÓRDENES Y ACCIONES RÁPIDAS (CON DESPLEGABLE EN MÓVIL)
// ==========================================
function toggleListaPedidosMovil() {
    if (window.innerWidth >= 1024) return;
    const container = document.getElementById('contenedorListaPedidosMovil');
    const icono = document.getElementById('iconoDesplegableMovil');
    if (!container) return;

    if (container.classList.contains('hidden')) {
        container.classList.remove('hidden');
        if (icono) icono.innerHTML = '📋 Ocultar ▲';
        // Scroll suave hacia la lista al abrir
        container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
        container.classList.add('hidden');
        if (icono) icono.innerHTML = '📋 Ver Pedidos ▼';
    }
}

function sincronizarFiltroMovil(val) {
    const filtroDesk = document.getElementById('filtroEstadoLista');
    if (filtroDesk) filtroDesk.value = val;
    cargarUltimasOrdenes();
}

function filtrarEnviosPendientes() {
    const filtroDesk = document.getElementById('filtroEstadoLista');
    const filtroMovil = document.getElementById('filtroEstadoListaMovil');
    if (filtroDesk) filtroDesk.value = 'ENVIOS_PENDIENTES';
    if (filtroMovil) filtroMovil.value = 'ENVIOS_PENDIENTES';

    // En móvil, desplegar la lista si está oculta
    if (window.innerWidth < 1024) {
        const container = document.getElementById('contenedorListaPedidosMovil');
        const icono = document.getElementById('iconoDesplegableMovil');
        if (container && container.classList.contains('hidden')) {
            container.classList.remove('hidden');
            if (icono) icono.innerHTML = '📋 Ocultar ▲';
        }
        container?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    showToast('Filtrando envíos a domicilio pendientes...', 'info');
    cargarUltimasOrdenes();
}

// ==========================================
// NAVEGACIÓN ENTRE PANTALLAS (Desktop & Móvil)
// ==========================================
let SECCION_ACTUAL = 'nueva';

function cambiarSeccion(seccion) {
    const esIncanto = MARCA_ACTUAL === 'incanto';
    const puedeStock = ES_ADMIN || !!PERMISOS_ACTUALES.stock;
    const puedeInformes = ES_ADMIN || !!PERMISOS_ACTUALES.informes;
    const puedeNueva = ES_ADMIN || !!PERMISOS_ACTUALES.nueva_orden;
    const puedeBusqueda = ES_ADMIN || !!PERMISOS_ACTUALES.busqueda;
    const puedeUsuarios = ES_ADMIN || (USUARIO_ACTUAL || '').toLowerCase().trim() === 'npanadisi';

    // Validar permisos de la sección solicitada
    if (seccion === 'usuarios' && !puedeUsuarios) seccion = 'nueva';
    if (seccion === 'informes' && !puedeInformes) seccion = 'nueva';
    if (seccion === 'stock' && !puedeStock) seccion = 'nueva';
    if (seccion === 'busqueda' && !puedeBusqueda) seccion = 'nueva';
    if (seccion === 'nueva' && !puedeNueva) {
        if (puedeBusqueda) seccion = 'busqueda';
        else if (puedeStock) seccion = 'stock';
        else if (puedeInformes) seccion = 'informes';
        else seccion = 'sin_permisos';
    }

    SECCION_ACTUAL = seccion;

    // Referencias a todas las secciones del cuerpo principal
    const secciones = {
        nueva: document.getElementById('seccionNuevaOrden'),
        busqueda: document.getElementById('seccionBusquedaOrdenes'),
        sin_permisos: document.getElementById('seccionSinPermisos'),
        stock: document.getElementById('seccionStock'),
        informes: document.getElementById('seccionInformes'),
        usuarios: document.getElementById('seccionUsuarios')
    };

    // Alternar visibilidad de las pantallas (SPA completo)
    Object.keys(secciones).forEach(key => {
        const el = secciones[key];
        if (el) {
            if (key === seccion) el.classList.remove('hidden');
            else el.classList.add('hidden');
        }
    });

    // Control de KPIs superiores: visibles únicamente en Nueva y Búsqueda
    const kpisSuperiores = document.getElementById('contenedorKpisSuperiores');
    if (kpisSuperiores) {
        if (seccion === 'nueva' || seccion === 'busqueda') kpisSuperiores.classList.remove('hidden');
        else kpisSuperiores.classList.add('hidden');
    }

    // Estilos dinámicos para los botones de navegación
    const bgActivo = esIncanto ? 'bg-rose-600' : 'bg-sky-600';
    const textActivo = esIncanto ? 'text-rose-400' : 'text-sky-400';

    const sideBtns = {
        nueva: document.getElementById('sideNavNueva'),
        busqueda: document.getElementById('sideNavBusqueda'),
        stock: document.getElementById('sideNavStock'),
        informes: document.getElementById('btnMenuInformes'),
        usuarios: document.getElementById('btnMenuUsuarios')
    };

    const bottomBtns = {
        nueva: document.getElementById('bottomNavNueva'),
        busqueda: document.getElementById('bottomNavBusqueda'),
        stock: document.getElementById('bottomNavStock'),
        informes: document.getElementById('bottomNavInformes'),
        usuarios: document.getElementById('bottomNavUsuarios')
    };

    // Estilos del menú lateral Desktop
    const classInactivoSide = "w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-semibold text-slate-300 hover:text-white hover:bg-slate-700/70 transition border border-transparent";
    if (sideBtns.nueva) sideBtns.nueva.className = seccion === 'nueva' ? `w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold transition ${bgActivo} text-white shadow-lg` : classInactivoSide;
    if (sideBtns.busqueda) sideBtns.busqueda.className = seccion === 'busqueda' ? `w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold transition ${bgActivo} text-white shadow-lg` : classInactivoSide;
    if (sideBtns.stock) sideBtns.stock.className = seccion === 'stock' ? `w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold transition bg-amber-600 text-white shadow-lg` : "w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold text-amber-400 hover:bg-slate-700/70 transition border border-amber-500/20 bg-slate-900/40";
    if (sideBtns.informes) sideBtns.informes.className = seccion === 'informes' ? `w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold transition bg-emerald-600 text-white shadow-lg` : "w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold text-emerald-300 hover:bg-slate-700/70 transition border border-emerald-500/30 bg-emerald-950/40";
    if (sideBtns.usuarios) sideBtns.usuarios.className = seccion === 'usuarios' ? `w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold transition bg-violet-600 text-white shadow-lg` : "w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold text-violet-300 hover:bg-slate-700/70 transition border border-violet-500/40 bg-violet-950/40";

    // Estilos de la barra inferior Móvil
    const classInactivoBottom = "flex flex-col items-center justify-center py-1 px-3 rounded-xl transition text-slate-400 hover:text-slate-200";
    if (bottomBtns.nueva) bottomBtns.nueva.className = seccion === 'nueva' ? `flex flex-col items-center justify-center py-1 px-3 rounded-xl transition ${textActivo} font-bold` : classInactivoBottom;
    if (bottomBtns.busqueda) bottomBtns.busqueda.className = seccion === 'busqueda' ? `flex flex-col items-center justify-center py-1 px-3 rounded-xl transition ${textActivo} font-bold` : classInactivoBottom;
    if (bottomBtns.stock) bottomBtns.stock.className = seccion === 'stock' ? `flex flex-col items-center justify-center py-1 px-3 rounded-xl transition text-amber-400 font-bold` : classInactivoBottom;
    if (bottomBtns.informes) bottomBtns.informes.className = seccion === 'informes' ? `flex flex-col items-center justify-center py-1 px-3 rounded-xl transition text-emerald-400 font-bold` : classInactivoBottom;
    if (bottomBtns.usuarios) bottomBtns.usuarios.className = seccion === 'usuarios' ? `flex flex-col items-center justify-center py-1 px-3 rounded-xl transition text-violet-400 font-bold` : classInactivoBottom;

    // Los estilos de arriba reemplazan todas las clases: volver a ocultar lo que no corresponde
    [sideBtns.informes, bottomBtns.informes].forEach(b => b && b.classList.toggle('hidden', !puedeInformes));
    [sideBtns.usuarios, bottomBtns.usuarios].forEach(b => b && b.classList.toggle('hidden', !puedeUsuarios));

    // Disparadores específicos por sección
    if (seccion === 'busqueda') {
        ejecutarBusquedaAvanzada();
    } else if (seccion === 'stock') {
        configurarEncabezadoStock();
        cargarCatalogoProductos();
    } else if (seccion === 'usuarios') {
        cancelarEdicionUsuario();
        cargarListaUsuarios();
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function irABusquedaConFiltro(estado) {
    cambiarSeccion('busqueda');
    const selectEstado = document.getElementById('filtroBusquedaEstado');
    if (selectEstado) {
        selectEstado.value = estado;
    }
    ejecutarBusquedaAvanzada();
}

function renderizarTarjetaOrden(o) {
    let colorBorder = 'border-amber-700/60 bg-amber-950/30';
    let colorTexto = 'text-amber-400';
    if (o.estado === 'Abonado') { colorBorder = 'border-blue-700/60 bg-blue-950/30'; colorTexto = 'text-blue-400'; }
    if (o.estado === 'Preparado') { colorBorder = 'border-purple-700/60 bg-purple-950/30'; colorTexto = 'text-purple-400'; }
    if (o.estado === 'Finalizado') { colorBorder = 'border-emerald-700/60 bg-emerald-950/30'; colorTexto = 'text-emerald-400'; }
    if (o.estado === 'Cancelado') { colorBorder = 'border-rose-700/60 bg-rose-950/30'; colorTexto = 'text-rose-400'; }

    const vendedorTxt = o.vendedor ? `• 👤 ${escapeHtml(o.vendedor)}` : '';
    const telefonoTxt = o.cliente_telefono ? `• 📞 ${escapeHtml(o.cliente_telefono)}` : '';

    return `
        <div class="p-3 bg-slate-900/90 hover:bg-slate-900 rounded-xl border ${colorBorder} transition flex flex-col justify-between gap-2 text-xs group shadow-sm">
            <div class="cursor-pointer" onclick="cargarOrdenEnFormulario('${o.numero_orden}')">
                <div class="flex justify-between items-start gap-2">
                    <div>
                        <div class="font-black text-white flex items-center gap-1.5 flex-wrap">
                            <span class="text-sm font-black tracking-wide">${o.numero_orden}</span>
                            <span class="font-bold text-slate-200 text-xs truncate max-w-[170px]">${escapeHtml(o.cliente_nombre || 'Cliente S/D')}</span>
                        </div>
                        <div class="text-[10px] text-slate-400 flex items-center gap-1.5 mt-1 flex-wrap">
                            <span>📅 ${formatearFechaVista(o.fecha)}</span>
                            <span>${o.modo_entrega === 'Envio' ? '🛵 Envío' : '🛍️ Retiro'}</span>
                            <span>${vendedorTxt}</span>
                            <span>${telefonoTxt}</span>
                        </div>
                    </div>
                    <div class="text-right whitespace-nowrap">
                        <div class="font-extrabold text-emerald-400 text-sm sm:text-base">$${parseFloat(o.total || 0).toFixed(2)}</div>
                        <span class="text-[9px] uppercase font-bold text-slate-400 block">${escapeHtml(o.metodo_pago || 'S/D')}</span>
                    </div>
                </div>

                ${o.observaciones ? `
                    <div class="text-[10px] text-slate-400 italic bg-slate-950/50 p-1.5 rounded mt-1.5 line-clamp-1 border border-slate-800">
                        📝 ${escapeHtml(o.observaciones)}
                    </div>
                ` : ''}
            </div>

            <!-- Fila de Acciones Rápidas: Selector de Estado e Impresión Directa -->
            <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-800">
                <div class="flex items-center gap-1.5">
                    <span class="text-[10px] text-slate-400 font-semibold">Estado:</span>
                    <select onchange="cambiarEstadoRapido(${o.id}, this.value)" class="bg-slate-800 border border-slate-700 text-[10px] font-bold ${colorTexto} rounded-md px-2 py-1 focus:outline-none">
                        <option value="Iniciado" ${o.estado === 'Iniciado' ? 'selected' : ''}>🟡 Iniciado</option>
                        <option value="Abonado" ${o.estado === 'Abonado' ? 'selected' : ''}>🔵 Abonado</option>
                        <option value="Preparado" ${o.estado === 'Preparado' ? 'selected' : ''}>🟣 Preparado</option>
                        <option value="Finalizado" ${o.estado === 'Finalizado' ? 'selected' : ''}>🟢 Finalizado</option>
                        <option value="Cancelado" ${o.estado === 'Cancelado' ? 'selected' : ''}>🔴 Cancelado</option>
                    </select>
                </div>

                <div class="flex items-center gap-1.5">
                    <button type="button" onclick="imprimirEtiquetaDirecta(${escapeHtml(JSON.stringify(o))})" title="Imprimir Etiqueta" class="bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white px-2 py-1 rounded-md text-[11px] border border-slate-700 transition flex items-center gap-1">
                        🖨️ <span class="hidden sm:inline">Ticket</span>
                    </button>
                    <button type="button" onclick="cargarOrdenEnFormulario('${o.numero_orden}')" title="Editar Pedido" class="bg-sky-600/30 hover:bg-sky-600/50 text-sky-300 px-2.5 py-1 rounded-md text-[11px] font-bold border border-sky-500/40 transition flex items-center gap-1">
                        ✏️ <span>Editar</span>
                    </button>
                </div>
            </div>
        </div>
    `;
}

// Búsqueda Avanzada
const onFiltroBusquedaInput = debounce(() => ejecutarBusquedaAvanzada(), 300);

async function ejecutarBusquedaAvanzada() {
    const list = document.getElementById('listaBusquedaOrdenes');
    const contador = document.getElementById('contadorOrdenesBusqueda');
    if (!list) return;

    const q = (document.getElementById('filtroBusquedaTexto')?.value || '').trim();
    const estado = document.getElementById('filtroBusquedaEstado')?.value || 'TODOS';
    const vendedor = (document.getElementById('filtroBusquedaVendedor')?.value || '').trim();
    const fechaDesde = document.getElementById('filtroBusquedaDesde')?.value || '';
    const fechaHasta = document.getElementById('filtroBusquedaHasta')?.value || '';
    const modo_entrega = document.getElementById('filtroBusquedaModo')?.value || 'TODOS';

    const params = new URLSearchParams({
        marca: MARCA_ACTUAL,
        limite: 60
    });
    if (q) params.set('q', q);
    if (estado !== 'TODOS') params.set('estado', estado);
    if (vendedor) params.set('vendedor', vendedor);
    if (fechaDesde) params.set('fechaDesde', fechaDesde);
    if (fechaHasta) params.set('fechaHasta', fechaHasta);
    if (modo_entrega !== 'TODOS') params.set('modo_entrega', modo_entrega);

    try {
        const res = await fetch(`/api/ordenes/avanzada?${params.toString()}`);
        const ordenes = await res.json();

        if (contador) contador.textContent = (ordenes || []).length;

        if (!ordenes || ordenes.length === 0) {
            list.innerHTML = `
                <div class="p-8 text-center text-slate-400 italic md:col-span-2 bg-slate-900/40 rounded-xl border border-slate-800">
                    <p class="text-sm">No se encontraron órdenes con los criterios especificados.</p>
                    <button type="button" onclick="limpiarFiltrosBusqueda()" class="mt-2 text-xs text-sky-400 hover:underline font-bold">
                        Limpiar todos los filtros
                    </button>
                </div>
            `;
            return;
        }

        list.innerHTML = ordenes.map(renderizarTarjetaOrden).join('');
    } catch (err) {
        list.innerHTML = '<p class="text-xs text-rose-400 p-4 md:col-span-2 text-center">Error al buscar órdenes.</p>';
    }
}

function limpiarFiltrosBusqueda() {
    if (document.getElementById('filtroBusquedaTexto')) document.getElementById('filtroBusquedaTexto').value = '';
    if (document.getElementById('filtroBusquedaEstado')) document.getElementById('filtroBusquedaEstado').value = 'TODOS';
    if (document.getElementById('filtroBusquedaVendedor')) document.getElementById('filtroBusquedaVendedor').value = '';
    if (document.getElementById('filtroBusquedaDesde')) document.getElementById('filtroBusquedaDesde').value = '';
    if (document.getElementById('filtroBusquedaHasta')) document.getElementById('filtroBusquedaHasta').value = '';
    if (document.getElementById('filtroBusquedaModo')) document.getElementById('filtroBusquedaModo').value = 'TODOS';
    ejecutarBusquedaAvanzada();
}

async function cargarUltimasOrdenes() {
    // Si la sección de búsqueda está visible, refrescar la búsqueda avanzada
    if (SECCION_ACTUAL === 'busqueda') {
        ejecutarBusquedaAvanzada();
    }
}

async function cambiarEstadoRapido(ordenId, nuevoEstado) {
    try {
        const res = await fetch(`/api/ordenes/${ordenId}/estado`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ estado: nuevoEstado })
        });
        const data = await res.json();
        if (data.success) {
            showToast(`Estado actualizado a: ${nuevoEstado}`, 'success');
            avisarEstadoStockWeb(data.stockWeb);
            ejecutarBusquedaAvanzada();
            cargarMetricasHoy();
        } else {
            showToast('Error al actualizar estado: ' + (data.error || ''), 'error');
        }
    } catch (err) {
        showToast('Error de conexión al actualizar estado.', 'error');
    }
}

function nuevaOrden() {
    limpiarFormulario();
    cambiarSeccion('nueva');
    showToast('Nuevo pedido listo para registrar.', 'info');
}

function cargarOrdenEnFormulario(num) {
    cambiarSeccion('nueva');
    const input = document.getElementById('buscarOrdenInput');
    if (input) input.value = num;
    buscarOrdenDirecto(num);
}

async function buscarOrdenDirecto(num) {
    if (!num) return;
    try {
        const res = await fetch(`/api/ordenes/buscar/${encodeURIComponent(num)}?marca=${MARCA_ACTUAL}`);
        const data = await res.json();

        if (res.status === 403) {
            showToast(data.error, 'error');
            return;
        }

        if (!res.ok || !data) {
            showToast('Orden no encontrada.', 'warning');
            return;
        }

        document.getElementById('ordenId').value = data.id;
        
        if (data.fecha) {
            const fechaLimpia = data.fecha.split('T')[0];
            document.getElementById('fecha').value = fechaLimpia;
        }

        document.getElementById('vendedor').value = data.vendedor || USUARIO_ACTUAL;
        document.getElementById('cliente_nombre').value = data.cliente_nombre || '';
        document.getElementById('cliente_telefono').value = data.cliente_telefono || '';
        document.getElementById('observaciones').value = data.observaciones || '';
        document.getElementById('modo_entrega').value = data.modo_entrega || 'Retiro';
        document.getElementById('cadete').value = data.cadete || '';
        document.getElementById('direccion_envio').value = data.direccion_envio || '';
        document.getElementById('costo_envio').value = data.costo_envio || 0;
        document.getElementById('horario_envio').value = data.horario_envio || '';
        
        const est = data.estado || 'Iniciado';
        document.getElementById('estado_pedido').value = est;
        actualizarColorEstado(est);

        document.getElementById('metodo_pago').value = data.metodo_pago || 'Sin especificar';

        const submitBtn = document.getElementById('submitBtn');
        if (submitBtn) {
            submitBtn.textContent = 'Actualizar Orden';
        }

        const labelTitulo = document.getElementById('labelFormularioTitulo');
        if (labelTitulo) {
            labelTitulo.innerHTML = `✏️ Editando Pedido <span class="text-amber-400">${data.numero_orden}</span>`;
        }

        toggleEnvioFields();

        // Restaurar estado de pago de envío
        const chkProd = document.getElementById('chk_prod_abonado');
        const chkTotal = document.getElementById('chk_abonado_total');
        if (chkProd) chkProd.checked = (data.pago_envio === 'PRODUCTO_ABONADO');
        if (chkTotal) chkTotal.checked = (data.pago_envio === 'ABONADO_TOTAL');

        carrito = (data.orden_detalles || []).map(d => {
            const prodLocal = (typeof CATALOGO_PRODUCTOS !== 'undefined' && Array.isArray(CATALOGO_PRODUCTOS)) ? CATALOGO_PRODUCTOS.find(p => p.id === d.producto_id) : null;
            return {
                id: d.producto_id,
                nombre: (d.productos && d.productos.nombre) ? d.productos.nombre : 'Producto',
                variante: d.productos ? d.productos.variante : '',
                codigo_sku: d.productos ? (d.productos.codigo_sku || '') : (prodLocal?.codigo_sku || ''),
                imagen_url: (d.productos && d.productos.imagen_url) || prodLocal?.imagen_url || '/img/no-image.svg',
                precio: parseFloat(d.precio_unitario),
                cantidad: d.cantidad
            };
        });

        renderCarrito();
        showToast(`Orden ${data.numero_orden} cargada en formulario.`, 'info');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
        showToast('Error al cargar la orden.', 'error');
    }
}

function limpiarFormulario() {
    document.getElementById('ordenForm').reset();
    document.getElementById('ordenId').value = '';
    document.getElementById('fecha').value = getFechaLocalHoy();
    document.getElementById('vendedor').value = USUARIO_ACTUAL;
    document.getElementById('observaciones').value = '';
    document.getElementById('estado_pedido').value = 'Iniciado';
    actualizarColorEstado('Iniciado');
    document.getElementById('metodo_pago').value = 'Sin especificar';
    
    const labelTitulo = document.getElementById('labelFormularioTitulo');
    if (labelTitulo) {
        labelTitulo.innerHTML = `📝 Alta de Nueva Orden`;
    }

    const chkP = document.getElementById('chk_prod_abonado');
    const chkT = document.getElementById('chk_abonado_total');
    if (chkP) chkP.checked = false;
    if (chkT) chkT.checked = false;

    const submitBtn = document.getElementById('submitBtn');
    if (submitBtn) {
        submitBtn.textContent = 'Confirmar Orden';
    }

    carrito = [];
    renderCarrito();
    toggleEnvioFields();
}

function cerrarModal() {
    document.getElementById('modalExito').classList.add('hidden');
}

// ==========================================
// MODAL EXPORTAR EXCEL AVANZADO
// ==========================================
// INFORMES Y PRESENTACIONES
// ==========================================
function abrirModalExportar() { 
    cambiarSeccion('informes');
}
function cerrarModalExportar() { 
    cambiarSeccion('nueva');
}

function setPresetExport(tipo) {
    const hoyStr = getFechaLocalHoy();
    const inputInicio = document.getElementById('exportFechaInicio');
    const inputFin = document.getElementById('exportFechaFin');

    if (tipo === 'hoy') {
        inputInicio.value = hoyStr;
        inputFin.value = hoyStr;
    } else if (tipo === 'mes') {
        const primerDiaMes = getPrimerDiaMesLocal();
        inputInicio.value = primerDiaMes;
        inputFin.value = hoyStr;
    } else if (tipo === 'todo') {
        inputInicio.value = '';
        inputFin.value = '';
    }
}

function descargarInformeExcel() {
    if (!usuarioTienePermisoInformes()) {
        showToast('No tenés permisos para exportar informes.', 'error');
        return;
    }
    const desde = document.getElementById('exportFechaInicio').value;
    const hasta = document.getElementById('exportFechaFin').value;
    
    showToast('Generando informe completo en Excel...', 'info');
    window.location.href = `/api/ordenes/exportar?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}&marca=${MARCA_ACTUAL}`;
    cerrarModalExportar();
}

function descargarInformePDF() {
    if (!usuarioTienePermisoInformes()) {
        showToast('No tenés permisos para exportar informes.', 'error');
        return;
    }
    const desde = document.getElementById('exportFechaInicio').value;
    const hasta = document.getElementById('exportFechaFin').value;

    showToast('Generando informe PDF...', 'info');
    const url = `/reporte-presentacion?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}&marca=${MARCA_ACTUAL}&autoPdf=1`;
    window.open(url, '_blank');
    cerrarModalExportar();
}

function abrirPresentacionEnPantalla() {
    if (!usuarioTienePermisoInformes()) {
        showToast('No tenés permisos para ver informes.', 'error');
        return;
    }
    const desde = document.getElementById('exportFechaInicio').value;
    const hasta = document.getElementById('exportFechaFin').value;

    showToast('Abriendo informe de gestión...', 'info');
    const url = `/reporte-presentacion?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}&marca=${MARCA_ACTUAL}`;
    window.open(url, '_blank');
    cerrarModalExportar();
}

// ==========================================
// CATÁLOGO, STOCK Y PRECIOS CON IMÁGENES Y FILTROS
// ==========================================
let CATALOGO_PRODUCTOS = [];
let CATALOGO_FILTRO_STOCK = 'todos'; // 'todos' | 'con_stock' | 'sin_stock' | 'web' | 'manual'
let CATALOGO_BUSQUEDA = '';
let CATALOGO_ORDEN = 'nombre_asc';
let CATALOGO_CARGANDO = false;
let STOCK_VIEW_MODE = localStorage.getItem('stock_vista_modo') || 'grid';

function abrirModalStock() {
    cambiarSeccion('stock');
}

function cerrarModalStock() {
    cambiarSeccion('nueva');
    cerrarModalEditarRapido();
}

function configurarEncabezadoStock() {
    const badgeMarca = document.getElementById('badgeMarcaStock');
    const subtitulo = document.getElementById('subtituloStock');
    const btnSync = document.getElementById('btnSyncWebPanatech');
    const pillWeb = document.getElementById('pillFiltroWeb');
    const pillManual = document.getElementById('pillFiltroManual');

    const esPanatech = MARCA_ACTUAL === 'panatech';
    if (badgeMarca) {
        badgeMarca.textContent = esPanatech ? 'Panatech' : 'Incanto';
        badgeMarca.className = esPanatech
            ? 'text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-sky-950 text-sky-400 border border-sky-800'
            : 'text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-rose-950 text-rose-400 border border-rose-800';
    }

    const urlTiendaNombre = esPanatech ? 'panatech.com.ar' : 'incantorosario.com.ar';
    if (subtitulo) {
        subtitulo.innerHTML = `Precios en <span class="text-emerald-400 font-semibold">Efectivo o Transferencia</span> sincronizados con <span class="${esPanatech ? 'text-sky-400' : 'text-rose-400'} font-semibold">${urlTiendaNombre}</span>`;
    }

    if (btnSync) {
        btnSync.style.display = 'flex';
        btnSync.className = esPanatech
            ? 'bg-gradient-to-r from-sky-600 to-blue-600 hover:from-sky-500 hover:to-blue-500 text-white text-xs font-bold py-2 px-3 rounded-xl shadow-lg transition flex items-center gap-1.5 active:scale-95'
            : 'bg-gradient-to-r from-rose-600 to-pink-600 hover:from-rose-500 hover:to-pink-500 text-white text-xs font-bold py-2 px-3 rounded-xl shadow-lg transition flex items-center gap-1.5 active:scale-95';
    }
    if (pillWeb) pillWeb.style.display = 'inline-block';
    if (pillManual) pillManual.style.display = 'inline-block';

    cambiarVistaStock(STOCK_VIEW_MODE);
}

function cambiarVistaStock(modo) {
    STOCK_VIEW_MODE = modo;
    try {
        localStorage.setItem('stock_vista_modo', modo);
    } catch (e) {}

    const btnGrid = document.getElementById('btnVistaStockGrid');
    const btnList = document.getElementById('btnVistaStockList');
    const contGrid = document.getElementById('contenedorGridProductos');
    const contList = document.getElementById('contenedorListaProductos');

    if (modo === 'list') {
        if (btnGrid) {
            btnGrid.className = 'px-2.5 py-1.5 rounded-lg text-xs font-semibold transition text-slate-400 hover:text-white';
        }
        if (btnList) {
            btnList.className = 'px-2.5 py-1.5 rounded-lg text-xs font-bold transition bg-amber-500 text-slate-950 shadow';
        }
        if (contGrid) contGrid.classList.add('hidden');
        if (contList) contList.classList.remove('hidden');
    } else {
        if (btnGrid) {
            btnGrid.className = 'px-2.5 py-1.5 rounded-lg text-xs font-bold transition bg-amber-500 text-slate-950 shadow';
        }
        if (btnList) {
            btnList.className = 'px-2.5 py-1.5 rounded-lg text-xs font-semibold transition text-slate-400 hover:text-white';
        }
        if (contGrid) contGrid.classList.remove('hidden');
        if (contList) contList.classList.add('hidden');
    }

    renderizarCatalogoFiltrado();
}

async function cargarCatalogoProductos() {
    if (CATALOGO_CARGANDO) return;
    CATALOGO_CARGANDO = true;

    const grid = document.getElementById('listaProductosStockGrid');
    const tabla = document.getElementById('listaProductosStockTabla');
    if (grid) {
        grid.innerHTML = `
            <div class="col-span-full py-16 flex flex-col items-center justify-center text-slate-400 space-y-3">
                <div class="animate-spin text-3xl text-amber-500">⏳</div>
                <p class="text-xs font-semibold">Cargando catálogo de productos y stock...</p>
            </div>
        `;
    }
    if (tabla) {
        tabla.innerHTML = `
            <tr>
                <td colspan="6" class="py-16 text-center text-slate-400">
                    <div class="inline-block animate-spin text-2xl text-amber-500 mb-2">⏳</div>
                    <p class="text-xs font-semibold">Cargando catálogo de productos y stock...</p>
                </td>
            </tr>
        `;
    }

    try {
        const res = await fetch(`/api/productos/catalogo?marca=${MARCA_ACTUAL}&sort=${CATALOGO_ORDEN}`);
        const data = await res.json();

        if (data.success && Array.isArray(data.productos)) {
            CATALOGO_PRODUCTOS = data.productos;
            actualizarContadoresStockPills(CATALOGO_PRODUCTOS);
            renderizarCatalogoFiltrado();

            // Info de sincronización
            const infoSync = document.getElementById('infoUltimaSyncHeader');
            if (infoSync) {
                if ((MARCA_ACTUAL === 'panatech' || MARCA_ACTUAL === 'incanto') && data.syncInfo && data.syncInfo.ultima_sincronizacion) {
                    const fecha = new Date(data.syncInfo.ultima_sincronizacion);
                    const fechaTxt = fecha.toLocaleString('es-AR', { timeZone: TIMEZONE_ARG, dateStyle: 'short', timeStyle: 'short' });
                    const colorMarca = MARCA_ACTUAL === 'panatech' ? 'text-sky-400' : 'text-rose-400';
                    infoSync.innerHTML = `Última sincronización web: <span class="${colorMarca} font-semibold">${fechaTxt}</span> (${data.syncInfo.total_web || 0} en tienda)`;
                } else {
                    infoSync.textContent = '';
                }
            }
        } else {
            if (grid) {
                grid.innerHTML = `<div class="col-span-full py-12 text-center text-xs text-rose-400">Error al cargar productos.</div>`;
            }
            if (tabla) {
                tabla.innerHTML = `<tr><td colspan="6" class="py-12 text-center text-xs text-rose-400">Error al cargar productos.</td></tr>`;
            }
        }
    } catch (err) {
        console.error('Error al cargar catálogo:', err);
        if (grid) {
            grid.innerHTML = `<div class="col-span-full py-12 text-center text-xs text-rose-400">Error de conexión al cargar catálogo.</div>`;
        }
        if (tabla) {
            tabla.innerHTML = `<tr><td colspan="6" class="py-12 text-center text-xs text-rose-400">Error de conexión al cargar catálogo.</td></tr>`;
        }
    } finally {
        CATALOGO_CARGANDO = false;
    }
}

function actualizarContadoresStockPills(productos) {
    const countTodos = document.getElementById('countTodos');
    const countConStock = document.getElementById('countConStock');
    const countSinStock = document.getElementById('countSinStock');
    const countWeb = document.getElementById('countWeb');
    const countManual = document.getElementById('countManual');

    const total = productos.length;
    const conStock = productos.filter(p => p.stock > 0).length;
    const sinStock = productos.filter(p => p.stock === 0).length;
    const web = productos.filter(p => p.synced_web).length;
    const manual = productos.filter(p => !p.synced_web).length;

    if (countTodos) countTodos.textContent = total;
    if (countConStock) countConStock.textContent = conStock;
    if (countSinStock) countSinStock.textContent = sinStock;
    if (countWeb) countWeb.textContent = web;
    if (countManual) countManual.textContent = manual;
}

const onInputBusquedaCatalogo = debounce((valor) => {
    CATALOGO_BUSQUEDA = (valor || '').trim().toLowerCase();
    const btnLimpiar = document.getElementById('btnLimpiarBuscarCat');
    if (btnLimpiar) {
        if (CATALOGO_BUSQUEDA) btnLimpiar.classList.remove('hidden');
        else btnLimpiar.classList.add('hidden');
    }
    renderizarCatalogoFiltrado();
}, 200);

function limpiarBusquedaCatalogo() {
    const input = document.getElementById('catalogoBuscarInput');
    if (input) input.value = '';
    CATALOGO_BUSQUEDA = '';
    const btnLimpiar = document.getElementById('btnLimpiarBuscarCat');
    if (btnLimpiar) btnLimpiar.classList.add('hidden');
    renderizarCatalogoFiltrado();
}

function cambiarOrdenCatalogo(nuevoOrden) {
    CATALOGO_ORDEN = nuevoOrden;
    if (CATALOGO_ORDEN === 'precio_asc') {
        CATALOGO_PRODUCTOS.sort((a, b) => a.precio - b.precio);
    } else if (CATALOGO_ORDEN === 'precio_desc') {
        CATALOGO_PRODUCTOS.sort((a, b) => b.precio - a.precio);
    } else if (CATALOGO_ORDEN === 'stock_desc') {
        CATALOGO_PRODUCTOS.sort((a, b) => b.stock - a.stock);
    } else if (CATALOGO_ORDEN === 'stock_asc') {
        CATALOGO_PRODUCTOS.sort((a, b) => a.stock - b.stock);
    } else {
        CATALOGO_PRODUCTOS.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { sensitivity: 'base' }));
    }
    renderizarCatalogoFiltrado();
}

function setFiltroStock(filtro) {
    CATALOGO_FILTRO_STOCK = filtro;

    const botones = document.querySelectorAll('.filtro-stock-btn');
    botones.forEach(btn => {
        const f = btn.getAttribute('data-filter');
        if (f === filtro) {
            btn.className = 'filtro-stock-btn px-3 py-1 rounded-lg text-xs font-semibold bg-amber-500 text-slate-950 shadow transition';
        } else {
            btn.className = 'filtro-stock-btn px-3 py-1 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-750 transition';
        }
    });

    renderizarCatalogoFiltrado();
}

function renderizarCatalogoFiltrado() {
    const grid = document.getElementById('listaProductosStockGrid');
    const tabla = document.getElementById('listaProductosStockTabla');
    const resumen = document.getElementById('resumenContadorProductos');
    if (!grid && !tabla) return;

    let filtrados = CATALOGO_PRODUCTOS;

    if (CATALOGO_BUSQUEDA) {
        filtrados = filtrados.filter(p => {
            const nom = (p.nombre || '').toLowerCase();
            const sku = (p.codigo_sku || '').toLowerCase();
            const var_ = (p.variante || '').toLowerCase();
            return nom.includes(CATALOGO_BUSQUEDA) || sku.includes(CATALOGO_BUSQUEDA) || var_.includes(CATALOGO_BUSQUEDA);
        });
    }

    if (CATALOGO_FILTRO_STOCK === 'con_stock') {
        filtrados = filtrados.filter(p => p.stock > 0);
    } else if (CATALOGO_FILTRO_STOCK === 'sin_stock') {
        filtrados = filtrados.filter(p => p.stock === 0);
    } else if (CATALOGO_FILTRO_STOCK === 'web') {
        filtrados = filtrados.filter(p => p.synced_web);
    } else if (CATALOGO_FILTRO_STOCK === 'manual') {
        filtrados = filtrados.filter(p => !p.synced_web);
    }

    if (resumen) {
        const conS = filtrados.filter(p => p.stock > 0).length;
        const sinS = filtrados.filter(p => p.stock === 0).length;
        resumen.textContent = `Mostrando ${filtrados.length} productos (${conS} con stock, ${sinS} sin stock)`;
    }

    // 1. Renderizar Vista Cuadrícula (Cards)
    if (grid) {
        if (filtrados.length === 0) {
            grid.innerHTML = `
                <div class="col-span-full py-16 flex flex-col items-center justify-center text-slate-400 space-y-3">
                    <div class="text-4xl">🔍</div>
                    <p class="text-xs font-bold text-white">No se encontraron productos con los filtros seleccionados</p>
                    <button type="button" onclick="setFiltroStock('todos'); limpiarBusquedaCatalogo();" class="text-xs text-amber-400 hover:underline">
                        Restablecer filtros y ver todos
                    </button>
                </div>
            `;
        } else {
            grid.innerHTML = filtrados.map(p => {
                const tieneStock = p.stock > 0;
                const badgeStock = tieneStock
                    ? `<span class="bg-emerald-950/90 text-emerald-400 border border-emerald-800 text-[10px] font-bold px-2 py-0.5 rounded-md flex items-center gap-1 shadow">🟢 ${p.stock} u.</span>`
                    : `<span class="bg-rose-950/90 text-rose-400 border border-rose-800 text-[10px] font-bold px-2 py-0.5 rounded-md flex items-center gap-1 shadow">🔴 Sin stock</span>`;

                const badgeOrigen = p.synced_web
                    ? `<span class="bg-sky-950/90 text-sky-400 border border-sky-800/80 text-[10px] font-bold px-1.5 py-0.5 rounded-md flex items-center gap-1">🌐 Web</span>`
                    : `<span class="bg-slate-800 text-slate-400 border border-slate-700 text-[10px] font-semibold px-1.5 py-0.5 rounded-md">📁 Sistema</span>`;

                const tieneVariante = p.variante && p.variante.trim() !== '' && p.variante.toLowerCase() !== 'única' && p.variante.toLowerCase() !== 'unica';
                const badgeVariante = tieneVariante
                    ? `<span class="bg-indigo-950/90 text-indigo-300 border border-indigo-700/80 text-[10px] font-bold px-1.5 py-0.5 rounded-md flex items-center gap-1 shadow">🎨 ${escapeHtml(p.variante)}</span>`
                    : '';

                const precioFormateado = (p.precio || 0).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
                const precioListaFormateado = (p.precio_lista && p.precio_lista > p.precio)
                    ? `<span class="text-[10px] text-slate-500 line-through">$${p.precio_lista.toLocaleString('es-AR')} lista</span>`
                    : '';

                return `
                    <div class="bg-slate-850 hover:bg-slate-800/90 border border-slate-800 hover:border-slate-700/80 rounded-2xl p-3 flex flex-col justify-between transition group shadow-lg">
                        <!-- Imagen y Badges -->
                        <div class="relative bg-slate-950 rounded-xl overflow-hidden mb-2.5 border border-slate-800 flex items-center justify-center h-40">
                            <img src="${p.imagen_url || '/img/no-image.svg'}" 
                                 alt="${escapeHtml(p.nombre)}" 
                                 loading="lazy"
                                 onerror="this.onerror=null; this.src='/img/no-image.svg';" 
                                 class="w-full h-full object-contain p-2 group-hover:scale-105 transition duration-300">
                            
                            <div class="absolute top-2 left-2 flex items-center gap-1 flex-wrap max-w-[70%]">
                                ${badgeOrigen}
                                ${badgeVariante}
                            </div>

                            <div class="absolute top-2 right-2">
                                ${badgeStock}
                            </div>

                            ${p.url_tienda ? `
                                <a href="${p.url_tienda}" target="_blank" rel="noopener noreferrer" title="Ver en tienda online" class="absolute bottom-2 right-2 bg-slate-900/90 hover:bg-sky-600 text-slate-300 hover:text-white p-1.5 rounded-lg border border-slate-700 transition">
                                    <span class="text-xs">🔗</span>
                                </a>
                            ` : ''}
                        </div>

                        <!-- Info -->
                        <div class="space-y-1.5 flex-1 flex flex-col justify-between">
                            <div>
                                <div class="flex items-center justify-between text-[10px] text-slate-400 font-mono">
                                    <span>${escapeHtml(p.codigo_sku || 'S/N')}</span>
                                    ${tieneVariante ? `<span class="text-indigo-400 font-bold truncate ml-1 max-w-[120px]">🎨 ${escapeHtml(p.variante)}</span>` : ''}
                                </div>
                                <h4 class="text-xs font-bold text-white line-clamp-2 mt-0.5 leading-snug group-hover:text-amber-400 transition" title="${escapeHtml(p.nombre)}">
                                    ${escapeHtml(p.nombre)}
                                </h4>
                            </div>

                            <!-- Precios -->
                            <div class="pt-2 border-t border-slate-800/80 flex items-baseline justify-between">
                                <div>
                                    <span class="text-[9px] text-slate-400 block font-semibold uppercase tracking-wider">Efectivo / Transf.</span>
                                    <span class="text-sm font-extrabold text-emerald-400">
                                        $${precioFormateado}
                                    </span>
                                </div>
                                <div class="text-right">
                                    ${precioListaFormateado}
                                </div>
                            </div>
                        </div>

                        <!-- Botones de Acción -->
                        <div class="pt-2 mt-2 border-t border-slate-800 flex items-center gap-1.5">
                            <button type="button" onclick="abrirModalEditarPorId(${p.id})" class="flex-1 bg-slate-800 hover:bg-amber-600 hover:text-slate-950 text-slate-200 text-xs font-bold py-2 px-3 rounded-xl border border-slate-700 hover:border-amber-500 transition flex items-center justify-center gap-1.5 shadow active:scale-95">
                                <span>✏️</span>
                                <span>Editar</span>
                            </button>
                            <button type="button" onclick="abrirModalUnificarProductos(${p.id})" title="Unificar con otro producto" class="bg-slate-800 hover:bg-violet-900/80 text-slate-400 hover:text-violet-300 border border-slate-700 hover:border-violet-600 p-2 rounded-xl text-xs font-bold transition flex items-center justify-center shadow active:scale-95">
                                <span>🔗</span>
                            </button>
                            <button type="button" onclick="eliminarProductoPorId(${p.id})" title="Eliminar producto" class="bg-slate-800 hover:bg-rose-900/80 text-slate-400 hover:text-rose-300 border border-slate-700 hover:border-rose-600 p-2 rounded-xl text-xs font-bold transition flex items-center justify-center shadow active:scale-95">
                                <span>🗑️</span>
                            </button>
                        </div>
                    </div>
                `;
            }).join('');
        }
    }

    // 2. Renderizar Vista Lista (Tabla con Casilla de Stock Editable Dinámica)
    if (tabla) {
        if (filtrados.length === 0) {
            tabla.innerHTML = `
                <tr>
                    <td colspan="6" class="py-12 text-center text-slate-400">
                        No se encontraron productos con los filtros seleccionados.
                    </td>
                </tr>
            `;
        } else {
            tabla.innerHTML = filtrados.map(p => {
                const tieneStock = p.stock > 0;
                const tieneVariante = p.variante && p.variante.trim() !== '' && p.variante.toLowerCase() !== 'única' && p.variante.toLowerCase() !== 'unica';
                const badgeVariante = tieneVariante
                    ? `<span class="bg-indigo-950/80 text-indigo-300 border border-indigo-700/60 px-1.5 py-0.5 rounded text-[10px] font-bold shadow-sm">🎨 ${escapeHtml(p.variante)}</span>`
                    : '';
                const badgeOrigen = p.synced_web
                    ? `<span class="bg-sky-950/80 text-sky-400 border border-sky-800/80 text-[10px] font-bold px-1.5 py-0.5 rounded">🌐 Web</span>`
                    : `<span class="bg-slate-800 text-slate-400 border border-slate-700 text-[10px] font-semibold px-1.5 py-0.5 rounded">📁 Sistema</span>`;

                const precioFormateado = (p.precio || 0).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
                const precioListaTxt = (p.precio_lista && p.precio_lista > p.precio)
                    ? `<span class="block text-[10px] text-slate-500 line-through">$${p.precio_lista.toLocaleString('es-AR')} lista</span>`
                    : '';

                return `
                    <tr class="hover:bg-slate-850/80 transition group border-b border-slate-800/80 last:border-b-0">
                        <!-- Foto -->
                        <td class="py-2.5 px-3 text-center">
                            <div class="w-12 h-12 mx-auto rounded-lg overflow-hidden bg-slate-950 border border-slate-800 p-0.5 flex items-center justify-center shadow-inner">
                                <img src="${p.imagen_url || '/img/no-image.svg'}" 
                                     alt="${escapeHtml(p.nombre)}" 
                                     loading="lazy" 
                                     onerror="this.onerror=null; this.src='/img/no-image.svg';" 
                                     class="w-full h-full object-contain">
                            </div>
                        </td>

                        <!-- Producto y Variante -->
                        <td class="py-2.5 px-3">
                            <div class="font-bold text-white text-xs leading-snug group-hover:text-amber-400 transition" title="${escapeHtml(p.nombre)}">
                                ${escapeHtml(p.nombre)}
                            </div>
                            <div class="flex items-center gap-1.5 mt-1 flex-wrap">
                                ${badgeOrigen}
                                ${badgeVariante}
                            </div>
                        </td>

                        <!-- SKU -->
                        <td class="py-2.5 px-3 font-mono text-[11px] text-slate-400">
                            ${escapeHtml(p.codigo_sku || 'S/N')}
                        </td>

                        <!-- Precio -->
                        <td class="py-2.5 px-3 text-right">
                            <span class="font-black text-emerald-400 text-xs">$${precioFormateado}</span>
                            ${precioListaTxt}
                        </td>

                        <!-- Casilla de Stock Dinámica -->
                        <td class="py-2.5 px-3 text-center">
                            <div class="inline-flex items-center gap-1.5">
                                <input type="number" min="0" value="${p.stock}" id="inputStock_${p.id}"
                                       onchange="guardarStockDinamico(${p.id}, this.value, this)"
                                       onkeydown="if(event.key==='Enter') this.blur()"
                                       class="w-20 bg-slate-950 border ${tieneStock ? 'border-slate-700 text-emerald-400' : 'border-rose-800 text-rose-400 bg-rose-950/20'} text-center font-black rounded-lg py-1 px-1.5 text-xs focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 transition shadow-inner"
                                       title="Editá el stock y presioná Enter o hacé clic afuera para guardar al instante" />
                                <span id="stockFeedback_${p.id}" class="text-[10px] text-emerald-400 font-bold opacity-0 transition-opacity">✓</span>
                            </div>
                        </td>

                        <!-- Acciones -->
                        <td class="py-2.5 px-3 text-center">
                            <div class="inline-flex items-center gap-1">
                                <button type="button" onclick="abrirModalEditarPorId(${p.id})" title="Editar datos completos" class="p-1.5 rounded-lg bg-slate-800 hover:bg-amber-600 hover:text-slate-950 text-slate-300 transition">
                                    ✏️
                                </button>
                                <button type="button" onclick="abrirModalUnificarProductos(${p.id})" title="Unificar con otro producto" class="p-1.5 rounded-lg bg-slate-800 hover:bg-violet-800 text-slate-300 transition">
                                    🔗
                                </button>
                                <button type="button" onclick="eliminarProductoPorId(${p.id})" title="Eliminar producto" class="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-800 text-slate-300 transition">
                                    🗑️
                                </button>
                                ${p.url_tienda ? `
                                    <a href="${p.url_tienda}" target="_blank" rel="noopener noreferrer" title="Ver en tienda online" class="p-1.5 rounded-lg bg-slate-800 hover:bg-sky-600 text-slate-300 transition">
                                        🌐
                                    </a>
                                ` : ''}
                            </div>
                        </td>
                    </tr>
                `;
            }).join('');
        }
    }
}

// Actualizar Stock de forma rápida y dinámica desde la casilla de la lista
async function guardarStockDinamico(id, nuevoStock, inputEl) {
    const val = parseInt(nuevoStock);
    if (isNaN(val) || val < 0) {
        showToast('El stock debe ser un número entero mayor o igual a 0.', 'warning');
        if (inputEl) {
            const prod = CATALOGO_PRODUCTOS.find(p => p.id === id);
            inputEl.value = prod ? prod.stock : 0;
        }
        return;
    }

    const feedback = document.getElementById(`stockFeedback_${id}`);
    if (inputEl) {
        inputEl.classList.add('border-amber-400', 'bg-amber-950/20');
    }

    try {
        const res = await fetch(`/api/productos/${id}/stock`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stock: val })
        });
        const data = await res.json();

        if (data.success) {
            const prod = CATALOGO_PRODUCTOS.find(p => p.id === id);
            if (prod) prod.stock = val;
            actualizarContadoresStockPills(CATALOGO_PRODUCTOS);

            if (inputEl) {
                inputEl.classList.remove('border-amber-400', 'bg-amber-950/20');
                if (val > 0) {
                    inputEl.className = 'w-20 bg-slate-950 border border-emerald-500 text-emerald-400 text-center font-black rounded-lg py-1 px-1.5 text-xs focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 transition shadow-inner';
                } else {
                    inputEl.className = 'w-20 bg-slate-950 border border-rose-800 text-rose-400 bg-rose-950/20 text-center font-black rounded-lg py-1 px-1.5 text-xs focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 transition shadow-inner';
                }
            }

            if (feedback) {
                feedback.classList.remove('opacity-0');
                setTimeout(() => feedback.classList.add('opacity-0'), 1500);
            }

            showToast(`Stock actualizado a ${val} u.`, 'success');
        } else {
            showToast('Error al actualizar stock: ' + (data.error || ''), 'error');
            if (inputEl) {
                const prod = CATALOGO_PRODUCTOS.find(p => p.id === id);
                inputEl.value = prod ? prod.stock : 0;
            }
        }
    } catch (err) {
        console.error('Error al guardar stock dinámico:', err);
        showToast('Error de conexión al actualizar stock.', 'error');
        if (inputEl) {
            const prod = CATALOGO_PRODUCTOS.find(p => p.id === id);
            inputEl.value = prod ? prod.stock : 0;
        }
    }
}

// Exportar Catálogo y Stock a archivo Excel (.xlsx)
function exportarStockExcel() {
    showToast(`Generando archivo Excel de stock para ${MARCA_ACTUAL.toUpperCase()}...`, 'info');
    window.location.href = `/api/productos/exportar-excel?marca=${MARCA_ACTUAL}`;
}

// Modal y Proceso de Importación de Excel
function abrirModalImportarExcel() {
    const modal = document.getElementById('modalImportarStockExcel');
    if (!modal) return;
    const input = document.getElementById('inputArchivoExcel');
    if (input) input.value = '';
    const label = document.getElementById('labelArchivoExcel');
    if (label) label.textContent = 'Hacé clic acá para seleccionar tu archivo Excel (.xlsx)';
    const prog = document.getElementById('progresoImportacionExcel');
    if (prog) prog.classList.add('hidden');
    const btn = document.getElementById('btnConfirmarImportacion');
    if (btn) btn.disabled = false;
    modal.classList.remove('hidden');
}

function cerrarModalImportarExcel() {
    const modal = document.getElementById('modalImportarStockExcel');
    if (modal) modal.classList.add('hidden');
}

function mostrarArchivoSeleccionado(input) {
    const label = document.getElementById('labelArchivoExcel');
    if (input.files && input.files[0]) {
        label.innerHTML = `📄 Archivo seleccionado: <b class="text-sky-300">${escapeHtml(input.files[0].name)}</b> (${(input.files[0].size / 1024).toFixed(1)} KB)`;
    }
}

async function ejecutarImportacionExcel(event) {
    event.preventDefault();
    const input = document.getElementById('inputArchivoExcel');
    if (!input || !input.files || !input.files[0]) {
        showToast('Por favor seleccioná un archivo Excel (.xlsx) primero.', 'warning');
        return;
    }

    const file = input.files[0];
    const prog = document.getElementById('progresoImportacionExcel');
    const btn = document.getElementById('btnConfirmarImportacion');
    if (prog) prog.classList.remove('hidden');
    if (btn) btn.disabled = true;

    try {
        const reader = new FileReader();
        reader.onload = async function(e) {
            try {
                const arrayBuffer = e.target.result;
                let binary = '';
                const bytes = new Uint8Array(arrayBuffer);
                const len = bytes.byteLength;
                for (let i = 0; i < len; i++) {
                    binary += String.fromCharCode(bytes[i]);
                }
                const base64 = window.btoa(binary);

                const res = await fetch('/api/productos/importar-excel', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        marca: MARCA_ACTUAL,
                        base64: base64,
                        filename: file.name
                    })
                });

                const data = await res.json();
                if (data.success) {
                    cerrarModalImportarExcel();
                    showToast(`¡Importación exitosa! ${data.actualizados} productos actualizados y ${data.creados} nuevos creados.`, 'success');
                    cargarCatalogoProductos();
                } else {
                    showToast('Error al importar Excel: ' + (data.error || 'Error desconocido'), 'error');
                }
            } catch (errInner) {
                console.error(errInner);
                showToast('Error al procesar el archivo Excel: ' + errInner.message, 'error');
            } finally {
                if (prog) prog.classList.add('hidden');
                if (btn) btn.disabled = false;
            }
        };
        reader.readAsArrayBuffer(file);
    } catch (err) {
        console.error(err);
        showToast('Error al leer el archivo: ' + err.message, 'error');
        if (prog) prog.classList.add('hidden');
        if (btn) btn.disabled = false;
    }
}

// Avisa sólo si algo quedó sin descontar en la tienda online
function avisarEstadoStockWeb(stockWeb) {
    if (!stockWeb) return;
    if (stockWeb.revisar) {
        showToast('La tienda online no confirmó un descuento de stock. Revisá ese producto en Tiendanube.', 'warning');
    } else if (stockWeb.error || stockWeb.pendientes) {
        showToast('Hay stock sin descontar en la tienda online. Se reintenta en la próxima sincronización.', 'warning');
    }
}

// Sincronización Web con la tienda online (panatech.com.ar o incantorosario.com.ar)
async function ejecutarSincronizacionWebPanatech() {
    const btn = document.getElementById('btnSyncWebPanatech');
    const icon = document.getElementById('iconSyncWeb');
    const text = document.getElementById('textSyncWeb');

    if (btn) btn.disabled = true;
    if (icon) icon.className = 'inline-block animate-spin';
    if (text) text.textContent = 'Sincronizando Tienda...';

    const dominioTienda = MARCA_ACTUAL === 'incanto' ? 'incantorosario.com.ar' : 'panatech.com.ar';
    showToast(`Iniciando lectura y unificación de productos desde ${dominioTienda}...`, 'info');

    try {
        const res = await fetch('/api/productos/sync-web', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ marca: MARCA_ACTUAL })
        });
        const data = await res.json();

        if (data.success) {
            showToast(`¡Sincronización exitosa! ${data.totalWeb} productos en web: ${data.actualizados} actualizados, ${data.nuevos} nuevos.`, 'success');
            if (data.errores) showToast(`${data.errores} productos no se pudieron guardar. Volvé a sincronizar.`, 'warning');
            avisarEstadoStockWeb(data.stockWeb);
            await cargarCatalogoProductos();
        } else {
            showToast('Error en sincronización: ' + (data.error || ''), 'error');
        }
    } catch (err) {
        console.error('Error al sincronizar:', err);
        showToast('Error de conexión al sincronizar la tienda online.', 'error');
    } finally {
        if (btn) btn.disabled = false;
        if (icon) icon.className = '';
        if (text) text.textContent = 'Sincronizar Tienda Online';
    }
}

// Helper para abrir edición por ID seguro (evita errores con comillas en atributos HTML)
function abrirModalEditarPorId(id) {
    const prod = CATALOGO_PRODUCTOS.find(p => p.id === id || String(p.id) === String(id));
    if (!prod) {
        showToast('Producto no encontrado.', 'warning');
        return;
    }
    abrirModalEditarRapido(prod);
}

// Eliminar producto directamente por ID desde la tarjeta o modal
async function eliminarProductoPorId(id) {
    const prod = CATALOGO_PRODUCTOS.find(p => p.id === id || String(p.id) === String(id));
    if (!prod) return;

    if (!confirm(`¿Estás seguro de que deseas eliminar el producto "${prod.nombre}" del catálogo?`)) {
        return;
    }

    try {
        const res = await fetch(`/api/productos/${id}`, { method: 'DELETE' });
        const data = await res.json();

        if (data.success) {
            showToast(data.mensaje || 'Producto eliminado.', data.esReferenciado ? 'warning' : 'success');
            CATALOGO_PRODUCTOS = CATALOGO_PRODUCTOS.filter(p => String(p.id) !== String(id));
            actualizarContadoresStockPills(CATALOGO_PRODUCTOS);
            renderizarCatalogoFiltrado();
            cerrarModalEditarRapido();
        } else {
            showToast('Error al eliminar: ' + (data.error || ''), 'error');
        }
    } catch (err) {
        showToast('Error de conexión al eliminar producto.', 'error');
    }
}

// Modal Edición Rápida de Producto
function abrirModalEditarRapido(prod) {
    if (!prod) return;
    document.getElementById('editRapidoId').value = prod.id;
    document.getElementById('editRapidoNombre').value = prod.nombre || '';
    document.getElementById('editRapidoPrecio').value = prod.precio || 0;
    document.getElementById('editRapidoStock').value = prod.stock || 0;

    const inputVar = document.getElementById('editRapidoVariante');
    if (inputVar) inputVar.value = (prod.variante && prod.variante !== 'Única') ? prod.variante : '';

    const inputImg = document.getElementById('editRapidoImagenUrl');
    if (inputImg) {
        inputImg.value = prod.imagen_url && prod.imagen_url !== '/img/no-image.svg' ? prod.imagen_url : '';
        inputImg.oninput = () => {
            const previewImg = document.getElementById('editRapidoImg');
            if (previewImg) previewImg.src = inputImg.value.trim() || '/img/no-image.svg';
        };
    }

    document.getElementById('editRapidoSku').textContent = prod.codigo_sku || 'S/N';
    document.getElementById('editRapidoTituloPreview').textContent = prod.nombre || '';

    const img = document.getElementById('editRapidoImg');
    if (img) img.src = prod.imagen_url || '/img/no-image.svg';

    const badgeWeb = document.getElementById('editRapidoBadgeWeb');
    if (badgeWeb) {
        badgeWeb.textContent = prod.synced_web ? '🌐 Vinculado a Tienda Web' : '📁 Producto del Sistema';
    }

    const modal = document.getElementById('modalEditarProdRapido');
    if (modal) modal.classList.remove('hidden');
}

function cerrarModalEditarRapido() {
    const modal = document.getElementById('modalEditarProdRapido');
    if (modal) modal.classList.add('hidden');
}

async function guardarEdicionRapidaProducto(e) {
    if (e) e.preventDefault();

    const id = document.getElementById('editRapidoId').value;
    const nombre = document.getElementById('editRapidoNombre').value;
    const precio = document.getElementById('editRapidoPrecio').value;
    const stock = document.getElementById('editRapidoStock').value;
    const variante = document.getElementById('editRapidoVariante') ? document.getElementById('editRapidoVariante').value.trim() : '';
    const imagen_url = document.getElementById('editRapidoImagenUrl') ? document.getElementById('editRapidoImagenUrl').value.trim() : '';

    if (!nombre || nombre.trim() === '') {
        showToast('El nombre del producto no puede estar vacío.', 'warning');
        return;
    }

    try {
        const res = await fetch(`/api/productos/${id}/stock`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nombre,
                precio,
                stock,
                variante: variante || 'Única',
                imagen_url: imagen_url || '/img/no-image.svg'
            })
        });
        const data = await res.json();

        if (data.success) {
            showToast('Producto, variante y stock actualizados correctamente.', 'success');

            // Actualizar localmente en memoria
            const idx = CATALOGO_PRODUCTOS.findIndex(p => String(p.id) === String(id));
            if (idx !== -1) {
                CATALOGO_PRODUCTOS[idx].nombre = nombre;
                CATALOGO_PRODUCTOS[idx].precio = parseFloat(precio);
                CATALOGO_PRODUCTOS[idx].precio_efectivo = parseFloat(precio);
                CATALOGO_PRODUCTOS[idx].stock = parseInt(stock, 10);
                CATALOGO_PRODUCTOS[idx].variante = variante || 'Única';
                CATALOGO_PRODUCTOS[idx].imagen_url = imagen_url || '/img/no-image.svg';
                actualizarContadoresStockPills(CATALOGO_PRODUCTOS);
                renderizarCatalogoFiltrado();
            }

            cerrarModalEditarRapido();
        } else {
            showToast('Error al actualizar el producto: ' + (data.error || ''), 'error');
        }
    } catch (err) {
        showToast('Error de conexión al actualizar.', 'error');
    }
}

async function eliminarProductoDesdeModalRapido() {
    const id = document.getElementById('editRapidoId').value;
    if (id) {
        await eliminarProductoPorId(id);
    }
}

// ==========================================
// UNIFICACIÓN DE PRODUCTOS
// ==========================================
let PRODUCTO_UNIFICAR_A = null;
let PRODUCTO_UNIFICAR_B = null;

function abrirModalUnificarProductos(idInicial = null) {
    PRODUCTO_UNIFICAR_A = null;
    PRODUCTO_UNIFICAR_B = null;

    const modal = document.getElementById('modalUnificarProductos');
    if (!modal) return;

    document.getElementById('buscarUnificarInputA').value = '';
    document.getElementById('buscarUnificarInputB').value = '';
    document.getElementById('sugerenciasUnificarA').classList.add('hidden');
    document.getElementById('sugerenciasUnificarB').classList.add('hidden');
    document.getElementById('previewUnificarA').innerHTML = '<span class="italic">Buscá y seleccioná el primer producto</span>';
    document.getElementById('previewUnificarB').innerHTML = '<span class="italic">Buscá y seleccioná el segundo producto</span>';
    document.getElementById('labelRadioConsA').classList.add('hidden');
    document.getElementById('labelRadioConsB').classList.add('hidden');
    document.getElementById('radioConsA').checked = true;

    const btn = document.getElementById('btnConfirmarUnificar');
    if (btn) {
        btn.disabled = true;
        btn.classList.add('opacity-50', 'cursor-not-allowed');
    }

    if (idInicial) {
        seleccionarProductoParaUnificar('A', idInicial);
    }

    modal.classList.remove('hidden');
}

function cerrarModalUnificarProductos() {
    const modal = document.getElementById('modalUnificarProductos');
    if (modal) modal.classList.add('hidden');
}

function filtrarOpcionesUnificar(lado, termino) {
    const contenedor = document.getElementById(`sugerenciasUnificar${lado}`);
    const q = (termino || '').trim().toLowerCase();

    if (!q) {
        contenedor.classList.add('hidden');
        return;
    }

    const matches = CATALOGO_PRODUCTOS.filter(p => {
        const nom = (p.nombre || '').toLowerCase();
        const sku = (p.codigo_sku || '').toLowerCase();
        return nom.includes(q) || sku.includes(q);
    }).slice(0, 15);

    if (matches.length === 0) {
        contenedor.innerHTML = '<div class="p-2 text-xs text-slate-400 text-center">Sin resultados</div>';
    } else {
        contenedor.innerHTML = matches.map(p => `
            <div onclick="seleccionarProductoParaUnificar('${lado}', ${p.id})" class="p-2.5 hover:bg-slate-850 cursor-pointer border-b border-slate-800 text-xs text-white flex items-center justify-between gap-2 transition">
                <div class="flex items-center gap-2 min-w-0">
                    <img src="${p.imagen_url || '/img/no-image.svg'}" onerror="this.src='/img/no-image.svg'" class="w-8 h-8 rounded object-contain bg-slate-900 border border-slate-700 shrink-0">
                    <div class="truncate">
                        <b class="text-white">${p.nombre}</b>
                        <span class="text-[10px] text-slate-400 block font-mono">${p.codigo_sku || ''} • Stock: ${p.stock}</span>
                    </div>
                </div>
                <span class="text-emerald-400 font-bold shrink-0">$${(p.precio || 0).toLocaleString('es-AR')}</span>
            </div>
        `).join('');
    }

    contenedor.classList.remove('hidden');
}

function seleccionarProductoParaUnificar(lado, id) {
    const prod = CATALOGO_PRODUCTOS.find(p => p.id === id || String(p.id) === String(id));
    if (!prod) return;

    if (lado === 'A') {
        PRODUCTO_UNIFICAR_A = prod;
        document.getElementById('buscarUnificarInputA').value = prod.nombre;
        document.getElementById('sugerenciasUnificarA').classList.add('hidden');
        renderizarPreviewUnificar('A', prod);
        document.getElementById('labelRadioConsA').classList.remove('hidden');
    } else {
        PRODUCTO_UNIFICAR_B = prod;
        document.getElementById('buscarUnificarInputB').value = prod.nombre;
        document.getElementById('sugerenciasUnificarB').classList.add('hidden');
        renderizarPreviewUnificar('B', prod);
        document.getElementById('labelRadioConsB').classList.remove('hidden');
    }

    verificarEstadoBotonUnificar();
}

function renderizarPreviewUnificar(lado, p) {
    const preview = document.getElementById(`previewUnificar${lado}`);
    if (!preview) return;

    const badgeOrigen = p.synced_web
        ? `<span class="bg-sky-950/90 text-sky-400 border border-sky-800 text-[10px] font-bold px-2 py-0.5 rounded-md">🌐 Tienda Web</span>`
        : `<span class="bg-slate-800 text-slate-400 border border-slate-700 text-[10px] font-semibold px-2 py-0.5 rounded-md">📁 Solo Sistema</span>`;

    preview.innerHTML = `
        <div class="flex items-center gap-3 w-full text-left">
            <img src="${p.imagen_url || '/img/no-image.svg'}" onerror="this.src='/img/no-image.svg'" class="w-16 h-16 rounded-xl object-contain bg-slate-950 border border-slate-800 shrink-0">
            <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 mb-1">
                    ${badgeOrigen}
                    <span class="text-[10px] font-mono text-slate-400">${p.codigo_sku || ''}</span>
                </div>
                <h4 class="text-xs font-bold text-white truncate" title="${p.nombre}">${p.nombre}</h4>
                <div class="flex items-center justify-between mt-1 text-xs">
                    <span class="text-emerald-400 font-bold">$${(p.precio || 0).toLocaleString('es-AR')}</span>
                    <span class="${p.stock > 0 ? 'text-amber-400' : 'text-rose-400'} font-semibold font-mono">Stock: ${p.stock} u.</span>
                </div>
            </div>
        </div>
    `;
}

function verificarEstadoBotonUnificar() {
    const btn = document.getElementById('btnConfirmarUnificar');
    if (!btn) return;

    if (PRODUCTO_UNIFICAR_A && PRODUCTO_UNIFICAR_B && PRODUCTO_UNIFICAR_A.id !== PRODUCTO_UNIFICAR_B.id) {
        btn.disabled = false;
        btn.classList.remove('opacity-50', 'cursor-not-allowed');
    } else {
        btn.disabled = true;
        btn.classList.add('opacity-50', 'cursor-not-allowed');
    }
}

async function ejecutarUnificacionConfirmada() {
    if (!PRODUCTO_UNIFICAR_A || !PRODUCTO_UNIFICAR_B) return;
    if (PRODUCTO_UNIFICAR_A.id === PRODUCTO_UNIFICAR_B.id) {
        showToast('Debes seleccionar dos productos distintos para unificar.', 'warning');
        return;
    }

    const conservadoLado = document.querySelector('input[name="radioConservar"]:checked')?.value || 'A';
    const prodConservar = conservadoLado === 'A' ? PRODUCTO_UNIFICAR_A : PRODUCTO_UNIFICAR_B;
    const prodEliminar = conservadoLado === 'A' ? PRODUCTO_UNIFICAR_B : PRODUCTO_UNIFICAR_A;
    const sumarStock = document.getElementById('checkSumarStockUnificar').checked;

    const mensajeConfirm = `¿Confirmás la unificación?\n\n• SE CONSERVA: "${prodConservar.nombre}"\n• SE ABSORBE Y ELIMINA: "${prodEliminar.nombre}"\n\nTodo el historial de ventas del producto absorbido pasará al conservado.`;
    if (!confirm(mensajeConfirm)) {
        return;
    }

    const btn = document.getElementById('btnConfirmarUnificar');
    btn.disabled = true;
    btn.innerHTML = '<span>⏳</span><span>Unificando...</span>';

    try {
        const res = await fetch('/api/productos/unificar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                idConservar: prodConservar.id,
                idEliminar: prodEliminar.id,
                sumarStock
            })
        });

        const data = await res.json();
        if (data.success) {
            showToast(data.mensaje || 'Productos unificados correctamente.', 'success');
            cerrarModalUnificarProductos();
            await cargarCatalogoProductos();
        } else {
            showToast('Error al unificar: ' + (data.error || ''), 'error');
        }
    } catch (err) {
        console.error('Error al unificar productos:', err);
        showToast('Error de conexión al unificar productos.', 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<span>🔗</span><span>Confirmar Unificación</span>';
    }
}

// ==========================================
// MODAL PRODUCTO MANUAL
// ==========================================
function abrirModalManual() { document.getElementById('modalManual').classList.remove('hidden'); }
function cerrarModalManual() { document.getElementById('modalManual').classList.add('hidden'); }

async function guardarProductoManual() {
    const nombre = document.getElementById('manualNombre').value;
    const variante = document.getElementById('manualVariante').value;
    const precio = document.getElementById('manualPrecio').value;

    if (!nombre || !precio) {
        showToast('Nombre y precio son obligatorios.', 'warning');
        return;
    }

    const res = await fetch('/api/productos/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre, variante, precio, stock: 99, marca: MARCA_ACTUAL })
    });

    const data = await res.json();
    if (data.success) {
        seleccionarProducto(data.producto);
        cerrarModalManual();
        document.getElementById('manualNombre').value = '';
        document.getElementById('manualVariante').value = '';
        document.getElementById('manualPrecio').value = '';
        showToast('Producto manual creado e insertado.', 'success');
    } else {
        showToast('Error al crear producto.', 'error');
    }
}

// ==========================================
// LECTOR DE CÓDIGO DE BARRAS / CÁMARA
// ==========================================
function abrirModalScanner() {
    document.getElementById('modalScanner').classList.remove('hidden');
    iniciarEscaner();
}

function cerrarModalScanner() {
    detenerEscaner();
    document.getElementById('modalScanner').classList.add('hidden');
}

async function iniciarEscaner() {
    const statusDiv = document.getElementById('scannerStatus');
    statusDiv.textContent = 'Accediendo a la cámara...';

    if (typeof Html5Qrcode === 'undefined') {
        statusDiv.textContent = 'Librería de escaneo no disponible.';
        return;
    }

    try {
        if (!html5QrCodeScanner) {
            html5QrCodeScanner = new Html5Qrcode("scannerReader");
        }

        const config = { fps: 10, qrbox: { width: 220, height: 160 } };
        await html5QrCodeScanner.start(
            { facingMode: "environment" },
            config,
            async (decodedText) => {
                detenerEscaner();
                cerrarModalScanner();
                showToast(`Código detectado: ${decodedText}`, 'info');

                // Buscar producto por el código escaneado
                const res = await fetch(`/api/productos/buscar?q=${encodeURIComponent(decodedText)}&marca=${MARCA_ACTUAL}`);
                const productos = await res.json();

                if (productos && productos.length > 0) {
                    seleccionarProducto(productos[0]);
                } else {
                    document.getElementById('prodSearch').value = decodedText;
                    buscarProductos(decodedText);
                    showToast(`No se encontró producto exacto para ${decodedText}. Buscando coincidencias...`, 'warning');
                }
            },
            (errorMessage) => {
                // Errores de frame ignorados
            }
        );
        statusDiv.textContent = '📷 Apuntá al código de barras';
    } catch (err) {
        statusDiv.textContent = 'No se pudo activar la cámara: ' + (err.message || err);
    }
}

function detenerEscaner() {
    if (html5QrCodeScanner) {
        html5QrCodeScanner.stop().catch(() => {}).finally(() => {
            html5QrCodeScanner = null;
        });
    }
}

// ==========================================
// IMPRESIÓN DE ETIQUETAS TÉRMICAS
// ==========================================
function imprimirEtiquetaUltima() {
    if (ultimaOrdenGuardada) {
        imprimirTicketPlantilla(
            ultimaOrdenGuardada.cliente_nombre,
            ultimaOrdenGuardada.cliente_telefono,
            ultimaOrdenGuardada.modo_entrega,
            ultimaOrdenGuardada.direccion_envio,
            ultimaOrdenGuardada.horario_envio,
            ultimaOrdenGuardada.costo_envio,
            ultimaOrdenGuardada.total,
            document.getElementById('chk_prod_abonado')?.checked,
            document.getElementById('chk_abonado_total')?.checked
        );
    } else {
        imprimirEtiqueta();
    }
}

function imprimirEtiquetaDirecta(orden) {
    if (!orden) return;
    const chkProd = orden.pago_envio === 'PRODUCTO_ABONADO';
    const chkTotal = orden.pago_envio === 'ABONADO_TOTAL' || (!orden.pago_envio && (orden.estado === 'Abonado' || orden.estado === 'Finalizado'));

    imprimirTicketPlantilla(
        orden.cliente_nombre,
        orden.cliente_telefono,
        orden.modo_entrega,
        orden.direccion_envio,
        orden.horario_envio,
        orden.costo_envio || 0,
        orden.total || 0,
        chkProd,
        chkTotal
    );
}

function imprimirEtiqueta() {
    const cliente = document.getElementById('cliente_nombre').value || 'Cliente sin especificar';
    const telefono = document.getElementById('cliente_telefono').value || 'Sin teléfono';
    const modo = document.getElementById('modo_entrega').value;
    const direccion = document.getElementById('direccion_envio').value;
    const horario = document.getElementById('horario_envio').value;

    const chkProdAbonado = document.getElementById('chk_prod_abonado') ? document.getElementById('chk_prod_abonado').checked : false;
    const chkAbonadoTotal = document.getElementById('chk_abonado_total') ? document.getElementById('chk_abonado_total').checked : false;

    const subtotal = carrito.reduce((acc, item) => acc + (item.precio * item.cantidad), 0);
    const costoEnvio = parseFloat(document.getElementById('costo_envio').value) || 0;
    const totalCompleto = subtotal + costoEnvio;

    imprimirTicketPlantilla(cliente, telefono, modo, direccion, horario, costoEnvio, totalCompleto, chkProdAbonado, chkAbonadoTotal);
}

function imprimirTicketPlantilla(cliente, telefono, modo, direccion, horario, costoEnvio, totalCompleto, chkProdAbonado, chkAbonadoTotal) {
    let etiquetaTexto = "";
    let montoMostrar = totalCompleto;
    let subtituloMonto = "";

    if (chkAbonadoTotal) {
        etiquetaTexto = `<div class="badge-abonado">ABONADO</div>`;
        montoMostrar = 0;
        subtituloMonto = "(Abonado $0.00)";
    } else if (chkProdAbonado) {
        etiquetaTexto = `<div class="badge-prod-abonado">PRODUCTO ABONADO</div>`;
        montoMostrar = costoEnvio;
        subtituloMonto = "(Cobrar solo envío)";
    } else if (modo === 'Envio' && costoEnvio > 0) {
        subtituloMonto = `(Inc. envío $${parseFloat(costoEnvio).toFixed(2)})`;
    }

    const esIncanto = MARCA_ACTUAL === 'incanto';
    const logoSrc = esIncanto ? '/logos/incanto.png' : '/logos/panatech.png';
    const colorMarca = esIncanto ? '#be123c' : '#0284c7';
    const igAccount = esIncanto ? 'incanto.rosario' : 'panatech.rosario';
    const direccionLocal = 'Callao 1255 11E, Rosario';

    const vent = window.open('', '_blank', 'width=420,height=650');
    vent.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>Etiqueta de Envío</title>
            <style>
                * { box-sizing: border-box; }
                body { 
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; 
                    padding: 10px; 
                    margin: 0; 
                    width: 280px; 
                    color: #000;
                }
                .ticket { 
                    border: 2px solid ${colorMarca}; 
                    border-radius: 12px; 
                    padding: 12px; 
                    background: #fff;
                }
                .header { 
                    text-align: center; 
                    border-bottom: 2px dashed #ccc; 
                    padding-bottom: 8px; 
                    margin-bottom: 10px; 
                }
                .logo { 
                    max-width: 100px; 
                    max-height: 50px; 
                    object-fit: contain; 
                    margin-bottom: 4px; 
                }
                .field { 
                    margin-bottom: 8px; 
                    font-size: 12px; 
                    line-height: 1.3; 
                }
                .label { 
                    font-weight: 700; 
                    color: #475569; 
                    text-transform: uppercase; 
                    font-size: 10px; 
                    display: block; 
                }
                .value { 
                    font-size: 13px; 
                    font-weight: 600; 
                    color: #0f172a; 
                    display: flex;
                    align-items: center;
                    gap: 5px;
                }
                .icon-img {
                    width: 14px;
                    height: 14px;
                    object-fit: contain;
                }
                .badge-modo {
                    display: inline-block;
                    padding: 3px 8px;
                    border-radius: 6px;
                    font-size: 11px;
                    font-weight: bold;
                    background: ${modo === 'Envio' ? '#e0f2fe' : '#fef3c7'};
                    color: ${modo === 'Envio' ? '#0369a1' : '#b45309'};
                    margin-top: 2px;
                }
                .badge-abonado {
                    display: inline-block;
                    padding: 3px 8px;
                    border-radius: 6px;
                    font-size: 11px;
                    font-weight: 900;
                    background: #dcfce7;
                    color: #15803d;
                    border: 1px solid #16a34a;
                    margin-top: 4px;
                }
                .badge-prod-abonado {
                    display: inline-block;
                    padding: 3px 8px;
                    border-radius: 6px;
                    font-size: 11px;
                    font-weight: 900;
                    background: #fef3c7;
                    color: #b45309;
                    border: 1px solid #d97706;
                    margin-top: 4px;
                }
                .total-box {
                    border-top: 2px dashed #ccc;
                    margin-top: 10px;
                    padding-top: 8px;
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                }
                .total-title {
                    font-size: 11px;
                    font-weight: 800;
                    color: #334155;
                    text-transform: uppercase;
                }
                .total-monto {
                    font-size: 16px;
                    font-weight: 900;
                    color: ${colorMarca};
                }
                .footer { 
                    font-size: 10px; 
                    margin-top: 10px; 
                    border-top: 1px dashed #ccc; 
                    padding-top: 8px; 
                    color: #475569; 
                    font-weight: 600;
                    display: flex;
                    flex-direction: column;
                    gap: 4px;
                }
                .footer-item {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                }
                .print-bar {
                    margin-bottom: 10px;
                    text-align: center;
                }
                .btn-imprimir {
                    background: ${colorMarca};
                    color: #fff;
                    border: none;
                    padding: 6px 12px;
                    border-radius: 6px;
                    font-weight: bold;
                    font-size: 11px;
                    cursor: pointer;
                }
                @media print {
                    .print-bar { display: none; }
                }
            </style>
        </head>
        <body>
            <div class="print-bar">
                <button class="btn-imprimir" onclick="window.print()">🖨️ Imprimir Etiqueta</button>
            </div>
            <div class="ticket">
                <div class="header">
                    <img src="${logoSrc}" class="logo" alt="${MARCA_ACTUAL}" onerror="this.style.display='none'">
                </div>
                
                <div class="field">
                    <span class="label">👤 Cliente</span>
                    <span class="value">${escapeHtml(cliente || '-')}</span>
                </div>

                <div class="field">
                    <span class="label">Teléfono</span>
                    <span class="value">
                        <img src="/logos/whatsapp.png" class="icon-img" alt="WA" onerror="this.src='https://cdn-icons-png.flaticon.com/512/733/733585.png'">
                        ${escapeHtml(telefono || '-')}
                    </span>
                </div>

                <div class="field">
                    <span class="label">📦 Modo de Entrega</span>
                    <div class="badge-modo">
                        ${modo === 'Envio' ? '🛵 ENVÍO A DOMICILIO' : '🛍️ RETIRO EN LOCAL'}
                    </div>
                    ${etiquetaTexto ? `<div>${etiquetaTexto}</div>` : ''}
                </div>
                
                ${modo === 'Envio' ? `
                    <div class="field">
                        <span class="label">📍 Dirección Envío</span>
                        <span class="value">${escapeHtml(direccion || '-')}</span>
                    </div>
                    <div class="field">
                        <span class="label">🕒 Horario</span>
                        <span class="value">${escapeHtml(horario || '-')}</span>
                    </div>
                ` : ''}

                <div class="total-box">
                    <div>
                        <div class="total-title">Total a Cobrar</div>
                        ${subtituloMonto ? `<div style="font-size: 9px; color: #64748b;">${subtituloMonto}</div>` : ''}
                    </div>
                    <div class="total-monto">$${parseFloat(montoMostrar || 0).toFixed(2)}</div>
                </div>
                
                <div class="footer">
                    <div class="footer-item">
                        <img src="/logos/instagram.png" class="icon-img" alt="IG" onerror="this.src='https://cdn-icons-png.flaticon.com/512/2111/2111463.png'">
                        <span>${igAccount}</span>
                    </div>
                    <div class="footer-item">
                        <img src="/logos/ubicacion.png" class="icon-img" alt="Ubicación" onerror="this.src='https://cdn-icons-png.flaticon.com/512/535/535239.png'">
                        <span>${direccionLocal}</span>
                    </div>
                </div>
            </div>
            <script>
                window.onload = function() { 
                    setTimeout(function() {
                        window.print(); 
                    }, 300);
                }
            </script>
        </body>
        </html>
    `);
}

// ==========================================
// MÓDULO DE GESTIÓN DE USUARIOS (Solo npanadisi)
// ==========================================
let listaUsuariosEnMemoria = [];
let usuarioEnEdicion = null;

function abrirModalUsuarios() {
    cambiarSeccion('usuarios');
}

function cerrarModalUsuarios() {
    cambiarSeccion('nueva');
}

async function cargarListaUsuarios() {
    const container = document.getElementById('listaUsuariosContainer');
    if (!container) return;
    container.innerHTML = '<p class="text-xs text-slate-400 italic p-3 text-center">Cargando lista de usuarios...</p>';

    try {
        const res = await fetch(`/api/usuarios`);
        if (!res.ok) throw new Error('No se pudo cargar la lista');

        const usuarios = await res.json();
        listaUsuariosEnMemoria = usuarios || [];

        if (listaUsuariosEnMemoria.length === 0) {
            container.innerHTML = '<p class="text-xs text-slate-400 italic p-3 text-center">No hay usuarios registrados.</p>';
            return;
        }

        container.innerHTML = listaUsuariosEnMemoria.map(u => {
            const esEsteAdmin = (u.username || '').toLowerCase() === 'npanadisi';
            
            // Resumen de permisos Panatech
            const panaHabilitado = u.panatech && u.panatech.habilitado;
            const panaPermisos = [];
            if (panaHabilitado) {
                if (u.panatech.permisos?.nueva_orden) panaPermisos.push('Nueva');
                if (u.panatech.permisos?.busqueda) panaPermisos.push('Buscar');
                if (u.panatech.permisos?.stock) panaPermisos.push('Stock');
                if (u.panatech.permisos?.informes) panaPermisos.push('Informes');
            }

            // Resumen de permisos Incanto
            const incaHabilitado = u.incanto && u.incanto.habilitado;
            const incaPermisos = [];
            if (incaHabilitado) {
                if (u.incanto.permisos?.nueva_orden) incaPermisos.push('Nueva');
                if (u.incanto.permisos?.busqueda) incaPermisos.push('Buscar');
                if (u.incanto.permisos?.stock) incaPermisos.push('Stock');
                if (u.incanto.permisos?.informes) incaPermisos.push('Informes');
            }

            return `
                <div class="p-3 bg-slate-900/80 rounded-xl border border-slate-700/80 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <div class="space-y-1">
                        <div class="flex items-center gap-2">
                            <span class="text-sm font-black text-white">👤 ${u.username}</span>
                            ${esEsteAdmin ? '<span class="text-[9px] bg-violet-900/60 text-violet-300 border border-violet-600/40 px-2 py-0.5 rounded-full font-bold">Admin</span>' : ''}
                        </div>
                        <div class="flex flex-wrap items-center gap-2 text-[10px]">
                            <!-- Panatech pill -->
                            <span class="px-2 py-0.5 rounded-md font-semibold ${panaHabilitado ? 'bg-sky-950 text-sky-300 border border-sky-600/30' : 'bg-slate-800 text-slate-500 line-through'}">
                                🔵 Panatech: ${panaHabilitado ? panaPermisos.join(', ') || 'Sin menús' : 'Deshabilitado'}
                            </span>
                            <!-- Incanto pill -->
                            <span class="px-2 py-0.5 rounded-md font-semibold ${incaHabilitado ? 'bg-rose-950 text-rose-300 border border-rose-600/30' : 'bg-slate-800 text-slate-500 line-through'}">
                                🌸 Incanto: ${incaHabilitado ? incaPermisos.join(', ') || 'Sin menús' : 'Deshabilitado'}
                            </span>
                        </div>
                    </div>

                    <div class="flex items-center gap-1.5 self-end sm:self-center">
                        <button type="button" onclick="editarUsuario('${u.username}')" class="bg-slate-800 hover:bg-slate-700 text-violet-300 px-2.5 py-1 rounded-lg text-xs font-bold border border-slate-700 transition">
                            ✏️ Editar
                        </button>
                        ${!esEsteAdmin ? `
                            <button type="button" onclick="eliminarUsuario('${u.username}')" class="bg-rose-950/60 hover:bg-rose-900 text-rose-300 px-2.5 py-1 rounded-lg text-xs font-bold border border-rose-800/40 transition">
                                🗑️ Eliminar
                            </button>
                        ` : ''}
                    </div>
                </div>
            `;
        }).join('');
    } catch (err) {
        container.innerHTML = '<p class="text-xs text-rose-400 p-3 text-center">Error al cargar la lista de usuarios.</p>';
    }
}

function mostrarFormularioNuevoUsuario() {
    usuarioEnEdicion = null;
    document.getElementById('formUsuarioTitulo').textContent = 'Crear Nuevo Usuario';
    document.getElementById('usrUsername').value = '';
    document.getElementById('usrUsername').removeAttribute('readonly');
    const inputPass = document.getElementById('usrPassword');
    inputPass.value = '';
    inputPass.placeholder = 'Contraseña de ingreso';

    // Marcar Panatech habilitado por defecto con menús básicos
    document.getElementById('usrHabilitadoPanatech').checked = true;
    document.getElementById('p_pana_nueva').checked = true;
    document.getElementById('p_pana_busqueda').checked = true;
    document.getElementById('p_pana_stock').checked = true;
    document.getElementById('p_pana_informes').checked = false;

    // Incanto deshabilitado por defecto
    document.getElementById('usrHabilitadoIncanto').checked = false;
    document.getElementById('p_inca_nueva').checked = false;
    document.getElementById('p_inca_busqueda').checked = false;
    document.getElementById('p_inca_stock').checked = false;
    document.getElementById('p_inca_informes').checked = false;

    togglePermisosMarca('panatech');
    togglePermisosMarca('incanto');

    document.getElementById('formUsuarioContainer').classList.remove('hidden');
    document.getElementById('formUsuarioContainer').scrollIntoView({ behavior: 'smooth' });
}

function cancelarEdicionUsuario() {
    usuarioEnEdicion = null;
    const form = document.getElementById('formUsuarioContainer');
    if (form) form.classList.add('hidden');
}

function togglePermisosMarca(marca) {
    if (marca === 'panatech') {
        const activo = document.getElementById('usrHabilitadoPanatech').checked;
        const container = document.getElementById('permisosPanatechContainer');
        if (container) {
            container.style.opacity = activo ? '1' : '0.4';
            container.style.pointerEvents = activo ? 'auto' : 'none';
        }
    } else if (marca === 'incanto') {
        const activo = document.getElementById('usrHabilitadoIncanto').checked;
        const container = document.getElementById('permisosIncantoContainer');
        if (container) {
            container.style.opacity = activo ? '1' : '0.4';
            container.style.pointerEvents = activo ? 'auto' : 'none';
        }
    }
}

function editarUsuario(username) {
    const u = listaUsuariosEnMemoria.find(x => x.username === username);
    if (!u) return;

    usuarioEnEdicion = u.username;
    document.getElementById('formUsuarioTitulo').textContent = `Editar Usuario: ${u.username}`;
    
    const inputUsr = document.getElementById('usrUsername');
    inputUsr.value = u.username;
    if (u.username.toLowerCase() === 'npanadisi') {
        inputUsr.setAttribute('readonly', 'true');
    } else {
        inputUsr.removeAttribute('readonly');
    }

    const inputPass = document.getElementById('usrPassword');
    inputPass.value = '';
    inputPass.placeholder = 'Dejar en blanco para mantener la actual';

    // Cargar Panatech
    const panaHab = !!(u.panatech && u.panatech.habilitado);
    document.getElementById('usrHabilitadoPanatech').checked = panaHab;
    document.getElementById('p_pana_nueva').checked = !!u.panatech?.permisos?.nueva_orden;
    document.getElementById('p_pana_busqueda').checked = !!u.panatech?.permisos?.busqueda;
    document.getElementById('p_pana_stock').checked = !!u.panatech?.permisos?.stock;
    document.getElementById('p_pana_informes').checked = !!u.panatech?.permisos?.informes;

    // Cargar Incanto
    const incaHab = !!(u.incanto && u.incanto.habilitado);
    document.getElementById('usrHabilitadoIncanto').checked = incaHab;
    document.getElementById('p_inca_nueva').checked = !!u.incanto?.permisos?.nueva_orden;
    document.getElementById('p_inca_busqueda').checked = !!u.incanto?.permisos?.busqueda;
    document.getElementById('p_inca_stock').checked = !!u.incanto?.permisos?.stock;
    document.getElementById('p_inca_informes').checked = !!u.incanto?.permisos?.informes;

    togglePermisosMarca('panatech');
    togglePermisosMarca('incanto');

    document.getElementById('formUsuarioContainer').classList.remove('hidden');
    document.getElementById('formUsuarioContainer').scrollIntoView({ behavior: 'smooth' });
}

async function guardarUsuarioForm() {
    const username = document.getElementById('usrUsername').value.trim();
    const password = document.getElementById('usrPassword').value.trim();

    if (!username) {
        showToast('El nombre de usuario es obligatorio.', 'warning');
        return;
    }

    if (!usuarioEnEdicion && !password) {
        showToast('La contraseña es obligatoria para un usuario nuevo.', 'warning');
        return;
    }

    const habPanatech = document.getElementById('usrHabilitadoPanatech').checked;
    const habIncanto = document.getElementById('usrHabilitadoIncanto').checked;

    if (!habPanatech && !habIncanto) {
        showToast('Debés habilitar al menos un emprendimiento (Panatech o Incanto).', 'warning');
        return;
    }

    const payload = {
        usuario: {
            username,
            password,
            panatech: {
                habilitado: habPanatech,
                permisos: {
                    nueva_orden: habPanatech && document.getElementById('p_pana_nueva').checked,
                    busqueda: habPanatech && document.getElementById('p_pana_busqueda').checked,
                    stock: habPanatech && document.getElementById('p_pana_stock').checked,
                    informes: habPanatech && document.getElementById('p_pana_informes').checked
                }
            },
            incanto: {
                habilitado: habIncanto,
                permisos: {
                    nueva_orden: habIncanto && document.getElementById('p_inca_nueva').checked,
                    busqueda: habIncanto && document.getElementById('p_inca_busqueda').checked,
                    stock: habIncanto && document.getElementById('p_inca_stock').checked,
                    informes: habIncanto && document.getElementById('p_inca_informes').checked
                }
            }
        }
    };

    try {
        const res = await fetch('/api/usuarios', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await res.json();
        if (data.success) {
            showToast(`Usuario ${username} guardado exitosamente.`, 'success');
            cancelarEdicionUsuario();
            cargarListaUsuarios();
            // Si nos editamos a nosotros mismos, recargar permisos
            if (username.toLowerCase() === (USUARIO_ACTUAL || '').toLowerCase()) {
                cargarPermisosUsuario();
            }
        } else {
            showToast('Error: ' + (data.error || 'No se pudo guardar'), 'error');
        }
    } catch (err) {
        showToast('Error de conexión al guardar usuario.', 'error');
    }
}

async function eliminarUsuario(username) {
    if (!confirm(`¿Estás seguro de que querés eliminar al usuario "${username}"?`)) {
        return;
    }

    try {
        const res = await fetch(`/api/usuarios/${encodeURIComponent(username)}`, {
            method: 'DELETE'
        });

        const data = await res.json();
        if (data.success) {
            showToast(`Usuario ${username} eliminado.`, 'info');
            cancelarEdicionUsuario();
            cargarListaUsuarios();
        } else {
            showToast('Error: ' + (data.error || 'No se pudo eliminar'), 'error');
        }
    } catch (err) {
        showToast('Error de conexión al eliminar usuario.', 'error');
    }
}
