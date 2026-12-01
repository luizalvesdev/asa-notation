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
 * Devolve uma cópia do documento com `lesson` nos itens das aulas dadas, e quantos itens mudaram.
 * Procura cada aula a partir da anterior (títulos repetidos, como "Para saber mais", caem no item certo);
 * se não achar adiante, procura do começo. Item que já tem outra aula não é trocado.
 */
export function tagLessons(doc: unknown, lessons: { ref: string; title: string }[]): { doc: unknown; changed: number } {
  const copy = structuredClone(doc);
  const items = taskItems(copy);
  const titles = items.map((i) => normalizeTitle(itemTitle(i)));
  const used = new Set<number>();
  let cursor = 0;
  let changed = 0;
  const free = (i: number, ref: string) => {
    const attrs = isNode(items[i]!.attrs) ? items[i]!.attrs : {};
    const current = (attrs as Json).lesson;
    return !used.has(i) && (typeof current !== "string" || current === "" || current === ref);
  };
  for (const lesson of lessons) {
    const want = normalizeTitle(lesson.title);
    let at = -1;
    for (let i = cursor; i < items.length && at < 0; i++) if (titles[i] === want && free(i, lesson.ref)) at = i;
    for (let i = 0; i < cursor && at < 0; i++) if (titles[i] === want && free(i, lesson.ref)) at = i;
    if (at < 0) continue;
    used.add(at);
    cursor = at + 1;
    const item = items[at]!;
    const attrs = (isNode(item.attrs) ? item.attrs : {}) as Json;
    if (attrs.lesson === lesson.ref) continue;
    item.attrs = { ...attrs, lesson: lesson.ref };
    changed++;
  }
  return { doc: copy, changed };
}

/** Anotação do usuário no item da aula, se houver. */
export function lessonNote(doc: unknown, ref: string): string {
  const item = taskItems(doc).find((i) => isNode(i.attrs) && i.attrs.lesson === ref);
  const note = item && isNode(item.attrs) ? item.attrs.note : "";
  return typeof note === "string" ? note : "";
}
