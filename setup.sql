-- Таблица каталога. Существующие orders, stock, users и referrals не меняются.
create table if not exists public.products (
  id bigint primary key,
  name text not null,
  price numeric(12,2) not null default 0,
  old_price numeric(12,2),
  cat text not null default 'pod',
  brand text not null default '',
  description text not null default '',
  flavors jsonb not null default '[]'::jsonb,
  is_new boolean not null default false,
  is_featured boolean not null default false,
  is_sale boolean not null default false,
  image_url text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.products enable row level security;
grant select on public.products to anon, authenticated;
drop policy if exists "Public can read products" on public.products;
create policy "Public can read products" on public.products
  for select to anon, authenticated using (true);
-- Запись/удаление разрешены только Edge Function через service role после проверки Telegram initData.
-- Не добавляйте INSERT/UPDATE/DELETE policies для anon.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('products', 'products', true, 8388608, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update set public = true, file_size_limit = 8388608,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif'];

-- Публичное чтение фотографий, загрузка/удаление — только Edge Function.
drop policy if exists "Public can view product images" on storage.objects;
create policy "Public can view product images" on storage.objects
  for select to public using (bucket_id = 'products');
