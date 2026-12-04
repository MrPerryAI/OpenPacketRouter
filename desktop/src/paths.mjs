import path from "node:path";

const formats = /\.(json|ya?ml)$/i;
const projectExtension = /\.opr$/i;
const actionsSuffix = /\.actions\.json$/i;

export function specFormat(file) {
  if (typeof file !== "string" || actionsSuffix.test(file)) return null;
  const match = file.match(formats);
  return match ? (match[1].toLowerCase() === "json" ? "json" : "yaml") : null;
}

/** A file the app can open: a `.opr` project (also the older `.opr-project.json`) or a plain spec JSON/YAML. */
export const openableFile = file => typeof file === "string" && (projectExtension.test(file) || specFormat(file) !== null);

/** The file a project is saved to: one `.opr` file holding the spec, the actions and the layout (the same JSON as before).
 *  A name with no extension gets `.opr`; an older `.opr-project.json` or other `.json` name is kept as typed. */
export function projectName(file) {
  if (projectExtension.test(file) || (/\.json$/i.test(file) && !actionsSuffix.test(file))) return file;
  if (actionsSuffix.test(file) || path.extname(file)) throw new Error("Choose a .opr project filename, for example lesson.opr.");
  return file + ".opr";
}

/** The `<name>.actions.json` that may sit beside a plain spec file (older projects and the browser's Save spec / Save actions pair). */
export function actionsPath(file) {
  if (!specFormat(file)) throw new Error("Choose a JSON or YAML spec file.");
  return file.replace(/(?:\.spec)?\.(?:json|ya?ml)$/i, "") + ".actions.json";
}

export function fileArgument(args, cwd) {
  const file = args.find(arg => typeof arg === "string" && !arg.startsWith("-") && openableFile(arg));
  return file ? path.resolve(cwd, file) : null;
}

export function assetPath(root, pathname) {
  let parts;
  try { parts = decodeURIComponent(pathname).split("/"); } catch { return null; }
  if (parts.shift() !== "" || parts.some(part => part === "." || part === ".." || /[\\:\x00-\x1f\x7f]/.test(part))) return null;
  if (parts.at(-1) === "") parts[parts.length - 1] = "index.html";
  const file = path.resolve(root, ...parts);
  return inside(root, file) ? file : null;
}

export function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== "" && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

export function recentFiles(list, file) {
  const seen = new Set();
  return [file, ...(Array.isArray(list) ? list : [])].filter(item => {
    if (!item || typeof item !== "string" || !path.isAbsolute(item) || !openableFile(item) || item.includes("\0")) return false;
    const key = process.platform === "win32" ? item.toLowerCase() : item;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 10);
}

export function windowOptions(state, displays) {
  const defaults = {width: 1320, height: 880};
  const bounds = state?.bounds;
  if (!bounds || !["x", "y", "width", "height"].every(key => Number.isSafeInteger(bounds[key]))) return defaults;
  const {x, y, width, height} = bounds;
  if (width < 640 || height < 480 || width > 16384 || height > 16384) return defaults;
  const visible = displays.some(({workArea: area}) => {
    const overlap = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
    return overlap >= 160 && y >= area.y && y + 80 <= area.y + area.height;
  });
  return visible ? {x, y, width, height} : defaults;
}
