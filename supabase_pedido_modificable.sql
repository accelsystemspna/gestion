-- Pedidos del portal mayorista que se pueden modificar mientras no están pagados.
-- El portal manda en cada aviso si el pedido todavía se puede cambiar y quién lo cambió por última vez.
alter table public.ventas add column if not exists origen_editable boolean;          -- null = el portal no lo informó
alter table public.ventas add column if not exists modificado_en timestamptz;        -- última modificación de productos
alter table public.ventas add column if not exists modificado_por text check (modificado_por in ('cliente', 'gestion'));
