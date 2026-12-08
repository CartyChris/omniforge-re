// wat → wasm with the wabt npm package (Apache-2.0), keeping a "name" section. Usage: node build-wasm.cjs in.wat out.wasm
const fs = require("node:fs");
const path = require("node:path");
const wabtPath = require.resolve("wabt", { paths: [path.join(__dirname, "../../..")] });
require(wabtPath)().then((wabt) => {
  const [, , input, output] = process.argv;
  const mod = wabt.parseWat(path.basename(input), fs.readFileSync(input, "utf8"));
  mod.resolveNames(); mod.validate();
  fs.writeFileSync(output, Buffer.from(mod.toBinary({ write_debug_names: true }).buffer));
  mod.destroy();
});
