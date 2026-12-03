// Test-only preload for a CLI child (`node --import`): reserved `.x.test` names resolve to the local
// server, as `lookup` in tests/confluence-server.ts does in process. Never loaded by the product.
import dns from 'node:dns';
import { lookup } from './confluence-server.ts';

dns.lookup = lookup as unknown as typeof dns.lookup;
