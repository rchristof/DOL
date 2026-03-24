import { base64UrlToBytes, bytesToBase64Url } from "./base64.ts";
import type { EncryptedBlobEnvelope, WrappedVaultKeyEnvelope, WrappedVaultKeys } from "./types.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const AES_GCM_NONCE_SIZE = 12;
const WRAP_ITERATIONS = 210_000;
const AUTH_ITERATIONS = 120_000;

function getWebCrypto() {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
    throw new Error("Web Crypto API is not available in this runtime.");
  }

  return globalThis.crypto;
}

function toBufferSource(value: Uint8Array) {
  return new Uint8Array(value);
}

function bytesToHex(value: Uint8Array) {
  return [...value].map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

async function randomBytes(length: number) {
  const crypto = getWebCrypto();
  const output = new Uint8Array(length);
  crypto.getRandomValues(output);
  return output;
}

async function sha256Bytes(value: Uint8Array) {
  const crypto = getWebCrypto();
  const digest = await crypto.subtle.digest("SHA-256", toBufferSource(value));
  return new Uint8Array(digest);
}

async function hmacSha256(keyBytes: Uint8Array, value: Uint8Array) {
  const crypto = getWebCrypto();
  const key = await crypto.subtle.importKey(
    "raw",
    toBufferSource(keyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, toBufferSource(value));
  return new Uint8Array(signature);
}

async function pbkdf2Sha256(secret: string, salt: Uint8Array, iterations: number, keyLength: number) {
  const crypto = getWebCrypto();
  const passwordBytes = encoder.encode(secret);
  const key = await crypto.subtle.importKey("raw", toBufferSource(passwordBytes), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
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

async function derivePassphraseKeyBytes(secret: string, salt: Uint8Array, iterations: number) {
  return pbkdf2Sha256(secret, salt, iterations, 32);
}

async function encryptBytes(plaintext: Uint8Array, keyBytes: Uint8Array): Promise<EncryptedBlobEnvelope> {
  const crypto = getWebCrypto();
  const nonce = await randomBytes(AES_GCM_NONCE_SIZE);
  const key = await crypto.subtle.importKey(
    "raw",
    toBufferSource(keyBytes),
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const ciphertext = await crypto.subtle.encrypt(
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

async function decryptBytes(envelope: EncryptedBlobEnvelope, keyBytes: Uint8Array) {
  const crypto = getWebCrypto();
  const nonce = base64UrlToBytes(envelope.nonce);
  const ciphertext = base64UrlToBytes(envelope.ciphertext);
  const key = await crypto.subtle.importKey(
    "raw",
    toBufferSource(keyBytes),
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toBufferSource(nonce) },
    key,
    toBufferSource(ciphertext),
  );

  return new Uint8Array(plaintext);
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
