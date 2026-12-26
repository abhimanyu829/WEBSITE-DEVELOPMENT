-- Private invoice PDF object storage bucket.
-- PDFs remain private and are only exposed through 15-minute server-signed URLs.
do $$
begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    insert into storage.buckets (id, name, public)
    values ('invoices', 'invoices', false)
    on conflict (id) do update set public = false;
  end if;
end;
$$;
