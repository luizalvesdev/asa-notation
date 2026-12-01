import { fetchCourse } from "./alura.js";
import { extract, findCourseLinks, parseCoursePage } from "./extract.js";

// Injetado na aba pelo popup. Fica guardado no mundo isolado da extensão; o popup chama em seguida.
const w = window as unknown as {
  __asaExtract: () => unknown;
  __asaCourses: () => unknown;
  __asaFetchCourse: (url: string) => Promise<unknown>;
};
w.__asaExtract = () => extract(window);
w.__asaCourses = () => findCourseLinks(document, location.href);

/** Página da Alura com a sessão do usuário (só no mesmo site). Sessão caída manda para o login ou para outra página. */
async function get(path: string) {
  const res = await fetch(new URL(path, location.href).href, { credentials: "include", headers: { accept: "application/json" } });
  const landed = new URL(res.url);
  const redirectedAway = res.redirected && (landed.origin !== location.origin || /\/login\b/.test(landed.pathname));
  return { status: res.status, redirectedAway, json: () => res.json() as Promise<unknown> };
}

/**
 * Baixa um curso e devolve as aulas. Primeiro pela API da Alura (aula a aula, com o texto para o quiz);
 * se ela não responder como esperado, lê a página do curso como antes (só os títulos).
 */
w.__asaFetchCourse = async (url: string) => {
  try {
    const target = new URL(url, location.href);
    if (target.origin !== location.origin) return { ok: false, reason: "other_site" };
    const viaApi = await fetchCourse(target.href, get);
    if (viaApi.ok || viaApi.reason === "login" || viaApi.reason === "coming_soon") return viaApi;
    const res = await fetch(target.href, { credentials: "include" });
    if (res.redirected && new URL(res.url).origin !== location.origin) return { ok: false, reason: "login" };
    if (!res.ok) return { ok: false, reason: `http_${res.status}` };
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    const parsed = parseCoursePage(doc);
    return parsed.ok ? { ...parsed, contents: [], progress: [] } : parsed;
  } catch {
    return { ok: false, reason: "network" };
  }
};
