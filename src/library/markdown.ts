import MarkdownIt from "markdown-it";
import { katex } from "@mdit/plugin-katex";
import "katex/dist/katex.min.css";

const markdown = new MarkdownIt({ html: false, breaks: true }).disable("image");
markdown.use(katex, { delimiters: "all", mathFence: true, trust: false });

// Keep preview links limited to the same external web protocols as before.
const validateLink = markdown.validateLink;
markdown.validateLink = (url) => /^https?:\/\//i.test(url) && validateLink(url);
markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  tokens[index].attrSet("target", "_blank");
  tokens[index].attrSet("rel", "noopener noreferrer");
  return renderer.renderToken(tokens, index, options);
};

const renderFence = markdown.renderer.rules.fence!;
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  if (token.info.trim().toLowerCase() !== "mermaid") {
    return renderFence(tokens, index, options, env, renderer);
  }
  return `<pre class="lib-md-mermaid"><code>${markdown.utils.escapeHtml(token.content)}</code></pre>\n`;
};
markdown.renderer.rules.table_open = () => '<div class="lib-md-table-wrap"><table>\n';
markdown.renderer.rules.table_close = () => "</table></div>\n";

export function renderSafeMarkdown(source: string): string {
  return markdown.render(source);
}

let diagramId = 0;

export async function renderMarkdownDiagrams(article: HTMLElement, signal: AbortSignal): Promise<void> {
  const diagrams = article.querySelectorAll<HTMLPreElement>(".lib-md-mermaid");
  if (!diagrams.length) return;

  const { default: mermaid } = await import("mermaid");
  if (signal.aborted) return;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    htmlLabels: false,
    theme: "neutral",
    secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "htmlLabels", "dompurifyConfig", "themeCSS"],
  });

  for (const diagram of diagrams) {
    if (signal.aborted) return;
    const source = diagram.querySelector("code")?.textContent;
    if (!source?.trim()) continue;
    try {
      const { svg } = await mermaid.render(`library-diagram-${++diagramId}`, source);
      if (signal.aborted) return;
      // An SVG displayed as an image cannot interact with the app document.
      const image = new Image();
      image.alt = "Mermaid 图表";
      image.className = "lib-md-diagram";
      const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      // WKWebView can reload the image on repaint, so keep the URL until the preview closes.
      signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
      image.onload = () => {
        if (!signal.aborted) diagram.replaceWith(image);
      };
      image.onerror = () => URL.revokeObjectURL(url);
      image.src = url;
    } catch {
      // Keep the source visible if this diagram cannot render.
    }
  }
}
