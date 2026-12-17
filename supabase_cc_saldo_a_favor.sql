-- Pagar deuda de cuenta corriente con el saldo a favor del cliente, en un solo paso.
-- Registra el pago a cuenta (forma "Saldo a favor") y descuenta el saldo a favor en la misma transacción.
-- Si después se anula ese pago, el saldo a favor vuelve con un movimiento en sentido contrario.

alter table public.cliente_saldos add column if not exists cc_grupo uuid;

create or replace function public.aplicar_saldo_cc(
  p_cliente uuid, p_importe numeric, p_fecha date default null, p_venta bigint default null
) returns setof public.cc_pagos language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.get_org_id();
  v_importe numeric := round(coalesce(p_importe, 0), 2);
  v_saldo numeric;
  v_grupo uuid;
  v_ventas text;
begin
  if v_org is null then raise exception 'Sin negocio.'; end if;
  if v_importe <= 0 then raise exception 'El importe tiene que ser mayor a cero.'; end if;
  -- Bloquea al cliente para que dos usos simultáneos no gasten el mismo saldo.
  perform 1 from public.clientes where id = p_cliente and org_id = v_org for update;
  if not found then raise exception 'No se encontró el cliente.'; end if;
  select coalesce(sum(importe), 0) into v_saldo from public.cliente_saldos where cliente_id = p_cliente and org_id = v_org;
  if v_importe > round(v_saldo, 2) then
    raise exception 'El importe ($%) supera el saldo a favor ($%).', v_importe, round(v_saldo, 2);
  end if;

  -- registrar_pago_cc valida que no supere la deuda y reparte entre las ventas.
  select grupo into v_grupo from public.registrar_pago_cc(p_cliente, v_importe, p_fecha, 'Saldo a favor', p_venta) limit 1;

  select string_agg('#' || lpad(v.numero::text, 4, '0'), ', ' order by v.fecha, v.numero) into v_ventas
    from public.cc_pagos p join public.ventas v on v.id = p.venta_id where p.grupo = v_grupo;
  insert into public.cliente_saldos (org_id, cliente_id, fecha, importe, motivo, cc_grupo)
  values (v_org, p_cliente, coalesce(p_fecha, current_date), -v_importe,
          'Usado para pagar la cuenta corriente (venta ' || coalesce(v_ventas, '') || ')', v_grupo);

  return query select * from public.cc_pagos where grupo = v_grupo order by created_at;
end $$;
revoke all on function public.aplicar_saldo_cc(uuid, numeric, date, bigint) from public, anon;
grant execute on function public.aplicar_saldo_cc(uuid, numeric, date, bigint) to authenticated;

-- Anular un pago: igual que antes y, si se había pagado con saldo a favor, el saldo vuelve.
create or replace function public.anular_pago_cc(p_grupo uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.get_org_id();
  v_total numeric := 0;
  v_cliente uuid;
  v_usado numeric;
  r record;
begin
  if exists (select 1 from public.cc_pagos where grupo = p_grupo and org_id = v_org and factura_id is not null) then
    raise exception 'Ese pago ya tiene factura: no se puede anular.';
  end if;
  for r in select * from public.cc_pagos where grupo = p_grupo and org_id = v_org for update loop
    update public.ventas
       set cobrado_cc = greatest(round(cobrado_cc - r.importe, 2), 0),
           estado = case when estado = 'anulado' then estado
                         when greatest(round(cobrado_cc - r.importe, 2), 0) > 0 then 'parcial' else 'pendiente' end
     where id = r.venta_id;
    v_total := v_total + r.importe;
    v_cliente := r.cliente_id;
  end loop;
  if v_cliente is null then raise exception 'No se encontró el pago.'; end if;
  delete from public.cc_pagos where grupo = p_grupo and org_id = v_org;

  select coalesce(sum(importe), 0) into v_usado from public.cliente_saldos where cc_grupo = p_grupo and org_id = v_org;
  if v_usado < 0 then
    insert into public.cliente_saldos (org_id, cliente_id, fecha, importe, motivo, cc_grupo)
    values (v_org, v_cliente, current_date, -v_usado, 'Vuelve: se anuló el pago de la cuenta corriente hecho con saldo a favor', p_grupo);
  end if;
end $$;
revoke all on function public.anular_pago_cc(uuid) from public, anon;
grant execute on function public.anular_pago_cc(uuid) to authenticated;
