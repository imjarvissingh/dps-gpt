begin;

-- Read one extra eligible row to flag truncated answers while keeping four results.
create or replace function public.dps_notice_find(
  p_mode text, p_date date, p_categories text[], p_notice uuid, p_revision integer
)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('notices', coalesce(jsonb_agg(jsonb_build_object(
    'id',x.id,'revision',x.revision,'title',x.title,'body',x.body,
    'category',x.category,'audience',x.audience,'start',x.starts,'end',x.ends,
    'sourceUrl',x.source_url,'status','published'
  ) order by x.starts,x.title,x.id), '[]'::jsonb) - 4, 'hasMore', count(*) > 4)
  from (
    select v.*
    from dps_notice.versions v
    join dps_notice.entries e on e.id=v.id and e.published=v.revision
    left join dps_notice.members m on p_mode='desk' and m.uid=(select auth.uid())
    where p_mode in ('desk','public')
      and (v.audience='public' or m.role is not null)
      and (
        (p_date is not null and p_notice is null and p_revision is null
          and p_date between v.starts and v.ends
          and v.ends >= (statement_timestamp() at time zone 'Asia/Kolkata')::date
          and (p_categories is null or v.category=any(p_categories)))
        or
        (p_date is null and p_categories is null and v.id=p_notice and v.revision=p_revision
          and (m.role in ('editor','publisher') or v.ends >= (statement_timestamp() at time zone 'Asia/Kolkata')::date))
      )
    order by v.starts,v.title,v.id
    limit 5
  ) x;
$$;

revoke all on function public.dps_notice_find(text,date,text[],uuid,integer) from public, anon, authenticated;
grant execute on function public.dps_notice_find(text,date,text[],uuid,integer) to anon, authenticated;

commit;
