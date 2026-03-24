import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildNotePath,
  computeFileId,
  computeSyncHash,
  createNoteFrontmatter,
  createVaultBootstrap,
  createVaultVerifier,
  encryptVaultContent,
  serializeMarkdownNote,
  type RemoteManifestEntry,
} from "../../../packages/shared/src/index.ts";

function createRemoteManifest(base: {
  fileId: string;
  syncHash: string;
  updatedAt: string;
  updatedByDevice: string;
  size: number;
}): RemoteManifestEntry {
  return {
    fileId: base.fileId,
    syncHash: base.syncHash,
    revision: 0,
    isDeleted: false,
    entityType: "note",
    size: base.size,
    updatedAt: base.updatedAt,
    updatedByDevice: base.updatedByDevice,
  };
}

test("relay provisions a second device and returns conflicts on stale revisions", async () => {
  const storePath = path.join(os.tmpdir(), `dol-relay-${Date.now()}-${Math.random()}.json`);
  process.env.DOL_RELAY_STORE_PATH = storePath;

  try {
    const relay = await import("./relay-store.ts");
    const vaultId = "vault_sync_conflict";
    const passphrase = "correct horse battery staple";
    const bootstrap = await createVaultBootstrap(vaultId, passphrase);

    const primaryDevice = await relay.bootstrapVault({
      vaultId,
      displayName: "Tester",
      deviceName: "Phone",
      passphraseVerifier: bootstrap.passphraseVerifier,
      recoveryVerifier: bootstrap.recoveryVerifier,
      wrappedKeys: bootstrap.wrappedKeys,
    });

    const provisioned = await relay.pullSync({
      mode: "provision",
      vaultId,
      deviceName: "Browser",
      verifierKind: "passphrase",
      verifier: await createVaultVerifier(vaultId, passphrase),
      knownManifest: {},
    });

    assert.ok(provisioned.provisionedDevice);
    assert.deepEqual(provisioned.items, []);

    const frontmatter = createNoteFrontmatter({
      id: "note_sync_test",
      title: "Sync test",
      slug: "sync-test",
      path: buildNotePath({ id: "note_sync_test", slug: "sync-test" }),
      createdAt: "2026-03-24T00:00:00.000Z",
      updatedAt: "2026-03-24T00:00:00.000Z",
      tags: ["sync"],
    });

    const versionOne = serializeMarkdownNote(frontmatter, "first version");
    const fileId = await computeFileId(bootstrap.masterKey, frontmatter.path);
    const pushVersionOne = await relay.pushSync({
      mode: "device",
      vaultId,
      deviceId: primaryDevice.deviceId,
      deviceToken: primaryDevice.deviceToken,
      items: [
        {
          fileId,
          baseRevision: null,
          manifest: createRemoteManifest({
            fileId,
            syncHash: await computeSyncHash(bootstrap.masterKey, versionOne),
            updatedAt: frontmatter.updatedAt,
            updatedByDevice: primaryDevice.deviceId,
            size: new TextEncoder().encode(versionOne).length,
          }),
          blob: await encryptVaultContent(bootstrap.masterKey, versionOne),
        },
      ],
    });

    assert.equal(pushVersionOne.accepted[0]?.manifest.revision, 1);

    const secondDevice = provisioned.provisionedDevice!;

    const pullForSecondDevice = await relay.pullSync({
      mode: "device",
      vaultId,
      deviceId: secondDevice.deviceId,
      deviceToken: secondDevice.deviceToken,
      knownManifest: {},
    });

    assert.equal(pullForSecondDevice.items.length, 1);
    assert.equal(pullForSecondDevice.items[0]?.manifest.revision, 1);

    const versionTwoFrontmatter = createNoteFrontmatter({
      ...frontmatter,
      updatedAt: "2026-03-24T01:00:00.000Z",
      path: frontmatter.path,
    });
    const versionTwo = serializeMarkdownNote(versionTwoFrontmatter, "device one change");

    const pushVersionTwo = await relay.pushSync({
      mode: "device",
      vaultId,
      deviceId: primaryDevice.deviceId,
      deviceToken: primaryDevice.deviceToken,
      items: [
        {
          fileId,
          baseRevision: 1,
          manifest: createRemoteManifest({
            fileId,
            syncHash: await computeSyncHash(bootstrap.masterKey, versionTwo),
            updatedAt: versionTwoFrontmatter.updatedAt,
            updatedByDevice: primaryDevice.deviceId,
            size: new TextEncoder().encode(versionTwo).length,
          }),
          blob: await encryptVaultContent(bootstrap.masterKey, versionTwo),
        },
      ],
    });

    assert.equal(pushVersionTwo.accepted[0]?.manifest.revision, 2);

    const staleFrontmatter = createNoteFrontmatter({
      ...frontmatter,
      updatedAt: "2026-03-24T01:05:00.000Z",
      path: frontmatter.path,
    });
    const staleVersion = serializeMarkdownNote(staleFrontmatter, "device two stale change");

    const stalePush = await relay.pushSync({
      mode: "device",
      vaultId,
      deviceId: secondDevice.deviceId,
      deviceToken: secondDevice.deviceToken,
      items: [
        {
          fileId,
          baseRevision: 1,
          manifest: createRemoteManifest({
            fileId,
            syncHash: await computeSyncHash(bootstrap.masterKey, staleVersion),
            updatedAt: staleFrontmatter.updatedAt,
            updatedByDevice: secondDevice.deviceId,
            size: new TextEncoder().encode(staleVersion).length,
          }),
          blob: await encryptVaultContent(bootstrap.masterKey, staleVersion),
        },
      ],
    });

    assert.equal(stalePush.accepted.length, 0);
    assert.equal(stalePush.conflicts.length, 1);
    assert.equal(stalePush.conflicts[0]?.remote.manifest.revision, 2);
  } finally {
    delete process.env.DOL_RELAY_STORE_PATH;
    await rm(storePath, { force: true });
  }
});
