-- Tiendas WooCommerce que publican por subcategoría (tiendas.subcategorias_ids, la misma columna del portal mayorista).
-- tiendas_ids del producto suma un producto suelto; tiendas_excluidas saca uno puntual de una subcategoría elegida.
alter table public.productos add column if not exists tiendas_excluidas jsonb not null default '[]'::jsonb;
