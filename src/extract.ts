import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";

export type Extraction = { html: string; url: string };
export default async function extract({ html, url }: Extraction) {
  const { document } = parseHTML(html);
  // A parser needs no external providers, images, comments or user session.
  for (const element of document.querySelectorAll("iframe,object,embed,video,audio,base,form"))
    element.remove();
  const page = await Defuddle(document, url, {
    markdown: true,
    useAsync: false,
    includeReplies: false,
    removeImages: true,
  });
  return { title: page.title, content: page.content };
}
