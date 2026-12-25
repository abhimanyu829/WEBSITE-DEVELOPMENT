-- Additive seeds for the Custom Model Provider Connector feature flag.
-- Existing feature definitions/policies are never modified in place.

insert into public.feature_definitions (feature_key, name, description, module, category, default_enabled, default_status, active, version, config) values
('studio.model.custom_provider','Custom model providers','Allow workspaces on permitted plans to use admin-configured OpenAI-compatible custom model providers.','studio','model',false,'enabled',true,1,'{"requiredPlan":"pro"}'::jsonb)
on conflict (feature_key) do nothing;

insert into public.feature_plan_policies (feature_key, plan_key, enabled, limit_value, config)
select v.feature_key, v.plan_key, v.enabled, v.limit_value, '{}'::jsonb
from (values
  ('studio.model.custom_provider','free',false,0),
  ('studio.model.custom_provider','starter',false,0),
  ('studio.model.custom_provider','pro',true,null::int),
  ('studio.model.custom_provider','business',true,null),
  ('studio.model.custom_provider','plus',true,null),
  ('studio.model.custom_provider','enterprise',true,null)
) as v(feature_key, plan_key, enabled, limit_value)
where not exists (
  select 1 from public.feature_plan_policies p
  where p.feature_key = v.feature_key and p.plan_key = v.plan_key
);
