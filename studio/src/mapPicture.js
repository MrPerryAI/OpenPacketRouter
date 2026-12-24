// Fit the entire drawing, including notes outside the current pan and zoom.
// Copy computed paint so the downloaded SVG also works without Studio's CSS.
function picture() {
  const network = document.querySelector("#map .network");
  const {x,y,width,height} = network.getBBox();
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", [x-20,y-20,width+40,height+40].join(" "));
  svg.setAttribute("width", width+40);
  svg.setAttribute("height", height+40);
  svg.style.background = "white";
  const drawing = network.cloneNode(true);
  const originals = network.querySelectorAll("*");
  drawing.querySelectorAll("*").forEach((el,i) => {
    const source = originals[i], style = getComputedStyle(source);
    for (const key of ["fill","stroke","stroke-width","stroke-dasharray","stroke-linecap","stroke-linejoin",
      "opacity","fill-opacity","stroke-opacity","font-family","font-size","font-weight","text-anchor","paint-order","display","visibility"]) {
      el.style.setProperty(key,style.getPropertyValue(key));
    }
    el.removeAttribute("tabindex");
    // The colours are on the element now; a program without the page's style sheet cannot read var(...).
    for (const {name,value} of [...el.attributes]) if (name!=="style" && value.includes("var(")) el.removeAttribute(name);
  });
  drawing.querySelectorAll(".halo,.resize,.resize-hit").forEach(el => el.remove());
  svg.append(drawing);
  return svg;
}

export function saveMap() {
  const data = new XMLSerializer().serializeToString(picture());
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], {type:"image/svg+xml"}));
  a.download = "network.svg";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function printMap() {
  const svg = picture();
  svg.id = "printedMap";
  document.body.append(svg);
  try { window.print(); } finally { svg.remove(); }
}
