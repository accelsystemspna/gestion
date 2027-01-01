-- Avisos push atados a la sesión: cada dispositivo pertenece al usuario que lo abrió por última vez
-- y deja de recibir si no renueva (navegador: 20 min; app instalada: 30 días).
-- Las filas viejas quedan con vigente_hasta vacío: no reciben hasta que alguien abra el programa ahí.
alter table public.push_subscriptions add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.push_subscriptions add column if not exists vigente_hasta timestamptz;

create or replace function public.registrar_push(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text, p_instalada boolean)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null then raise exception 'Sin sesión'; end if;
  insert into push_subscriptions (org_id, user_id, endpoint, p256dh, auth, user_agent, vigente_hasta)
  values (get_org_id(), auth.uid(), p_endpoint, p_p256dh, p_auth, p_user_agent,
          now() + case when p_instalada then interval '30 days' else interval '20 minutes' end)
  on conflict (endpoint) do update set
    org_id = excluded.org_id, user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
    user_agent = excluded.user_agent, vigente_hasta = excluded.vigente_hasta;
end $$;
revoke all on function public.registrar_push(text, text, text, text, boolean) from public, anon;
grant execute on function public.registrar_push(text, text, text, text, boolean) to authenticated;
