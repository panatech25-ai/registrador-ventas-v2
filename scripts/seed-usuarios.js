/**
 * Script de inicialización y migración de contraseñas con bcrypt
 * Uso: node scripts/seed-usuarios.js
 */
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { createClient } = require('@supabase/supabase-js');
const { leerConfig, guardarConfig } = require('../dbHelpers');

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseKey = (process.env.SUPABASE_KEY || '').trim();

if (!supabaseUrl || !supabaseKey) {
    console.error('Error: Variables SUPABASE_URL o SUPABASE_KEY faltantes en .env');
    process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey);

async function main() {
    console.log('Verificando usuarios en Supabase...');
    const usuarios = await leerConfig(supabase, 'usuarios');
    if (!Array.isArray(usuarios)) {
        console.log('No se encontró la lista de usuarios en app_config.');
        return;
    }

    let actualizados = 0;
    for (const u of usuarios) {
        const esBcrypt = u.password && (u.password.startsWith('$2a$') || u.password.startsWith('$2b$'));
        if (!esBcrypt && u.password) {
            console.log(`Hasheando contraseña en texto plano para usuario: ${u.username}`);
            u.password = bcrypt.hashSync(u.password, 10);
            actualizados++;
        } else {
            console.log(`Usuario ${u.username}: contraseña ya protegida con bcrypt.`);
        }
    }

    if (actualizados > 0) {
        await guardarConfig(supabase, 'usuarios', usuarios);
        console.log(`Se actualizaron ${actualizados} usuarios a hash bcrypt exitosamente.`);
    } else {
        console.log('Todos los usuarios ya cuentan con contraseñas seguras (bcrypt).');
    }
}

main().catch(err => {
    console.error(err.message);
    process.exit(1);
});
