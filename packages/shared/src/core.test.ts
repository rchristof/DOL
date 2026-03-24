import assert from "node:assert/strict";
import test from "node:test";

import {
  buildNotePath,
  computeSyncHash,
  createNoteFrontmatter,
  createVaultBootstrap,
  parseMarkdownNote,
  serializeMarkdownNote,
  unlockVaultWithPassphrase,
  unlockVaultWithRecoveryKey,
} from "./index.ts";

test("canonical markdown produces the same sync hash across line endings", async () => {
  const frontmatter = createNoteFrontmatter({
    id: "note_1",
    title: "Daily note",
    slug: "daily-note",
    path: buildNotePath({ id: "note_1", slug: "daily-note" }),
    createdAt: "2026-03-24T00:00:00.000Z",
    updatedAt: "2026-03-24T00:00:00.000Z",
    tags: ["journal", "daily"],
  });
  const canonicalMarkdown = serializeMarkdownNote(frontmatter, "Line one\nLine two\n");
  const windowsMarkdown = canonicalMarkdown.replace(/\n/g, "\r\n");
  const reparsed = parseMarkdownNote(windowsMarkdown);
  const canonicalizedAgain = serializeMarkdownNote(reparsed.frontmatter, reparsed.body);
  const bootstrap = await createVaultBootstrap("vault_hash_test", "secret passphrase");

  assert.equal(canonicalMarkdown, canonicalizedAgain);
  assert.equal(
    await computeSyncHash(bootstrap.masterKey, canonicalMarkdown),
    await computeSyncHash(bootstrap.masterKey, canonicalizedAgain),
  );
});

test("vault bootstrap can be unlocked with passphrase and recovery key", async () => {
  const bootstrap = await createVaultBootstrap("vault_unlock_test", "my secret phrase");

  assert.equal(await unlockVaultWithPassphrase(bootstrap.wrappedKeys, "my secret phrase"), bootstrap.masterKey);
  assert.equal(await unlockVaultWithRecoveryKey(bootstrap.wrappedKeys, bootstrap.recoveryKey), bootstrap.masterKey);
});
