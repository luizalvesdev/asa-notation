import type { MoveTarget } from "./api";
import { shiftFor, targetIndex } from "./block-sort";

/**
 * Arrastar páginas na árvore da barra lateral, como a lista reordenável do editor: a página segue o mouse e as
 * irmãs abrem espaço com animação. Arrastar para a direita (sobre a irmã de cima do lugar) põe a página dentro dela.
 * Fora da lista de irmãs, a linha sob o mouse mostra onde cai: antes, depois ou dentro (faixas da linha).
 */

const MOVE = "transform var(--medio) var(--padrao)";
/** Quanto o mouse anda antes de virar arrasto (abaixo disso é clique). */
const THRESHOLD = 5;
/** Quanto para a direita põe a página dentro da irmã de cima. */
const NEST_DX = 28;

type Zone = "before" | "inside" | "after";

const rowOf = (col: Element) => col.querySelector<HTMLElement>(":scope > .page-row");
const idOf = (col: Element) => rowOf(col)?.dataset.pageId ?? "";

function zoneAt(row: HTMLElement, y: number): Zone {
  const box = row.getBoundingClientRect();
  const f = (y - box.top) / box.height;
  return f < 0.28 ? "before" : f > 0.72 ? "after" : "inside";
}

/**
 * Começa a acompanhar um possível arrasto a partir de um pointerdown na linha. Só vira arrasto depois de
 * alguns pixels; ao soltar, chama `onMove` com o novo lugar (ou nada, se ficou onde estava).
 */
export function watchTreeDrag(row: HTMLElement, down: PointerEvent, onMove: (id: string, target: MoveTarget) => void): void {
  const col = row.closest<HTMLElement>(".col");
  const listEl = col?.parentElement;
  if (!col || !listEl) return;
  const id = row.dataset.pageId ?? "";
  const parentId = row.dataset.parentId || null;
  const startX = down.clientX;
  const startY = down.clientY;

  let started = false;
  let list: HTMLElement[] = [];
  let from = 0;
  let centers: number[] = [];
  let bounds = { top: 0, bottom: 0 };
  let gap = 0;
  // Resultado em andamento.
  let to = 0;
  let nestInto: string | null = null;
  let outside: { row: HTMLElement; zone: Zone } | null = null;
  let marked: HTMLElement | null = null;

  const mark = (el: HTMLElement | null, cls: string | null) => {
    if (marked && (marked !== el || !cls || !marked.classList.contains(cls))) marked.classList.remove("drop-before", "drop-after", "drop-inside");
    marked = el;
    if (el && cls) el.classList.add(cls);
  };

  const begin = () => {
    started = true;
    list = [...listEl.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.classList.contains("col"));
    from = list.indexOf(col);
    to = from;
    const rects = list.map((c) => c.getBoundingClientRect());
    centers = rects.map((r) => r.top + r.height / 2);
    bounds = { top: rects[0]!.top - 6, bottom: rects[rects.length - 1]!.bottom + 6 };
    gap = rects[from]!.height;
    document.body.classList.add("tree-sorting");
    col.classList.add("page-lifted");
    for (const c of list) if (c !== col) c.style.transition = MOVE;
  };

  const shift = (target: number) => {
    list.forEach((c, k) => {
      if (c !== col) c.style.transform = `translateY(${shiftFor(k, from, target, gap)}px)`;
    });
  };

  const onPointerMove = (e: PointerEvent) => {
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!started) {
      if (Math.hypot(dx, dy) < THRESHOLD) return;
      begin();
    }
    e.preventDefault();
    col.style.transform = `translateY(${dy}px)`;

    if (e.clientY >= bounds.top && e.clientY <= bounds.bottom) {
      // Dentro da lista de irmãs: reordena com animação; arrastando para a direita, entra na irmã de cima.
      outside = null;
      to = targetIndex(centers, from, centers[from]! + dy);
      shift(to);
      const above = to > from ? list[to] : list[to - 1];
      nestInto = dx > NEST_DX && above && above !== col ? idOf(above) : null;
      mark(nestInto && above ? rowOf(above) : null, nestInto ? "drop-inside" : null);
      return;
    }

    // Fora da lista: as irmãs voltam ao lugar e a linha sob o mouse mostra onde a página cai.
    to = from;
    nestInto = null;
    shift(from);
    const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(".page-row") ?? null;
    if (!hit || col.contains(hit)) {
      outside = null;
      mark(null, null);
      return;
    }
    const zone = zoneAt(hit, e.clientY);
    outside = { row: hit, zone };
    mark(hit, `drop-${zone}`);
  };

  const finish = (apply: boolean) => {
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    if (!started) return;
    // O clique que vem junto com o soltar não pode abrir a página.
    const swallow = (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    document.body.classList.remove("tree-sorting");
    col.classList.remove("page-lifted");
    mark(null, null);
    for (const c of list) {
      c.style.transition = "none";
      c.style.transform = "";
    }
    requestAnimationFrame(() => list.forEach((c) => (c.style.transition = "")));
    if (!apply) return;

    if (outside) {
      const target = outside.row.dataset.pageId ?? "";
      if (!target || target === id) return;
      if (outside.zone === "inside") onMove(id, { parentId: target });
      else onMove(id, { parentId: outside.row.dataset.parentId || null, [outside.zone]: target });
      return;
    }
    if (nestInto) return onMove(id, { parentId: nestInto });
    if (to === from) return;
    const anchor = idOf(list[to]!);
    onMove(id, { parentId, ...(to > from ? { after: anchor } : { before: anchor }) });
  };

  const onPointerUp = () => finish(true);
  const onCancel = () => finish(false);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && started) {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  };

  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
}
