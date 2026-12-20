-- Apply only to CareerSync cloud staging project ytufgeicwqakhqnsbzhz.
-- Frees the three synthetic test recruiters' places in the six-recruiter pilot, so real recruiters can
-- be added through Settings & Audit -> Create employee account. For each test account it:
--   * returns its open leads to the unassigned pool (assignment history is kept, not deleted),
--   * marks the member inactive (as "Remove access" does),
--   * removes it from crm.pilot_allowlist, which is what the six-recruiter limit counts.
-- Nothing else is deleted: candidates, calls, comments, interviews and audit history stay as they are.
-- Every step is recorded in crm.audit. Refuses to run unless exactly these three synthetic accounts
-- (example.invalid addresses, "Synthetic" names) are found.
begin;
do $free$
declare
  test_uids text[];
  freed int;
  ended int;
begin
  select array_agg(m.uid order by m.label) into test_uids
  from crm.members m
  join crm.pilot_allowlist a on a.uid = m.uid and a.role = 'recruiter'
  where m.role = 'recruiter'
    and m.label in ('Synthetic Cloud Recruiter','Synthetic Date Filter QA Recruiter','Synthetic Resume QA Recruiter');

  if coalesce(cardinality(test_uids),0) <> 3 then
    raise exception 'Expected exactly the three synthetic test recruiters on the pilot list, found %', coalesce(cardinality(test_uids),0);
  end if;

  update crm.assignments set ended_at = now(), ended_reason = 'Test account removed from pilot'
    where recruiter = any(test_uids) and ended_at is null;
  get diagnostics ended = row_count;

  update crm.members set active = false where uid = any(test_uids);

  delete from crm.pilot_allowlist where role = 'recruiter' and uid = any(test_uids);
  get diagnostics freed = row_count;

  insert into crm.audit(actor, action)
  select 'staging admin script',
    'removed synthetic test recruiter from six-recruiter pilot: ' || m.label from crm.members m where m.uid = any(test_uids);
  insert into crm.audit(actor, action)
    values ('staging admin script', 'returned ' || ended || ' test-account leads to the unassigned pool');

  if freed <> 3 then raise exception 'Expected to free 3 places, freed %', freed; end if;
  raise notice 'Freed % places; returned % leads to the unassigned pool', freed, ended;
end;
$free$;
commit;
