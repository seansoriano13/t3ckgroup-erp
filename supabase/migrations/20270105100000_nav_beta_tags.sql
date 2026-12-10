-- Beta tags on the side menu, set by a Super Admin in Settings > Beta tags.
-- One object: menu entry key -> true (show the tag) or false (hide it). A key that is
-- missing keeps the tag the code gives it. The table's own policies already let
-- everyone read it and only Super Admins change it.
alter table public.app_settings
  add column if not exists nav_beta jsonb not null default '{}'::jsonb;

comment on column public.app_settings.nav_beta is
  'Side menu Beta tags: menu entry key -> true or false. A missing key keeps the code''s default.';
