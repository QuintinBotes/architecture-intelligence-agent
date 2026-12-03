# Synthetic identity provider (TEST-ONLY)

Everything here is synthetic and for tests and the local demo only. Never trust it anywhere else.

- `idp.ts` derives an ES256 signing key from a **public seed** written in the file, so the key is
  known to everyone and no private key is stored. It also mints tokens.
- `jwks.json` is the matching public key set (`kid` `test-only-es256-1`). A test checks it still
  matches `idp.ts`.
- Issuer `https://idp.x.test`, audience `archintel-review` (reserved `.test` domain). The tenant is
  bound to the issuer in `../authority.json`, never taken from a token claim or a request.

Review from a ledger with a token instead of a fixture principal name:

```sh
node fixtures/checkout/idp/idp.ts sub-0001 > /tmp/token.jwt
node src/cli.ts review --ledger <dir> --authority fixtures/checkout/authority.json \
  --token /tmp/token.jwt --jwks fixtures/checkout/idp/jwks.json --out build/review
```
