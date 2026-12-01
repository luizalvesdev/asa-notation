import type { CourseResult } from "./alura.js";
import { ApiError, createApi, errorMessage, folderOptions, type Api, type DateEvent } from "./api.js";
import { ext, loadConfig } from "./browser.js";
import type { Extracted } from "./extract.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const KIND_LABEL: Record<Extracted["kind"], string> = { article: "Artigo", transcript: "Transcrição do vídeo", selection: "Trecho selecionado", course: "Cursos da trilha", lessons: "Aulas do curso" };
const LAST_FOLDER = "lastFolder";

function show(id: string) {
  for (const el of document.querySelectorAll<HTMLElement>("[data-view]")) el.hidden = el.dataset.view !== id;
}

function status(text: string, kind: "error" | "ok" | "" = "") {
  const el = $("status");
  el.textContent = text;
  el.className = kind;
}

async function readTab(): Promise<Extracted> {
  const [tab] = await ext().tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined || !/^https?:/.test(tab.url ?? "")) throw new Error("page");
  await ext().scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
  const [res] = await ext().scripting.executeScript({ target: { tabId: tab.id }, func: () => (window as unknown as { __asaExtract: () => unknown }).__asaExtract() });
  return res!.result as Extracted;
}

async function fillFolders(api: Api, kind: Extracted["kind"]) {
  const select = $<HTMLSelectElement>("folder");
  // Índice de curso tem pasta própria (o servidor cria Minha Carreira > Alura); a última pasta escolhida vale só para o resto.
  if (kind === "course" || kind === "lessons") select.options[0]!.text = "💼 Minha Carreira › Alura";
  const { [LAST_FOLDER]: last } = await ext().storage.local.get([LAST_FOLDER]);
  for (const opt of folderOptions(await api.tree())) select.add(new Option(opt.label, opt.id));
  if (kind !== "course" && kind !== "lessons" && typeof last === "string" && [...select.options].some((o) => o.value === last)) select.value = last;
}

function eventLabel(e: DateEvent): string {
  const [y, m, d] = e.date.split("-");
  const day = new Date(Number(y), Number(m) - 1, Number(d)).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
  return `${day}${e.time ? ` ${e.time}` : ""}`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const BULK_ERRORS: Record<string, string> = {
  login: "A sessão da Alura caiu. Entre de novo na Alura e tente outra vez (os cursos já salvos são pulados).",
  network: "Sem conexão com a Alura (várias falhas seguidas).",
};

/** Por que um curso ficou sem as aulas, em uma frase curta. */
function whySkipped(reason: string): string {
  if (reason === "coming_soon") return "ainda não liberado (em breve)";
  if (reason === "no_lessons") return "a página não tem lista de aulas";
  if (reason === "network") return "falha de rede ao baixar a página";
  if (reason === "other_site") return "o endereço não é da Alura";
  if (reason.startsWith("http_")) return `a Alura respondeu erro ${reason.slice(5)}`;
  return "motivo desconhecido";
}

/** Salva a carreira e, dentro dela, uma página por curso com as aulas. Pode ser repetido: o que já existe é pulado. */
async function saveAllCourses(api: Api, page: Extracted) {
  const button = $<HTMLButtonElement>("bulk");
  button.disabled = true;
  $<HTMLButtonElement>("save").disabled = true;
  try {
    const [tab] = await ext().tabs.query({ active: true, currentWindow: true });
    const tabId = tab!.id!;
    const courses = (await ext().scripting.executeScript({ target: { tabId }, func: () => (window as unknown as { __asaCourses: () => unknown }).__asaCourses() }))[0]!.result as { title: string; href: string }[];
    if (courses.length === 0) return status("Não achei cursos nesta página.", "error");

    status("Salvando a página da carreira…");
    const folder = $<HTMLSelectElement>("folder").value || null;
    const index = await api.clip({ url: page.url, title: $<HTMLInputElement>("title").value.trim() || page.title, markdown: page.markdown, kind: "course", parentId: folder });

    let created = 0;
    let skipped = 0;
    let lessons = 0;
    let quizzes = 0;
    let checkedNow = 0;
    // Cursos cuja página não traz a lista de aulas (ou deu erro só nela): ficam de fora, e o resto segue.
    const without: string[] = [];
    let networkFails = 0;
    for (const [i, course] of courses.entries()) {
      status(`Curso ${i + 1} de ${courses.length}: ${course.title}`);
      const [res] = await ext().scripting.executeScript({ target: { tabId }, func: (url: string) => (window as unknown as { __asaFetchCourse: (u: string) => unknown }).__asaFetchCourse(url), args: [course.href] });
      const got = res!.result as CourseResult;
      if (!got.ok) {
        // Sessão caída: não adianta seguir. Falha de rede só para depois de 3 seguidas. O resto vale só para este curso.
        networkFails = got.reason === "network" ? networkFails + 1 : 0;
        if (got.reason === "login" || networkFails >= 3) {
          status(`${BULK_ERRORS[got.reason === "login" ? "login" : "network"]} (parou em “${course.title}”; ${created} criados, ${skipped} já existiam.)`, "error");
          return;
        }
        without.push(`• ${course.title}: ${whySkipped(got.reason)}`);
        await sleep(350);
        continue;
      }
      networkFails = 0;
      let saved: { id: string; existed: boolean };
      try {
        saved = await api.clip({ url: course.href, title: got.title || course.title, markdown: got.markdown, kind: "lessons", parentId: index.id });
        // Texto das aulas para o quiz; num curso que já existia, liga os checkboxes que ainda não tinham aula.
        // e marca as aulas que a Alura dá como feitas e ainda estavam abertas no Asa.
        if (got.contents.length > 0 || got.progress.some((p) => p.done)) {
          const sent = await api.lessons(saved.id, got.contents, got.progress);
          quizzes += sent.saved;
          checkedNow += sent.checked;
        }
      } catch (err) {
        // Problema com o token ou com o Asa fora do ar vale para todos: para. Erro só deste curso: pula.
        if (!(err instanceof ApiError) || err.status === 401 || err.status === 403 || err.code === "offline") throw err;
        without.push(`• ${course.title}: o Asa recusou a página (${err.code})`);
        await sleep(350);
        continue;
      }
      if (saved.existed) skipped++;
      else {
        created++;
        lessons += got.lessons;
      }
      await sleep(350);
    }
    const missing = without.length > 0 ? `\n\nFicaram sem as aulas (continuam na página da carreira):\n${without.join("\n")}` : "";
    status(`Pronto: ${created} ${created === 1 ? "curso criado" : "cursos criados"} (${lessons} aulas)${skipped > 0 ? `, ${skipped} já existiam` : ""}; ${quizzes} ${quizzes === 1 ? "aula ganhou" : "aulas ganharam"} texto para o quiz${checkedNow > 0 ? `; ${checkedNow} ${checkedNow === 1 ? "aula marcada" : "aulas marcadas"} como feita${checkedNow === 1 ? "" : "s"} na Alura` : ""}.${missing}`, without.length > 0 ? "" : "ok");
    const open = $<HTMLAnchorElement>("open");
    open.href = api.pageLink(index.id);
    open.hidden = false;
    open.onclick = (e) => {
      e.preventDefault();
      void ext().tabs.create({ url: open.href }).then(() => window.close());
    };
  } catch (err) {
    status(errorMessage(err), "error");
  } finally {
    button.disabled = false;
    $<HTMLButtonElement>("save").disabled = false;
  }
}

/** Baixa o curso da aba atual pela API da Alura (o content script já está injetado). */
async function fetchCourseInTab(url: string): Promise<CourseResult> {
  const [tab] = await ext().tabs.query({ active: true, currentWindow: true });
  const [res] = await ext().scripting.executeScript({ target: { tabId: tab!.id! }, func: (u: string) => (window as unknown as { __asaFetchCourse: (u: string) => unknown }).__asaFetchCourse(u), args: [url] });
  return res!.result as CourseResult;
}

async function importDates(api: Api, page: Extracted) {
  const button = $<HTMLButtonElement>("dates");
  button.disabled = true;
  status("Procurando datas…");
  try {
    const { events } = await api.dates({ url: page.url, title: page.title, text: page.text });
    status("");
    show("dates");
    const list = $("events");
    list.replaceChildren();
    if (events.length === 0) {
      list.textContent = page.kind === "selection" ? "Nenhuma data no trecho selecionado." : "Nenhuma data daqui para frente nesta página. Dica: selecione só a parte da agenda e tente de novo.";
      $<HTMLButtonElement>("create").hidden = true;
      return;
    }
    for (const [i, e] of events.entries()) {
      const row = document.createElement("label");
      row.className = "event";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !e.exists;
      box.disabled = e.exists;
      box.dataset.index = String(i);
      const text = document.createElement("span");
      const when = document.createElement("small");
      when.textContent = eventLabel(e) + (e.exists ? " · já é tarefa" : "");
      text.append(document.createTextNode(e.title), document.createElement("br"), when);
      row.append(box, text);
      list.append(row);
    }
    const create = $<HTMLButtonElement>("create");
    const refresh = () => {
      const n = list.querySelectorAll("input:checked:not(:disabled)").length;
      create.textContent = n === 1 ? "Criar 1 tarefa" : `Criar ${n} tarefas`;
      create.disabled = n === 0;
    };
    list.onchange = refresh;
    refresh();
    create.hidden = false;
    create.onclick = async () => {
      create.disabled = true;
      const chosen = [...list.querySelectorAll<HTMLInputElement>("input:checked:not(:disabled)")].map((b) => events[Number(b.dataset.index)]!);
      let done = 0;
      try {
        for (const e of chosen) {
          await api.createTask({ title: e.title, date: e.date, time: e.time });
          done++;
        }
        status(done === 1 ? "1 tarefa criada no Asa." : `${done} tarefas criadas no Asa.`, "ok");
        create.hidden = true;
        for (const b of list.querySelectorAll<HTMLInputElement>("input")) b.disabled = true;
      } catch (err) {
        status(`${done > 0 ? `${done} criadas; ` : ""}${errorMessage(err)}`, "error");
        create.disabled = false;
      }
    };
  } catch (err) {
    status(errorMessage(err), "error");
  } finally {
    button.disabled = false;
  }
}

async function main() {
  $("options").onclick = () => void ext().runtime.openOptionsPage();
  const config = await loadConfig();
  if (!config) {
    show("setup");
    $("setup-open").onclick = () => void ext().runtime.openOptionsPage().then(() => window.close());
    return;
  }
  const api = createApi(config);
  show("loading");

  let page: Extracted;
  try {
    page = await readTab();
  } catch {
    show("blocked");
    return;
  }

  show("clip");
  $("kind").textContent = KIND_LABEL[page.kind];
  $<HTMLInputElement>("title").value = page.title;
  $("size").textContent = `${page.markdown.split(/\s+/).filter(Boolean).length.toLocaleString("pt-BR")} palavras`;
  fillFolders(api, page.kind).catch((err) => status(errorMessage(err), "error"));

  $("dates").onclick = () => void importDates(api, page);
  $("bulk-box").hidden = page.kind !== "course";
  $("bulk").onclick = () => void saveAllCourses(api, page);
  $("back").onclick = () => {
    status("");
    show("clip");
  };

  $<HTMLFormElement>("clip-form").onsubmit = async (ev) => {
    ev.preventDefault();
    const save = $<HTMLButtonElement>("save");
    save.disabled = true;
    status("Salvando…");
    const folder = $<HTMLSelectElement>("folder").value || null;
    try {
      // Página de curso: pela API da Alura vêm as aulas feitas uma a uma e o texto de cada uma, para o quiz.
      const course = page.kind === "lessons" ? await fetchCourseInTab(page.url) : null;
      const markdown = course?.ok ? course.markdown : page.markdown;
      const saved = await api.clip({ url: page.url, title: $<HTMLInputElement>("title").value.trim() || page.title, markdown, kind: page.kind, parentId: folder });
      const sent = course?.ok && (course.contents.length > 0 || course.progress.some((p) => p.done)) ? await api.lessons(saved.id, course.contents, course.progress) : { saved: 0, checked: 0 };
      if (page.kind !== "course" && page.kind !== "lessons") await ext().storage.local.set({ [LAST_FOLDER]: folder ?? "" });
      const extra = [sent.saved > 0 ? `${sent.saved} ${sent.saved === 1 ? "aula ganhou" : "aulas ganharam"} texto para o quiz` : "", sent.checked > 0 ? `${sent.checked} marcada${sent.checked === 1 ? "" : "s"} como feita${sent.checked === 1 ? "" : "s"} na Alura` : ""].filter(Boolean).join("; ");
      status(extra ? `Salvo no Asa; ${extra}.` : "Salvo no Asa.", "ok");
      const open = $<HTMLAnchorElement>("open");
      open.href = api.pageLink(saved.id);
      open.hidden = false;
      open.onclick = (e) => {
        e.preventDefault();
        void ext().tabs.create({ url: open.href }).then(() => window.close());
      };
    } catch (err) {
      status(errorMessage(err), "error");
      save.disabled = false;
    }
  };
}

void main();
