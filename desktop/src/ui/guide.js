import {renderGuide} from "/guide-renderer.js";

const guides = new Map([["studio-guide", "Studio guide"], ["cli-reference", "CLI reference"]]);
const guide = new URLSearchParams(location.search).get("guide");
const title = guides.get(guide);
const content = document.querySelector("main");
if (title) {
  document.title = title;
  try {
    const response = await fetch(`/markdown/${guide}.md`);
    if (!response.ok) throw new Error(response.statusText);
    content.innerHTML = renderGuide(await response.text(), [], null, {
      student: guide === "studio-guide",
      headingOffset: 0,
      links: false,
    });
  } catch { content.textContent = "Could not load the bundled guide."; }
}
