const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const bcrypt = require('bcryptjs');
const { crearBase, servirPostgrest } = require('./baseLocal');

const estado = {};
const tienda = { stock: { 501: 10, 502: 8 }, llamadas: [], respuesta: null };
const fetchReal = global.fetch;
let db, base, servidores, cookie;

// Tiendanube simulada. Cualquier otro destino externo hace fallar la prueba.
global.fetch = async (url, op = {}) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return fetchReal(url, op);
    if (!u.startsWith('https://api.tiendanube.com/v1/77/')) throw new Error('Salida externa no permitida: ' + u);
    if (op.method === 'POST') {
        const cuerpo = JSON.parse(op.body);
        tienda.llamadas.push({ u, ...cuerpo });
        if (tienda.respuesta) return tienda.respuesta();
        tienda.stock[cuerpo.id] = Math.max(0, tienda.stock[cuerpo.id] + cuerpo.value);
        return new Response('[]', { status: 200 });
    }
    return Response.json([{ id: 900, name: { es: 'Parlante' }, images: [], variants: [
        { id: 501, price: '100', stock: tienda.stock[501], values: [{ es: 'Negro' }] },
        { id: 502, price: '100', stock: tienda.stock[502], values: [{ es: 'Rojo' }] }] }]);
};

const meta = (variantId, synced_web = true) => ({ productId: '900', variantId, synced_web, imagen_url: `http://foto/${variantId}.jpg` });

test.before(async () => {
    db = await crearBase(`
        insert into productos (nombre, variante, stock, precio, marca, codigo_sku) values
            ('Parlante', 'Negro', 10, 85, 'panatech', 'P1'), ('Parlante', 'Rojo', 8, 85, 'panatech', 'P2'), ('Crema', 'Única', 5, 10, 'incanto', 'I1');
        insert into ordenes (numero_orden, estado, total, costo_envio, fecha, cliente_nombre, vendedor, observaciones) values
            ('#INC-1001', 'Finalizado', 100, 0, now(), 'Ana', '<img src=x>', null),
            ('#INC-1002', 'Cancelado', 700, 0, now(), 'Eva', 'v', null),
            ('#INC-MAY-CMP-123456', 'Finalizado', 5000, 0, now(), 'Prov', 'v', '{}');
        insert into orden_detalles (orden_id, producto_id, cantidad, precio_unitario) values (1, 3, 1, 100), (2, 3, 7, 100);
    `);
    await db.query("insert into app_config (clave, valor) values ('metadata_panatech', $1), ('metadata_incanto', $2), ('usuarios', $3)", [
        JSON.stringify({ 1: meta(501), 2: meta(502) }), JSON.stringify({ 3: meta(null) }),
        JSON.stringify([{ username: 'npanadisi', password: bcrypt.hashSync('prueba', 4), panatech: { habilitado: true }, incanto: { habilitado: true } }])]);
    const pg = servirPostgrest(db, estado);
    await new Promise(r => pg.listen(0, '127.0.0.1', r));
    Object.assign(process.env, {
        SUPABASE_URL: `http://127.0.0.1:${pg.address().port}`, SUPABASE_KEY: 'falsa', JWT_SECRET: 'prueba', NODE_ENV: 'production', VERCEL: '1',
        TIENDANUBE_PANATECH_STORE_ID: '77', TIENDANUBE_PANATECH_ACCESS_TOKEN: 'falso',
        TIENDANUBE_INCANTO_STORE_ID: '', TIENDANUBE_INCANTO_ACCESS_TOKEN: ''
    });
    const web = require('../server').listen(0, '127.0.0.1');
    await new Promise(r => web.on('listening', r));
    base = `http://127.0.0.1:${web.address().port}`;
    servidores = [pg, web];
    const r = await fetchReal(`${base}/login/panatech`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json' }, body: '{"usuario":"npanadisi","password":"prueba"}' });
    cookie = r.headers.get('set-cookie').split(';')[0];
});
test.after(async () => {
    servidores.forEach(s => { s.closeAllConnections(); s.close(); });
    await db.close();
});

const api = async (metodo, ruta, cuerpo) => {
    const r = await fetchReal(base + ruta, { method: metodo, headers: { 'content-type': 'application/json', cookie }, body: cuerpo && JSON.stringify(cuerpo) });
    return r.json();
};
const pagina = ruta => fetchReal(base + ruta, { headers: { cookie } });
const stock = async id => (await db.query('select stock from productos where id = $1', [id])).rows[0].stock;
const pedido = (id, cantidad, extra = {}) => ({ marca: 'panatech', cliente_nombre: 'Ana', total: 1, estado: 'Finalizado', productos: [{ id, cantidad, precio: 1 }], ...extra });

test('métricas, búsqueda e informes de Incanto no incluyen al mayorista', async () => {
    const m = await api('GET', '/api/metricas/hoy?marca=incanto');
    assert.equal(m.totalVentas, 100);
    const lista = await api('GET', '/api/ordenes/avanzada?marca=incanto');
    assert.deepEqual(lista.map(o => o.numero_orden), ['#INC-1002', '#INC-1001']);
    assert.ok(lista.every(o => o.orden_detalles[0].productos.imagen_url === 'http://foto/null.jpg'));

    const html = await (await pagina(`/reporte-presentacion?marca=incanto&desde="><script>x`)).text();
    assert.ok(!html.includes('<img src=x>') && !html.includes('"><script>x'));
    assert.ok(html.includes('$100,00') && !html.includes('$800,00') && !html.includes('$5.100,00'));

    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(await (await pagina(`/api/ordenes/exportar?marca=incanto`)).arrayBuffer());
    assert.equal(libro.worksheets[0].getCell('B6').value, 100);
    assert.equal(libro.worksheets[1].getCell('L4').value.result, 100);
});

test('vender descuenta en la tienda y sincronizar no deshace la venta', async () => {
    const r = await api('POST', '/api/ordenes', pedido(1, 3));
    assert.deepEqual(r.stockWeb, { enviados: 1, pendientes: 0, revisar: 0 });
    assert.deepEqual(tienda.llamadas.pop(), { u: 'https://api.tiendanube.com/v1/77/products/900/variants/stock', action: 'variation', value: -3, id: 501 });
    const s = await api('POST', '/api/productos/sync-web', { marca: 'panatech' });
    assert.equal(s.success, true, s.error);
    assert.deepEqual([await stock(1), await stock(2), tienda.stock[501]], [7, 8, 7]);

    await api('PATCH', `/api/ordenes/${r.id}/estado`, { estado: 'Cancelado' });
    assert.deepEqual([await stock(1), tienda.stock[501]], [10, 10]);
});

test('si la tienda rechaza el descuento, la venta queda y se reintenta al sincronizar', async () => {
    tienda.respuesta = () => new Response('sin permiso', { status: 403 });
    const r = await api('POST', '/api/ordenes', pedido(2, 2));
    assert.equal(r.success, true);
    assert.equal(r.stockWeb.pendientes, 1);
    await api('POST', '/api/productos/sync-web', { marca: 'panatech' });
    assert.deepEqual([await stock(2), tienda.stock[502]], [6, 8]);
    tienda.respuesta = null;
    await api('POST', '/api/productos/sync-web', { marca: 'panatech' });
    assert.deepEqual([await stock(2), tienda.stock[502]], [6, 6]);
});

test('sin respuesta de la tienda no se reintenta a ciegas', async () => {
    tienda.respuesta = () => { throw new Error('timeout'); };
    const r = await api('POST', '/api/ordenes', pedido(2, 1));
    assert.equal(r.stockWeb.revisar, 1);
    tienda.respuesta = null;
    tienda.llamadas.length = 0;
    await api('POST', '/api/productos/sync-web', { marca: 'panatech' });
    assert.equal(tienda.llamadas.length, 0);
});

test('en Incanto, sin API, el descuento queda pendiente', async () => {
    const r = await api('POST', '/api/ordenes', pedido(3, 2, { marca: 'incanto' }));
    assert.equal(r.numero_orden, '#INC-1003');
    assert.equal(r.stockWeb.pendientes, 1);
    assert.equal(await stock(3), 3);
});

test('una falla de lectura no pisa usuarios ni fotos', async () => {
    const antes = (await db.query('select * from app_config order by clave')).rows;
    estado.fallar = (metodo, url) => metodo === 'GET' && url.includes('app_config');
    const reloj = Date.now;
    Date.now = () => reloj() + 120000;
    try {
        await fetchReal(`${base}/login/incanto`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"usuario":"a","password":"b"}' });
        const r = await api('PUT', '/api/productos/1/stock', { imagen_url: 'http://otra' });
        assert.equal(r.success, false);
        await api('POST', '/api/productos/sync-web', { marca: 'panatech' });
    } finally {
        Date.now = reloj;
        estado.fallar = null;
    }
    assert.deepEqual((await db.query('select * from app_config order by clave')).rows, antes);
});

test('exporta e importa más de 1000 productos sin duplicar', async () => {
    await db.exec("insert into productos (nombre, variante, stock, precio, marca, codigo_sku) select 'Item ' || g, 'Única', 1, 1, 'incanto', 'X' || g from generate_series(1, 1200) g");
    const archivo = Buffer.from(await (await pagina(`/api/productos/exportar-excel?marca=incanto`)).arrayBuffer());
    // Importar sólo las últimas 5 filas alcanza para comprobar que reconoce productos pasados los 1000
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(archivo);
    const hoja = libro.getWorksheet('Stock y Precios') || libro.worksheets[0];
    assert.ok(hoja.rowCount >= 1201, `filas: ${hoja.rowCount}`);
    const corto = new ExcelJS.Workbook();
    const h2 = corto.addWorksheet('Stock y Precios');
    h2.addRow(['ID', 'Producto', 'Stock']);
    (await db.query("select id, nombre from productos where marca = 'incanto' order by id desc limit 5")).rows.forEach(p => h2.addRow([Number(p.id), p.nombre, 9]));
    const r = await api('POST', '/api/productos/importar-excel', { marca: 'incanto', base64: Buffer.from(await corto.xlsx.writeBuffer()).toString('base64') });
    assert.deepEqual([r.actualizados, r.creados], [5, 0]);
});

test('unificar y crear producto manual', async () => {
    const m = await api('POST', '/api/productos/manual', { nombre: 'Nuevo', precio: 1, stock: 0, marca: 'incanto' });
    assert.equal(m.producto.stock, 0);
    const u = await api('POST', '/api/productos/unificar', { idConservar: m.producto.id, idEliminar: 3, sumarStock: true });
    assert.equal(u.success, true, u.error);
    assert.equal(u.productoConservado.stock, 3);
});

test('ya no existen rutas del módulo mayorista', async () => {
    for (const ruta of ['/api/mayorista/productos', '/reporte-mayorista', '/api/dolar/mep']) {
        assert.equal((await pagina(ruta)).status, 404);
    }
});
