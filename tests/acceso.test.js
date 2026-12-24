const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { crearBase, servirPostgrest } = require('./baseLocal');

let db, base, app, servidores;
const TODO = { nueva_orden: true, busqueda: true, stock: true, informes: true };
const usuario = (username, panatech, incanto) => ({
    username, password: bcrypt.hashSync('clave-' + username, 4),
    panatech: { habilitado: !!panatech, permisos: panatech || {} }, incanto: { habilitado: !!incanto, permisos: incanto || {} }
});

test.before(async () => {
    db = await crearBase(`
        insert into productos (nombre, variante, stock, precio, marca) values ('P', 'Única', 5, 1, 'panatech'), ('I', 'Única', 5, 1, 'incanto');
        insert into ordenes (numero_orden, estado, total, fecha) values ('#PAN-1001', 'Iniciado', 1, now()), ('#INC-1001', 'Iniciado', 1, now()), ('SYS_CONFIG_USUARIOS', 'Cancelado', 0, now());
    `);
    await db.query("insert into app_config (clave, valor) values ('usuarios', $1)", [JSON.stringify([
        usuario('npanadisi', TODO, TODO), usuario('pana', TODO, null), usuario('ventas', { nueva_orden: true }, null), usuario('vacio', null, {})])]);
    const pg = servirPostgrest(db, {});
    await new Promise(r => pg.listen(0, '127.0.0.1', r));
    Object.assign(process.env, {
        SUPABASE_URL: `http://127.0.0.1:${pg.address().port}`, SUPABASE_KEY: 'falsa', JWT_SECRET: 'prueba', NODE_ENV: 'production', VERCEL: '1',
        TIENDANUBE_PANATECH_STORE_ID: '', TIENDANUBE_PANATECH_ACCESS_TOKEN: '', TIENDANUBE_INCANTO_STORE_ID: '', TIENDANUBE_INCANTO_ACCESS_TOKEN: ''
    });
    app = require('../server');
    const web = app.listen(0, '127.0.0.1');
    await new Promise(r => web.on('listening', r));
    base = `http://127.0.0.1:${web.address().port}`;
    servidores = [pg, web];
});
test.after(async () => {
    servidores.forEach(s => { s.closeAllConnections(); s.close(); });
    await db.close();
});

const pedir = (metodo, ruta, cookie, cuerpo, cab = {}) => fetch(base + ruta, {
    method: metodo, redirect: 'manual', headers: { 'content-type': 'application/json', ...(cookie && { cookie }), ...cab }, body: cuerpo && JSON.stringify(cuerpo)
});
const codigo = async (...a) => (await pedir(...a)).status;
async function entrar(nombre, marca = 'panatech', clave = 'clave-' + nombre) {
    const r = await pedir('POST', `/login/${marca}`, null, { usuario: nombre, password: clave });
    return (r.headers.get('set-cookie') || '').split(';')[0];
}

test('ninguna ruta con datos responde sin sesión', async () => {
    const rutas = app.router.stack.filter(c => c.route).flatMap(c =>
        [].concat(c.route.path).flatMap(p => Object.keys(c.route.methods).map(m => [m.toUpperCase(), p])));
    const publicas = ['/', '/sw.js', '/manifest.json', '/login/:marca', '/api/logout'];
    const privadas = rutas.filter(([, p]) => !publicas.includes(p));
    assert.ok(privadas.length >= 20);
    for (const [m, p] of privadas) {
        const ruta = p.replace(/:\w+/g, '1') + '?marca=panatech&usuario=npanadisi';
        assert.equal(await codigo(m, ruta), 401, `${m} ${p}`);
    }
    const nav = await pedir('GET', '/reporte-presentacion?marca=incanto', null, null, { accept: 'text/html,*/*;q=0.8' });
    assert.deepEqual([nav.status, nav.headers.get('location')], [302, '/login/incanto']);
});

test('una sesión fabricada o sin versión de clave no sirve', async () => {
    const falso = (datos, secreto) => 'token=' + jwt.sign({ username: 'npanadisi', esAdmin: true, ...datos }, secreto);
    assert.equal(await codigo('GET', '/api/me', falso({}, 'fallback_secret_cambiar_en_produccion')), 401);
    assert.equal(await codigo('GET', '/api/me', falso({}, 'prueba')), 401);
});

test('cada usuario ve sólo su marca y sus secciones', async () => {
    const pana = await entrar('pana');
    assert.equal(await codigo('GET', '/api/ordenes/avanzada?marca=panatech', pana), 200);
    assert.equal(await codigo('GET', '/api/ordenes/avanzada?marca=incanto', pana), 403);
    assert.equal(await codigo('PATCH', '/api/ordenes/2/estado', pana, { estado: 'Cancelado', marca: 'panatech' }), 403);
    assert.equal(await codigo('PUT', '/api/productos/2/stock', pana, { stock: 1, marca: 'panatech' }), 403);
    assert.equal(await codigo('DELETE', '/api/productos/2', pana), 403);
    assert.equal(await codigo('PATCH', '/api/ordenes/3/estado', pana, { estado: 'Iniciado' }), 404);
    assert.equal(await codigo('GET', '/api/usuarios', pana), 403);
    assert.equal(await codigo('GET', '/reporte-presentacion?marca=incanto&usuario=npanadisi', pana), 403);
    assert.equal(await codigo('GET', '/reporte-presentacion?marca=panatech', pana), 200);

    const ventas = await entrar('ventas');
    assert.equal(await codigo('POST', '/api/ordenes', ventas, { estado: 'Iniciado', productos: [{ id: 1, cantidad: 1, precio: 1 }] }), 200);
    assert.equal(await codigo('GET', '/api/productos/buscar?marca=panatech', ventas), 200);
    assert.equal(await codigo('GET', '/api/metricas/hoy?marca=panatech', ventas), 200);
    assert.equal(await codigo('GET', '/api/productos/catalogo?marca=panatech', ventas), 403);
    assert.equal(await codigo('GET', '/api/ordenes/exportar?marca=panatech', ventas), 403);
    const cruzado = await pedir('POST', '/api/ordenes', ventas, { estado: 'Finalizado', productos: [{ id: 2, cantidad: 1, precio: 1 }] });
    assert.match((await cruzado.json()).error, /no son de esta marca/);

    const vacio = await entrar('vacio', 'incanto');
    assert.equal(await codigo('GET', '/api/me', vacio), 200);
    assert.equal(await codigo('GET', '/api/productos/buscar?marca=incanto', vacio), 403);
    assert.equal(await entrar('pana', 'incanto'), '');
});

test('cambiar permisos o contraseña, o borrar un usuario, rige con la sesión abierta', async () => {
    const admin = await entrar('npanadisi');
    const pana = await entrar('pana');
    const guardar = extra => codigo('POST', '/api/usuarios', admin, { usuario: { username: 'pana', panatech: { habilitado: true, permisos: { stock: true } }, incanto: {}, ...extra } });
    assert.equal(await guardar({}), 200);
    assert.equal(await codigo('GET', '/api/productos/catalogo?marca=panatech', pana), 200);
    assert.equal(await codigo('GET', '/api/ordenes/avanzada?marca=panatech', pana), 403);
    assert.equal(await guardar({ password: 'otra' }), 200);
    assert.equal(await codigo('GET', '/api/me', pana), 401);
    const nueva = await entrar('pana', 'panatech', 'otra');
    assert.equal(await codigo('GET', '/api/me', nueva), 200);
    assert.equal(await codigo('DELETE', '/api/usuarios/pana', admin), 200);
    assert.equal(await codigo('GET', '/api/me', nueva), 401);
});
