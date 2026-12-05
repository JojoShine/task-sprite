import { expect, it } from "vitest";
import { renderSafeMarkdown } from "./markdown";

function render(source: string) {
  const article = document.createElement("article");
  article.innerHTML = renderSafeMarkdown(source);
  return article;
}

it("keeps escaped pipes inside GFM cells, including after a paragraph", () => {
  const article = render("说明\n字段 | 内容\n:--- | ---:\nA\\|B | 值");
  expect([...article.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["字段", "内容"]);
  expect([...article.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["A|B", "值"]);
});

it("renders inline and display formulas without interpreting inline code", () => {
  const article = render("公式 $a_b$，代码 `$c_d$`。\n\n$$\n\\frac{1}{2}\n$$");
  expect(article.querySelectorAll(".katex")).toHaveLength(2);
  expect(article.querySelector(".katex-display")).not.toBeNull();
  expect(article.querySelector("code")?.textContent).toBe("$c_d$");
});

it("marks Mermaid diagrams for rendering and keeps other code fences literal", () => {
  const article = render("```mermaid\nflowchart LR\nA --> B\n```\n\n```text\n# literal\n```");
  expect(article.querySelector(".lib-md-mermaid > code")?.textContent?.trim()).toBe("flowchart LR\nA --> B");
  expect(article.querySelectorAll(".lib-md-mermaid")).toHaveLength(1);
  expect(article.querySelector("pre:last-child code")?.textContent?.trim()).toBe("# literal");
});
