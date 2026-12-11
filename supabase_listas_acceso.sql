-- Listas de precios compartidas: el Principal decide qué listas suyas ve cada negocio.
-- Sin marcar ninguna, el negocio no ve ninguna lista del Principal (solo las propias).
-- Las compartidas se ven y se usan para vender, pero no se editan.

create table if not exists public.listas_acceso (
  lista_id   uuid not null references public.listas_precios(id) on delete cascade,
  org_id     uuid not null,
  created_at timestamptz not null default now(),
  primary key (lista_id, org_id)
);
alter table public.listas_acceso enable row level security;

drop policy if exists listas_acceso_select on public.listas_acceso;
drop policy if exists listas_acceso_insert on public.listas_acceso;
drop policy if exists listas_acceso_delete on public.listas_acceso;
create policy listas_acceso_select on public.listas_acceso for select to authenticated
  using (org_id = public.get_org_id() or public.es_principal());
create policy listas_acceso_insert on public.listas_acceso for insert to authenticated
  with check (public.es_principal()
    and exists (select 1 from public.listas_precios l where l.id = lista_id and l.org_id = public.get_org_id()));
create policy listas_acceso_delete on public.listas_acceso for delete to authenticated
  using (public.es_principal());

-- listas_precios: leer las propias + las compartidas; escribir solo las propias.
drop policy if exists listas_org on public.listas_precios;
drop policy if exists listas_select on public.listas_precios;
drop policy if exists listas_insert on public.listas_precios;
drop policy if exists listas_update on public.listas_precios;
drop policy if exists listas_delete on public.listas_precios;
create policy listas_select on public.listas_precios for select to authenticated
  using (org_id = public.get_org_id()
      or id in (select lista_id from public.listas_acceso where org_id = public.get_org_id()));
create policy listas_insert on public.listas_precios for insert to authenticated with check (org_id = public.get_org_id());
create policy listas_update on public.listas_precios for update to authenticated using (org_id = public.get_org_id()) with check (org_id = public.get_org_id());
create policy listas_delete on public.listas_precios for delete to authenticated using (org_id = public.get_org_id());
