-- El número de pedido web se repite entre tiendas (cada WooCommerce numera por su cuenta):
-- la venta es única por tienda + número, no por número solo. Sigue evitando duplicados si llegan dos avisos juntos.
begin;
create unique index if not exists ventas_origen_ref_tienda_uidx on public.ventas (coalesce(tienda_id, 0), origen_ref) where origen_ref is not null;
drop index if exists public.ventas_origen_ref_uidx;
commit;
