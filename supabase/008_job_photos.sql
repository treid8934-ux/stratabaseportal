-- =====================================================================
-- Stratabase Trades Hub — trades can add photos to their completed jobs
-- (run after 007). Even if an admin marked the job complete, the job's
-- trade can attach photos to its completion note.
-- =====================================================================
create policy notephotos_insert_job on public.job_note_photos for insert to authenticated
  with check (
    public.has_access(property_id) and exists (
      select 1 from public.work_orders w
      where w.completion_note_id = note_id and w.property_id = job_note_photos.property_id
        and w.trade_id = public.my_trade_id()
    )
  );
