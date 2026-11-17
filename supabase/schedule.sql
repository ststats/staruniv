-- 정기 실행: pg_cron이 GitHub 워크플로를 정해진 시각에 띄운다(workflow_dispatch). 시각은 UTC(한국 시간 = UTC+9).
--   스타유니브 빌드(staruniv build.yml)   매일 00:05
--   시너지 빌드(synergy build.yml)        매일 00:05
--   ststat 파이프라인(pipeline.yml)       매일 03:50부터 4시간마다
--   ststat 영상·방송통계(refresh.yml)     매시 13·43분
--   ststat 하루 마감(refresh.yml)         매일 23:57(그날 방송통계를 자정 직전 값으로)
-- 여러 번 실행해도 작업은 하나씩이다. 결과는 net._http_response(204가 정상) → 각 저장소 Actions 탭 순서로 확인한다.
-- 처음 한 번: GitHub 토큰(ststats/staruniv·synergy·ststat, Actions = Read and write)을 Vault에 넣는다(값은 이 파일에 적지 말 것).
--   select vault.create_secret('<토큰>', 'github_schedule_token');
--   바꿀 때: select vault.update_secret((select id from vault.secrets where name = 'github_schedule_token'), '<새 토큰>');

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create or replace function public.dispatch_scheduled_workflow(p_repo text, p_workflow text)
returns bigint
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  token text;
begin
  if p_repo not in ('staruniv', 'synergy', 'ststat') then
    raise exception 'unknown repo %', p_repo;
  end if;
  select decrypted_secret into token from vault.decrypted_secrets where name = 'github_schedule_token' limit 1;
  if token is null or token = '' then
    raise exception 'GitHub 토큰(github_schedule_token)이 Vault에 없습니다.';
  end if;
  return net.http_post(
    url := format('https://api.github.com/repos/ststats/%s/actions/workflows/%s/dispatches', p_repo, p_workflow),
    body := jsonb_build_object('ref', 'main'),
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'staruniv-supabase'
    )
  );
end;
$$;

revoke all on function public.dispatch_scheduled_workflow(text, text) from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname in ('staruniv-build', 'synergy-build', 'ststat-pipeline', 'ststat-refresh', 'ststat-day-end');
select cron.schedule('staruniv-build', '5 15 * * *', $cron$ select public.dispatch_scheduled_workflow('staruniv', 'build.yml'); $cron$);
select cron.schedule('synergy-build', '5 15 * * *', $cron$ select public.dispatch_scheduled_workflow('synergy', 'build.yml'); $cron$);
select cron.schedule('ststat-pipeline', '50 2,6,10,14,18,22 * * *', $cron$ select public.dispatch_scheduled_workflow('ststat', 'pipeline.yml'); $cron$);
select cron.schedule('ststat-refresh', '13,43 * * * *', $cron$ select public.dispatch_scheduled_workflow('ststat', 'refresh.yml'); $cron$);
select cron.schedule('ststat-day-end', '57 14 * * *', $cron$ select public.dispatch_scheduled_workflow('ststat', 'refresh.yml'); $cron$);
