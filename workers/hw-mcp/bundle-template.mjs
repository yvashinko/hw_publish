import { readFileSync, writeFileSync } from "node:fs";
const read = (path) => readFileSync(new URL(path, import.meta.url));
const source = read("template/homework.html").toString();
writeFileSync(
  new URL("src/template.generated.js", import.meta.url),
  "export default " + JSON.stringify(source) + ";\n",
);
