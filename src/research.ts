import { Readable } from "node:stream";
import MiniSearch from "minisearch";
import fetch from "node-fetch";
import { Piscina } from "piscina";
import { useAgent } from "request-filtering-agent";
import { z } from "zod";
import type { Source } from "./capture.ts";
import type extract from "./extract.ts";
import type { Extraction } from "./extract.ts";
import type { Preference } from "./project.ts";
import { clean, hash, publicUrl, redact, UserError } from "./safety.ts";
import { type Evidence, forms, MAX_NOTE, searchTerms } from "./vault.ts";

export type Ranking = {
  path: string;
  rank: number;
  // Position before local preferences were applied.
  before: number;
  original: boolean;
  preferred?: Preference;
};
export type Discovery = {
  items: Evidence[];
  source?: Source;
  notices: string[];
  ranking?: Ranking[];
};
// Covers the final send only. URL checks and the address filtering agent always come first.
export type Transport = typeof fetch;
export type ResearchOptions = { transport?: Transport; prefer?: readonly Preference[] };
const userAgent = "AtaResearch/0.1 (https://github.com/GoBeromsu/ata)";
const text = (s: string) =>
  redact(s.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

async function download(input: string, signal: AbortSignal, json = false, send: Transport = fetch) {
  if (process.versions.bun) throw new UserError("Use Node 24 for public URL filtering.");
  let url = publicUrl(input);
  try {
    for (let count = 0; count <= 4; count++) {
      signal.throwIfAborted();
      const res = await send(url, {
        headers: {
          "user-agent": userAgent,
          accept: json ? "application/json" : "text/html, text/markdown, text/plain",
        },
        redirect: "manual",
        size: MAX_NOTE,
        agent: useAgent(url.href),
        signal,
      });
      const type = res.headers.get("content-type") ?? "";
      const mime = type.split(";")[0]?.trim().toLowerCase();
      const allowed = json
        ? mime === "application/json"
        : ["text/html", "application/xhtml+xml", "text/plain", "text/markdown"].includes(mime ?? "");
      const location = res.headers.get("location");
      if (!res.ok || !allowed || Number(res.headers.get("content-length")) > MAX_NOTE) {
        if (res.body instanceof Readable) res.body.destroy();
        if ([301, 302, 303, 307, 308].includes(res.status) && location) {
          const next = publicUrl(new URL(location, url).href);
          if (url.protocol === "https:" && next.protocol === "http:")
            throw new UserError("HTTPS downgrade declined.");
          url = next;
          continue;
        }
        if (!res.ok)
          throw new UserError(
            `Source returned HTTP ${res.status}. Check its public URL or try again later.`,
          );
        throw new UserError("Expected a public text document no larger than 2 MiB.");
      }
      const raw = Buffer.from(await res.arrayBuffer());
      const encoding = type.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] ?? "utf-8";
      const body = new TextDecoder(encoding).decode(raw);
      return { raw, body, url: url.href, mime };
    }
    throw new UserError("Too many redirects while following this source.");
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof UserError) throw error;
    throw new UserError(
      "Unable to read this source. Check connectivity, encoding and size. Private addresses are blocked.",
    );
  }
}

export async function extractHtml(input: Extraction, signal: AbortSignal) {
  signal.throwIfAborted();
  const pool = new Piscina<Extraction, Awaited<ReturnType<typeof extract>>>({
    filename: new URL(import.meta.url.endsWith(".ts") ? "./extract.ts" : "./extract.js", import.meta.url)
      .href,
    minThreads: 0,
    maxThreads: 1,
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 192 },
  });
  try {
    return await pool.run(input, { signal });
  } catch {
    signal.throwIfAborted();
    throw new UserError("Could not extract this page. Try the original text instead.");
  } finally {
    await pool.destroy();
  }
}

export async function article(url: string, signal: AbortSignal, send?: Transport): Promise<Source> {
  const response = await download(url, signal, false, send);
  const html = response.mime === "text/html" || response.mime === "application/xhtml+xml";
  const result = html
    ? await extractHtml({ html: response.body, url: response.url }, signal)
    : { title: response.body.split("\n")[0]?.replace(/^#+\s*/, ""), content: response.body };
  const content = clean(result.content ?? "").trim();
  if (!content)
    throw new UserError("No readable article found. This page may require JavaScript or a login.");
  const title = text(result.title ?? "").slice(0, 220) || new URL(url).hostname;
  return {
    title,
    raw: response.raw,
    url,
    resolvedUrl: response.url,
    content,
    mediaType: html ? "text/html" : response.mime === "text/markdown" ? "text/markdown" : "text/plain",
  };
}

function snippet(title: string, url: string, summary: string, digest?: string): Evidence {
  return {
    title: text(title).slice(0, 240),
    path: url,
    source: url,
    line: 1,
    end: 1,
    text: redact(summary).trim().slice(0, 3000),
    digest: digest ?? hash(summary),
  };
}

const wikipedia = z.object({
  pages: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      excerpt: z.string().nullish(),
      description: z.string().nullish(),
    }),
  ),
});
const crossref = z.object({
  message: z.object({
    items: z.array(
      z.object({
        title: z.array(z.string()).optional(),
        URL: z.string().optional(),
        abstract: z.string().optional(),
        published: z.object({ "date-parts": z.array(z.array(z.number())) }).optional(),
      }),
    ),
  }),
});

export function wikiResults(data: unknown, locale: "ko" | "en") {
  return wikipedia
    .parse(data)
    .pages.slice(0, 10)
    .map((p) =>
      snippet(
        p.title,
        `https://${locale}.wikipedia.org/wiki/${encodeURIComponent(p.key)}`,
        text(p.excerpt || p.description || p.title),
      ),
    );
}
export function workResults(data: unknown) {
  return crossref
    .parse(data)
    .message.items.slice(0, 10)
    .flatMap((item) => {
      if (!item.title?.[0] || !item.URL) return [];
      try {
        if (publicUrl(item.URL).hostname !== "doi.org") return [];
      } catch {
        return [];
      }
      const year = item.published?.["date-parts"][0]?.[0];
      const note = item.abstract
        ? text(item.abstract).slice(0, 1300)
        : "Bibliographic record only. Open the original to check its claims.";
      const title = year ? `${item.title[0]} (${year})` : item.title[0];
      return [snippet(title, item.URL, `Crossref · ${note}`)];
    });
}

export function topicMatches(query: string, groups: Evidence[][], limit: number) {
  const candidates = new Map(groups.flat().map((e) => [e.path, e]));
  const index = new MiniSearch<Evidence>({
    idField: "path",
    fields: ["title", "text"],
    processTerm: forms,
  });
  index.addAll([...candidates.values()]);
  const matches = index.search(searchTerms(query), {
    prefix: (term) => term.length >= 2,
    combineWith: "AND",
  });
  const allowed = new Set(matches.map((hit) => hit.id));
  const filtered = groups.map((group) => group.filter((e) => allowed.has(e.path)));
  const items: Evidence[] = [];
  for (let i = 0; items.length < limit && filtered.some((group) => i < group.length); i++) {
    for (const group of filtered) {
      const item = group[i];
      if (item && items.length < limit && allowed.delete(item.path)) items.push(item);
    }
  }
  return { items, partial: matches.length < candidates.size };
}

function matches(url: URL, { source }: Preference) {
  const slash = source.indexOf("/");
  const host = slash < 0 ? source : source.slice(0, slash);
  const path = slash < 0 ? "" : source.slice(slash);
  return (
    (url.hostname === host || url.hostname.endsWith(`.${host}`)) &&
    `${url.pathname.toLowerCase()}/`.startsWith(`${path}/`)
  );
}

// Runs after the responses arrive, so preferences never reach a public service.
// Original works come first, then the user's order, then the order the services returned.
export function rankSources(items: readonly Evidence[], prefer: readonly Preference[]) {
  const rows = items.map((item, i) => {
    const url = new URL(item.path);
    const place = prefer.findIndex((p) => matches(url, p));
    const original = url.hostname === "doi.org";
    return { item, before: i + 1, original, preferred: prefer[place], place };
  });
  const order = (place: number) => (place < 0 ? prefer.length : place);
  rows.sort(
    (a, b) =>
      Number(b.original) - Number(a.original) || order(a.place) - order(b.place) || a.before - b.before,
  );
  return {
    items: rows.map((row) => row.item),
    ranking: rows.map(
      ({ item, before, original, preferred }, i): Ranking => ({
        path: item.path,
        rank: i + 1,
        before,
        original,
        preferred,
      }),
    ),
  };
}

export async function research(
  query: string,
  limit: number,
  signal: AbortSignal,
  { transport, prefer = [] }: ResearchOptions = {},
): Promise<Discovery> {
  signal.throwIfAborted();
  const request = query.trim();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(request)) {
    const source = await article(request, deadline, transport);
    return {
      items: [snippet(source.title, request, source.content, hash(source.raw))],
      source,
      notices: [],
    };
  }
  if (
    !request ||
    request.length > 350 ||
    request !== redact(request) ||
    /\w+:\/\/|^(\S+@|file:|data:|mailto:|javascript:)/i.test(request)
  )
    throw new UserError("Use a short public topic or one HTTP(S) URL without credentials.");
  const locale = /[가-힣]/u.test(request) ? "ko" : "en";
  const n = "10";
  const wiki =
    `https://${locale}.wikipedia.org/w/rest.php/v1/search/page?` +
    new URLSearchParams({ q: request, limit: n });
  const works =
    "https://api.crossref.org/works?" +
    new URLSearchParams({ "query.title": request, rows: n, select: "title,URL,abstract,published" });
  const responses = await Promise.allSettled([
    download(wiki, deadline, true, transport).then((r) => wikiResults(JSON.parse(r.body), locale)),
    download(works, deadline, true, transport).then((r) => workResults(JSON.parse(r.body))),
  ]);
  signal.throwIfAborted();
  const notices: string[] = [];
  const groups = responses.map((res, i) => {
    if (res.status === "fulfilled") return res.value;
    notices.push(`${i === 0 ? "Wikipedia" : "Crossref"} could not be reached.`);
    return [];
  });
  if (notices.length === 2)
    throw new UserError("Both topic searches failed. Check your connection or enter a public URL.");
  const found = topicMatches(request, groups, prefer.length ? Number.POSITIVE_INFINITY : limit);
  const ranked = prefer.length ? rankSources(found.items, prefer) : undefined;
  const items = (ranked?.items ?? found.items).slice(0, limit);
  if (found.partial && items.length < limit)
    notices.push("Partial topic matches omitted. Try a shorter topic.");
  return { items, notices, ...(ranked && { ranking: ranked.ranking.slice(0, limit) }) };
}
