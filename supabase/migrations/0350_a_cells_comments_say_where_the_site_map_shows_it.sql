-- 0350: A cell's comments say where the Site Map shows it.
--
-- Two column comments say the Site Map shows a cell in ways it no longer does. The Site Map has no
-- cell panel now: a pin opens its area's panel, whose tree names the cell.
--
--   * cells.description (0200) is shown "as a field in the cell's panel". The tree shows nothing of
--     it. The Cells page and i3X are where it is read.
--   * cells.plan_x (0001) says an unplaced cell is listed beside the plan. The area's tree marks it
--     NOT PLACED, and the area's card says how many cells it has with no place.
--
-- 0001 and 0200 are released and state their comments on every boot, so this file states both again
-- after them. COMMENT ON only: no row, privilege or object changes.
--
-- Reasoning: supabase/README.md, "A cell's comments say where the Site Map shows it (0350)".
-- Idempotent.

COMMENT ON COLUMN public.cells.description IS
  'Free text about the cell. The Cells page shows it under the name and in the drawer, and i3X '
  'serves it as the cell object''s metadata.description. Not a topic segment (0200, 0350).';

COMMENT ON COLUMN public.cells.plan_x IS
  'Where the cell sits on its area''s plan, as a fraction of the plan''s width, 0 at the left. NULL '
  'with plan_y is unplaced: the Site Map marks the cell NOT PLACED in its area''s tree, and the '
  'area''s card counts it (0350).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider. 0200's check reads its own comment back before this file
-- states this one.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_column  text;
  v_comment text;
BEGIN
  FOREACH v_column IN ARRAY ARRAY['description', 'plan_x'] LOOP
    SELECT col_description(a.attrelid, a.attnum) INTO v_comment
      FROM pg_catalog.pg_attribute a
     WHERE a.attrelid = 'public.cells'::regclass AND a.attname = v_column AND NOT a.attisdropped;
    IF v_comment IS NULL OR position('0350)' IN v_comment) = 0 OR position('panel' IN v_comment) > 0
       OR position('beside the plan' IN v_comment) > 0 THEN
      RAISE EXCEPTION '0350: cells.% does not carry this file''s comment', v_column;
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';
