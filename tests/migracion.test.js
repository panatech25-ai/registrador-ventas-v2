const test = require('node:test');
const assert = require('node:assert/strict');
const { SQL, crearBase } = require('./baseLocal');

async function nuevaBase(t) {
    const db = await crearBase(`
        insert into productos (nombre, stock, precio, marca) values ('A', 10, 100, 'panatech'), ('B', 3, 50, 'panatech'), ('I', 5, 1, 'incanto');
        insert into ordenes (numero_orden, estado, observaciones) values
            ('#PAN-1180', 'Finalizado', null), ('#INC-1145', 'Preparado', null), ('#INC-MAY-CMP-999999', 'Finalizado', '{}'),
            ('SYS_CONFIG_USUARIOS', 'Cancelado', '[{"username":"x"}]');
        insert into orden_detalles (orden_id, producto_id, cantidad, precio_unitario) values (1, 1, 2, 100);
    `);
    t.after(() => db.close());
    return db;
}
const orden = (estado, productos, extra = {}) => JSON.stringify({ fecha: '2026-12-24', cliente_nombre: 'Ana', total: 1, estado, productos, ...extra });
const crear = async (db, datos, prefijo = 'PAN') => (await db.query('select guardar_orden($1::jsonb, $2) r', [datos, prefijo])).rows[0].r;
const editar = (db, id, datos) => db.query('select guardar_orden($1::jsonb, null, $2)', [datos, id]);
const estado = (db, id, e) => db.query('select cambiar_estado_orden($1, $2)', [id, e]);
const stock = async (db, id) => (await db.query('select stock from productos where id = $1', [id])).rows[0].stock;

test('la migración copia la configuración y se puede repetir', async (t) => {
    const db = await nuevaBase(t);
    await crear(db, orden('Finalizado', [{ id: 1, cantidad: 1, precio: 1 }]));
    await db.exec(SQL);
    const { rows } = await db.query('select clave, valor from app_config');
    assert.deepEqual(rows, [{ clave: 'usuarios', valor: [{ username: 'x' }] }]);
    assert.equal((await db.query("select count(*)::int n from ordenes where stock_previo")).rows[0].n, 2);
});

test('la numeración sigue la existente y no se repite al borrar', async (t) => {
    const db = await nuevaBase(t);
    assert.equal((await crear(db, orden('Iniciado', []), 'INC')).numero_orden, '#INC-1146');
    await db.exec("delete from ordenes where numero_orden like '#INC-MAY%'");
    assert.equal((await crear(db, orden('Iniciado', []), 'INC')).numero_orden, '#INC-1147');
    assert.equal((await crear(db, orden('Iniciado', []))).numero_orden, '#PAN-1181');
});

test('finalizar descuenta una vez y cancelar devuelve', async (t) => {
    const db = await nuevaBase(t);
    const { id } = await crear(db, orden('Iniciado', [{ id: 1, cantidad: 4, precio: 1 }]));
    assert.equal(await stock(db, 1), 10);
    await estado(db, id, 'Finalizado');
    await estado(db, id, 'Finalizado');
    assert.equal(await stock(db, 1), 6);
    await estado(db, id, 'Cancelado');
    assert.equal(await stock(db, 1), 10);
    await estado(db, id, 'Finalizado');
    assert.equal(await stock(db, 1), 6);
});

test('editar una orden finalizada ajusta sólo la diferencia', async (t) => {
    const db = await nuevaBase(t);
    const { id } = await crear(db, orden('Finalizado', [{ id: 1, cantidad: 4, precio: 1 }]));
    await editar(db, id, orden('Finalizado', [{ id: 1, cantidad: 1, precio: 1 }, { id: 2, cantidad: 2, precio: 1 }]));
    assert.deepEqual([await stock(db, 1), await stock(db, 2)], [9, 1]);
    await editar(db, id, orden('Finalizado', [{ id: 2, cantidad: 2, precio: 1 }]));
    assert.deepEqual([await stock(db, 1), await stock(db, 2)], [10, 1]);
});

test('vender más de lo que hay no inventa stock al cancelar', async (t) => {
    const db = await nuevaBase(t);
    const { id } = await crear(db, orden('Finalizado', [{ id: 2, cantidad: 5, precio: 1 }]));
    assert.equal(await stock(db, 2), 0);
    await editar(db, id, orden('Finalizado', [{ id: 2, cantidad: 4, precio: 1 }]));
    assert.equal(await stock(db, 2), 0);
    await estado(db, id, 'Cancelado');
    assert.equal(await stock(db, 2), 3);
});

test('una orden finalizada antes de la migración no vuelve a descontar', async (t) => {
    const db = await nuevaBase(t);
    await editar(db, 1, orden('Finalizado', [{ id: 1, cantidad: 2, precio: 100 }]));
    assert.equal(await stock(db, 1), 10);
    await estado(db, 1, 'Cancelado');
    assert.equal(await stock(db, 1), 10);
});

test('si un producto falla no se guarda nada', async (t) => {
    const db = await nuevaBase(t);
    const antes = (await db.query('select count(*)::int n from ordenes')).rows[0].n;
    await assert.rejects(crear(db, orden('Finalizado', [{ id: 1, cantidad: 1, precio: 1 }, { id: 999, cantidad: 1, precio: 1 }])));
    await assert.rejects(crear(db, orden('Finalizado', [{ id: 1, cantidad: 0, precio: 1 }])), /mayor a 0/);
    assert.equal((await db.query('select count(*)::int n from ordenes')).rows[0].n, antes);
    assert.equal(await stock(db, 1), 10);
    assert.equal((await crear(db, orden('Iniciado', []))).numero_orden, '#PAN-1181');
});

test('unificar traslada ventas y permite cancelar después', async (t) => {
    const db = await nuevaBase(t);
    const { id } = await crear(db, orden('Finalizado', [{ id: 2, cantidad: 2, precio: 1 }]));
    const r = await db.query('select unificar_productos(1, 2, true) s');
    assert.equal(r.rows[0].s, 11);
    await estado(db, id, 'Cancelado');
    assert.equal(await stock(db, 1), 13);
    await assert.rejects(db.query('select unificar_productos(1, 3, true)'), /marcas distintas/);
});

test('el servidor puede operar con el rol anon', async (t) => {
    const db = await nuevaBase(t);
    await db.exec('grant select, insert, update, delete on ordenes, orden_detalles, productos to anon; set role anon;');
    const { id } = await crear(db, orden('Finalizado', [{ id: 1, cantidad: 1, precio: 1 }]));
    await estado(db, id, 'Cancelado');
    assert.equal(await stock(db, 1), 10);
    await db.query("insert into app_config (clave, valor) values ('usuarios', '[]') on conflict (clave) do update set valor = excluded.valor");
});
