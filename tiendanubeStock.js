// Envía a Tiendanube los movimientos de stock que generan los pedidos.
const { leerConfig } = require('./dbHelpers');

const TIMEOUT_MS = 6000;

async function credencialesTiendanube(supabase, marca) {
    const sufijo = marca.toUpperCase();
    let storeId = process.env[`TIENDANUBE_${sufijo}_STORE_ID`];
    let accessToken = process.env[`TIENDANUBE_${sufijo}_ACCESS_TOKEN`];
    if (!storeId || !accessToken) {
        const guardadas = ((await leerConfig(supabase, 'tiendanube')) || {})[marca] || {};
        storeId = storeId || guardadas.storeId;
        accessToken = accessToken || guardadas.accessToken;
    }
    return storeId && accessToken ? { storeId, accessToken } : null;
}

async function marcarMovimiento(supabase, id, web_estado, web_error = null) {
    const { error } = await supabase.from('movimientos_stock').update({ web_estado, web_error }).eq('id', id);
    if (error) console.error(`[Stock web] No se pudo marcar el movimiento ${id} como ${web_estado}:`, error.message);
}

// Envía los pendientes de una marca (o sólo los de una orden). Nunca lanza: un problema con la
// tienda no debe impedir registrar una venta. Lo que no se envía queda pendiente para la próxima.
async function enviarStockPendiente(supabase, marca, metadata, ordenId = null) {
    const resumen = { enviados: 0, pendientes: 0, revisar: 0 };
    try {
        const cred = await credencialesTiendanube(supabase, marca);
        let consulta = supabase.from('movimientos_stock').select('id, producto_id, delta')
            .eq('marca', marca).eq('web_estado', 'pendiente');
        if (ordenId) consulta = consulta.eq('orden_id', ordenId);
        const { data: movimientos, error } = await consulta.order('id', { ascending: true }).limit(200);
        if (error) throw error;

        let detener = false;
        for (const mov of movimientos || []) {
            const meta = metadata[mov.producto_id];
            if (!meta || !meta.synced_web || meta.sin_control_stock) {
                await marcarMovimiento(supabase, mov.id, 'no_aplica');
                continue;
            }
            // Sin variantId la API cambiaría TODAS las variantes del producto: jamás enviar sin él.
            if (!cred || detener || !meta.productId || !meta.variantId) {
                resumen.pendientes++;
                continue;
            }

            // Reservar el movimiento para que dos procesos a la vez no lo envíen dos veces.
            const { data: reservado, error: errReserva } = await supabase.from('movimientos_stock')
                .update({ web_estado: 'enviando' }).eq('id', mov.id).eq('web_estado', 'pendiente').select('id');
            if (errReserva) throw errReserva;
            if (!reservado || reservado.length === 0) continue;

            let res;
            try {
                res = await fetch(`https://api.tiendanube.com/v1/${cred.storeId}/products/${meta.productId}/variants/stock`, {
                    method: 'POST',
                    headers: {
                        'Authentication': `bearer ${cred.accessToken}`,
                        'User-Agent': `RegistradorVentas (${cred.storeId}@tiendanube.com)`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ action: 'variation', value: mov.delta, id: Number(meta.variantId) }),
                    signal: AbortSignal.timeout(TIMEOUT_MS)
                });
            } catch (err) {
                // Sin respuesta no se sabe si la tienda lo aplicó: reintentar podría descontar dos veces.
                await marcarMovimiento(supabase, mov.id, 'revisar', err.message);
                resumen.revisar++;
                detener = true;
                continue;
            }

            if (res.ok) {
                await marcarMovimiento(supabase, mov.id, 'enviado');
                resumen.enviados++;
            } else if (res.status >= 500) {
                await marcarMovimiento(supabase, mov.id, 'revisar', `HTTP ${res.status}`);
                resumen.revisar++;
                detener = true;
            } else {
                const detalle = (await res.text().catch(() => '')).slice(0, 200);
                await marcarMovimiento(supabase, mov.id, 'pendiente', `HTTP ${res.status}: ${detalle}`);
                resumen.pendientes++;
                if ([401, 403, 429].includes(res.status)) detener = true;
            }
        }
    } catch (err) {
        console.error(`[Stock web ${marca}] No se pudieron enviar los movimientos:`, err.message);
        resumen.error = err.message;
    }
    return resumen;
}

module.exports = { credencialesTiendanube, enviarStockPendiente };
