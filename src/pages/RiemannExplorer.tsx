import { Link } from 'react-router-dom';
import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { ThemeToggle } from '../components/ThemeToggle';
import { useTheme } from '../context/ThemeContext';
import { buildDiagramTheme } from '../components/diagramTheme';
import { highlightLeanCode } from '../components/LeanHighlighter';

// The Riemann Hypothesis explorer: the precomputed proof graph of the Lean 4
// formalization, loaded as static DOTS (never re-derived in the browser) into
// a view-only graph-editor with the module explorer as a file browser and a
// read-only Lean source pane fetched lazily from the pinned GitHub commit.

type EditorModule = typeof import('@adjointlabs/graph-editor');
type EditorViewType = import('@adjointlabs/graph-editor').EditorView;
type GraphType = InstanceType<EditorModule['Graph']>;
type Id = import('@adjointlabs/graph-editor').SelectedElement['id'];

/** The proof sources: the public repo and the exact commit the DOTS was
 * derived from — box `line` attributes index THESE files. */
const RH_REPO = 'leanprover-community/riemann-hypothesis';
const RH_COMMIT = '44ae7b953aef6070f0a4207a2b0cec67a85e80b3';
const SRC_BASE = `https://raw.githubusercontent.com/${RH_REPO}/${RH_COMMIT}/src/`;
/** The statement-level shell: every module, theorem, lemma and definition
 * with its full wiring, but proof interiors stripped — identical to the full
 * document while boxes stay collapsed, at a fraction of the build time. */
const SHELL_URL = '/riemann/riemann-top.dots.gz';
/** The complete document, proof interiors included (~93 MB of DOTS). */
const FULL_URL = '/riemann/riemann-hypothesis.dots.gz';

/** Download a precompiled proof graph, reporting progress; tolerates the
 * server transparently decompressing (gzip magic sniff). */
async function fetchDots(url: string, onProgress: (msg: string) => void): Promise<string> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`could not fetch the proof graph (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0;
  const counted = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctrl) {
        got += chunk.byteLength;
        const mb = (got / 1e6).toFixed(1);
        // When the server transparently inflates the gzip, counted bytes are
        // decompressed and overshoot the compressed content-length: drop the
        // then-meaningless denominator.
        const outOf = total > 0 && got <= total ? ` / ${(total / 1e6).toFixed(1)}` : '';
        onProgress(`downloading the proof graph… ${mb}${outOf} MB`);
        ctrl.enqueue(chunk);
      },
    }),
  );
  const buf = new Uint8Array(await new Response(counted).arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    // The gzip trailer's ISIZE field holds the uncompressed length (mod 2³²):
    // stream the inflation and report against it. Progress is re-emitted only
    // on whole-percent moves to keep renders sparse.
    const expected =
      buf.byteLength >= 8
        ? new DataView(buf.buffer, buf.byteOffset + buf.byteLength - 4, 4).getUint32(0, true)
        : 0;
    onProgress('decompressing…');
    const plain = new Blob([buf as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    const reader = plain.getReader();
    const chunks: Uint8Array[] = [];
    let out = 0;
    let lastPct = -1;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      out += value.byteLength;
      const pct = expected > 0 && out <= expected ? Math.round((out / expected) * 100) : -1;
      if (pct !== lastPct) {
        lastPct = pct;
        const outOf = pct >= 0 ? ` / ${(expected / 1e6).toFixed(0)}` : '';
        onProgress(`decompressing… ${(out / 1e6).toFixed(0)}${outOf} MB`);
      }
    }
    const all = new Uint8Array(out);
    let off = 0;
    for (const c of chunks) {
      all.set(c, off);
      off += c.byteLength;
    }
    // Decoding 93 MB blocks for a moment too — show it, past a real paint.
    onProgress('decoding…');
    await afterPaint();
    return new TextDecoder().decode(all);
  }
  return new TextDecoder().decode(buf);
}

/** Resolve after the next paint: setTimeout(0) lets React commit, and the
 * second rAF fires only once the frame carrying that commit has painted. Use
 * before a long synchronous block so the last status update actually shows. */
async function afterPaint(): Promise<void> {
  await new Promise((r) => setTimeout(r));
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/** A draggable pane-width handle: drag resizes, double-click collapses (and
 * restores the previous width on the next double-click). */
function usePaneWidth(initial: number, min: number, max: number) {
  const [width, setWidth] = useState(initial);
  const saved = useRef(initial);
  const widthRef = useRef(initial);
  widthRef.current = width;
  const [dragging, setDragging] = useState(false);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      const startX = e.clientX;
      const startW = widthRef.current;
      setDragging(true);
      const move = (ev: PointerEvent) => {
        const w = Math.max(0, Math.min(max, startW + ev.clientX - startX));
        setWidth(w < min / 2 ? 0 : Math.max(min, w)); // snap shut near zero
      };
      const up = () => {
        setDragging(false);
        if (widthRef.current > 0) saved.current = widthRef.current;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [min, max],
  );

  const toggle = useCallback(() => {
    setWidth((cur) => {
      if (cur > 0) {
        saved.current = cur;
        return 0;
      }
      return Math.max(min, saved.current);
    });
  }, [min]);

  return { width, dragging, onPointerDown, toggle };
}

function Splitter({ pane, side }: { pane: ReturnType<typeof usePaneWidth>; side: string }) {
  return (
    <div
      onPointerDown={pane.onPointerDown}
      onDoubleClick={pane.toggle}
      title={`Drag to resize — double-click to ${pane.width > 0 ? 'collapse' : 'reopen'} the ${side}`}
      className="flex-shrink-0 cursor-col-resize group relative select-none touch-none"
      style={{ width: '9px', marginLeft: '-4px', marginRight: '-4px', zIndex: 10 }}
    >
      <div
        className={`absolute top-0 bottom-0 w-px bg-[--color-border] group-hover:bg-[--color-text-muted] ${
          pane.dragging ? 'bg-[--color-accent]' : ''
        }`}
        style={{ left: '4px' }}
      />
    </div>
  );
}

/** The "how to read this" panel, auto-shown on the first visit. */
/** The "how to read this" panel, auto-shown on the first visit. While the
 * graph is still loading it mirrors the live status at its foot, so progress
 * (and the build's brief page freeze) is visible right here, not only in the
 * status bar behind it. */
function HelpOverlay({
  onClose,
  status,
  ready,
}: {
  onClose: () => void;
  status: string;
  ready: boolean;
}) {
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center p-6" role="dialog" aria-label="About this explorer">
      <button type="button" aria-label="Close help" onClick={onClose} className="absolute inset-0 bg-black/40 cursor-default" />
      <div className="relative max-w-2xl max-h-full overflow-auto rounded-lg border border-[--color-border] bg-[--color-surface] shadow-xl p-6 text-sm text-[--color-text-secondary] leading-relaxed playground-scrollbar">
        <div className="flex items-start justify-between gap-4">
          <h2 className="text-lg font-semibold text-[--color-text-primary]">The Riemann Hypothesis, as a proof graph</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 -m-1 rounded text-[--color-text-secondary] hover:text-[--color-accent] transition-colors"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <p className="mt-3">
          This is the complete{' '}
          <a
            href={`https://github.com/${RH_REPO}`}
            target="_blank"
            rel="noreferrer"
            className="text-[--color-accent] hover:underline"
          >
            Lean 4 formalization of the Riemann Hypothesis
          </a>{' '}
          rendered by <Link to="/sidecar" className="text-[--color-accent] hover:underline">Sidecar</Link> as one
          diagram: around fourteen thousand theorems, lemmas and definitions across 800+ files, derived ahead of
          time from the sources at commit <code className="text-xs">{RH_COMMIT.slice(0, 7)}</code>.
        </p>

        <h3 className="mt-4 font-semibold text-[--color-text-primary]">What you are looking at</h3>
        <ul className="mt-2 list-disc pl-5 space-y-1">
          <li>
            <strong>Boxes</strong> are fact-binding statements: theorems, lemmas, definitions, and inside them the
            steps of their proofs. A collapsed box titles with its Lean name and shows the statement as a subtitle.
          </li>
          <li>
            <strong>Wires</strong> carry facts: a wire from a lemma&apos;s conclusion into a theorem&apos;s port means
            the proof uses that lemma there. Hypotheses enter through <em>Assume</em> and <em>Ctx</em> ports.
          </li>
          <li>
            The nesting follows the project&apos;s module structure, so the top level reads as a map of the whole
            development: zoom in and the same picture keeps resolving. The explorer opens with the lighter{' '}
            <strong>statement-level graph</strong> — every theorem and its wiring; the{' '}
            <strong>Full proofs</strong> button in the header also loads each proof&apos;s interior steps
            (93 MB of graph — a heavier build).
          </li>
          <li>
            The <strong>Statements</strong> box reflects how the project is written: it holds the official forms
            of the claims (the <code className="text-xs">Prop</code> definitions the final theorems assert) so
            you can read exactly what is proven. Nothing inside it feeds the proof; it is there for display.
          </li>
        </ul>

        <h3 className="mt-4 font-semibold text-[--color-text-primary]">Getting around</h3>
        <ul className="mt-2 list-disc pl-5 space-y-1">
          <li><strong>Zoom</strong> with the mouse wheel or a pinch; <strong>pan</strong> by dragging empty space.</li>
          <li><strong>Expand / collapse</strong> a box with the ⊞ / ⊟ glyph or by double-clicking it.</li>
          <li>
            <strong>Select</strong> a box and its <strong>Lean source</strong> opens in the middle pane at the right
            line; &ldquo;Go to source&rdquo; on the right-click menu (or Ctrl/Cmd+double-click) does the same.
          </li>
          <li>
            The <strong>file browser</strong> on the left mirrors the module tree: click an entry to jump to that
            part of the graph; your canvas selection highlights back into the tree.
          </li>
          <li><strong>Hover</strong> a box for its untruncated statement and doc comment.</li>
          <li>The buttons at the bottom center <strong>fit</strong> the view and <strong>re-run the layout</strong>.</li>
          <li>Drag the pane dividers to resize; double-click one to tuck a pane away.</li>
        </ul>

        <p className="mt-4">
          The diagram is <strong>view-only</strong>: you can move, expand and explore freely, but nothing you do
          changes the proof. On the <Link to="/sidecar/playground" className="text-[--color-accent] hover:underline">playground</Link>{' '}
          the same machinery runs two-way on your own Lean.
        </p>

        <p className="mt-3 text-xs text-[--color-text-muted]">
          Proof sources © the riemann-hypothesis contributors (see the{' '}
          <a
            href={`https://github.com/${RH_REPO}/blob/${RH_COMMIT}/ATTRIBUTION.md`}
            target="_blank"
            rel="noreferrer"
            className="hover:underline"
          >
            repository
          </a>{' '}
          for license and attribution). The graph was derived using Adjoint Labs'{' '}
          <code className="text-[11px]">sidecar</code> and is served precomputed. Nothing is re-elaborated in
          your browser.
        </p>

        {!ready && (
          <div className="mt-4 pt-3 border-t border-[--color-border] flex items-center gap-3 text-xs text-[--color-text-muted]">
            <div
              aria-hidden
              className="w-3.5 h-3.5 flex-shrink-0 rounded-full border-2 border-[--color-border] animate-spin"
              style={{ borderTopColor: 'var(--color-accent)' }}
            />
            <span className="flex-shrink-0">{status}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export function RiemannExplorer() {
  const { theme } = useTheme();
  const explorerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const srcScrollRef = useRef<HTMLDivElement>(null);

  const viewRef = useRef<EditorViewType | null>(null);
  const edModRef = useRef<EditorModule | null>(null);
  const versionRef = useRef(0);
  const docTextRef = useRef<string | null>(null);
  const loadingFullRef = useRef(false);
  const filesRef = useRef(new Map<string, string | null>()); // null = known miss

  const [status, setStatus] = useState('loading the editor…');
  const [ready, setReady] = useState(false);
  /** Which document the canvas holds: the statement-level shell or the full
   * proofs. The shell is the default — it builds 3-5× faster and renders
   * identically while declarations stay collapsed. */
  const [depth, setDepth] = useState<'shell' | 'full'>('shell');
  const [srcFile, setSrcFile] = useState<{ path: string; text: string } | null>(null);
  const [srcLine, setSrcLine] = useState<number | null>(null);
  const [helpOpen, setHelpOpen] = useState(() => localStorage.getItem('riemann-help-seen') !== '1');

  const explorerPane = usePaneWidth(240, 150, 480);
  const sourcePane = usePaneWidth(440, 240, 900);

  const closeHelp = useCallback(() => {
    localStorage.setItem('riemann-help-seen', '1');
    setHelpOpen(false);
  }, []);

  /** A box's name chain from the root plus its `line` attribute. The chain IS
   * the Lean module path: the owning file is the longest prefix naming one. */
  const locate = useCallback((nodeId: Id): { segs: string[]; line: number | null } | null => {
    const edMod = edModRef.current;
    const root = viewRef.current?.editor.view;
    if (!edMod || !root) return null;
    const node = root.lookup(nodeId);
    if (!(node instanceof edMod.Graph)) return null;
    const segs: string[] = [];
    const findPath = (g: GraphType): boolean => {
      for (const s of g.body) {
        if (!(s instanceof edMod.Graph)) continue;
        segs.push(s.name?.value ?? '');
        if (s.id === nodeId || findPath(s)) return true;
        segs.pop();
      }
      return false;
    };
    if (!findPath(root)) return null;
    const line = Number(edMod.effectiveAttributes(node).get('line'));
    return { segs, line: Number.isFinite(line) ? line : null };
  }, []);

  const fetchFile = useCallback(async (key: string): Promise<string | null> => {
    const cached = filesRef.current.get(key);
    if (cached !== undefined) return cached;
    let text: string | null = null;
    try {
      const res = await fetch(SRC_BASE + key + '.lean');
      if (res.ok) text = await res.text();
    } catch {
      // network miss — treated like a 404
    }
    filesRef.current.set(key, text);
    return text;
  }, []);

  const showSource = useCallback(
    async (segs: string[], line: number | null) => {
      // Longest name-chain prefix that is a file.
      for (let len = segs.length; len >= 1; len--) {
        const candidate = segs.slice(0, len).join('/');
        const text = await fetchFile(candidate);
        if (text !== null) {
          setSrcFile((cur) => (cur?.path === candidate ? cur : { path: candidate, text }));
          setSrcLine(line);
          return;
        }
      }
    },
    [fetchFile],
  );

  const followSelection = useCallback(() => {
    const first = viewRef.current?.editor.selection.values().next().value;
    if (first === undefined) return;
    const loc = locate(first);
    if (loc) void showSource(loc.segs, loc.line);
  }, [locate, showSource]);

  // Build the view ONCE. A theme change must NOT rebuild: re-parsing 93 MB
  // holds two full graph models at once — enough to crash the tab. The
  // renderer's theme is swapped live in the effect below instead.
  useEffect(() => {
    const canvasEl = canvasRef.current;
    const explorerEl = explorerRef.current;
    if (!canvasEl || !explorerEl) return;

    let disposed = false;
    setReady(false);
    (async () => {
      try {
        const [edMod, leanDomMod, elkMod] = await Promise.all([
          import('@adjointlabs/graph-editor') as Promise<EditorModule>,
          import('@adjointlabs/sidecar-lean/domain'),
          import('elkjs/lib/elk.bundled.js'),
        ]);
        if (disposed) return;
        edModRef.current = edMod;
        // The DOTS carries `domain = lean`: registering applies the
        // proof-graph presentation and rules on load.
        edMod.registerDomain(leanDomMod.leanDomain);

        versionRef.current = 0;
        const view = new edMod.EditorView(canvasEl, {
          layout: edMod.elkLayoutEngine(edMod.unthrottledElk(new elkMod.default())),
          theme: buildDiagramTheme(),
          domain: leanDomMod.leanDomain,
          // Published view: view-only, with no unlock affordance.
          locked: true,
          lockToggle: false,
          explorer: { container: explorerEl, inline: true },
          notify: (m) => setStatus(m),
          onRevealSource: (nodeId) => {
            const loc = locate(nodeId);
            if (loc) void showSource(loc.segs, loc.line);
          },
          host: {
            // In-memory host: echo view-state edits (positions, expansion)
            // straight back. Content edits never arrive — the view is locked.
            onTextEdits: ({ edits, baseVersion }) => {
              if (baseVersion !== versionRef.current) return;
              versionRef.current++;
              viewRef.current?.editor.applyExternalEdits(edits, versionRef.current);
            },
            onSelectionChange: () => followSelection(),
          },
        });
        viewRef.current = view;

        if (docTextRef.current === null) {
          docTextRef.current = await fetchDots(SHELL_URL, (m) => {
            if (!disposed) setStatus(m);
          });
        }
        if (disposed) return;
        const t0 = performance.now();
        // One synchronous parse: the tab freezes until it returns, so say so —
        // clicks made meanwhile (e.g. closing the guide) land right after.
        setStatus(`building the graph…`);
        // Yield across a real paint: a bare setTimeout(0) can fire BEFORE the
        // browser paints (Firefox did — the stale 'decompressing… 93 / 93 MB'
        // stayed on screen through the whole freeze).
        await afterPaint();
        if (disposed) return;
        view.editor.loadText(docTextRef.current, versionRef.current);
        view.fit();
        setReady(true);
        setStatus(`ready — loaded in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      } catch (e) {
        if (!disposed) setStatus(`failed: ${(e as Error).message}`);
      }
    })();

    return () => {
      disposed = true;
      viewRef.current?.dispose();
      viewRef.current = null;
    };
  }, [locate, showSource, followSelection]);

  // Live theme switch: swap the renderer's theme and redraw — never rebuild.
  // Deferred a frame: the ThemeProvider toggles the `dark` class in its own
  // effect, which runs after this one, and buildDiagramTheme reads the CSS
  // variables that class selects.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const view = viewRef.current;
      if (!view) return;
      view.renderer.theme = buildDiagramTheme();
      view.renderer.scheduleDraw();
    });
    return () => cancelAnimationFrame(id);
  }, [theme]);

  /** Upgrade to the full document — every proof's interior. One heavy
   * synchronous rebuild; canvas view state (expansion, positions) resets. */
  const loadFull = useCallback(async () => {
    const view = viewRef.current;
    if (!view || loadingFullRef.current) return;
    loadingFullRef.current = true;
    setReady(false);
    try {
      const text = await fetchDots(FULL_URL, setStatus);
      const t0 = performance.now();
      setStatus('building the full graph — the page may freeze for a minute…');
      await afterPaint();
      // Free the shell FIRST: emptying the editor and dropping our cached
      // text releases the old model before the (much larger) full one is
      // built — holding both at once has OOM-crashed the tab.
      docTextRef.current = null;
      view.editor.loadText('domain = lean;\n', versionRef.current);
      await afterPaint(); // a beat for the GC between the two builds
      view.editor.loadText(text, versionRef.current);
      view.fit();
      docTextRef.current = text;
      setDepth('full');
      setStatus(`full proofs loaded in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    } catch (e) {
      setStatus(`failed: ${(e as Error).message}`);
    } finally {
      loadingFullRef.current = false;
      setReady(true);
    }
  }, []);

  // Scroll the source pane to the located line once the file is rendered.
  useEffect(() => {
    const scroller = srcScrollRef.current;
    if (!scroller || !srcFile) return;
    if (srcLine === null) {
      scroller.scrollTop = 0;
      return;
    }
    const y = 16 + (srcLine - 1) * 21;
    scroller.scrollTo({ top: Math.max(0, y - scroller.clientHeight / 2) });
  }, [srcFile, srcLine]);

  const highlighted = useMemo(
    () => (srcFile ? highlightLeanCode(srcFile.text) : ''),
    [srcFile],
  );
  const lineCount = useMemo(() => (srcFile ? srcFile.text.split('\n').length : 0), [srcFile]);

  return (
    <div className="h-screen overflow-hidden bg-[--color-background] flex flex-col">
      {/* Accent line */}
      <div className="h-[3px] bg-[--color-accent] flex-shrink-0" />

      {/* Header with breadcrumb */}
      <header className="flex-shrink-0 border-b border-[--color-border] bg-[--color-surface]">
        <div className="px-4 py-3 flex items-center justify-between">
          <nav className="flex items-center gap-2 text-lg">
            <Link
              to="/sidecar"
              className="text-[--color-text-secondary] hover:text-[--color-accent] transition-colors"
            >
              Sidecar
            </Link>
            <span className="text-[--color-text-muted]">/</span>
            <span className="font-medium text-[--color-text-primary]">Riemann Hypothesis</span>
            <span className="ml-2 px-2 py-0.5 rounded border border-[--color-border] text-xs uppercase tracking-wide text-[--color-text-muted]">
              view-only
            </span>
          </nav>
          <div className="flex items-center gap-2">
            {ready && depth === 'shell' && (
              <button
                type="button"
                onClick={() => void loadFull()}
                title="Also load every proof's interior steps (93 MB of DOTS — the heavy build pauses the page for a while)"
                className="px-3 py-1.5 rounded-lg border border-[--color-border] text-sm text-[--color-text-secondary] hover:text-[--color-accent] hover:border-[--color-accent] transition-colors"
              >
                Full proofs
              </button>
            )}
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              title="About this explorer — what the graph shows and how to navigate"
              aria-label="Help"
              className="p-2 rounded-lg text-[--color-text-secondary] hover:text-[--color-accent] hover:bg-[--color-background] transition-colors"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
            </button>
            <ThemeToggle />
          </div>
        </div>
      </header>

      {/* Main content: file browser | Lean source | proof graph */}
      <div className="flex-1 flex min-h-0 relative">
        {/* Module explorer (the editor mounts its tree here) */}
        <div
          ref={explorerRef}
          className="flex-shrink-0 min-w-0 overflow-hidden border-r border-[--color-border] bg-[--color-surface]"
          style={{ width: explorerPane.width, display: explorerPane.width === 0 ? 'none' : undefined }}
        />
        <Splitter pane={explorerPane} side="file browser" />

        {/* Lean source (read-only) */}
        <div
          className="flex-shrink-0 min-w-0 flex flex-col"
          style={{ width: sourcePane.width, display: sourcePane.width === 0 ? 'none' : undefined }}
        >
          <div className="px-4 py-2 border-b border-[--color-border] bg-[--color-surface] flex items-center h-10">
            <span
              className="text-sm font-medium text-[--color-text-secondary] truncate"
              style={{ fontFamily: srcFile ? '"Source Code Pro", monospace' : undefined }}
              title={srcFile ? `src/${srcFile.path}.lean` : undefined}
            >
              {srcFile ? `${srcFile.path}.lean` : 'Lean source'}
            </span>
          </div>
          <div ref={srcScrollRef} className="flex-1 overflow-auto playground-scrollbar playground-nowrap">
            {srcFile ? (
              <div className="relative flex min-h-full w-max min-w-full">
                {srcLine !== null && srcLine <= lineCount && (
                  <div
                    aria-hidden
                    className="absolute left-0 right-0 pointer-events-none border-l-2 border-[--color-accent]"
                    style={{
                      top: 16 + (srcLine - 1) * 21,
                      height: 21,
                      backgroundColor: 'color-mix(in srgb, var(--color-accent) 8%, transparent)',
                    }}
                  />
                )}
                <div
                  className="flex-shrink-0 py-4 px-3 text-right select-none border-r border-[--color-border] bg-[--color-surface] sticky left-0 z-10"
                  style={{ fontFamily: '"Source Code Pro", monospace', fontSize: 14, lineHeight: '21px' }}
                >
                  {Array.from({ length: lineCount }, (_, i) => (
                    <div key={i + 1} className="text-[--color-text-muted]">
                      {i + 1}
                    </div>
                  ))}
                </div>
                <pre
                  className="m-0 flex-1"
                  style={{
                    fontFamily: '"Source Code Pro", monospace',
                    fontSize: 14,
                    lineHeight: '21px',
                    padding: 16,
                    minHeight: '100%',
                  }}
                  dangerouslySetInnerHTML={{ __html: highlighted }}
                />
              </div>
            ) : (
              <div className="p-6 text-sm text-[--color-text-muted] italic">
                Select a box on the canvas (or a file on the left) to see its Lean source here.
              </div>
            )}
          </div>
        </div>
        <Splitter pane={sourcePane} side="source pane" />

        {/* Proof graph canvas */}
        <div className="flex-1 min-w-0 relative">
          <div ref={canvasRef} className="absolute inset-0" />
          {!ready && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-[--color-background]">
              <div className="flex flex-col items-center gap-4 px-6 text-center">
                <div
                  aria-hidden
                  className="w-9 h-9 rounded-full border-2 border-[--color-border] animate-spin"
                  style={{ borderTopColor: 'var(--color-accent)' }}
                />
                <span className="text-sm text-[--color-text-secondary]" role="status">
                  {status}
                </span>
                {/* spinner only — the status text carries the numbers */}
                <span className="text-xs text-[--color-text-muted] max-w-sm">
                  The statement-level graph loads first; proof interiors come on demand.
                </span>
              </div>
            </div>
          )}
        </div>

        {helpOpen && <HelpOverlay onClose={closeHelp} status={status} ready={ready} />}
      </div>

      {/* Status bar */}
      <div className="flex-shrink-0 px-4 py-1.5 border-t border-[--color-border] bg-[--color-surface] flex items-center justify-between text-xs text-[--color-text-muted]">
        <span>{status}</span>
        <a
          href={`https://github.com/${RH_REPO}/tree/${RH_COMMIT}`}
          target="_blank"
          rel="noreferrer"
          className="hover:text-[--color-accent] transition-colors"
          title="The formalization this graph was derived from"
        >
          {RH_REPO} @ {RH_COMMIT.slice(0, 7)}
        </a>
      </div>
    </div>
  );
}
