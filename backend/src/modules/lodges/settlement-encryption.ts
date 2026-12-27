import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { ServiceUnavailableException } from '@nestjs/common';

function keyring() {
  const key = process.env.SETTLEMENT_ACCOUNT_ENCRYPTION_KEY;
  const previous = (process.env.SETTLEMENT_ACCOUNT_PREVIOUS_KEYS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (!key || ![key, ...previous].every((value) => /^[0-9a-fA-F]{64}$/.test(value))) {
    throw new ServiceUnavailableException(
      'Settlement account storage is unavailable. Contact support.',
    );
  }
  return [key, ...previous].map((value) => Buffer.from(value, 'hex'));
}

export function encryptSettlementDetails(value: object, context: string): string {
  const [key] = keyring();
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key!, nonce).setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', nonce, cipher.getAuthTag(), ciphertext]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
}

export function decryptSettlementDetails<T>(envelope: string, context: string): T {
  const [version, nonce, tag, ciphertext] = envelope.split('.');
  if (version === 'v1' && nonce && tag && ciphertext) {
    for (const key of keyring()) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64url'))
          .setAAD(Buffer.from(context))
          .setAuthTag(Buffer.from(tag, 'base64url'));
        return JSON.parse(
          Buffer.concat([
            decipher.update(Buffer.from(ciphertext, 'base64url')),
            decipher.final(),
          ]).toString('utf8'),
        ) as T;
      } catch {
        // Try the previous key during a rotation. Never emit ciphertext or decrypted values.
      }
    }
  }
  throw new ServiceUnavailableException(
    'Settlement account details are unavailable. Contact support.',
  );
}
