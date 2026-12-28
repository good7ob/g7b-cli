// arc-0015: every test runs with the 0600 files forced (the default since 0.6.0 too, but forcing it also covers data
// dirs a test records as keychain); a test of the keychain or of the default store sets GOOD7OB_CREDENTIAL_STORE itself
// or passes its own env. The keychain is the fake (vitest.config.ts).
process.env.GOOD7OB_CREDENTIAL_STORE = 'file';
