-- MT-196: name, strength and notes have length limits (100 / 50 / 1000 characters, counted with
-- char_length; the app mirrors them in MED_TEXT_LIMITS in src/features/meds/validate.ts).
--
-- A trigger, so every write path is covered: save_med and direct table writes allowed by RLS.
-- Not a CHECK constraint: a CHECK (even NOT VALID) is re-checked on every UPDATE of the row, so a stock
-- change on Taken would fail for an older med whose text is already too long. The trigger only fires
-- when one of these columns is written, and on update only refuses a field whose value changed
-- (ignoring leading and trailing whitespace, which the app trims) or got longer, so older long text can
-- stay until that field is edited but can never grow.
create function public.check_med_text_limits() returns trigger
language plpgsql set search_path = '' as $$
declare
  edge constant text := '^\s+|\s+$';
begin
  if char_length(new.name) > 100 and (tg_op = 'INSERT'
      or regexp_replace(new.name, edge, '', 'g') is distinct from regexp_replace(old.name, edge, '', 'g')
      or char_length(new.name) > char_length(old.name)) then
    raise exception 'Name must be 100 characters or fewer' using errcode = '22023';
  end if;
  if char_length(new.strength) > 50 and (tg_op = 'INSERT'
      or regexp_replace(new.strength, edge, '', 'g') is distinct from regexp_replace(old.strength, edge, '', 'g')
      or char_length(new.strength) > char_length(old.strength)) then
    raise exception 'Strength must be 50 characters or fewer' using errcode = '22023';
  end if;
  if char_length(new.notes) > 1000 and (tg_op = 'INSERT'
      or regexp_replace(new.notes, edge, '', 'g') is distinct from regexp_replace(old.notes, edge, '', 'g')
      or char_length(new.notes) > char_length(old.notes)) then
    raise exception 'Notes must be 1000 characters or fewer' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke execute on function public.check_med_text_limits() from public, anon, authenticated;

create trigger medications_text_limits
  before insert or update of name, strength, notes on public.medications
  for each row execute function public.check_med_text_limits();
