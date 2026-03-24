import { base64UrlToBytes, bytesToBase64Url } from "./base64.ts";
import type { EncryptedBlobEnvelope, WrappedVaultKeyEnvelope, WrappedVaultKeys } from "./types.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const AES_GCM_NONCE_SIZE = 12;
const HMAC_BLOCK_SIZE = 64;
const SHA256_OUTPUT_SIZE = 32;
const WRAP_ITERATIONS = 210_000;
const AUTH_ITERATIONS = 120_000;

type ExpoCryptoModule = typeof import("expo-crypto");

let expoCryptoPromise: Promise<ExpoCryptoModule> | null = null;

function hasWebCrypto() {
  return Boolean(globalThis.crypto?.subtle && globalThis.crypto?.getRandomValues);
}

function toBufferSource(value: Uint8Array) {
  return new Uint8Array(value);
}

function bytesToHex(value: Uint8Array) {
  return [...value].map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function concatBytes(...chunks: Uint8Array[]) {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Uint8Array(totalLength);
  let offset = 0;

  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  return output;
}

function uint32be(value: number) {
  return Uint8Array.from([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

async function getExpoCrypto() {
  if (!expoCryptoPromise) {
    expoCryptoPromise = import("expo-crypto");
  }

  return expoCryptoPromise;
}

async function randomBytes(length: number) {
  if (hasWebCrypto()) {
    const output = new Uint8Array(length);
    globalThis.crypto.getRandomValues(output);
    return output;
  }

  const expoCrypto = await getExpoCrypto();
  return expoCrypto.getRandomBytesAsync(length);
}

async function sha256Bytes(value: Uint8Array) {
  if (hasWebCrypto()) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", toBufferSource(value));
    return new Uint8Array(digest);
  }

  const expoCrypto = await getExpoCrypto();
  const digest = await expoCrypto.digest(expoCrypto.CryptoDigestAlgorithm.SHA256, toBufferSource(value));
  return new Uint8Array(digest);
}

async function normalizeHmacKey(keyBytes: Uint8Array) {
  const normalized = keyBytes.length > HMAC_BLOCK_SIZE ? await sha256Bytes(keyBytes) : new Uint8Array(keyBytes);
  const output = new Uint8Array(HMAC_BLOCK_SIZE);
  output.set(normalized.slice(0, HMAC_BLOCK_SIZE));
  return output;
}

async function createHmacSha256(keyBytes: Uint8Array) {
  if (hasWebCrypto()) {
    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      toBufferSource(keyBytes),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );

    return async (value: Uint8Array) => {
      const signature = await globalThis.crypto.subtle.sign("HMAC", key, toBufferSource(value));
      return new Uint8Array(signature);
    };
  }

  const block = await normalizeHmacKey(keyBytes);
  const innerPad = new Uint8Array(HMAC_BLOCK_SIZE);
  const outerPad = new Uint8Array(HMAC_BLOCK_SIZE);

  for (let index = 0; index < HMAC_BLOCK_SIZE; index += 1) {
    innerPad[index] = block[index] ^ 0x36;
    outerPad[index] = block[index] ^ 0x5c;
  }

  return async (value: Uint8Array) => {
    const innerHash = await sha256Bytes(concatBytes(innerPad, value));
    return sha256Bytes(concatBytes(outerPad, innerHash));
  };
}

async function hmacSha256(keyBytes: Uint8Array, value: Uint8Array) {
  const sign = await createHmacSha256(keyBytes);
  return sign(value);
}

async function pbkdf2Sha256(secret: string, salt: Uint8Array, iterations: number, keyLength: number) {
  const passwordBytes = encoder.encode(secret);

  if (hasWebCrypto()) {
    const key = await globalThis.crypto.subtle.importKey("raw", toBufferSource(passwordBytes), "PBKDF2", false, [
      "deriveBits",
    ]);
    const bits = await globalThis.crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: toBufferSource(salt),
        iterations,
      },
      key,
      keyLength * 8,
    );
    return new Uint8Array(bits);
  }

  const sign = await createHmacSha256(passwordBytes);
  const blockCount = Math.ceil(keyLength / SHA256_OUTPUT_SIZE);
  const output = new Uint8Array(blockCount * SHA256_OUTPUT_SIZE);

  for (let blockIndex = 1; blockIndex <= blockCount; blockIndex += 1) {
    let u = await sign(concatBytes(salt, uint32be(blockIndex)));
    const block = new Uint8Array(u);

    for (let iteration = 1; iteration < iterations; iteration += 1) {
      u = await sign(u);

      for (let byteIndex = 0; byteIndex < block.length; byteIndex += 1) {
        block[byteIndex] ^= u[byteIndex];
      }
    }

    output.set(block, (blockIndex - 1) * SHA256_OUTPUT_SIZE);
  }

  return output.slice(0, keyLength);
}

async function derivePassphraseKeyBytes(secret: string, salt: Uint8Array, iterations: number) {
  return pbkdf2Sha256(secret, salt, iterations, 32);
}

async function encryptBytes(plaintext: Uint8Array, keyBytes: Uint8Array): Promise<EncryptedBlobEnvelope> {
  const nonce = await randomBytes(AES_GCM_NONCE_SIZE);

  if (hasWebCrypto()) {
    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      toBufferSource(keyBytes),
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    );
    const ciphertext = await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toBufferSource(nonce) },
      key,
      toBufferSource(plaintext),
    );

    return {
      version: 1,
      algorithm: "AES-GCM-256",
      nonce: bytesToBase64Url(nonce),
      ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)),
    };
  }

  const expoCrypto = await getExpoCrypto();
  const key = await expoCrypto.AESEncryptionKey.import(keyBytes);
  const sealed = await expoCrypto.aesEncryptAsync(plaintext, key, {
    nonce: { bytes: nonce },
    tagLength: 16,
  });
  const ciphertext = await sealed.ciphertext({ includeTag: true });

  return {
    version: 1,
    algorithm: "AES-GCM-256",
    nonce: bytesToBase64Url(nonce),
    ciphertext: bytesToBase64Url(ciphertext as Uint8Array),
  };
}

async function decryptBytes(envelope: EncryptedBlobEnvelope, keyBytes: Uint8Array) {
  const nonce = base64UrlToBytes(envelope.nonce);
  const ciphertext = base64UrlToBytes(envelope.ciphertext);

  if (hasWebCrypto()) {
    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      toBufferSource(keyBytes),
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    );
    const plaintext = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBufferSource(nonce) },
      key,
      toBufferSource(ciphertext),
    );

    return new Uint8Array(plaintext);
  }

  const expoCrypto = await getExpoCrypto();
  const key = await expoCrypto.AESEncryptionKey.import(keyBytes);
  const sealed = expoCrypto.AESSealedData.fromParts(nonce, ciphertext, 16);
  const plaintext = await expoCrypto.aesDecryptAsync(sealed, key);
  return new Uint8Array(plaintext as Uint8Array);
}

async function deriveContextBytes(masterKey: string, label: string) {
  return hmacSha256(base64UrlToBytes(masterKey), encoder.encode(label));
}

async function deriveEncryptionKeyBytes(masterKey: string) {
  return deriveContextBytes(masterKey, "dol:v1:content-encryption");
}

export function normalizeRecoveryKey(value: string) {
  const normalized = value.toUpperCase().replace(/[^A-F0-9]/g, "");

  if (normalized.length < 40) {
    throw new Error("Recovery key is invalid.");
  }

  return normalized.slice(0, 40);
}

function formatRecoveryKey(value: string) {
  return value.match(/.{1,8}/g)?.join("-") ?? value;
}

async function createWrappedVaultKey(masterKey: string, secret: string, kind: WrappedVaultKeyEnvelope["kind"]) {
  const salt = await randomBytes(16);
  const keyBytes = await derivePassphraseKeyBytes(secret, salt, WRAP_ITERATIONS);
  const blob = await encryptBytes(base64UrlToBytes(masterKey), keyBytes);

  return {
    version: 1,
    kind,
    salt: bytesToBase64Url(salt),
    iterations: WRAP_ITERATIONS,
    blob,
  } satisfies WrappedVaultKeyEnvelope;
}

async function unwrapVaultKey(envelope: WrappedVaultKeyEnvelope, secret: string) {
  const keyBytes = await derivePassphraseKeyBytes(secret, base64UrlToBytes(envelope.salt), envelope.iterations);
  const plaintext = await decryptBytes(envelope.blob, keyBytes);
  return bytesToBase64Url(plaintext);
}

export async function createVaultBootstrap(vaultId: string, passphrase: string) {
  const masterKey = bytesToBase64Url(await randomBytes(32));
  const recoveryKey = formatRecoveryKey(bytesToHex(await randomBytes(20)));

  return {
    masterKey,
    recoveryKey,
    wrappedKeys: {
      passphrase: await createWrappedVaultKey(masterKey, passphrase, "passphrase"),
      recovery: await createWrappedVaultKey(masterKey, normalizeRecoveryKey(recoveryKey), "recovery"),
    } satisfies WrappedVaultKeys,
    passphraseVerifier: await createVaultVerifier(vaultId, passphrase),
    recoveryVerifier: await createVaultVerifier(vaultId, normalizeRecoveryKey(recoveryKey)),
  };
}

export async function unlockVaultWithPassphrase(wrappedKeys: WrappedVaultKeys, passphrase: string) {
  return unwrapVaultKey(wrappedKeys.passphrase, passphrase);
}

export async function unlockVaultWithRecoveryKey(wrappedKeys: WrappedVaultKeys, recoveryKey: string) {
  return unwrapVaultKey(wrappedKeys.recovery, normalizeRecoveryKey(recoveryKey));
}

export async function encryptVaultContent(masterKey: string, content: string) {
  const keyBytes = await deriveEncryptionKeyBytes(masterKey);
  return encryptBytes(encoder.encode(content), keyBytes);
}

export async function decryptVaultContent(masterKey: string, envelope: EncryptedBlobEnvelope) {
  const keyBytes = await deriveEncryptionKeyBytes(masterKey);
  const plaintext = await decryptBytes(envelope, keyBytes);
  return decoder.decode(plaintext);
}

export async function computeFileId(masterKey: string, normalizedPath: string) {
  const pathKey = await deriveContextBytes(masterKey, "dol:v1:file-id");
  return bytesToBase64Url(await hmacSha256(pathKey, encoder.encode(normalizedPath)));
}

export async function computeSyncHash(masterKey: string, canonicalContent: string) {
  const hashKey = await deriveContextBytes(masterKey, "dol:v1:sync-hash");
  return bytesToBase64Url(await hmacSha256(hashKey, encoder.encode(canonicalContent)));
}

export async function computeOpaqueToken(masterKey: string, namespace: string, value: string) {
  const key = await deriveContextBytes(masterKey, `dol:v1:${namespace}`);
  return bytesToBase64Url(await hmacSha256(key, encoder.encode(value)));
}

export async function createVaultVerifier(vaultId: string, secret: string) {
  const bits = await derivePassphraseKeyBytes(secret, encoder.encode(`dol:v1:auth:${vaultId}`), AUTH_ITERATIONS);
  return bytesToBase64Url(await sha256Bytes(bits));
}
