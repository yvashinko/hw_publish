import { readFileSync, writeFileSync } from "node:fs";
const read = (path) => readFileSync(new URL(path, import.meta.url));
let source = read("template/homework.html").toString();
for (const [name, font, license] of [
  ["SansM", "manrope", "manrope"],
  ["Serif4", "source-serif", "sourceserif4"],
]) {
  const face =
    "/* " +
    read("fonts/" + license + "-OFL.txt") +
    " */\n@font-face{font-family:" +
    name +
    ";font-weight:400 700;src:url(data:font/woff2;base64," +
    read("fonts/" + font + "-latin.woff2").toString("base64") +
    ")}";
  source = source.replace("/* " + name + " */", () => face);
}
writeFileSync(
  new URL("src/template.generated.js", import.meta.url),
  "export default " + JSON.stringify(source) + ";\n",
);
