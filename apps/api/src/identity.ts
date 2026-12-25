import { createHash, createHmac, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { NO_VIEW, type Db } from './db.js';

/** This server's key pair (CONTRACTS §15). */
export interface Identity {
  id: string;
  /** Public key: SPKI DER, base64url. */
  key: string;
  /** ECDSA P-256 / SHA-256 signature of `text`, r||s, base64url. */
  sign(text: string): string;
  /** A hex digest of `text` that only this server can work out. */
  digest(text: string): string;
}

interface Row {
  id: string;
  public_key: string;
  private_key: string;
}

export const proofText = (nonce: string, origin: string) => `rebox-proof-v1\n${nonce}\n${origin}`;

/** Reads the identity, making it on first use. Two servers starting at once keep one row. */
export async function loadIdentity(db: Db): Promise<Identity> {
  const row = await db.withView(NO_VIEW, async (tx) => {
    const [found] = await tx<Row[]>`select id, public_key, private_key from server_identity`;
    if (found) return found;
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
    const fresh: Row = {
      id: `rbxs_${createHash('sha256').update(spki).digest('hex').slice(0, 20)}`,
      public_key: spki.toString('base64url'),
      private_key: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
    };
    await tx`insert into server_identity ${tx(fresh)} on conflict do nothing`;
    const [kept] = await tx<Row[]>`select id, public_key, private_key from server_identity`;
    return kept!;
  });
  const key = createPrivateKey({ key: Buffer.from(row.private_key, 'base64url'), type: 'pkcs8', format: 'der' });
  const secret = createHmac('sha256', row.private_key).update('rebox-digest-v1').digest();
  return {
    id: row.id,
    key: row.public_key,
    sign: (text) => sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url'),
    digest: (text) => createHmac('sha256', secret).update(text).digest('hex'),
  };
}

/** The identity, read once. */
export function identityOf(db: Db): () => Promise<Identity> {
  let loading: Promise<Identity> | null = null;
  return () =>
    (loading ??= loadIdentity(db).catch((err: unknown) => {
      loading = null;
      throw err;
    }));
}

