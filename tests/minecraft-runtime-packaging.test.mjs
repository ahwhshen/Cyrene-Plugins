import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const runtime = fileURLToPath(new URL("../plugins/minecraft-bot/runtime/bot-runtime/", import.meta.url));

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "minecraft-packaging-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("the package script prunes the runtime where npm installed dependencies", async (t) => {
  const root = await fixture(t);
  await cp(path.join(runtime, "scripts"), path.join(root, "scripts"), { recursive: true });
  const modules = path.join(root, "node_modules");
  const data = path.join(modules, "minecraft-data/minecraft-data/data");
  await mkdir(path.join(data, "pc/common"), { recursive: true });
  await mkdir(path.join(data, "bedrock/common"), { recursive: true });
  const protocol = path.join(modules, "minecraft-protocol/src");
  await mkdir(path.join(protocol, "client"), { recursive: true });
  await writeFile(path.join(protocol, "createClient.js"), [
    "        auth(client, options)",
    "          microsoftAuth.realmAuthenticate(client, options).then(() => microsoftAuth.authenticate(client, options)).catch((err) => client.emit('error', err)).then(onReady)",
    "          microsoftAuth.authenticate(client, options).catch((err) => client.emit('error', err))",
  ].join("\n"));
  await writeFile(path.join(protocol, "client/encrypt.js"), "        yggdrasilServer.join(options.accessToken, client.session.selectedProfile.id,");
  await writeFile(path.join(protocol, "index.js"), "  createServer,");
  await mkdir(path.join(protocol, "test"));
  const pkg = JSON.parse(await readFile(path.join(runtime, "package.json"), "utf8"));
  const [node, ...args] = pkg.scripts["prepare-runtime"].split(" ");
  assert.equal(node, "node");
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!(await readdir(protocol)).includes("test"));
  assert.ok((await readdir(protocol)).includes("index.js"));
});

test("failed changes and failed publication leave the installed modules available for retry", async (t) => {
  const { patchRuntimeModules } = await import(new URL("../plugins/minecraft-bot/runtime/bot-runtime/scripts/patch-minecraft-263.mjs", import.meta.url));
  const root = await fixture(t);
  const installed = path.join(root, "node_modules");
  const marker = "module.txt";
  await mkdir(installed);
  await writeFile(path.join(installed, marker), "original");
  await assert.rejects(patchRuntimeModules(root, async (copy) => {
    await writeFile(path.join(copy, marker), "partial");
    assert.equal(await readFile(path.join(installed, marker), "utf8"), "original");
    throw new Error("validation failed");
  }), /validation failed/);
  assert.equal(await readFile(path.join(installed, marker), "utf8"), "original");
  await assert.rejects(patchRuntimeModules(root, async (copy) => {
    // 模拟校验结束后暂存目录不可提交。
    await rm(copy, { recursive: true });
  }), { code: "ENOENT" });
  assert.equal(await readFile(path.join(installed, marker), "utf8"), "original");
  await patchRuntimeModules(root, async (copy) => {
    assert.equal(await readFile(path.join(copy, marker), "utf8"), "original");
    await writeFile(path.join(copy, marker), "verified");
  });
  assert.equal(await readFile(path.join(installed, marker), "utf8"), "verified");
  assert.deepEqual(await readdir(root), ["node_modules"]);
});
