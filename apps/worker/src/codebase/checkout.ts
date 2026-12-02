import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

const exec = promisify(execFile);
export interface RepoFile {
  path: string;
  blobSha: string;
  size: number;
}
export interface Checkout {
  readonly headSha: string;
  readonly root?: string;
  readonly files: ReadonlyMap<string, RepoFile>;
  read(path: string, limit: number, offset?: number): Promise<Buffer | null>;
}
export function safePath(path: string) {
  return (
    path.length <= 375 &&
    !/[\\\x00-\x1f]/.test(path) &&
    path
      .split("/")
      .every((p) => p && p !== "." && p !== ".." && p.toLowerCase() !== ".git")
  );
}
function include(path: string) {
  return (
    safePath(path) &&
    !/(^|\/)(node_modules|vendor|dist|target|build|\.codegraph)\//.test(path)
  );
}
export function memoryCheckout(
  headSha: string,
  entries: Record<string, string>,
): Checkout {
  const files = new Map<string, RepoFile>();
  const bytes = new Map<string, Buffer>();
  for (const [path, text] of Object.entries(entries)) {
    if (!include(path)) continue;
    const content = Buffer.from(text);
    const blobSha = createHash("sha1")
      .update("blob " + content.length + "\0")
      .update(content)
      .digest("hex");
    files.set(path, { path, blobSha, size: content.length });
    bytes.set(path, content);
  }
  return {
    headSha,
    files,
    async read(path, limit, offset = 0) {
      return bytes.get(path)?.subarray(offset, offset + limit) ?? null;
    },
  };
}

function localCheckout(
  root: string,
  headSha: string,
  entries: RepoFile[],
): Checkout {
  const files = new Map(entries.map((f) => [f.path, f]));
  return {
    root,
    headSha,
    files,
    async read(path, limit, offset = 0) {
      const file = files.get(path);
      if (!file) return null;
      const fd = await open(
        join(root, path),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const buffer = Buffer.alloc(
          Math.min(limit, Math.max(0, file.size - offset)),
        );
        const { bytesRead } = await fd.read(buffer, 0, buffer.length, offset);
        return buffer.subarray(0, bytesRead);
      } finally {
        await fd.close();
      }
    },
  };
}

const maxDisk = 512 * 1024 * 1024;
const cache = new Map<string, Promise<Checkout>>();
let base: Promise<string> | undefined;
const repoLocks = new Map<string, Promise<void>>();
export function checkout(
  url: string,
  headSha: string,
  token: string | undefined,
  signal: AbortSignal,
): Promise<Checkout> {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)$/.exec(url);
  if (
    !match ||
    !/^[0-9a-f]{40}$/.test(headSha) ||
    !safePath(match[1]! + "/" + match[2]!)
  )
    throw new Error("Invalid GitHub checkout address");
  const key = url + "@" + headSha;
  const cached = cache.get(key);
  if (cached) return cached;
  base ??= mkdtemp(join(tmpdir(), "issuelens-repos-"));
  const baseDir = base;
  const pending = (async () => {
    // Serialize fills for the same repository so simultaneous SHAs share its disk allowance.
    await repoLocks.get(url);
    signal.throwIfAborted();
    const dir = join(await baseDir, match[1]!, match[2]!);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const used = Number(
      (await exec("du", ["-sB1", dir])).stdout.split(/\s/)[0],
    );
    const remaining = maxDisk - used;
    if (remaining < 1024 * 1024)
      throw new Error("Repository cache disk limit reached");
    const stage = await mkdtemp(join(dir, ".fetch-"));
    try {
      const { files, directories } = await exportTree(
        url,
        headSha,
        token,
        signal,
        stage,
        remaining,
      );
      const target = join(dir, headSha);
      await rename(join(stage, "tree"), target);
      // Moving a directory between parents updates its ".." entry on Linux.
      // Seal it after the move so checkouts work under an unprivileged worker.
      try {
        for (const path of directories) await chmod(join(target, path), 0o555);
      } catch (error) {
        for (const path of directories) await chmod(join(target, path), 0o700);
        await rm(target, { recursive: true });
        throw error;
      }
      return localCheckout(target, headSha, files);
    } finally {
      await rm(stage, { force: true, recursive: true });
    }
  })();
  repoLocks.set(
    url,
    pending.then(
      () => {},
      () => {},
    ),
  );
  cache.set(key, pending);
  pending.catch(() => cache.delete(key));
  return pending;
}

async function exportTree(
  url: string,
  sha: string,
  token: string | undefined,
  signal: AbortSignal,
  cwd: string,
  limit: number,
) {
  // Fetch one packed, shallow commit. The kernel caps the pack file even during transfer.
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: token ? "1" : "0",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
    GIT_CONFIG_VALUE_0: token
      ? "Authorization: Basic " +
        Buffer.from("x-access-token:" + token).toString("base64")
      : "",
  };
  const git = (...args: string[]) =>
    exec(
      // timeout forwards cancellation to the full Git process group, including remote-https.
      "timeout",
      [
        "-k",
        "5s",
        "180s",
        "prlimit",
        "--fsize=" + Math.floor(limit / 2),
        "--",
        "git",
        ...args,
      ],
      { cwd, env, signal, maxBuffer: 16 * 1024 * 1024 },
    );
  await git("init", "--bare", "-q", ".");
  await git(
    "-c",
    "http.lowSpeedLimit=1",
    "-c",
    "http.lowSpeedTime=20",
    "-c",
    "fetch.unpackLimit=1",
    "-c",
    "gc.auto=0",
    "fetch",
    "--no-tags",
    "--depth=1",
    url + ".git",
    sha,
  );
  if ((await git("rev-parse", "FETCH_HEAD")).stdout.trim() !== sha)
    throw new Error("Unexpected checkout SHA");
  const { stdout } = await git("ls-tree", "-rlz", sha);
  const files: RepoFile[] = [];
  const directories = new Set<string>(["."]);
  let size = Number((await exec("du", ["-sB1", cwd])).stdout.split(/\s/)[0]);
  for (const row of stdout.split("\0")) {
    const file = /^100(?:644|755) blob ([0-9a-f]{40}) +(\d+)\t(.+)$/s.exec(row);
    if (!file || !include(file[3]!)) continue; // Never materialize symlinks or submodules.
    const path = file[3]!,
      bytes = Number(file[2]);
    for (
      let parent = dirname(path);
      !directories.has(parent);
      parent = dirname(parent)
    )
      directories.add(parent);
    size += Math.ceil(bytes / 4096) * 4096 + 512;
    if (size + directories.size * 4096 > limit)
      throw new Error("Repository exceeds checkout disk limit");
    files.push({ path, size: bytes, blobSha: file[1]! });
  }
  const root = join(cwd, "tree");
  for (const directory of directories)
    await mkdir(join(root, directory), { recursive: true });
  // Export raw Git blobs without worktree filters, hooks, line-ending conversion or executable bits.
  for (let offset = 0; offset < files.length; ) {
    const group: RepoFile[] = [];
    let bytes = 0;
    do {
      const file = files[offset++]!;
      group.push(file);
      bytes += file.size + 100;
    } while (
      offset < files.length &&
      group.length < 128 &&
      bytes + files[offset]!.size < 4 * 1024 * 1024
    );
    const pending = exec("git", ["cat-file", "--batch"], {
      cwd,
      env,
      signal,
      encoding: "buffer",
      maxBuffer: bytes + 1024,
    });
    pending.child.stdin!.end(group.map((f) => f.blobSha).join("\n") + "\n");
    const { stdout: raw } = await pending;
    let start = 0;
    for (const file of group) {
      start = raw.indexOf(10, start) + 1;
      await writeFile(
        join(root, file.path),
        raw.subarray(start, start + file.size),
        { mode: 0o444 },
      );
      start += file.size + 1;
    }
  }
  return { files, directories };
}
