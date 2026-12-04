const guides = new Map([["studio-guide", "Studio guide"], ["cli-reference", "CLI reference"]]);
const guide = new URLSearchParams(location.search).get("guide");
const title = guides.get(guide);
const content = document.querySelector("pre");
if (title) {
  document.title = document.querySelector("h1").textContent = title;
  try {
    const response = await fetch(`/markdown/${guide}.md`);
    if (!response.ok) throw new Error(response.statusText);
    content.textContent = await response.text();
  } catch { content.textContent = "Could not load the bundled guide."; }
}
