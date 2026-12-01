import { useCallback, useEffect, useState } from "react";
import { pagesApi, type MoveTarget } from "./api";
import { subtreeIds } from "./pages-tree";
import { toTreeNode, type Page, type TreeNode } from "./pages-types";

export interface CreateExtra {
  body?: unknown;
  icon?: string;
  kind?: "page" | "database" | "canvas";
}

export type TreeStatus = "carregando" | "pronto" | "erro";

export interface PagesApi {
  nodes: TreeNode[];
  status: TreeStatus;
  reload: () => void;
  /** Garante a página raiz de Minha Carreira (na árvore e no servidor) e devolve o id. */
  ensureCareer: () => Promise<string>;
  /** Cria uma seção nova na barra lateral e devolve o id da página-contêiner. */
  createSection: (title: string) => Promise<string>;
  /** Cria uma página (no fim das irmãs) e a coloca na árvore. */
  create: (parentId: string | null, title?: string, extra?: CreateExtra) => Promise<Page>;
  /** Reflete na árvore uma página salva em outro lugar (título, ícone, favorito). */
  applySaved: (page: Page) => void;
  /** Move a subárvore para a lixeira e a tira da árvore. Devolve quantas páginas foram. */
  remove: (id: string) => Promise<number>;
  /** Muda a página de lugar (outra mãe ou outra posição entre as irmãs) e reordena a árvore. */
  move: (id: string, target: MoveTarget) => Promise<void>;
  /** Desfaz a exclusão e recarrega a árvore. */
  restore: (id: string) => Promise<void>;
}

/** Põe a página no lugar pedido só na lista local: nova mãe e logo antes/depois da âncora (sem âncora, no fim). */
export function placeLocally(nodes: TreeNode[], id: string, target: MoveTarget): TreeNode[] {
  const node = nodes.find((n) => n.id === id);
  if (!node) return nodes;
  const rest = nodes.filter((n) => n.id !== id);
  const moved = { ...node, parentId: target.parentId };
  const anchor = target.before ?? target.after;
  const at = anchor ? rest.findIndex((n) => n.id === anchor) : -1;
  if (at < 0) return [...rest, moved];
  const index = target.before ? at : at + 1;
  return [...rest.slice(0, index), moved, ...rest.slice(index)];
}

export function usePages(): PagesApi {
  const [nodes, setNodes] = useState<TreeNode[]>([]);
  const [status, setStatus] = useState<TreeStatus>("carregando");
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let live = true;
    pagesApi
      .tree()
      .then((list) => {
        if (!live) return;
        setNodes(list);
        setStatus("pronto");
      })
      .catch(() => {
        if (live) setStatus("erro");
      });
    return () => {
      live = false;
    };
  }, [version]);

  // Páginas criadas fora desta aba (extensão do navegador, MCP, outro aparelho) aparecem ao voltar para o app,
  // sem piscar a árvore. No máximo uma vez a cada 5 s.
  useEffect(() => {
    let last = Date.now();
    const refresh = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 5_000) return;
      last = Date.now();
      pagesApi
        .tree()
        .then((list) => {
          setNodes(list);
          setStatus("pronto");
        })
        .catch(() => {});
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const reload = useCallback(() => {
    setStatus("carregando");
    setVersion((v) => v + 1);
  }, []);

  const create = useCallback(async (parentId: string | null, title?: string, extra: CreateExtra = {}) => {
    const page = await pagesApi.create({ parentId, ...(title ? { title } : {}), ...extra });
    setNodes((current) => [...current, toTreeNode(page)]);
    return page;
  }, []);

  const ensureCareer = useCallback(async () => {
    const page = await pagesApi.ensureCareer();
    setNodes((current) => (current.some((n) => n.id === page.id) ? current : [...current, toTreeNode(page)]));
    return page.id;
  }, []);

  const createSection = useCallback(async (title: string) => {
    const page = await pagesApi.createSection(title);
    setNodes((current) => [...current, toTreeNode(page)]);
    return page.id;
  }, []);

  const applySaved = useCallback((page: Page) => {
    setNodes((current) => current.map((n) => (n.id === page.id ? toTreeNode(page) : n)));
  }, []);

  const remove = useCallback(
    async (id: string) => {
      const { deleted } = await pagesApi.remove(id);
      setNodes((current) => {
        const gone = subtreeIds(current, id);
        return current.filter((n) => !gone.has(n.id));
      });
      return deleted;
    },
    [],
  );

  const move = useCallback(async (id: string, target: MoveTarget) => {
    // Na hora: a página já aparece no lugar novo (a árvore segue a ordem da lista). Depois vale a posição do servidor.
    let before: TreeNode[] = [];
    setNodes((current) => {
      before = current;
      return placeLocally(current, id, target);
    });
    try {
      const page = await pagesApi.move(id, target);
      const moved = toTreeNode(page);
      setNodes((current) => current.map((n) => (n.id === id ? moved : n)).sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0)));
    } catch (err) {
      setNodes(before);
      throw err;
    }
  }, []);

  const restore = useCallback(async (id: string) => {
    await pagesApi.restore(id);
    setStatus("carregando");
    setVersion((v) => v + 1);
  }, []);

  return { nodes, status, reload, ensureCareer, createSection, create, applySaved, remove, move, restore };
}
