/**
 * Draws a PDF page by page on a canvas with PDF.js, inside the sandboxed renderer (ADR-22). Only
 * the drawing and the text of a page are used: scripts, forms, links and attachments of the file
 * are never run or offered, and nothing is loaded from anywhere but the application itself.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { FormAlert } from '../../components/ui/input';

/** A page asking for more pixels than this is drawn at a lower resolution. */
const MAX_PIXELS = 16_000_000;
/** Pages are drawn at this width (CSS pixels) at zoom 1. */
const PAGE_WIDTH = 900;

/** Fonts, character maps and decoders of the viewer: see `pdfViewerData` in the Vite config. */
const dataUrl = (folder: string) => new URL(`pdfjs/${folder}/`, document.baseURI).href;

async function openPdf(bytes: Uint8Array) {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs.getDocument({
    // A copy: PDF.js transfers the bytes to its worker.
    data: bytes.slice(),
    cMapUrl: dataUrl('cmaps'),
    standardFontDataUrl: dataUrl('standard_fonts'),
    wasmUrl: dataUrl('wasm'),
    // The Content-Security-Policy does not allow WebAssembly: the JavaScript decoders are used.
    useWasm: false,
    useSystemFonts: false,
    disableWorkerRendering: true,
    enableXfa: false,
    maxImageSize: 100_000_000,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
}

type State =
  | { kind: 'loading' }
  | { kind: 'error'; password: boolean }
  | { kind: 'ready'; pdf: PDFDocumentProxy };

export function PdfPages({ bytes, zoom }: { bytes: Uint8Array; zoom: number }) {
  const { t } = useTranslation();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [page, setPage] = useState(1);

  useEffect(() => {
    let cancelled = false;
    let close: (() => Promise<void>) | null = null;
    openPdf(bytes)
      .then(async (task) => {
        close = () => task.destroy();
        if (cancelled) return close();
        const pdf = await task.promise;
        if (!cancelled) setState({ kind: 'ready', pdf });
      })
      .catch((error: unknown) => {
        const password = error instanceof Error && error.name === 'PasswordException';
        if (!cancelled) setState({ kind: 'error', password });
      });
    return () => {
      cancelled = true;
      void close?.();
    };
  }, [bytes]);

  if (state.kind === 'loading') {
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        {t('status.loading')}
      </p>
    );
  }
  if (state.kind === 'error') {
    return (
      <FormAlert>
        {t(state.password ? 'documents.viewer.password' : 'documents.viewer.unreadable')}
      </FormAlert>
    );
  }
  const total = state.pdf.numPages;
  return (
    <>
      {total > 1 && (
        <div className="flex items-center justify-center gap-3">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft className="rtl:rotate-180" aria-hidden="true" />
            {t('documents.viewer.previous')}
          </Button>
          <p role="status" className="text-sm">
            {t('documents.viewer.page', { page, total })}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={page >= total}
            onClick={() => setPage(page + 1)}
          >
            {t('documents.viewer.next')}
            <ChevronRight className="rtl:rotate-180" aria-hidden="true" />
          </Button>
        </div>
      )}
      <PdfPage key={page} pdf={state.pdf} page={page} total={total} zoom={zoom} />
    </>
  );
}

function PdfPage({
  pdf,
  page,
  total,
  zoom,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  total: number;
  zoom: number;
}) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [text, setText] = useState('');
  const [drawn, setDrawn] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let cancelDrawing: (() => void) | null = null;
    const draw = async () => {
      const proxy = await pdf.getPage(page);
      const natural = proxy.getViewport({ scale: 1 });
      const wanted = (PAGE_WIDTH * zoom * window.devicePixelRatio) / natural.width;
      const most = Math.sqrt(MAX_PIXELS / (natural.width * natural.height));
      const viewport = proxy.getViewport({ scale: Math.min(wanted, most) });
      if (cancelled || !canvas.current) return;
      canvas.current.width = Math.max(1, Math.floor(viewport.width));
      canvas.current.height = Math.max(1, Math.floor(viewport.height));
      const task = proxy.render({ canvas: canvas.current, viewport });
      cancelDrawing = () => task.cancel();
      await task.promise;
      const { items } = await proxy.getTextContent();
      if (cancelled) return;
      setText(items.map((item) => ('str' in item ? item.str : '')).join(' '));
      setDrawn(true);
    };
    draw().catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
      cancelDrawing?.();
    };
  }, [pdf, page, zoom]);

  if (failed) return <FormAlert>{t('documents.viewer.unreadable')}</FormAlert>;
  return (
    <div className="max-h-[75vh] overflow-auto rounded-lg border bg-muted/50">
      <canvas
        ref={canvas}
        data-testid="pdf-page"
        data-drawn={drawn}
        role="img"
        aria-label={t('documents.viewer.page', { page, total })}
        className="mx-auto max-w-none bg-white"
        style={{ width: `${zoom * 100}%` }}
      />
      {/* What the page says, for screen readers. */}
      <p className="sr-only" dir="auto">
        {text}
      </p>
    </div>
  );
}
