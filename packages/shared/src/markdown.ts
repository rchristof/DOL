import type { NoteFrontmatter, VaultManifest, ManifestEntry, RemoteManifestEntry } from "./types.ts";

const FRONTMATTER_BOUNDARY = "---";
const encoder = new TextEncoder();

function normalizeLineEndings(value: string) {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function sanitizeInlineValue(value: string) {
  return normalizeLineEndings(value).replace(/\n+/g, " ").trim();
}

function normalizeBody(body: string) {
  const normalized = normalizeLineEndings(body).replace(/^\uFEFF/, "");
  return normalized.replace(/\s+$/g, "").trimEnd();
}

function parseScalar(value: string) {
  return value.trim();
}

function splitFrontmatter(markdown: string) {
  const normalized = normalizeLineEndings(markdown).replace(/^\uFEFF/, "");

  if (!normalized.startsWith(`${FRONTMATTER_BOUNDARY}\n`)) {
    throw new Error("Markdown note must start with frontmatter.");
  }

  const closingIndex = normalized.indexOf(`\n${FRONTMATTER_BOUNDARY}\n`, FRONTMATTER_BOUNDARY.length + 1);

  if (closingIndex === -1) {
    throw new Error("Markdown note is missing a closing frontmatter boundary.");
  }

  const frontmatter = normalized.slice(FRONTMATTER_BOUNDARY.length + 1, closingIndex);
  const body = normalized.slice(closingIndex + `\n${FRONTMATTER_BOUNDARY}\n`.length);

  return { frontmatter, body };
}

export function slugifyTitle(value: string) {
  const slug = sanitizeInlineValue(value)
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();

  return slug || "note";
}

export function normalizeVaultPath(path: string) {
  const normalized = normalizeLineEndings(path)
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .trim();

  if (!normalized) {
    throw new Error("Vault path cannot be empty.");
  }

  if (normalized.includes("..")) {
    throw new Error("Vault path cannot include parent directory segments.");
  }

  return normalized;
}

export function buildNotePath(frontmatter: Pick<NoteFrontmatter, "id" | "slug"> & { path?: string }) {
  return normalizeVaultPath(frontmatter.path ?? `notes/${frontmatter.slug}--${frontmatter.id}.md`);
}

export function buildConflictPath(frontmatter: Pick<NoteFrontmatter, "id" | "slug">, deviceId: string, timestamp: string) {
  const safeTimestamp = timestamp.replace(/[:.]/g, "-");
  return normalizeVaultPath(
    `notes/${frontmatter.slug}--${frontmatter.id}.conflict-${deviceId.slice(0, 8)}-${safeTimestamp}.md`,
  );
}

export function createNoteFrontmatter(input: {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  tags?: string[];
  slug?: string;
  path?: string;
}) {
  const title = sanitizeInlineValue(input.title) || "Untitled";
  const slug = input.slug ? slugifyTitle(input.slug) : slugifyTitle(title);

  return {
    id: input.id,
    title,
    slug,
    path: buildNotePath({ id: input.id, slug, path: input.path }),
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    tags: [...new Set((input.tags ?? []).map((tag) => sanitizeInlineValue(tag)).filter(Boolean))].sort(),
    entityType: "note",
  } satisfies NoteFrontmatter;
}

export function parseMarkdownNote(markdown: string) {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const lines = frontmatter.split("\n");
  const record: Record<string, string | string[]> = {};

  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (line.startsWith("tags:")) {
      const tags: string[] = [];
      index += 1;

      while (index < lines.length && lines[index].startsWith("  - ")) {
        tags.push(parseScalar(lines[index].slice(4)));
        index += 1;
      }

      record.tags = tags;
      continue;
    }

    const separatorIndex = line.indexOf(":");

    if (separatorIndex === -1) {
      throw new Error(`Invalid frontmatter line: ${line}`);
    }

    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1);
    record[key] = parseScalar(value);
    index += 1;
  }

  const title = typeof record.title === "string" ? record.title : "";
  const slug = typeof record.slug === "string" ? record.slug : slugifyTitle(title);

  if (typeof record.id !== "string" || !record.id) {
    throw new Error("Markdown note is missing frontmatter.id.");
  }

  if (typeof record.createdAt !== "string" || typeof record.updatedAt !== "string") {
    throw new Error("Markdown note is missing timestamps in frontmatter.");
  }

  const notePath = typeof record.path === "string" ? record.path : buildNotePath({ id: record.id, slug });

  return {
    frontmatter: createNoteFrontmatter({
      id: record.id,
      title,
      slug,
      path: notePath,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      tags: Array.isArray(record.tags) ? record.tags : [],
    }),
    body: normalizeBody(body),
  };
}

export function serializeMarkdownNote(frontmatter: NoteFrontmatter, body: string) {
  const canonicalFrontmatter = createNoteFrontmatter(frontmatter);
  const canonicalBody = normalizeBody(body);
  const lines = [
    FRONTMATTER_BOUNDARY,
    `id: ${canonicalFrontmatter.id}`,
    `title: ${canonicalFrontmatter.title}`,
    `slug: ${canonicalFrontmatter.slug}`,
    `path: ${canonicalFrontmatter.path}`,
    `createdAt: ${canonicalFrontmatter.createdAt}`,
    `updatedAt: ${canonicalFrontmatter.updatedAt}`,
    "tags:",
    ...canonicalFrontmatter.tags.map((tag) => `  - ${tag}`),
    `entityType: ${canonicalFrontmatter.entityType}`,
    FRONTMATTER_BOUNDARY,
    canonicalBody,
  ];

  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

export function getNoteExcerpt(body: string, maxLength = 140) {
  const normalized = normalizeBody(body).replace(/\s+/g, " ").trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

export function manifestEntryToRemote(entry: ManifestEntry, updatedByDevice: string): RemoteManifestEntry {
  return {
    fileId: entry.fileId,
    syncHash: entry.syncHash,
    revision: entry.revision,
    updatedAt: entry.updatedAt,
    isDeleted: entry.isDeleted,
    entityType: entry.entityType,
    size: entry.size,
    updatedByDevice,
  };
}

export function createEmptyManifest(vaultId: string): VaultManifest {
  return {
    version: 1,
    vaultId,
    updatedAt: new Date().toISOString(),
    entries: {},
  };
}

export function manifestToKnownRevisionMap(manifest: VaultManifest) {
  return Object.fromEntries(Object.values(manifest.entries).map((entry) => [entry.fileId, entry.revision]));
}

export function stringToBytes(value: string) {
  return encoder.encode(normalizeLineEndings(value));
}
