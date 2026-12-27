import { createHash, randomUUID } from "node:crypto";

/**
 * A small client for an artifact-server instance.
 * It talks to the server's own MCP endpoint (POST /mcp) with a service token,
 * and uploads files to the upload URLs that endpoint hands out.
 * Open Base never changes artifact-server's code; it only uses this public surface.
 */

export interface ArtifactServerConfig {
  baseUrl: string; // e.g. https://artifacts.example.com
  token: string; // a service token for the artifact-server instance
  projectId?: string;
  /**
   * Token for downloading a file of a version (/api/v1). artifact-server accepts a person's sign-in token
   * only on its MCP endpoint, so reads go through the service token, after an MCP call made as the person
   * has checked that they can see the page.
   */
  fileToken?: string;
  /** Set when the person could not be recognised: every call stops with this message. */
  refused?: string;
}

export interface PublishLinks {
  review: string; // full screen, with comments
  artifact: string; // stable link, follows the newest version
  version: string; // this exact version, raw
}

export interface PublishResult {
  pageId: string;
  versionId: string;
  versionNumber: number;
  name: string;
  access: "account_required" | "public_link";
  links: PublishLinks;
}

export interface PageSummary {
  pageId: string;
  name: string;
  currentVersionId: string;
  access: string;
  createdAt: string;
}

export interface CommentSummary {
  id: string;
  body: string;
  author: string;
  state: string;
  versionId: string;
  createdAt: string;
  replyCount: number;
  /** The CSS selector of the element the comment is pinned to, when there is one. */
  selector?: string;
  /** The text the comment quotes or is pinned to, when there is one. */
  quoted?: string;
  /** The HTML tag of the element it is pinned to (h1, p, img…). */
  tag?: string;
}

export interface ReplySummary {
  id: string;
  body: string;
  author: string;
  createdAt: string;
}

export class ArtifactServerError extends Error {}

export class ArtifactServerClient {
  private nextId = 1;

  constructor(private readonly config: ArtifactServerConfig) {}

  /** Calls one tool on artifact-server's MCP endpoint and returns its structured result. */
  async callTool<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
    if (this.config.refused) throw new ArtifactServerError(this.config.refused);
    const res = await fetch(new URL("/mcp", this.config.baseUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.nextId++,
        method: "tools/call",
        params: { name, arguments: withProject(args, this.config.projectId) },
      }),
    });
    if (!res.ok) {
      throw new ArtifactServerError(`artifact-server answered ${res.status} to ${name}`);
    }
    const message = parseRpcBody(await res.text());
    if (message.error) {
      throw new ArtifactServerError(`${name}: ${message.error.message ?? "error"}`);
    }
    const result = message.result;
    if (result?.isError) {
      const text = result.content?.map((c: any) => c.text).join(" ") ?? "unknown error";
      throw new ArtifactServerError(`${name}: ${text}`);
    }
    if (result?.structuredContent) return result.structuredContent as T;
    const text = result?.content?.find((c: any) => c.type === "text")?.text;
    return (text ? JSON.parse(text) : {}) as T;
  }

  /**
   * Publishes one self-contained HTML page.
   * Without pageId it creates a new page; with pageId it adds a version to that page.
   */
  async publishHtml(input: {
    /** Bytes are sent as they are: a big page received whole is not copied into text and back. */
    html: string | Buffer;
    title: string;
    pageId?: string;
    shareByLink?: boolean;
    /** With pageId: publish only if this is still the version people see (refused otherwise). */
    onVersion?: string;
  }): Promise<PublishResult> {
    const bytes = typeof input.html === "string" ? Buffer.from(input.html, "utf8") : input.html;
    const sha256 = createHash("sha256").update(bytes).digest("hex");

    const plan = await this.callTool("artifact_create_upload", {
      entryPath: "index.html",
      files: [{ path: "index.html", mediaType: "text/html", sha256, size: bytes.length }],
    });

    for (const file of plan.files ?? []) {
      const put = await fetch(file.uploadUrl, {
        method: file.method ?? "PUT",
        headers: {
          Authorization: `Bearer ${plan.uploadGrant.token}`,
          "Content-Type": "text/html",
        },
        body: bytes as Uint8Array<ArrayBuffer>,
      });
      if (!put.ok) {
        throw new ArtifactServerError(`upload of ${file.path} failed with ${put.status}`);
      }
    }

    let target: Record<string, unknown>;
    if (input.pageId) {
      const current = input.onVersion ? null : await this.callTool("artifact_get", { artifactId: input.pageId });
      const currentVersionId = input.onVersion ?? current.artifact?.currentVersionId ?? current.currentVersionId;
      target = { kind: "new_version", artifactId: input.pageId, expectedCurrentVersionId: currentVersionId };
    } else {
      target = {
        kind: "new_artifact",
        name: input.title,
        accessSetting: input.shareByLink ? "public_link" : "account_required",
      };
    }

    const committed = await this.callTool("artifact_commit_upload", {
      uploadId: plan.uploadId,
      idempotencyKey: `open-base-${randomUUID()}`,
      target,
    });

    let access = committed.artifact.accessSetting;
    if (input.pageId && input.shareByLink !== undefined) {
      const wanted = input.shareByLink ? "public_link" : "account_required";
      if (wanted !== access) {
        await this.callTool("artifact_set_visibility", {
          artifactId: committed.artifact.id,
          accessSetting: wanted,
          expectedCurrentVersionId: committed.version.id,
          idempotencyKey: `open-base-${randomUUID()}`,
        });
        access = wanted;
      }
    }

    return {
      pageId: committed.artifact.id,
      versionId: committed.version.id,
      versionNumber: committed.version.number,
      name: committed.artifact.name,
      access,
      links: committed.links,
    };
  }

  async listPages(limit = 20): Promise<PageSummary[]> {
    const out = await this.callTool("artifact_list", { limit });
    const items: any[] = out.artifacts ?? out.items ?? [];
    return items.map((a) => ({
      pageId: a.id,
      name: a.name,
      currentVersionId: a.currentVersionId,
      access: a.accessSetting,
      createdAt: a.createdAt,
    }));
  }

  async listComments(pageId: string, state: "open" | "resolved" | null = "open"): Promise<CommentSummary[]> {
    const out = await this.callTool("comment_list", { artifactId: pageId, state });
    const threads: any[] = out.threads ?? out.comments ?? out.items ?? [];
    return threads.map((t) => ({
      id: t.id,
      body: t.body,
      author: t.author?.displayName ?? "?",
      state: t.state,
      versionId: t.versionId,
      createdAt: t.createdAt,
      replyCount: t.replyCount ?? 0,
      ...anchorParts(t.anchor),
    }));
  }

  /** One comment thread with every reply, oldest first. */
  async getThread(pageId: string, threadId: string): Promise<{ thread: CommentSummary; replies: ReplySummary[] }> {
    const out = await this.callTool("comment_get", { artifactId: pageId, threadId });
    const t = out.thread;
    return {
      thread: {
        id: t.id,
        body: t.body,
        author: t.author?.displayName ?? "?",
        state: t.state,
        versionId: t.versionId,
        createdAt: t.createdAt,
        replyCount: t.replyCount ?? 0,
        ...anchorParts(t.anchor),
      },
      replies: (out.replies ?? []).map((r: any) => ({ id: r.id, body: r.body, author: r.author?.displayName ?? "?", createdAt: r.createdAt })),
    };
  }

  /** Posts a reply and returns its id (null if artifact-server did not say). */
  async replyToThread(pageId: string, threadId: string, body: string): Promise<string | null> {
    const out = await this.callTool("comment_reply", { artifactId: pageId, threadId, body, idempotencyKey: randomUUID() });
    return typeof out?.reply?.id === "string" ? out.reply.id : null;
  }

  async resolveThread(pageId: string, threadId: string, resolved = true): Promise<void> {
    await this.callTool("comment_resolve", { artifactId: pageId, threadId, resolved });
  }

  /** The current version of a page and the text of one of its files (index.html by default). */
  async readPage(
    pageId: string,
    path = "index.html",
  ): Promise<{ versionId: string; name: string; text: string; reviewLink?: string; tags: unknown[]; access?: string }> {
    const current = await this.callTool("artifact_get", { artifactId: pageId });
    const artifact = current.artifact ?? current;
    const versionId: string = artifact.currentVersionId;
    const url = new URL(
      `/api/v1/artifacts/${encodeURIComponent(pageId)}/versions/${encodeURIComponent(versionId)}/file`,
      this.config.baseUrl,
    );
    url.searchParams.set("path", path);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${this.config.fileToken ?? this.config.token}` } });
    if (!res.ok) throw new ArtifactServerError(`reading ${path} of ${pageId} failed with ${res.status}`);
    return { versionId, name: artifact.name, text: await res.text(), reviewLink: current.links?.review ?? current.current?.links?.review, tags: artifact.tags ?? [], access: artifact.accessSetting };
  }

  /** Adds one tag to a page (keeps the others). The library and the page view use tags to know what a page is. */
  async addTag(pageId: string, tag: string): Promise<void> {
    const current = await this.callTool("artifact_get", { artifactId: pageId });
    const artifact = current.artifact ?? current;
    const tags: string[] = (artifact.tags ?? []).map((t: any) => (typeof t === "string" ? t : t.name ?? t.value)).filter(Boolean);
    if (tags.includes(tag)) return;
    await this.callTool("artifact_set_tags", {
      artifactId: pageId,
      expectedCurrentVersionId: artifact.currentVersionId,
      idempotencyKey: `dada-tag-${randomUUID()}`,
      tags: [...tags, tag],
    });
  }
}

function anchorParts(anchor: any): { selector?: string; quoted?: string; tag?: string } {
  if (!anchor || typeof anchor !== "object") return {};
  const out: { selector?: string; quoted?: string; tag?: string } = {};
  const selector = anchor.htmlAnchor?.selector;
  if (typeof selector === "string") out.selector = selector;
  const tag = anchor.htmlAnchor?.tagName;
  if (typeof tag === "string") out.tag = tag.toLowerCase();
  const quoted = anchor.originalText ?? anchor.htmlAnchor?.text;
  if (typeof quoted === "string" && quoted.trim()) out.quoted = quoted.trim().slice(0, 300);
  return out;
}

function withProject(args: Record<string, unknown>, projectId?: string) {
  return projectId ? { projectId, ...args } : args;
}

/** artifact-server answers either plain JSON or a one-event SSE stream. */
export function parseRpcBody(body: string): any {
  const trimmed = body.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  const data = trimmed
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("");
  if (!data) throw new ArtifactServerError("empty answer from artifact-server");
  return JSON.parse(data);
}
