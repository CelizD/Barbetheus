-- Widen credential roles only for a branchless, out-of-band platform identity.
-- Commercial MVP membership and credential triggers (0034) still reject support roles.
ALTER TABLE iam.staff_credentials DROP CONSTRAINT staff_credentials_role_code_check;
ALTER TABLE iam.staff_credentials ADD CONSTRAINT staff_credentials_role_code_check
  CHECK (role_code IN ('owner', 'manager', 'receptionist', 'barber', 'volantius_support'));
ALTER TABLE iam.staff_credentials ADD CONSTRAINT ck_platform_credential_branchless
  CHECK (role_code <> 'volantius_support' OR (branch_id IS NULL AND resource_id IS NULL));
