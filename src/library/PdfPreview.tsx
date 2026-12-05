import { useEffect, useRef, useState } from "react";
import { ArrowClockwise, CaretDown, CaretLeft, CaretRight, CaretUp, ListBullets, Minus, Plus } from "@phosphor-icons/react";
import type { PDFDocumentLoadingTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { EventBus, PDFLinkService, PDFViewer } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import "pdfjs-dist/legacy/web/pdf_viewer.css";
import { base64ToBlob, base64ToBytes } from "./api";

type Destination = Parameters<PDFLinkService["goToDestination"]>[0];
type Section = { title: string; dest: Destination | null; items: Section[] };

function Outline({ sections, jump }: { sections: Section[]; jump: (dest: Destination) => void }) {
  return <ul>{sections.map(({ title, dest, items }, index) => <li key={index}>
    {dest === null ? <span>{title}</span> : <button type="button" onClick={() => jump(dest)}>{title}</button>}
    {!!items.length && <Outline sections={items} jump={jump} />}
  </li>)}</ul>;
}

export default function PdfPreview({ base64, title }: { base64: string; title: string }) {
  const container = useRef<HTMLDivElement>(null);
  const reader = useRef<{ viewer: PDFViewer; events: EventBus; links: PDFLinkService }>(null);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [pages, setPages] = useState(0);
  const [scale, setScale] = useState("适合宽度");
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState<{ current: number; total: number }>();
  const [outline, setOutline] = useState<Section[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [fallback, setFallback] = useState("");

  useEffect(() => {
    const scroll = container.current;
    if (!scroll) return;
    const lifecycle = new AbortController();
    const { signal } = lifecycle;
    let task: PDFDocumentLoadingTask | undefined;
    let resize: ResizeObserver | undefined;
    let fallbackUrl = "";
    setPages(0);
    setOutline([]);
    setOutlineOpen(false);
    setFallback("");
    setSearch("");
    setMatches(undefined);

    async function load() {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const { EventBus, PDFFindController, PDFLinkService, PDFViewer } = await import("pdfjs-dist/legacy/web/pdf_viewer.mjs");
      if (signal.aborted || !scroll) return;
      const asset = (name: string) => new URL("pdfjs/" + name, document.baseURI).href;
      pdfjs.GlobalWorkerOptions.workerSrc = asset("pdf.worker.min.mjs");
      task = pdfjs.getDocument({
        data: base64ToBytes(base64),
        cMapUrl: asset("cmaps/"),
        cMapPacked: true,
        standardFontDataUrl: asset("standard_fonts/"),
        iccUrl: asset("iccs/"),
        wasmUrl: asset("wasm/"),
        enableXfa: false,
      });
      const pdf = await task.promise;
      if (signal.aborted) return;

      const events = new EventBus();
      const links = new PDFLinkService({ eventBus: events });
      links.externalLinkEnabled = false;
      const findController = new PDFFindController({ eventBus: events, linkService: links });
      const viewerOptions = {
        container: scroll, eventBus: events, linkService: links, findController,
        removePageBorders: true,
        annotationMode: pdfjs.AnnotationMode.ENABLE,
        enableAutoLinking: false,
        imageResourcesPath: asset("images/"),
        abortSignal: signal,
      };
      const viewer = new PDFViewer(viewerOptions);
      reader.current = { viewer, events, links };
      links.setViewer(viewer);
      links.setDocument(pdf);
      events.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
        setPage(pageNumber);
        setPageInput(String(pageNumber));
      });
      events.on("scalechanging", ({ scale, presetValue }: { scale: number; presetValue?: string }) => {
        setScale(presetValue === "page-width" ? "适合宽度" : Math.round(scale * 100) + "%");
      });
      events.on("updatefindmatchescount", ({ matchesCount }: { matchesCount: { current: number; total: number } }) => setMatches(matchesCount));
      events.on("updatefindcontrolstate", ({ matchesCount }: { matchesCount: { current: number; total: number } }) => setMatches(matchesCount));
      events.on("pagesinit", () => {
        viewer.currentScaleValue = "page-width";
        setPage(1);
        setPageInput("1");
        setPages(pdf.numPages);
      }, { once: true });

      let width = scroll.clientWidth;
      resize = new ResizeObserver(() => {
        if (width === scroll.clientWidth) return;
        width = scroll.clientWidth;
        if (viewer.currentScaleValue === "page-width") viewer.currentScaleValue = "page-width";
      });
      resize.observe(scroll);
      viewer.setDocument(pdf);
      const sections = await pdf.getOutline().catch(() => null);
      if (!signal.aborted) setOutline(sections ?? []);
    }

    void load().catch(() => {
      if (signal.aborted) return;
      fallbackUrl = URL.createObjectURL(base64ToBlob(base64, "application/pdf"));
      setFallback(fallbackUrl + "#view=FitH");
    });
    return () => {
      resize?.disconnect();
      reader.current?.viewer.setDocument(null);
      reader.current = null;
      lifecycle.abort();
      void task?.destroy().catch(() => {});
      if (fallbackUrl) URL.revokeObjectURL(fallbackUrl);
    };
  }, [base64]);

  function searchPdf(query: string, again = false, backwards = false) {
    reader.current?.events.dispatch("find", {
      type: again ? "again" : "",
      query, findPrevious: backwards, highlightAll: true,
      caseSensitive: false, entireWord: false, matchDiacritics: false,
    });
  }

  function jumpToPage() {
    const number = Number(pageInput);
    const viewer = reader.current?.viewer;
    if (viewer && Number.isInteger(number) && number >= 1 && number <= pages) viewer.currentPageNumber = number;
    setPageInput(String(viewer?.currentPageNumber ?? page));
  }

  if (fallback) return <iframe className="library-preview-frame" title={title} src={fallback} />;
  return <div className="library-pdf">
    <div className="library-pdf-toolbar" role="group" aria-label="PDF 阅读工具">
      {!!outline.length && <button type="button" className="library-button" aria-label="文档目录" aria-expanded={outlineOpen} onClick={() => setOutlineOpen(!outlineOpen)}><ListBullets size={15} />目录</button>}
      <div className="library-pdf-actions">
        <button type="button" className="library-button" aria-label="上一页" disabled={!pages || page === 1} onClick={() => reader.current?.viewer.previousPage()}><CaretLeft size={14} /></button>
        <input className="library-pdf-page" aria-label="PDF 页码" inputMode="numeric" disabled={!pages} value={pageInput} onChange={(event) => setPageInput(event.target.value)} onBlur={jumpToPage} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
        <span className="library-muted">/ {pages || "—"}</span>
        <button type="button" className="library-button" aria-label="下一页" disabled={!pages || page >= pages} onClick={() => reader.current?.viewer.nextPage()}><CaretRight size={14} /></button>
      </div>
      <div className="library-pdf-actions">
        <button type="button" className="library-button" aria-label="缩小" disabled={!pages} onClick={() => reader.current?.viewer.decreaseScale()}><Minus size={15} /></button>
        <button type="button" className="library-button library-pdf-scale" aria-label="适合宽度" disabled={!pages} onClick={() => { if (reader.current) reader.current.viewer.currentScaleValue = "page-width"; }}>{scale}</button>
        <button type="button" className="library-button" aria-label="放大" disabled={!pages} onClick={() => reader.current?.viewer.increaseScale()}><Plus size={15} /></button>
        <button type="button" className="library-button" aria-label="顺时针旋转" disabled={!pages} onClick={() => {
          const viewer = reader.current?.viewer;
          if (viewer) viewer.pagesRotation = (viewer.pagesRotation + 90) % 360;
        }}><ArrowClockwise size={15} /></button>
      </div>
      <div className="library-pdf-actions library-pdf-find">
        <input aria-label="搜索 PDF" placeholder="搜索 PDF" type="search" disabled={!pages} value={search} onChange={(event) => {
          const query = event.target.value;
          setSearch(query);
          setMatches(undefined);
          searchPdf(query);
        }} onKeyDown={(event) => { if (event.key === "Enter") searchPdf(search, true, event.shiftKey); }} />
        {search && matches && <span className="library-muted" aria-live="polite">{matches.current}/{matches.total}</span>}
        <button type="button" className="library-button" aria-label="上一个匹配" disabled={!search} onClick={() => searchPdf(search, true, true)}><CaretUp size={14} /></button>
        <button type="button" className="library-button" aria-label="下一个匹配" disabled={!search} onClick={() => searchPdf(search, true)}><CaretDown size={14} /></button>
      </div>
    </div>
    <div className={outlineOpen ? "library-pdf-workspace has-outline" : "library-pdf-workspace"}>
      {outlineOpen && <nav className="library-pdf-outline" aria-label="文档目录"><Outline sections={outline} jump={(dest) => { void reader.current?.links.goToDestination(dest); }} /></nav>}
      <div className="library-pdf-area">
        <div className="library-pdf-scroll" ref={container} role="region" aria-label={title + " PDF 正文"} tabIndex={0}><div className="pdfViewer" /></div>
      </div>
    </div>
  </div>;
}
