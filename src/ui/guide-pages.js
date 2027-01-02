// The user guide as one page per top-level heading. The document stays whole in the HTML, so
// links into it, printing and a browser without scripts all still get everything.

// A FAQ entry is a paragraph opening with a bold "Q:"; folded, the questions can be scanned.
function foldGuideQuestions(content) {
  for (const p of [...content.querySelectorAll("p")]) {
    const question = p.firstElementChild;
    if (question?.tagName !== "STRONG") continue;
    if (!question.textContent.trim().startsWith("Q:")) continue;
    const details = document.createElement("details");
    details.className = "guide-faq";
    const summary = document.createElement("summary");
    // The space keeps the answer from running into the question when copied.
    summary.append(question, " ");
    if (p.firstElementChild?.tagName === "BR") p.firstElementChild.remove();
    p.replaceWith(details);
    details.append(summary, p);
  }
}

function setupGuidePages() {
  const content = /** @type {HTMLElement | null} */ (
    document.querySelector(".content")
  );
  if (!content) return;
  const links = /** @type {HTMLAnchorElement[]} */ ([
    ...document.querySelectorAll('.side a[href^="#"]'),
  ]);
  const listed = new Set(
    links.map((a) => String(a.getAttribute("href")).slice(1)),
  );

  // One page to a top-level heading, its subsections with it.
  const pages = [];
  let marker = null;
  for (const node of [...content.children]) {
    // An empty anchor ahead of a heading belongs to the page the heading opens.
    if (node.id && !node.childElementCount && !node.textContent?.trim()) {
      marker = node;
      continue;
    }
    if (!pages.length || node.classList.contains("section-heading")) {
      const page = document.createElement("section");
      page.className = "guide-page";
      content.insertBefore(page, marker || node);
      pages.push(page);
    }
    const page = pages[pages.length - 1];
    if (marker) page.append(marker);
    page.append(node);
    marker = null;
  }
  if (!pages.length) return;

  foldGuideQuestions(content);

  // What the contents tree lists within a page, in reading order.
  const marksOf = (page) =>
    [...page.querySelectorAll("[id]")].filter((e) => listed.has(e.id));
  const idOf = (page) => marksOf(page)[0]?.id;
  const linkTo = (id) => links.find((a) => a.getAttribute("href") === `#${id}`);
  // Named as the contents tree names it, which leaves a heading's badges out.
  const titleOf = (page) => linkTo(idOf(page))?.textContent?.trim() || "";

  pages.forEach((page, i) => {
    // The chapter's own subsections, as the contents tree names them.
    const topics = [
      ...(linkTo(idOf(page))?.parentElement?.querySelectorAll(":scope ul a") ||
        []),
    ].filter((a) =>
      page.contains(
        document.getElementById(String(a.getAttribute("href")).slice(1)),
      ),
    );
    if (topics.length) {
      const toc = document.createElement("nav");
      toc.className = "guide-onthispage";
      toc.setAttribute("aria-label", "On this page");
      toc.append("On this page", ...topics.map((a) => a.cloneNode(true)));
      page.querySelector(".section-heading")?.after(toc);
    }
    const foot = document.createElement("nav");
    foot.className = "guide-turn";
    foot.setAttribute("aria-label", "Previous and next chapter");
    for (const [step, label, side] of [
      [-1, "Previous", "guide-prev"],
      [1, "Next", "guide-next"],
    ]) {
      const other = pages[i + Number(step)];
      if (!other) continue;
      const a = document.createElement("a");
      a.className = String(side);
      a.href = `#${idOf(other)}`;
      a.textContent = `${label}: ${titleOf(other)}`;
      foot.append(a);
    }
    page.append(foot);
  });

  const whole = document.createElement("button");
  whole.type = "button";
  whole.className = "guide-whole";
  whole.addEventListener("click", () => {
    const all = document.body.classList.toggle("guide-all");
    whole.textContent = all ? "Show one topic at a time" : "Show whole guide";
    whole.setAttribute("aria-pressed", String(all));
  });
  whole.textContent = "Show whole guide";
  whole.setAttribute("aria-pressed", "false");
  content.before(whole);

  let current = -1;
  const show = () => {
    const target = document.getElementById(location.hash.slice(1));
    let index = pages.findIndex((page) => target && page.contains(target));
    // An anchor outside every chapter, such as the skip link, keeps the page.
    if (index < 0 && target && current >= 0) return;
    current = index = Math.max(0, index);
    pages.forEach((page, i) =>
      page.classList.toggle("guide-current", i === index),
    );
    // The title block heads the guide, not every chapter.
    document.body.classList.toggle("guide-inner", index > 0);
    // The entry for where the link lands: the last one at or above it.
    const marks = marksOf(pages[index]);
    const above = marks.filter(
      (e) =>
        target &&
        (e === target ||
          e.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    const mark = above.pop() || marks[0];
    for (const a of links) {
      if (a.getAttribute("href") !== `#${mark?.id}`) {
        a.removeAttribute("aria-current");
        continue;
      }
      a.setAttribute("aria-current", "page");
      // A chapter's own group, or the group a subsection is listed in.
      const group =
        a.parentElement?.querySelector("details") ||
        a.closest("details.toc-group");
      if (group) /** @type {HTMLDetailsElement} */ (group).open = true;
    }
    const answer = target?.closest("details");
    if (answer) answer.open = true;
    const heads = pages[index].firstElementChild?.contains(target);
    const all = document.body.classList.contains("guide-all");
    if (target && (all || !heads)) target.scrollIntoView();
    else window.scrollTo(0, 0);
  };
  // A folded answer would be missing from the printed guide.
  let folded = /** @type {HTMLDetailsElement[]} */ ([]);
  window.addEventListener("beforeprint", () => {
    folded = [
      .../** @type {NodeListOf<HTMLDetailsElement>} */ (
        content.querySelectorAll("details.guide-faq:not([open])")
      ),
    ];
    for (const d of folded) d.open = true;
  });
  window.addEventListener("afterprint", () => {
    for (const d of folded) d.open = false;
  });
  window.addEventListener("hashchange", show);
  document.body.classList.add("guide-paged");
  show();
}

document.addEventListener("DOMContentLoaded", setupGuidePages);
