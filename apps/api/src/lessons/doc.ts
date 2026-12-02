/**
 * Liga as aulas aos checkboxes da página do curso: o item de tarefa ganha o atributo `lesson` com o `ref` da aula.
 * A ligação é pelo título, na ordem da página, para valer também em páginas salvas antes (sem o atributo).
 */

type Json = Record<string, unknown>;

const isNode = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export const normalizeTitle = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

/** Texto do primeiro parágrafo do item (o título da aula). */
function itemTitle(item: Json): string {
  const first = Array.isArray(item.content) ? item.content[0] : null;
  if (!isNode(first) || !Array.isArray(first.content)) return "";
  return first.content.map((n) => (isNode(n) && typeof n.text === "string" ? n.text : "")).join("");
}

/** Itens de tarefa do documento, em ordem. */
function taskItems(doc: unknown): Json[] {
  const out: Json[] = [];
  const walk = (node: unknown) => {
    if (!isNode(node)) return;
    if (node.type === "taskItem") out.push(node);
    if (Array.isArray(node.content)) node.content.forEach(walk);
  };
  walk(doc);
  return out;
}

/**
 * Acha, para cada título pedido, o item correspondente: procura a partir do anterior (títulos repetidos, como
 * "Para saber mais", caem no item certo); se não achar adiante, procura do começo. -1 quando não há.
 */
function matchInOrder(titles: string[], wanted: string[], usable: (i: number, k: number) => boolean): number[] {
  const used = new Set<number>();
  let cursor = 0;
  return wanted.map((raw, k) => {
    const want = normalizeTitle(raw);
    const ok = (i: number) => titles[i] === want && !used.has(i) && usable(i, k);
    let at = -1;
    for (let i = cursor; i < titles.length && at < 0; i++) if (ok(i)) at = i;
    for (let i = 0; i < cursor && at < 0; i++) if (ok(i)) at = i;
    if (at >= 0) {
      used.add(at);
      cursor = at + 1;
    }
    return at;
  });
}

const attrsOf = (item: Json) => (isNode(item.attrs) ? item.attrs : {}) as Json;

/**
 * Devolve uma cópia do documento com `lesson` nos itens das aulas dadas, e quantos itens mudaram.
 * Item que já tem outra aula não é trocado.
 */
export function tagLessons(doc: unknown, lessons: { ref: string; title: string }[]): { doc: unknown; changed: number } {
  const copy = structuredClone(doc);
  const items = taskItems(copy);
  const titles = items.map((i) => normalizeTitle(itemTitle(i)));
  const found = matchInOrder(
    titles,
    lessons.map((l) => l.title),
    (i, k) => {
      const current = attrsOf(items[i]!).lesson;
      return typeof current !== "string" || current === "" || current === lessons[k]!.ref;
    },
  );
  let changed = 0;
  found.forEach((at, k) => {
    if (at < 0) return;
    const item = items[at]!;
    const attrs = attrsOf(item);
    if (attrs.lesson === lessons[k]!.ref) return;
    item.attrs = { ...attrs, lesson: lessons[k]!.ref };
    changed++;
  });
  return { doc: copy, changed };
}

/**
 * Marca os itens das aulas que a plataforma dá como feitas. Recebe todas as aulas do curso, em ordem,
 * para casar títulos repetidos no lugar certo. Só marca: nunca desmarca nada.
 */
export function markDone(doc: unknown, progress: { title: string; done: boolean }[]): { doc: unknown; changed: number } {
  const copy = structuredClone(doc);
  const items = taskItems(copy);
  const titles = items.map((i) => normalizeTitle(itemTitle(i)));
  const found = matchInOrder(
    titles,
    progress.map((p) => p.title),
    () => true,
  );
  let changed = 0;
  found.forEach((at, k) => {
    if (at < 0 || !progress[k]!.done) return;
    const item = items[at]!;
    const attrs = attrsOf(item);
    if (attrs.checked === true) return;
    item.attrs = { ...attrs, checked: true };
    changed++;
  });
  return { doc: copy, changed };
}

/** As aulas ligadas a um checkbox, na ordem da página. */
export function lessonItems(doc: unknown): { ref: string; checked: boolean; note: string }[] {
  return taskItems(doc).flatMap((item) => {
    const { lesson, checked, note } = attrsOf(item);
    return typeof lesson === "string" && lesson !== "" ? [{ ref: lesson, checked: checked === true, note: typeof note === "string" ? note.trim() : "" }] : [];
  });
}

/** Anotação do usuário no item da aula, se houver. */
export function lessonNote(doc: unknown, ref: string): string {
  const item = taskItems(doc).find((i) => isNode(i.attrs) && i.attrs.lesson === ref);
  const note = item && isNode(item.attrs) ? item.attrs.note : "";
  return typeof note === "string" ? note : "";
}
