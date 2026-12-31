-- ============================================================================
-- Clínica Veterinaria Amalah — Esquema de Inventario y Movimientos (Supabase)
-- ============================================================================
-- Ejecuta este script en: Supabase Dashboard -> SQL Editor -> New Query -> Run
-- Es seguro ejecutarlo aunque ya tengas la tabla "inventory" creada (idempotente).
-- ============================================================================

-- 1. Tabla principal de inventario
create table if not exists public.inventory (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  active_ingredient text,
  barcode text,
  presentation text not null default 'piece',
  units_per_box integer not null default 1 check (units_per_box >= 1),
  min_stock_alert integer not null default 0 check (min_stock_alert >= 0),
  box_cost numeric(12, 2) not null default 0 check (box_cost >= 0),
  unit_price numeric(12, 2) not null default 0 check (unit_price >= 0),
  stock_units integer not null default 0 check (stock_units >= 0),
  lot text,
  expiration_date date,
  updated_at timestamptz not null default now()
);

-- 1b. Migración segura para bases de datos existentes: agregar columna "presentation"
alter table public.inventory add column if not exists presentation text;

update public.inventory
set presentation = case when units_per_box > 1 then 'box_tablets' else 'piece' end
where presentation is null;

alter table public.inventory alter column presentation set default 'piece';
alter table public.inventory alter column presentation set not null;

alter table public.inventory drop constraint if exists inventory_presentation_check;
alter table public.inventory
  add constraint inventory_presentation_check
  check (presentation in ('piece', 'box_tablets', 'blister', 'dose_ml'));

-- 1c. Migración segura para bases de datos existentes: agregar columna "active_ingredient"
alter table public.inventory add column if not exists active_ingredient text;

-- 2. Índices para búsquedas rápidas en inventario
create unique index if not exists inventory_barcode_unique_idx
  on public.inventory (btrim(barcode))
  where barcode is not null and btrim(barcode) <> '';

create index if not exists inventory_name_idx
  on public.inventory (lower(name));

create index if not exists inventory_active_ingredient_idx
  on public.inventory (lower(active_ingredient))
  where active_ingredient is not null and btrim(active_ingredient) <> '';

create index if not exists inventory_expiration_idx
  on public.inventory (expiration_date)
  where expiration_date is not null;

-- 3. Trigger para actualizar automáticamente updated_at en cada cambio
create or replace function public.handle_inventory_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_inventory_updated_at on public.inventory;
create trigger set_inventory_updated_at
  before update on public.inventory
  for each row
  execute function public.handle_inventory_updated_at();

-- 4. Tabla de historial de movimientos en tiempo real
create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  inventory_id uuid references public.inventory(id) on delete set null,
  product_name text not null,
  type text not null check (type in ('entrada', 'salida', 'alta', 'edicion')),
  delta_units integer not null default 0,
  detail text not null,
  created_at timestamptz not null default now()
);

create index if not exists inventory_movements_created_at_idx
  on public.inventory_movements (created_at desc);

create index if not exists inventory_movements_inventory_id_idx
  on public.inventory_movements (inventory_id);

-- 4b. Tabla de múltiples lotes y caducidades por producto (FEFO)
create table if not exists public.inventory_batches (
  id uuid primary key default gen_random_uuid(),
  inventory_id uuid not null references public.inventory(id) on delete cascade,
  lot text,
  expiration_date date,
  stock numeric not null default 0 check (stock >= 0),
  created_at timestamptz not null default now()
);

create index if not exists inventory_batches_inventory_id_idx
  on public.inventory_batches (inventory_id);

create index if not exists inventory_batches_fefo_idx
  on public.inventory_batches (inventory_id, expiration_date asc nulls last, created_at asc);

-- Migración idempotente: crear un lote inicial para productos existentes que aún no tienen lotes
insert into public.inventory_batches (inventory_id, lot, expiration_date, stock)
select i.id, i.lot, i.expiration_date, i.stock_units
from public.inventory i
where not exists (
  select 1 from public.inventory_batches b where b.inventory_id = i.id
)
  and (i.stock_units > 0 or i.lot is not null or i.expiration_date is not null);

-- 5. Habilitar Realtime (postgres_changes) para inventario, movimientos y lotes
alter table public.inventory replica identity full;
alter table public.inventory_movements replica identity full;
alter table public.inventory_batches replica identity full;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'inventory'
  ) then
    alter publication supabase_realtime add table public.inventory;
  end if;

  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'inventory_movements'
  ) then
    alter publication supabase_realtime add table public.inventory_movements;
  end if;

  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'inventory_batches'
  ) then
    alter publication supabase_realtime add table public.inventory_batches;
  end if;
end $$;

-- 6. Políticas de Row Level Security (RLS)
-- Acceso habilitado para la app de clínica usando la publishable/anon key.
-- Si más adelante agregas inicio de sesión con Supabase Auth, cambia "to anon, authenticated" por "to authenticated".
alter table public.inventory enable row level security;

drop policy if exists "Amalah inventario lectura" on public.inventory;
create policy "Amalah inventario lectura"
  on public.inventory
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Amalah inventario insercion" on public.inventory;
create policy "Amalah inventario insercion"
  on public.inventory
  for insert
  to anon, authenticated
  with check (true);

drop policy if exists "Amalah inventario actualizacion" on public.inventory;
create policy "Amalah inventario actualizacion"
  on public.inventory
  for update
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Amalah inventario eliminacion" on public.inventory;
create policy "Amalah inventario eliminacion"
  on public.inventory
  for delete
  to anon, authenticated
  using (true);

alter table public.inventory_movements enable row level security;

drop policy if exists "Amalah movimientos lectura" on public.inventory_movements;
create policy "Amalah movimientos lectura"
  on public.inventory_movements
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Amalah movimientos insercion" on public.inventory_movements;
create policy "Amalah movimientos insercion"
  on public.inventory_movements
  for insert
  to anon, authenticated
  with check (true);

drop policy if exists "Amalah movimientos eliminacion" on public.inventory_movements;
create policy "Amalah movimientos eliminacion"
  on public.inventory_movements
  for delete
  to anon, authenticated
  using (true);

alter table public.inventory_batches enable row level security;

drop policy if exists "Amalah lotes lectura" on public.inventory_batches;
create policy "Amalah lotes lectura"
  on public.inventory_batches
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Amalah lotes insercion" on public.inventory_batches;
create policy "Amalah lotes insercion"
  on public.inventory_batches
  for insert
  to anon, authenticated
  with check (true);

drop policy if exists "Amalah lotes actualizacion" on public.inventory_batches;
create policy "Amalah lotes actualizacion"
  on public.inventory_batches
  for update
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Amalah lotes eliminacion" on public.inventory_batches;
create policy "Amalah lotes eliminacion"
  on public.inventory_batches
  for delete
  to anon, authenticated
  using (true);
