-- Ejecutar UNA vez en Supabase > SQL Editor, ANTES de publicar esta versión del código.
-- Es repetible: volver a correrla no duplica ni pisa datos. No borra nada.
begin;

-- 1. Configuración fuera de la tabla de órdenes ------------------------------
create table if not exists app_config (
    clave       text primary key,
    valor       jsonb not null,
    actualizado timestamptz not null default now()
);

insert into app_config (clave, valor)
select case numero_orden
           when 'SYS_CONFIG_USUARIOS' then 'usuarios'
           when 'SYS_CONFIG_TIENDANUBE' then 'tiendanube'
           when 'SYS_CONFIG_PRODUCTOS_METADATA_PANATECH' then 'metadata_panatech'
           when 'SYS_CONFIG_PRODUCTOS_METADATA_INCANTO' then 'metadata_incanto'
       end,
       observaciones::jsonb
from ordenes
where numero_orden in ('SYS_CONFIG_USUARIOS', 'SYS_CONFIG_TIENDANUBE',
                       'SYS_CONFIG_PRODUCTOS_METADATA_PANATECH', 'SYS_CONFIG_PRODUCTOS_METADATA_INCANTO')
  and coalesce(observaciones, '') <> ''
on conflict (clave) do nothing;

-- 2. Numeración correlativa sin repetidos ------------------------------------
create table if not exists contadores_orden (
    prefijo text primary key,
    ultimo  bigint not null
);

insert into contadores_orden (prefijo, ultimo)
select p.prefijo,
       greatest(1000, coalesce(max(substring(o.numero_orden from '^#[A-Z]+-([0-9]+)$')::bigint), 1000))
from (values ('PAN'), ('INC')) as p(prefijo)
left join ordenes o on o.numero_orden ~ ('^#' || p.prefijo || '-[0-9]+$')
group by p.prefijo
on conflict (prefijo) do update set ultimo = greatest(contadores_orden.ultimo, excluded.ultimo);

create unique index if not exists ordenes_numero_orden_unico on ordenes (numero_orden);

-- 3. Historial de movimientos de stock ---------------------------------------
create table if not exists movimientos_stock (
    id          bigint generated always as identity primary key,
    creado      timestamptz not null default now(),
    orden_id    bigint not null,
    producto_id bigint not null,
    marca       text not null,
    solicitado  integer not null,  -- lo que pedía la orden
    delta       integer not null,  -- lo que realmente cambió (el stock nunca baja de 0)
    -- pendiente | enviando | enviado | revisar | no_aplica
    web_estado  text not null default 'pendiente',
    web_error   text
);
create index if not exists movimientos_stock_orden on movimientos_stock (orden_id);
create index if not exists movimientos_stock_web on movimientos_stock (marca, web_estado);

-- Las órdenes ya finalizadas descontaron stock sin dejar registro. Se marcan para
-- que editarlas no vuelva a descontar. Sólo la primera vez que se agrega la columna.
do $$
begin
    if not exists (select 1 from information_schema.columns
                   where table_schema = current_schema() and table_name = 'ordenes' and column_name = 'stock_previo') then
        alter table ordenes add column stock_previo boolean not null default false;
        update ordenes set stock_previo = true where estado = 'Finalizado';
    end if;
end $$;

-- 4. Funciones ----------------------------------------------------------------
-- Deja el stock como corresponde al estado actual de la orden: Finalizado descuenta,
-- cualquier otro estado devuelve. Se puede llamar varias veces sin descontar de más.
create or replace function ajustar_stock_orden(p_orden_id bigint) returns void
language plpgsql as $$
declare
    v_estado text;
    v_previo boolean;
    r record;
    v_stock integer;
    v_marca text;
    v_dif integer;
    v_delta integer;
begin
    select estado, stock_previo into v_estado, v_previo from ordenes where id = p_orden_id for update;

    if v_previo then
        if v_estado = 'Finalizado' then return; end if;
        update ordenes set stock_previo = false where id = p_orden_id;
    end if;

    for r in
        select producto_id, sum(objetivo)::integer as objetivo,
               sum(solicitado)::integer as solicitado, sum(delta)::integer as delta
        from (
            select d.producto_id, -d.cantidad as objetivo, 0 as solicitado, 0 as delta
            from orden_detalles d
            where d.orden_id = p_orden_id and v_estado = 'Finalizado' and d.producto_id is not null
            union all
            select m.producto_id, 0, m.solicitado, m.delta
            from movimientos_stock m where m.orden_id = p_orden_id
        ) x
        group by producto_id
        order by producto_id
    loop
        v_dif := r.objetivo - r.solicitado;
        continue when v_dif = 0;

        select stock, marca into v_stock, v_marca from productos where id = r.producto_id for update;
        continue when not found;
        v_stock := coalesce(v_stock, 0);

        if v_dif < 0 then
            v_delta := -least(-v_dif, greatest(v_stock, 0));
        else
            -- Si antes faltó stock, esa parte nunca se descontó y no se devuelve.
            v_delta := greatest(0, v_dif - (r.delta - r.solicitado));
        end if;

        if v_delta <> 0 then
            update productos set stock = v_stock + v_delta where id = r.producto_id;
        end if;
        insert into movimientos_stock (orden_id, producto_id, marca, solicitado, delta, web_estado)
        values (p_orden_id, r.producto_id, coalesce(v_marca, ''), v_dif, v_delta,
                case when v_delta = 0 then 'no_aplica' else 'pendiente' end);
    end loop;
end $$;

-- Crea (p_id null) o actualiza una orden con sus productos y su stock: todo o nada.
create or replace function guardar_orden(p_datos jsonb, p_prefijo text default null, p_id bigint default null)
returns jsonb language plpgsql as $$
declare
    v_id bigint := p_id;
    v_numero text;
    v_n bigint;
    v_estado text := coalesce(nullif(p_datos->>'estado', ''), 'Iniciado');
begin
    if v_estado not in ('Iniciado', 'Abonado', 'Preparado', 'Finalizado', 'Cancelado') then
        raise exception 'Estado inválido: %', v_estado;
    end if;
    if jsonb_typeof(p_datos->'productos') = 'array' and exists (
        select 1 from jsonb_array_elements(p_datos->'productos') i
        where coalesce((i->>'cantidad')::integer, 0) <= 0
    ) then
        raise exception 'La cantidad de cada producto debe ser mayor a 0.';
    end if;

    if v_id is null then
        update contadores_orden set ultimo = ultimo + 1 where prefijo = p_prefijo returning ultimo into v_n;
        if v_n is null then raise exception 'Prefijo de orden inválido: %', p_prefijo; end if;
        v_numero := '#' || p_prefijo || '-' || v_n;
        insert into ordenes (numero_orden, fecha, vendedor, cliente_nombre, cliente_telefono, observaciones,
                             modo_entrega, cadete, direccion_envio, costo_envio, horario_envio, total, estado, metodo_pago)
        values (v_numero, (p_datos->>'fecha')::timestamptz, p_datos->>'vendedor', p_datos->>'cliente_nombre',
                p_datos->>'cliente_telefono', p_datos->>'observaciones', p_datos->>'modo_entrega', p_datos->>'cadete',
                p_datos->>'direccion_envio', coalesce((p_datos->>'costo_envio')::numeric, 0), p_datos->>'horario_envio',
                coalesce((p_datos->>'total')::numeric, 0), v_estado,
                coalesce(nullif(p_datos->>'metodo_pago', ''), 'Sin especificar'))
        returning id into v_id;
    else
        update ordenes set
            fecha = coalesce(nullif(p_datos->>'fecha', '')::timestamptz, fecha),
            vendedor = p_datos->>'vendedor', cliente_nombre = p_datos->>'cliente_nombre',
            cliente_telefono = p_datos->>'cliente_telefono', observaciones = p_datos->>'observaciones',
            modo_entrega = p_datos->>'modo_entrega', cadete = p_datos->>'cadete',
            direccion_envio = p_datos->>'direccion_envio',
            costo_envio = coalesce((p_datos->>'costo_envio')::numeric, 0),
            horario_envio = p_datos->>'horario_envio', total = coalesce((p_datos->>'total')::numeric, 0),
            estado = v_estado, metodo_pago = coalesce(nullif(p_datos->>'metodo_pago', ''), 'Sin especificar')
        where id = v_id returning numero_orden into v_numero;
        if not found then raise exception 'Orden no encontrada.'; end if;
    end if;

    if jsonb_typeof(p_datos->'productos') = 'array' then
        delete from orden_detalles where orden_id = v_id;
        insert into orden_detalles (orden_id, producto_id, cantidad, precio_unitario)
        select v_id, (i->>'id')::bigint, (i->>'cantidad')::integer, (i->>'precio')::numeric
        from jsonb_array_elements(p_datos->'productos') i;
    end if;

    perform ajustar_stock_orden(v_id);
    return jsonb_build_object('id', v_id, 'numero_orden', v_numero);
end $$;

create or replace function cambiar_estado_orden(p_id bigint, p_estado text) returns void
language plpgsql as $$
begin
    if p_estado is null or p_estado not in ('Iniciado', 'Abonado', 'Preparado', 'Finalizado', 'Cancelado') then
        raise exception 'Estado inválido: %', p_estado;
    end if;
    update ordenes set estado = p_estado where id = p_id;
    if not found then raise exception 'Orden no encontrada.'; end if;
    perform ajustar_stock_orden(p_id);
end $$;

-- Pasa ventas y movimientos de un producto a otro y borra el absorbido.
create or replace function unificar_productos(p_conservar bigint, p_eliminar bigint, p_sumar_stock boolean)
returns integer language plpgsql as $$
declare
    v_stock integer;
    v_extra integer;
    v_marca_a text;
    v_marca_b text;
begin
    if p_conservar = p_eliminar then raise exception 'No se puede unificar un producto consigo mismo.'; end if;
    perform 1 from productos where id in (p_conservar, p_eliminar) order by id for update;
    select coalesce(stock, 0), marca into v_stock, v_marca_a from productos where id = p_conservar;
    select greatest(coalesce(stock, 0), 0), marca into v_extra, v_marca_b from productos where id = p_eliminar;
    if v_stock is null or v_extra is null then raise exception 'Uno o ambos productos no existen.'; end if;
    if v_marca_a is distinct from v_marca_b then raise exception 'Los productos son de marcas distintas.'; end if;

    update orden_detalles set producto_id = p_conservar where producto_id = p_eliminar;
    update movimientos_stock set producto_id = p_conservar where producto_id = p_eliminar;
    if p_sumar_stock then v_stock := v_stock + v_extra; end if;
    update productos set stock = v_stock where id = p_conservar;
    delete from productos where id = p_eliminar;
    return v_stock;
end $$;

-- 5. Permisos -----------------------------------------------------------------
-- El servidor usa hoy la clave "anon", por eso necesita acceso. Si más adelante
-- se cambia SUPABASE_KEY por la service_role, conviene quitar las políticas de anon.
do $$
declare t text;
begin
    foreach t in array array['app_config', 'contadores_orden', 'movimientos_stock'] loop
        execute format('alter table %I enable row level security', t);
        execute format('drop policy if exists registrador_servidor on %I', t);
        execute format('create policy registrador_servidor on %I for all to anon using (true) with check (true)', t);
        execute format('grant select, insert, update on %I to anon, service_role', t);
    end loop;
end $$;
grant execute on function ajustar_stock_orden(bigint), guardar_orden(jsonb, text, bigint),
    cambiar_estado_orden(bigint, text), unificar_productos(bigint, bigint, boolean) to anon, service_role;

notify pgrst, 'reload schema';
commit;
