INSERT INTO iam.tenants (id, slug, name) VALUES
 ('11111111-1111-4111-8111-111111111111','test-tenant-a','Tenant A'),
 ('22222222-2222-4222-8222-222222222222','test-tenant-b','Tenant B');
INSERT INTO iam.users_profile (id, display_name) VALUES
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Actor A'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Actor B'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','Approver');
INSERT INTO audit.access_grants (tenant_id,support_user_id,approved_by_user_id,purpose,expires_at) VALUES
 ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','cccccccc-cccc-4ccc-8ccc-cccccccccccc','test support access',now()+interval '40 minutes'),
 ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc','test support access',now()+interval '40 minutes');
DO $test$
BEGIN
  IF (EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') AND (has_table_privilege(to_regrole('anon'),'iam.auth_throttle','SELECT') OR has_function_privilege(to_regrole('anon'),'iam.throttle_reset(text)','EXECUTE'))) OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') AND has_table_privilege(to_regrole('authenticated'),'iam.impersonation_sessions','SELECT')) THEN
    RAISE EXCEPTION 'client roles have internal access';
  END IF;
END
$test$;
SET LOCAL ROLE barbetheus_app;
SELECT set_config('app.current_tenant_id','11111111-1111-4111-8111-111111111111',true),set_config('app.current_user_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
INSERT INTO iam.impersonation_sessions(actor_user_id,target_tenant_id,reason,expires_at) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','test authorized',now()+interval '15 minutes');
DO $test$
BEGIN
  IF (SELECT count(*) FROM iam.impersonation_sessions) <> 1 THEN RAISE EXCEPTION 'own session not visible'; END IF;
  BEGIN
    INSERT INTO iam.impersonation_sessions(actor_user_id,target_tenant_id,reason,expires_at) VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','test spoofing',now()+interval '15 minutes');
    RAISE EXCEPTION 'spoofed insert succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO iam.impersonation_sessions(actor_user_id,target_tenant_id,reason,expires_at) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','22222222-2222-4222-8222-222222222222','test other tenant',now()+interval '15 minutes');
    RAISE EXCEPTION 'other tenant insert succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO iam.impersonation_sessions(actor_user_id,target_tenant_id,reason,expires_at) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','test expiry too long',now()+interval '45 minutes');
    RAISE EXCEPTION 'expiry past grant succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE iam.impersonation_sessions SET reason='changed reason';
    RAISE EXCEPTION 'protected column update succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM 1 FROM iam.auth_throttle;
    RAISE EXCEPTION 'direct throttle access succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM iam.throttle_register_failure('test-key-123',2,60,60);
  PERFORM iam.throttle_register_failure('test-key-123',2,60,60);
  IF iam.throttle_locked_until('test-key-123') IS NULL THEN RAISE EXCEPTION 'throttle did not lock'; END IF;
  PERFORM iam.throttle_reset('test-key-123');
  IF iam.throttle_locked_until('test-key-123') IS NOT NULL THEN RAISE EXCEPTION 'throttle reset failed'; END IF;
END
$test$;
SELECT set_config('app.current_tenant_id','22222222-2222-4222-8222-222222222222',true),set_config('app.current_user_id','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',true);
DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM iam.impersonation_sessions) THEN RAISE EXCEPTION 'cross actor disclosure'; END IF;
  UPDATE iam.impersonation_sessions SET ended_at=now();
  IF FOUND THEN RAISE EXCEPTION 'cross actor update'; END IF;
END
$test$;
SELECT set_config('app.current_tenant_id','22222222-2222-4222-8222-222222222222',true),set_config('app.current_user_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
DO $test$
BEGIN
  BEGIN
    INSERT INTO iam.impersonation_sessions(actor_user_id,target_tenant_id,reason,expires_at) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','22222222-2222-4222-8222-222222222222','no matching grant',now()+interval '15 minutes');
    RAISE EXCEPTION 'missing grant insert succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE iam.impersonation_sessions SET ended_at=now();
  IF NOT FOUND THEN RAISE EXCEPTION 'own session close failed'; END IF;
END
$test$;
SELECT set_config('app.current_user_id','',true);
DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM iam.impersonation_sessions) THEN RAISE EXCEPTION 'unscoped disclosure'; END IF;
END
$test$;
RESET ROLE;
SELECT 'PASS: internal RLS / grants / throttle / cross-tenant and actor isolation' AS result;
