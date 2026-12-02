import type { FileCandidates, Infer } from "@issuelens/api-client";
import {
  IconExternalLink,
  IconFileCode,
  IconFlask,
} from "../../ui/icons.tsx";
import { githubBlobUrl } from "../../ui/labels.ts";

export function FileRow({
  file,
  githubUrl,
  headSha,
}: {
  file: Infer<typeof FileCandidates>["items"][number];
  githubUrl: string;
  headSha: string | undefined;
}) {
  const isTest = file.key.startsWith("test:");
  const href = file.url ?? githubBlobUrl(githubUrl, headSha, file.path);

  const inner = (
    <>
      <span className={"file-icon" + (isTest ? " is-test" : "")}>
        {isTest ? <IconFlask size={14} /> : <IconFileCode size={14} />}
      </span>
      <span className="file-info">
        <code className="file-path" title={file.path}>
          {file.path}
        </code>
        <span className="file-sub">
          {isTest
            ? "测试文件"
            : file.hasModuleTests
              ? "已关联测试"
              : "无关联测试"}
        </span>
      </span>
      {href && <IconExternalLink size={13} className="file-ext" />}
    </>
  );

  if (href) {
    return (
      <a
        className="file-link-row"
        href={href}
        target="_blank"
        rel="noreferrer"
        title={`在 GitHub 查看 ${file.path}`}
      >
        {inner}
      </a>
    );
  }

  return <div className="file-link-row">{inner}</div>;
}
