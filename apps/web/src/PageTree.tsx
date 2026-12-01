import { createContext, useContext } from "react";
import { Icon } from "./icons";
import { pageHash } from "./nav";
import { displayTitle, type TreeItem } from "./pages-tree";

/** Onde a página arrastada vai cair em relação à linha sob o mouse. */
export type DropZone = "before" | "inside" | "after";

/** Arrastar e soltar na árvore: quem está sendo arrastado, onde vai cair e o que fazer ao soltar. */
export interface TreeDnd {
  dragging: string | null;
  over: { id: string; zone: DropZone } | null;
  start: (id: string) => void;
  hover: (id: string, zone: DropZone | null) => void;
  drop: (target: TreeItem, zone: DropZone) => void;
  end: () => void;
}

export const TreeDndContext = createContext<TreeDnd | null>(null);

/** Faixa de cima e de baixo da linha (um quarto cada) põe antes/depois; o meio põe dentro. */
function zoneAt(e: React.DragEvent<HTMLElement>): DropZone {
  const box = e.currentTarget.getBoundingClientRect();
  const y = (e.clientY - box.top) / box.height;
  return y < 0.28 ? "before" : y > 0.72 ? "after" : "inside";
}

interface PageTreeProps {
  items: TreeItem[];
  currentId: string | null;
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onCreateChild: (parentId: string) => void;
  onNavigate?: () => void;
  depth?: number;
  /** A página arrastada está acima destas (não pode cair dentro de si mesma). */
  insideDragged?: boolean;
}

export function PageTree({ items, currentId, expanded, onToggle, onCreateChild, onNavigate, depth = 0, insideDragged = false }: PageTreeProps) {
  const dnd = useContext(TreeDndContext);
  return (
    <>
      {items.map((item) => {
        const open = expanded.has(item.id);
        const hasKids = item.children.length > 0;
        const selected = item.id === currentId;
        const blocked = insideDragged || dnd?.dragging === item.id;
        const zone = dnd?.over?.id === item.id ? dnd.over.zone : null;
        return (
          <div key={item.id} className={`col${dnd?.dragging === item.id ? " page-dragging" : ""}`}>
            <div
              className={`tr page-row${selected ? " s" : ""}${zone ? ` drop-${zone}` : ""}`}
              data-page-id={item.id}
              style={{ paddingLeft: 4 + depth * 14 }}
              draggable={!!dnd}
              onDragStart={(e) => {
                if (!dnd) return;
                e.stopPropagation();
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", item.title || item.id);
                dnd.start(item.id);
              }}
              onDragOver={(e) => {
                if (!dnd?.dragging || blocked) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const next = zoneAt(e);
                if (zone !== next) dnd.hover(item.id, next);
              }}
              onDragLeave={(e) => {
                if (dnd && zone && !e.currentTarget.contains(e.relatedTarget as Node | null)) dnd.hover(item.id, null);
              }}
              onDrop={(e) => {
                if (!dnd?.dragging || blocked) return;
                e.preventDefault();
                dnd.drop(item, zoneAt(e));
              }}
              onDragEnd={() => dnd?.end()}
            >
              <button
                className="plain chev-btn"
                type="button"
                aria-label={open ? "Recolher" : "Expandir"}
                aria-expanded={hasKids ? open : undefined}
                onClick={() => onToggle(item.id)}
                style={{ visibility: hasKids ? "visible" : "hidden" }}
              >
                <svg className={`chev${open ? " on" : ""}`} viewBox="0 0 24 24" aria-hidden="true" style={{ fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }}>
                  <path d="M9 6l6 6-6 6" />
                </svg>
              </button>
              <a className="page-link" href={pageHash(item.id)} aria-current={selected ? "page" : undefined} onClick={onNavigate} draggable={false}>
                {item.icon ? <span className="page-emoji" aria-hidden="true">{item.icon}</span> : <Icon name={item.kind === "database" ? "table" : item.kind === "canvas" ? "canvas" : "doc"} />}
                <span className="lab">{displayTitle(item.title)}</span>
              </a>
              <button className="btn btn-fan btn-ico btn-sm add" type="button" aria-label={`Nova subpágina em ${displayTitle(item.title)}`} onClick={() => onCreateChild(item.id)}>
                <Icon name="plus" />
              </button>
            </div>
            {hasKids && (
              <div className={`kids${open ? " on" : ""}`}>
                <div>
                  <PageTree
                    items={item.children}
                    currentId={currentId}
                    expanded={expanded}
                    onToggle={onToggle}
                    onCreateChild={onCreateChild}
                    onNavigate={onNavigate}
                    depth={depth + 1}
                    insideDragged={blocked}
                  />
                </div>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
