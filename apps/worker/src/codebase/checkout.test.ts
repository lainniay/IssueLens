import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { checkout } from "./checkout.ts";

const exec = promisify(execFile);
async function waitFor(path: string) {
  for (let n = 0; n < 100; n++) {
    if (existsSync(path)) return;
    await delay(20);
  }
  assert.fail("Missing transport marker " + path);
}

test("a shallow checkout preserves the pinned blob, seals the tree and cancels transport children", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "issuelens-git-test-"));
  const upstream = join(root, "origin"),
    bin = join(root, "bin");
  const oldTmp = process.env.TMPDIR,
    oldPath = process.env.PATH!;
  t.after(async () => {
    process.env.PATH = oldPath;
    if (oldTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = oldTmp;
    for (const entry of await readdir(root, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isDirectory())
        await chmod(join(entry.parentPath, entry.name), 0o700);
    }
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(upstream);
  await mkdir(bin);
  const git = async (...args: string[]) =>
    (await exec("git", args, { cwd: upstream })).stdout.trim();
  await git("init", "-q");
  const commit = async () => {
    await git("add", ".");
    await git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@localhost",
      "commit",
      "-qm",
      "Fixture",
    );
    return git("rev-parse", "HEAD");
  };
  await mkdir(join(upstream, "src"));
  await writeFile(join(upstream, "src/file.ts"), "pinned\n");
  await symlink("src/file.ts", join(upstream, "alias"));
  const first = await commit(),
    blob = await git("rev-parse", "HEAD:src/file.ts");
  await writeFile(join(upstream, "src/file.ts"), "newer\n");
  const second = await commit();
  await symlink(
    (await exec("sh", ["-c", "command -v git"])).stdout.trim(),
    join(bin, "real-git"),
  );
  // Redirect this test URL to a local Git repository and exercise the real shallow-fetch protocol.
  const url = "https://github.com/issuelens-fixture/checkout";
  await writeFile(
    join(bin, "git"),
    [
      "#!/bin/sh",
      'dir=$(dirname "$0")',
      'if [ -f "$dir/stall" ]; then',
      '  case " $* " in *" fetch "*) sh "$dir/transport" & wait "$!"; exit $?;; esac',
      "fi",
      'exec real-git -c "url.file://$dir/../origin.insteadOf=' +
        url +
        '.git" "$@"',
    ].join("\n"),
    { mode: 0o700 },
  );
  process.env.TMPDIR = root;
  process.env.PATH = bin + ":" + oldPath;
  const fs = await checkout(url, first, undefined, AbortSignal.timeout(10000));
  assert.ok(fs.root);
  assert.equal(fs.files.get("src/file.ts")?.blobSha, blob);
  assert.equal((await fs.read("src/file.ts", 64))?.toString(), "pinned\n");
  assert.equal(await fs.read("alias", 64), null);
  assert.deepEqual(await readdir(fs.root), ["src"]);
  for (const path of [fs.root, join(fs.root, "src")])
    assert.equal((await stat(path)).mode & 0o777, 0o555);
  assert.equal((await stat(join(fs.root, "src/file.ts"))).mode & 0o777, 0o444);

  await writeFile(join(bin, "stall"), "");
  await writeFile(
    join(bin, "transport"),
    [
      "#!/bin/sh",
      'dir=$(dirname "$0")',
      "trap 'echo stopped > \"$dir/cancelled\"; exit 0' TERM",
      'echo ready > "$dir/reading"',
      'sleep 10 & wait "$!"',
    ].join("\n"),
  );
  const controller = new AbortController();
  const pending = assert.rejects(
    checkout(
      url,
      second,
      undefined,
      AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    ),
  );
  await waitFor(join(bin, "reading"));
  controller.abort();
  await pending;
  await waitFor(join(bin, "cancelled"));
});
