-- A private link signs in a device, so passkeys are not needed any more.
DROP TABLE passkeys;
ALTER TABLE members DROP COLUMN handle;
