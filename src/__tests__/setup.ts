// arc-0015: tests default to the 0600 files (what every test before the keychain expects); a test of the keychain
// sets GOOD7OB_CREDENTIAL_STORE=keychain itself or passes its own env. The keychain is the fake (vitest.config.ts).
process.env.GOOD7OB_CREDENTIAL_STORE = 'file';
