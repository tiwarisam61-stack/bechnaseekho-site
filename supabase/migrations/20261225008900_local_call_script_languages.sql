-- The calling script in English, Hindi and Hinglish (Hindi in English letters). The phone shows a button for
-- each language in this list, so the wording and the languages can change here without a new app.
-- opening, questions and closing stay in English at the top level for dialers before 0.29.
-- The Hindi avoids verb forms that depend on whether the recruiter or the candidate is a man or a woman.

create function crm.dialer_script_languages(candidate_name text, recruiter_name text) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_array(
    jsonb_build_object('label','English',
      'opening',format('Hello %s, this is %s from the CareerSync recruitment team. Is this a good time to talk for two minutes?',candidate_name,recruiter_name),
      'questions',jsonb_build_array('Are you looking for a job right now?','What work do you do now, and how much experience do you have?',
        'What salary do you expect, and when can you join?'),
      'closing','This job suits your profile. Shall I book your interview?'),
    jsonb_build_object('label','हिन्दी',
      'opening',format('नमस्ते %s जी, मैं %s, CareerSync recruitment team से। क्या अभी दो मिनट बात हो सकती है?',candidate_name,recruiter_name),
      'questions',jsonb_build_array('क्या आपको अभी नौकरी की तलाश है?','अभी आपका क्या काम है, और कितना experience है?',
        'आपको कितनी salary चाहिए, और joining कब से हो सकती है?'),
      'closing','यह job आपकी profile के लिए सही है। क्या आपका interview book कर दें?'),
    jsonb_build_object('label','Hinglish',
      'opening',format('Namaste %s ji, main %s, CareerSync recruitment team se. Kya abhi do minute baat ho sakti hai?',candidate_name,recruiter_name),
      'questions',jsonb_build_array('Kya aapko abhi naukri ki talaash hai?','Abhi aapka kya kaam hai, aur kitna experience hai?',
        'Aapko kitni salary chahiye, aur joining kab se ho sakti hai?'),
      'closing','Yeh job aapki profile ke liye sahi hai. Kya aapka interview book kar dein?'));
$$;
revoke all on function crm.dialer_script_languages(text,text) from public,anon,authenticated,service_role;

do $migration$
declare
  definition text := pg_get_functiondef('crm.dialer_script(crm.members,uuid)'::regprocedure);
  marker constant text := $m$'jobs',coalesce((select jsonb_agg($m$;
begin
  if (length(definition)-length(replace(definition,marker,'')))/length(marker) <> 1 then
    raise exception 'Unexpected calling script definition'; end if;
  execute replace(definition,marker,$p$'languages',crm.dialer_script_languages(split_part(btrim(c.name),' ',1),caller.label),
    $p$||marker);
end;
$migration$;
