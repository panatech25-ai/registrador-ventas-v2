// Ayudas compartidas para leer y escribir en Supabase.

const PAGINA = 1000; // Supabase corta cada respuesta en 1000 filas

// Trae todas las filas de una consulta. `armarConsulta` debe devolver una consulta nueva y con orden estable.
async function traerTodo(armarConsulta) {
    const filas = [];
    for (let desde = 0; ; desde += PAGINA) {
        const { data, error } = await armarConsulta().range(desde, desde + PAGINA - 1);
        if (error) throw error;
        filas.push(...(data || []));
        if (!data || data.length < PAGINA) return filas;
    }
}

function normalizarMarca(marca) {
    return String(marca || '').toLowerCase() === 'incanto' ? 'incanto' : 'panatech';
}

function prefijoOrden(marca) {
    return normalizarMarca(marca) === 'incanto' ? 'INC' : 'PAN';
}

// Pedidos de una marca, sin las transacciones históricas del módulo mayorista (#INC-MAY-…), que ya no existe.
function soloPedidosDeMarca(consulta, marca) {
    return consulta
        .like('numero_orden', `#${prefijoOrden(marca)}-%`)
        .not('numero_orden', 'like', '#INC-MAY-%');
}

// Devuelve null si la clave no existe. Si la lectura falla, lanza el error: quien llama
// nunca debe confundir "no se pudo leer" con "está vacío", porque terminaría pisando datos.
async function leerConfig(supabase, clave) {
    const { data, error } = await supabase.from('app_config').select('valor').eq('clave', clave).maybeSingle();
    if (error) throw new Error(`No se pudo leer la configuración "${clave}": ${error.message}`);
    return data ? data.valor : null;
}

async function guardarConfig(supabase, clave, valor) {
    const { error } = await supabase
        .from('app_config')
        .upsert({ clave, valor, actualizado: new Date().toISOString() }, { onConflict: 'clave' });
    if (error) throw new Error(`No se pudo guardar la configuración "${clave}": ${error.message}`);
}

module.exports = { traerTodo, normalizarMarca, prefijoOrden, soloPedidosDeMarca, leerConfig, guardarConfig };
