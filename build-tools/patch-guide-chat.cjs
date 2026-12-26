// @google/generative-ai 0.24.1 assigns role "function" to tool results in
// sendMessage. Use explicit user turns only in the SEO guide chat handler.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const root = fs.realpathSync(path.resolve(__dirname, ".."));
const file = fs.realpathSync(require.resolve("@seo/components/lib/guide-chat-route.ts"));
const pkg = require(path.resolve(path.dirname(file), "../../package.json"));
const sdk = require(path.join(root, "node_modules/@google/generative-ai/package.json"));
if (!file.startsWith(path.join(root, "node_modules") + path.sep) ||
    pkg.name !== "@m13v/seo-components" || pkg.version !== "0.41.6" ||
    sdk.version !== "0.24.1") {
  throw new Error("Review guide chat compatibility before updating SEO or Gemini dependencies");
}

const original = "93b616d242fc6e617dd8967e8f73f735eab77473a6915fb3f334bf0a8cb99f05";
const fixed = "910e04922ae6bfae1569e1902f8deaba3596ad5a9641637521ba164ac098d1dd";
const hash = (source) => createHash("sha256").update(source).digest("hex");
const source = fs.readFileSync(file, "utf8");
if (hash(source) === fixed) return;
if (hash(source) !== original) throw new Error("Unexpected SEO guide chat source");

const patched = source
  .replace("  type Part,", "  type Content,\n  type Part,")
  .replace("const chat = model.startChat({ history });", "const contents: Content[] = [...history];")
  .replace("result = await chat.sendMessage(currentRequest);", `contents.push({
          role: "user",
          parts: typeof currentRequest === "string" ? [{ text: currentRequest }] : currentRequest,
        });
        result = await model.generateContent({ contents });`)
  .replace("      currentRequest = functionResponses;", `      // Keep the entire model turn, including tool signatures and parallel calls.
      contents.push(response.candidates![0].content);
      currentRequest = functionResponses;`);

if (hash(patched) !== fixed) throw new Error("Guide chat compatibility patch failed");
// Replace the directory entry so Bun's shared hardlinks remain unchanged.
const temp = file + "." + randomUUID() + ".tmp";
try {
  fs.writeFileSync(temp, patched, { flag: "wx" });
  fs.renameSync(temp, file);
} finally {
  fs.rmSync(temp, { force: true });
}
