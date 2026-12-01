# Protocol fixtures

These files contain disposable identities, messages, and recording keys for interoperability tests.
They are public test data, not device credentials. Never use these identities for real devices or accounts.

`scripts/protocol-fixtures.ts` generates the deterministic browser, Kotlin, and Swift protocol fixtures.
The Swift tests read these same files. Keep all implementations aligned when updating the protocol.
